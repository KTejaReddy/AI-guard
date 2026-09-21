/**
 * Local activity ledger, audit history and cross-AI response registry.
 *
 * "Telemetry" here means *local* counters derived from the user's own audits. No
 * data is ever sent anywhere; this file only reads and writes the local database.
 */

import type { AuditResult } from "../core/types";
import { uid } from "../utils/util";
import type { KeyValueStore } from "./store";

export type EventType =
  | "audit"
  | "privacy-warning"
  | "injection-warning"
  | "dangerous-warning"
  | "conflict"
  | "requirement-protected"
  | "context-optimized"
  | "handoff"
  | "comparison"
  | "fact-created"
  | "fact-updated"
  | "fact-restored"
  | "settings-changed";

export interface ActivityEvent {
  id: string;
  type: EventType;
  at: number;
  site?: string;
  /** Numeric payload, e.g. tokens saved or items found. */
  value?: number;
  /** Secondary numeric payload (e.g. tokens after optimization). */
  value2?: number;
  /** Free-form short detail (never contains secrets or conversation text). */
  detail?: string;
}

export interface Dismissal {
  id: string;
  /** Stable key of what was dismissed (e.g. conflict id + url). */
  key: string;
  at: number;
  url: string;
  note: string;
}

/** Cross-AI response registry entry (used by the comparison panel). */
export interface ResponseRecord {
  id: string;
  site: string;
  url: string;
  tabId: number | null;
  text: string;
  prompt: string;
  at: number;
}

const MAX_AUDITS = 400;
const MAX_EVENTS = 4000;
const MAX_RESPONSES = 40;

export class EventsRepo {
  constructor(private store: KeyValueStore) {}

  async record(event: Omit<ActivityEvent, "id" | "at"> & { at?: number }): Promise<ActivityEvent> {
    const full: ActivityEvent = { id: uid("ev"), at: event.at ?? Date.now(), ...event };
    await this.store.put("events", full);
    await this.prune();
    return full;
  }

  async list(limit = 500): Promise<ActivityEvent[]> {
    const all = await this.store.getAll<ActivityEvent>("events");
    return all.sort((a, b) => b.at - a.at).slice(0, limit);
  }

  async since(sinceMs: number): Promise<ActivityEvent[]> {
    const all = await this.store.getAll<ActivityEvent>("events");
    return all.filter((e) => e.at >= sinceMs);
  }

  async remove(eventId: string): Promise<void> {
    await this.store.remove("events", eventId);
  }

  private async prune(): Promise<void> {
    const count = await this.store.count("events");
    if (count <= MAX_EVENTS) return;
    const all = await this.list(MAX_EVENTS * 2);
    for (const event of all.slice(MAX_EVENTS)) await this.store.remove("events", event.id);
  }

  async clear(): Promise<void> {
    await this.store.clear("events");
  }
}

export class AuditsRepo {
  constructor(private store: KeyValueStore) {}

  async save(result: AuditResult): Promise<void> {
    // Stored without the full response text to keep the database small by default.
    const compact: AuditResult = { ...result, text: result.text.slice(0, 400) };
    await this.store.put("audit_results", compact);
    const count = await this.store.count("audit_results");
    if (count > MAX_AUDITS) {
      const all = await this.list(MAX_AUDITS * 2);
      for (const audit of all.slice(MAX_AUDITS)) await this.store.remove("audit_results", audit.id);
    }
  }

  async list(limit = 100): Promise<AuditResult[]> {
    const all = await this.store.getAll<AuditResult>("audit_results");
    return all.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  async get(id: string): Promise<AuditResult | undefined> {
    return this.store.get<AuditResult>("audit_results", id);
  }

  async clear(): Promise<void> {
    await this.store.clear("audit_results");
  }
}

export class ResponsesRepo {
  constructor(private store: KeyValueStore) {}

  /** Upsert the latest response for a site+tab (keeps the comparison panel fresh). */
  async upsert(record: Omit<ResponseRecord, "id" | "at"> & { at?: number }): Promise<ResponseRecord> {
    const all = await this.store.getAll<ResponseRecord>("responses");
    const existing = all.find((r) => r.tabId !== null && r.tabId === record.tabId);
    const full: ResponseRecord = {
      id: existing?.id ?? uid("resp"),
      at: record.at ?? Date.now(),
      site: record.site,
      url: record.url,
      tabId: record.tabId,
      text: record.text.slice(0, 20000),
      prompt: record.prompt.slice(0, 4000),
    };
    await this.store.put("responses", full);
    const now = Date.now();
    const stale = all.filter((r) => now - r.at > 6 * 60 * 60 * 1000);
    for (const record_ of stale) await this.store.remove("responses", record_.id);
    const count = await this.store.count("responses");
    if (count > MAX_RESPONSES) {
      const sorted = await this.list(MAX_RESPONSES * 2);
      for (const record_ of sorted.slice(MAX_RESPONSES)) await this.store.remove("responses", record_.id);
    }
    return full;
  }

  async list(limit = MAX_RESPONSES): Promise<ResponseRecord[]> {
    const all = await this.store.getAll<ResponseRecord>("responses");
    return all.sort((a, b) => b.at - a.at).slice(0, limit);
  }

  async remove(id: string): Promise<void> {
    await this.store.remove("responses", id);
  }

  async removeByTab(tabId: number): Promise<void> {
    const all = await this.store.getAll<ResponseRecord>("responses");
    for (const record of all.filter((r) => r.tabId === tabId)) await this.store.remove("responses", record.id);
  }

  async clear(): Promise<void> {
    await this.store.clear("responses");
  }
}

export class DismissalsRepo {
  constructor(private store: KeyValueStore) {}

  async add(key: string, url: string, note = ""): Promise<void> {
    const dismissal: Dismissal = { id: `dis_${key}`.slice(0, 200), key, at: Date.now(), url, note };
    await this.store.put("dismissals", dismissal);
  }

  async has(key: string): Promise<boolean> {
    return (await this.store.get<Dismissal>("dismissals", `dis_${key}`.slice(0, 200))) !== undefined;
  }

  async list(): Promise<Dismissal[]> {
    const all = await this.store.getAll<Dismissal>("dismissals");
    return all.sort((a, b) => b.at - a.at);
  }

  async remove(key: string): Promise<void> {
    await this.store.remove("dismissals", `dis_${key}`.slice(0, 200));
  }

  async clear(): Promise<void> {
    await this.store.clear("dismissals");
  }
}

export interface HandoffRecord {
  id: string;
  createdAt: number;
  fromSite: string;
  toSite: string;
  goal: string;
  text: string;
  tokensBefore: number;
  tokensAfter: number;
}

export class HandoffsRepo {
  constructor(private store: KeyValueStore) {}

  async save(record: Omit<HandoffRecord, "id" | "createdAt">): Promise<HandoffRecord> {
    const full: HandoffRecord = { id: uid("handoff"), createdAt: Date.now(), ...record };
    await this.store.put("handoffs", full);
    const all = await this.list(100);
    for (const old of all.slice(20)) await this.store.remove("handoffs", old.id);
    return full;
  }

  async list(limit = 20): Promise<HandoffRecord[]> {
    const all = await this.store.getAll<HandoffRecord>("handoffs");
    return all.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  async remove(id: string): Promise<void> {
    await this.store.remove("handoffs", id);
  }

  async clear(): Promise<void> {
    await this.store.clear("handoffs");
  }
}
