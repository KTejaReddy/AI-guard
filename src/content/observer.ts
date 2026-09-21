/**
 * Response watcher.
 *
 * Uses MutationObserver plus a throttled rescan so it survives virtualised lists
 * (ChatGPT/Gemini recycle DOM nodes). Detects new and updated responses by text
 * fingerprint and reports adapter health; if the DOM changes underneath us, it
 * reports "undetected" instead of throwing.
 */

import type { SiteAdapter } from "../adapters/types";
import { log } from "../utils/log";

export interface ResponseRecord {
  element: HTMLElement;
  text: string;
  fingerprint: string;
  prompt: string;
  firstSeenAt: number;
  updatedAt: number;
  stableSince: number;
}

export interface WatcherEvents {
  onNewResponse: (record: ResponseRecord) => void;
  onUpdatedResponse: (record: ResponseRecord) => void;
  onHealthChange: (health: { responsesVisible: number; adapterFailed: boolean }) => void;
}

function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

export class ResponseWatcher {
  private records = new Map<HTMLElement, ResponseRecord>();
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private scanQueued = false;
  private lastHealth: { responsesVisible: number; adapterFailed: boolean } = { responsesVisible: 0, adapterFailed: false };
  private stopped = false;

  constructor(
    private adapter: SiteAdapter,
    private events: WatcherEvents,
    private options: {
      stabilityMs?: number;
      intervalMs?: number;
      /**
       * Returns true when a matched element is the user's own turn (an echo of what was
       * just sent) rather than the AI's answer. Live sites style both with the same
       * markdown classes, so the content script supplies this check.
       */
      isUserTurn?: (element: HTMLElement, text: string) => boolean;
    } = {},
  ) {}

  start(): void {
    if (this.stopped) return;
    this.scan();
    const MutationObserverImpl = globalThis.MutationObserver;
    if (MutationObserverImpl) {
      this.observer = new MutationObserverImpl(() => this.queueScan());
      try {
        this.observer.observe(document.body ?? document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      } catch (err) {
        log.warn("MutationObserver could not attach", err);
      }
    }
    this.timer = setInterval(() => this.scan(), this.options.intervalMs ?? 2000);
    document.addEventListener("visibilitychange", this.handleVisibility, { passive: true });
  }

  stop(): void {
    this.stopped = true;
    this.observer?.disconnect();
    this.observer = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    document.removeEventListener("visibilitychange", this.handleVisibility);
  }

  private handleVisibility = (): void => {
    if (document.visibilityState === "visible") this.queueScan();
  };

  private queueScan(): void {
    if (this.scanQueued || this.stopped) return;
    this.scanQueued = true;
    setTimeout(() => {
      this.scanQueued = false;
      this.scan();
    }, 350);
  }

  /** Current known responses, newest last. */
  list(): ResponseRecord[] {
    return Array.from(this.records.values()).sort((a, b) => a.firstSeenAt - b.firstSeenAt);
  }

  latest(): ResponseRecord | null {
    const all = this.list();
    return all.length > 0 ? all[all.length - 1] : null;
  }

  /** Force a rescan (used after the user clicks "Audit answer"). */
  rescan(): ResponseRecord[] {
    this.scan();
    return this.list();
  }

  private scan(): void {
    if (this.stopped) return;
    let elements: HTMLElement[] = [];
    try {
      elements = this.adapter.findResponses(document);
    } catch (err) {
      log.warn("adapter.findResponses threw", err);
      elements = [];
    }

    const stabilityMs = this.options.stabilityMs ?? 900;
    const seen = new Set<HTMLElement>();
    const now = Date.now();

    let composer: HTMLElement | null = null;
    try {
      composer = this.adapter.findComposer(document);
    } catch {
      composer = null;
    }

    for (const element of elements) {
      let text = "";
      try {
        text = this.adapter.responseText(element);
      } catch {
        continue;
      }
      if (text.trim().length < 20) continue;
      // The composer is not an answer, and neither is any container that holds it.
      if (composer && (element === composer || composer.contains(element) || element.contains(composer))) continue;
      // Nor is the user's own message, which many sites style exactly like an answer.
      if (this.options.isUserTurn?.(element, text)) continue;
      seen.add(element);
      const fp = fingerprint(text);
      const existing = this.records.get(element);
      if (!existing) {
        const record: ResponseRecord = {
          element,
          text,
          fingerprint: fp,
          prompt: safePrompt(this.adapter, element),
          firstSeenAt: now,
          updatedAt: now,
          stableSince: now,
        };
        this.records.set(element, record);
        this.events.onNewResponse(record);
        continue;
      }
      if (existing.fingerprint !== fp) {
        existing.text = text;
        existing.fingerprint = fp;
        existing.updatedAt = now;
        existing.stableSince = now;
        this.events.onUpdatedResponse(existing);
      } else if (now - existing.stableSince < stabilityMs) {
        existing.stableSince = now;
      }
    }

    // Drop detached nodes (virtualised lists).
    for (const [element, record] of Array.from(this.records.entries())) {
      if (!seen.has(element)) {
        if (!element.isConnected) this.records.delete(element);
        else if (!document.body.contains(element)) this.records.delete(element);
        else void record;
      }
    }

    const health = {
      responsesVisible: this.records.size,
      adapterFailed: !this.adapter.generic && this.records.size === 0 && safeComposer(this.adapter) === false,
    };
    if (health.responsesVisible !== this.lastHealth.responsesVisible || health.adapterFailed !== this.lastHealth.adapterFailed) {
      this.lastHealth = health;
      this.events.onHealthChange(health);
    }
  }
}

function safePrompt(adapter: SiteAdapter, element: HTMLElement): string {
  try {
    return adapter.findPromptFor(element, document);
  } catch {
    return "";
  }
}

function safeComposer(adapter: SiteAdapter): boolean {
  try {
    return adapter.findComposer(document) !== null;
  } catch {
    return false;
  }
}
