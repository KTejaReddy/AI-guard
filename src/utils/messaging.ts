/**
 * Typed messaging protocol.
 *
 * The background service worker owns all persistent state; content scripts and UI
 * pages call it through these helpers. Every call has a timeout so a crashed
 * worker can never hang a page.
 */

import type { AuditResult, Fact, FactVersion, Goal, Project, Requirement, Settings, SourceRecord } from "../core/types";
import type { OptimizeResult, ContextBlock, Aggressiveness } from "../core/token/optimizer";
import type { DashboardStats } from "../database/stats";
import type { ActivityEvent, ResponseRecord } from "../database/telemetry";
import type { CitationCheck } from "../core/citations/verify";

export interface CitationRequest {
  url: string;
  claimSentence: string;
  label?: string | null;
}

export interface CompareResult {
  windowStart: number;
  entries: Array<{ site: string; url: string; at: number; text: string }>;
  sharedNumbers: Array<{ value: string; sites: string[] }>;
  divergentNumbers: Array<{ value: string; sites: string[] }>;
  agreements: string[];
  conflicts: string[];
  note: string;
}

export interface HandoffPackage {
  text: string;
  tokensBefore: number;
  tokensAfter: number;
  stats: OptimizeResult["stats"];
  goal: string;
  factCount: number;
  requirementCount: number;
}

export interface VaultStatus {
  enabled: boolean;
  unlocked: boolean;
  factCount: number;
  encryptedCount: number;
  saltConfigured: boolean;
}

export interface DataSnapshot {
  exportedAt: string;
  settings: Settings;
  facts: Fact[];
  versions: FactVersion[];
  projects: Project[];
  requirements: Requirement[];
  goals: Goal[];
  sources: SourceRecord[];
  auditCount: number;
  eventCount: number;
}

/** Request/response contract. `void` means no payload. */
export interface ApiMap {
  "settings.get": { request: void; response: Settings };
  "settings.set": { request: Partial<Settings>; response: Settings };
  "settings.reset": { request: void; response: Settings };

  "facts.list": { request: void; response: Fact[] };
  "facts.add": { request: { label: string; value: string; category?: Fact["category"]; provenance?: Fact["provenance"]; source?: string; aliases?: string[]; expiresAt?: number | null; confirm?: boolean }; response: { fact: Fact | null; action: string; reason: string } };
  /** Bulk seed used only by scale tests; each entry follows `facts.add` semantics minus conflicts (duplicates skipped). */
  "facts.addMany": { request: { facts: Array<{ label: string; value: string; category?: Fact["category"]; provenance?: Fact["provenance"] }> }; response: { created: number; skipped: number } };
  "facts.update": { request: { id: string; patch: Partial<Fact> & { confirm?: boolean }; reason?: string }; response: { fact: Fact | null; reason: string } };
  "facts.delete": { request: { id: string }; response: { removed: boolean } };
  "facts.confirm": { request: { id: string }; response: { fact: Fact | null } };
  "facts.versions": { request: { factId: string }; response: FactVersion[] };
  "facts.restore": { request: { factId: string; versionId: string }; response: { fact: Fact | null; reason: string } };
  "facts.recordMatch": { request: { ids: string[] }; response: { updated: number } };

  "requirements.list": { request: void; response: Requirement[] };
  "requirements.create": { request: { label: string; kind: Requirement["kind"]; terms: string[]; pattern?: string | null; rationale?: string; projectId?: string | null }; response: Requirement };
  "requirements.update": { request: { id: string; patch: Partial<Requirement> }; response: Requirement | null };
  "requirements.delete": { request: { id: string }; response: { removed: boolean } };
  "requirements.suggest": { request: { label: string }; response: { kind: Requirement["kind"]; terms: string[]; rationale: string } };

  "goals.list": { request: void; response: Goal[] };
  "goals.save": { request: { id?: string; text: string; keywords?: string[]; projectId?: string | null; active?: boolean }; response: Goal };
  "goals.delete": { request: { id: string }; response: { removed: boolean } };

  "projects.list": { request: void; response: Project[] };
  "projects.create": { request: { name: string; description?: string }; response: Project };
  "projects.update": { request: { id: string; patch: Partial<Project> }; response: Project | null };
  "projects.delete": { request: { id: string }; response: { removed: boolean } };

  "audit.run": {
    request: {
      text: string;
      prompt: string;
      site: string;
      url: string;
      toolEvidence?: Array<{ text: string; origin: string }>;
      checkCitations?: boolean;
    };
    response: AuditResult;
  };
  "audit.history": { request: { limit?: number }; response: AuditResult[] };
  "audit.clear": { request: void; response: { cleared: true } };

  "stats.get": { request: { window: "today" | "7d" | "30d" | "all" }; response: DashboardStats };
  "events.list": { request: { limit?: number }; response: ActivityEvent[] };
  "events.clear": { request: void; response: { cleared: true } };

  "responses.register": { request: { site: string; url: string; tabId: number | null; text: string; prompt: string }; response: { id: string } };
  "responses.list": { request: void; response: ResponseRecord[] };
  "responses.clear": { request: void; response: { cleared: true } };
  "compare.run": { request: { windowMinutes?: number }; response: CompareResult };

  "citations.verify": { request: { citations: CitationRequest[] }; response: CitationCheck[] };
  "sources.list": { request: void; response: SourceRecord[] };
  "sources.trust": { request: { id: string; trusted: boolean }; response: SourceRecord | null };
  "sources.delete": { request: { id: string }; response: { removed: boolean } };

  "optimizer.run": { request: { blocks: ContextBlock[]; query: string; aggressiveness?: Aggressiveness }; response: OptimizeResult };
  "handoff.build": { request: { fromSite: string; toSite: string; extraNotes?: string }; response: HandoffPackage };

  "vault.status": { request: void; response: VaultStatus };
  "vault.enable": { request: { passphrase: string }; response: VaultStatus };
  "vault.unlock": { request: { passphrase: string }; response: VaultStatus };
  "vault.lock": { request: void; response: VaultStatus };
  "vault.disable": { request: { passphrase: string }; response: VaultStatus };

  "dismiss.add": { request: { key: string; url: string; note?: string }; response: { ok: true } };
  "dismiss.check": { request: { key: string }; response: { dismissed: boolean } };
  "dismiss.list": { request: void; response: Array<{ id: string; key: string; at: number; url: string; note: string }> };
  "dismiss.remove": { request: { key: string }; response: { ok: true } };

  "data.export": { request: void; response: DataSnapshot };
  "data.import": { request: { snapshot: Partial<DataSnapshot> }; response: { imported: { facts: number; requirements: number; goals: number; projects: number } } };
  "data.wipe": { request: { keepSettings?: boolean }; response: { cleared: string[] } };

  "sites.enable": { request: { origin: string }; response: { ok: boolean; message: string } };
  "tab.ping": { request: void; response: { version: string; context: "background" | "content" | "ui" } };

  "ui.open": { request: { page: "dashboard" | "settings" | "privacy" | "welcome" }; response: { ok: true } };
}

export type ApiType = keyof ApiMap;

interface Envelope<K extends ApiType = ApiType> {
  type: K;
  payload: ApiMap[K]["request"];
}

export class ApiError extends Error {
  constructor(message: string, public readonly type: string) {
    super(message);
    this.name = "ApiError";
  }
}

const DEFAULT_TIMEOUT = 20_000;

/** Call the background worker with a typed request. */
export async function call<K extends ApiType>(
  type: K,
  payload: ApiMap[K]["request"],
  options: { timeoutMs?: number } = {},
): Promise<ApiMap[K]["response"]> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.runtime?.sendMessage) throw new ApiError("Extension messaging is unavailable in this context", type);
  const envelope: Envelope<K> = { type, payload };
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;

  const response = await Promise.race([
    chromeApi.runtime.sendMessage(envelope) as Promise<{ ok: boolean; data?: unknown; error?: string } | undefined>,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new ApiError(`Background worker did not answer ${type} within ${timeoutMs}ms`, type)), timeoutMs),
    ),
  ]);

  if (!response) throw new ApiError(`No response for ${type}`, type);
  if (!response.ok) throw new ApiError(response.error ?? `Request ${type} failed`, type);
  return response.data as ApiMap[K]["response"];
}

/** Convenience wrapper that never throws (returns the fallback instead). */
export async function tryCall<K extends ApiType>(
  type: K,
  payload: ApiMap[K]["request"],
  fallback: ApiMap[K]["response"],
  options: { timeoutMs?: number } = {},
): Promise<ApiMap[K]["response"]> {
  try {
    return await call(type, payload, options);
  } catch {
    return fallback;
  }
}

/* ------------------------- content-script <-> UI --------------------------- */

export interface ContentRequest {
  type:
    | "content.ping"
    | "content.auditNow"
    | "content.insertText"
    | "content.getStatus"
    | "content.setEnabled"
    | "content.highlight"
    | "content.scanSelection";
  payload?: unknown;
}

export interface ContentStatus {
  adapterId: string;
  adapterName: string;
  generic: boolean;
  capabilities: { composer: boolean; responses: boolean; prompt: boolean; toolEvidence: boolean };
  enabled: boolean;
  responseCount: number;
  lastAuditVerdict: AuditResult["verdict"] | null;
  lastAuditAt: number | null;
}

export async function callTab<T>(tabId: number, request: ContentRequest, timeoutMs = 8000): Promise<T | null> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.tabs?.sendMessage) return null;
  try {
    const response = await Promise.race([
      chromeApi.tabs.sendMessage(tabId, request) as Promise<{ ok: boolean; data?: T; error?: string } | undefined>,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), timeoutMs)),
    ]);
    if (!response || !response.ok) return null;
    return response.data as T;
  } catch {
    return null;
  }
}
