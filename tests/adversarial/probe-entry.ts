/**
 * In-page adapter probe (bundled by tests/adversarial/real-sites.mjs).
 *
 * This file is bundled with esbuild and evaluated INSIDE a live AI website. It runs
 * the *same* production adapter objects the content script uses
 * (`src/adapters/sites.ts`) against the real DOM, so the resulting report describes
 * the shipped selector packs rather than a fixture someone wrote by hand.
 *
 * It is a read-only probe: no mutation, no insertion, capped work per selector pack.
 */

import { genericAdapter } from "../../src/adapters/shared/factory";
import { AI_ADAPTERS } from "../../src/adapters/sites";
import type { SiteAdapter } from "../../src/adapters/types";

const MAX_RESPONSES = 20;

interface AdapterReport {
  id: string;
  name: string;
  hosts: string[];
  packVersion: number;
  domVerified: string;
  isGeneric: boolean;
  matches: boolean;
  capabilities: { composer: boolean; responses: boolean; prompt: boolean; toolEvidence: boolean } | null;
  composerTag: string | null;
  composerEditable: boolean;
  sendButton: boolean;
  responseCount: number;
  responseChars: number[];
  promptChars: number;
  toolEvidenceCount: number;
  badgeAnchorResolved: boolean;
  responseSample: string;
  errors: string[];
}

function describe(el: HTMLElement | null): string | null {
  if (!el) return null;
  const id = el.id ? `#${el.id}` : "";
  const role = el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : "";
  return `${el.tagName.toLowerCase()}${id}${role}`;
}

function inspect(adapter: SiteAdapter): AdapterReport {
  const errors: string[] = [];
  const report: AdapterReport = {
    id: adapter.id,
    name: adapter.name,
    hosts: adapter.hosts,
    packVersion: adapter.packVersion,
    domVerified: adapter.domVerified,
    isGeneric: adapter.generic,
    matches: (() => {
      try {
        return adapter.matches(location.href);
      } catch (err) {
        errors.push(`matches: ${String(err)}`);
        return false;
      }
    })(),
    capabilities: null,
    composerTag: null,
    composerEditable: false,
    sendButton: false,
    responseCount: 0,
    responseChars: [],
    promptChars: 0,
    toolEvidenceCount: 0,
    badgeAnchorResolved: false,
    responseSample: "",
    errors,
  };

  try {
    const composer = adapter.findComposer(document);
    report.composerTag = describe(composer);
    report.composerEditable = Boolean(composer && (composer.isContentEditable || composer.tagName === "TEXTAREA" || composer.tagName === "INPUT"));
  } catch (err) {
    errors.push(`findComposer: ${String(err)}`);
  }

  try {
    report.sendButton = adapter.findSendButton(document) !== null;
  } catch (err) {
    errors.push(`findSendButton: ${String(err)}`);
  }

  try {
    const responses = adapter.findResponses(document).slice(0, MAX_RESPONSES);
    report.responseCount = responses.length;
    report.responseChars = responses.map((el) => {
      try {
        return adapter.responseText(el).length;
      } catch (err) {
        errors.push(`responseText: ${String(err)}`);
        return -1;
      }
    });
    if (responses.length > 0) {
      const first = responses[0]!;
      try {
        report.promptChars = adapter.findPromptFor(first, document).length;
      } catch (err) {
        errors.push(`findPromptFor: ${String(err)}`);
      }
      try {
        report.badgeAnchorResolved = adapter.badgeAnchor(first) !== first;
      } catch (err) {
        errors.push(`badgeAnchor: ${String(err)}`);
      }
      try {
        report.responseSample = adapter.responseText(first).slice(0, 160).replace(/\s+/g, " ");
      } catch {
        /* already reported */
      }
    }
  } catch (err) {
    errors.push(`findResponses: ${String(err)}`);
  }

  try {
    report.toolEvidenceCount = adapter.findToolEvidence(document).length;
  } catch (err) {
    errors.push(`findToolEvidence: ${String(err)}`);
  }

  try {
    report.capabilities = adapter.capabilities(document);
  } catch (err) {
    errors.push(`capabilities: ${String(err)}`);
  }

  return report;
}

const globals = globalThis as unknown as Record<string, unknown>;
/** The live adapter objects, so the harness can drive the shipped code paths. */
globals.__aigProbeAdapters = Object.fromEntries([...AI_ADAPTERS, genericAdapter].map((a) => [a.id, a]));
/** Read-only helpers used by the real-site harness (no site mutation). */
globals.__aigProbeApi = {
  composerInfo(adapterId: string): string {
    const adapter = (globals.__aigProbeAdapters as Record<string, SiteAdapter>)[adapterId];
    const composer = adapter?.findComposer(document) ?? null;
    if (!composer) return "";
    const rect = composer.getBoundingClientRect();
    return JSON.stringify({
      tag: composer.tagName.toLowerCase(),
      id: composer.id,
      editable: composer.isContentEditable,
      visible: rect.width > 0 && rect.height > 0,
      text: composer.tagName === "TEXTAREA" ? (composer as HTMLTextAreaElement).value : composer.innerText,
    });
  },
  focusComposer(adapterId: string): boolean {
    const adapter = (globals.__aigProbeAdapters as Record<string, SiteAdapter>)[adapterId];
    const composer = adapter?.findComposer(document) ?? null;
    if (!composer) return false;
    composer.focus();
    return document.activeElement === composer || composer.contains(document.activeElement);
  },
  sendButtonRect(adapterId: string): string {
    const adapter = (globals.__aigProbeAdapters as Record<string, SiteAdapter>)[adapterId];
    const button = adapter?.findSendButton(document) ?? null;
    if (!button) return "";
    const rect = button.getBoundingClientRect();
    return JSON.stringify({
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      disabled: (button as HTMLButtonElement).disabled === true || button.getAttribute("aria-disabled") === "true",
    });
  },
  overlay(): string {
    const root = document.getElementById("ai-guard-root");
    if (!root) return "";
    return JSON.stringify({
      dataset: { ...root.dataset },
      shadow: Boolean(root.shadowRoot),
      roots: document.querySelectorAll("#ai-guard-root").length,
      badges: [...document.querySelectorAll("button[data-status]")].map((b) => ({
        status: b.getAttribute("data-status"),
        text: (b.textContent ?? "").trim().slice(0, 80),
      })),
    });
  },
  /** Response snapshot for the adapter of this page (count + text lengths). */
  responses(adapterId: string): string {
    const adapter = (globals.__aigProbeAdapters as Record<string, SiteAdapter>)[adapterId];
    const list = adapter?.findResponses(document) ?? [];
    return JSON.stringify({
      count: list.length,
      chars: list.slice(-3).map((el) => adapter.responseText(el).length),
      sample: list.length > 0 ? adapter.responseText(list[list.length - 1]!).slice(0, 300) : "",
    });
  },
};

globals.__aigProbe = {
  url: location.href,
  title: document.title,
  ready: document.readyState,
  bodyChars: (document.body?.innerText ?? "").length,
  rootPresent: document.getElementById("ai-guard-root") !== null,
  adapters: AI_ADAPTERS.map(inspect),
  generic: inspect(genericAdapter),
};
