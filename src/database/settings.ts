/**
 * Settings.
 *
 * Defaults are privacy-first: nothing leaves the device, auditing is opt-in per
 * page, and the token optimizer never modifies traffic.
 */

import type { AuditMode, Settings, ThemeMode } from "../core/types";
import { uid } from "../utils/util";
import type { KeyValueStore } from "./store";

export const SETTINGS_ID = "settings";

export const SUPPORTED_SITES = [
  { id: "chatgpt", label: "ChatGPT", host: "chatgpt.com", hosts: ["chatgpt.com", "chat.openai.com"] },
  { id: "gemini", label: "Google Gemini", host: "gemini.google.com", hosts: ["gemini.google.com", "bard.google.com"] },
  { id: "claude", label: "Claude", host: "claude.ai", hosts: ["claude.ai"] },
  { id: "grok", label: "Grok", host: "grok.com", hosts: ["grok.com", "x.com"] },
  { id: "deepseek", label: "DeepSeek", host: "chat.deepseek.com", hosts: ["chat.deepseek.com"] },
  { id: "perplexity", label: "Perplexity", host: "perplexity.ai", hosts: ["perplexity.ai", "www.perplexity.ai"] },
  { id: "copilot", label: "Microsoft Copilot", host: "copilot.microsoft.com", hosts: ["copilot.microsoft.com"] },
  { id: "mistral", label: "Le Chat (Mistral)", host: "chat.mistral.ai", hosts: ["chat.mistral.ai"] },
] as const;

export type SiteId = (typeof SUPPORTED_SITES)[number]["id"];

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  theme: "system",
  enabledSites: SUPPORTED_SITES.map((s) => s.id),
  autoAudit: true,
  auditMode: "smart" satisfies AuditMode as AuditMode,
  disabledSections: [],
  autoAuditDelayMs: 1200,
  securityLevel: "standard",
  privacyGuard: "warn",
  injectionShield: "warn",
  dangerousActionGuard: "warn",
  tokenOptimizerEnabled: true,
  tokenOptimizerAggressiveness: "balanced",
  citationChecking: true,
  citationTimeoutMs: 8000,
  maxCitationChecks: 5,
  comparisonWindowMs: 15 * 60 * 1000,
  factExpiryWarnings: true,
  vaultEncryption: false,
  vaultSaltB64: null,
  notifications: true,
  reduceMotion: false,
  compactMode: false,
  onboarded: false,
  createdAt: Date.now(),
};

export function withDefaults(partial: Partial<Settings> | undefined): Settings {
  const merged: Settings = { ...DEFAULT_SETTINGS, ...(partial ?? {}), version: 1 };
  return migrateSettings(merged, partial);
}

/**
 * Forward-compatible migration. Today this maps the pre-`auditMode` boolean
 * `autoAudit` onto the new mode so existing users keep their behaviour:
 * `autoAudit: false` must stay OFF — it must never silently re-enable auditing.
 */
function migrateSettings(settings: Settings, partial: Partial<Settings> | undefined): Settings {
  const stored = partial as Partial<Settings> | undefined;
  const hadAuditMode = stored !== undefined && typeof stored.auditMode === "string";
  if (!hadAuditMode && typeof stored?.autoAudit === "boolean") {
    settings.auditMode = stored.autoAudit ? "smart" : "off";
  }
  if (!Array.isArray(settings.disabledSections)) settings.disabledSections = [];
  if (settings.auditMode !== "off" && settings.auditMode !== "smart" && settings.auditMode !== "strict") {
    settings.auditMode = settings.autoAudit ? "smart" : "off";
  }
  return settings;
}

export class SettingsRepo {
  constructor(private store: KeyValueStore) {}

  async get(): Promise<Settings> {
    const stored = await this.store.get<Settings>("settings", SETTINGS_ID);
    return withDefaults(stored);
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const current = await this.get();
    const next: Settings & { id: string } = { ...current, ...patch, id: SETTINGS_ID, version: 1 };
    await this.store.put("settings", next);
    return next;
  }

  async reset(): Promise<Settings> {
    const fresh: Settings & { id: string } = { ...DEFAULT_SETTINGS, id: SETTINGS_ID, createdAt: Date.now() };
    await this.store.put("settings", fresh);
    return fresh;
  }

  /** Export settings for backup (no secrets are stored in settings). */
  async exportJson(): Promise<string> {
    return JSON.stringify(await this.get(), null, 2);
  }

  async importJson(json: string): Promise<Settings> {
    const parsed = JSON.parse(json) as Partial<Settings>;
    return this.update(withDefaults(parsed));
  }
}

export function themeAttribute(theme: ThemeMode): "light" | "dark" | "system" {
  return theme;
}

export function newEntityId(prefix: string): string {
  return uid(prefix);
}
