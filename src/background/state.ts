/**
 * Background state container.
 *
 * Holds the storage implementations, the repositories and the in-memory vault key
 * (never persisted, never transmitted).
 */

import { FactsRepo, GoalsRepo, ProjectsRepo, RequirementsRepo, SourcesRepo, type VaultCodec, DISABLED_CODEC } from "../database/repositories";
import { AuditsRepo, DismissalsRepo, EventsRepo, HandoffsRepo, ResponsesRepo } from "../database/telemetry";
import { SettingsRepo } from "../database/settings";
import { createStore, MemoryStore, type KeyValueStore } from "../database/store";
import { deriveKey, encryptString, decryptString, generateSalt, toBase64, parsePayload } from "../database/crypto";
import { log } from "../utils/log";

export interface VaultRuntime {
  key: CryptoKey | null;
  saltB64: string | null;
}

export class BackgroundState {
  readonly store: KeyValueStore;
  readonly settings: SettingsRepo;
  readonly facts: FactsRepo;
  readonly requirements: RequirementsRepo;
  readonly goals: GoalsRepo;
  readonly projects: ProjectsRepo;
  readonly sources: SourcesRepo;
  readonly audits: AuditsRepo;
  readonly events: EventsRepo;
  readonly responses: ResponsesRepo;
  readonly dismissals: DismissalsRepo;
  readonly handoffs: HandoffsRepo;
  readonly vault: VaultRuntime = { key: null, saltB64: null };
  private initialized = false;

  constructor(store: KeyValueStore = safeCreateStore()) {
    this.store = store;
    this.settings = new SettingsRepo(store);
    this.facts = new FactsRepo(store, this.codec());
    this.requirements = new RequirementsRepo(store);
    this.goals = new GoalsRepo(store);
    this.projects = new ProjectsRepo(store);
    this.sources = new SourcesRepo(store);
    this.audits = new AuditsRepo(store);
    this.events = new EventsRepo(store);
    this.responses = new ResponsesRepo(store);
    this.dismissals = new DismissalsRepo(store);
    this.handoffs = new HandoffsRepo(store);
  }

  /** Codec that follows the current vault state. */
  codec(): VaultCodec {
    const vault = this.vault;
    return {
      get enabled(): boolean {
        return vault.key !== null;
      },
      async encrypt(plaintext: string): Promise<string> {
        if (!vault.key) return plaintext;
        const payload = await encryptString(plaintext, vault.key);
        return JSON.stringify(payload);
      },
      async decrypt(serialized: string): Promise<string> {
        if (!vault.key) throw new Error("Vault is locked");
        return decryptString(parsePayload(serialized), vault.key);
      },
    };
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.store.init();
    const settings = await this.settings.get();
    this.vault.saltB64 = settings.vaultSaltB64;
    this.facts.setCodec(this.codec());
    this.initialized = true;
    log.info("background ready", { store: this.store.persistent ? "indexeddb" : "memory" });
  }

  get unlocked(): boolean {
    return this.vault.key !== null;
  }

  async status(): Promise<{ enabled: boolean; unlocked: boolean; factCount: number; encryptedCount: number; saltConfigured: boolean }> {
    const settings = await this.settings.get();
    const facts = await this.store.getAll<{ encrypted?: boolean }>("facts");
    return {
      enabled: settings.vaultEncryption,
      unlocked: this.unlocked,
      factCount: facts.length,
      encryptedCount: facts.filter((f) => f.encrypted).length,
      saltConfigured: Boolean(settings.vaultSaltB64),
    };
  }

  async unlock(passphrase: string): Promise<{ ok: boolean; reason?: string }> {
    const settings = await this.settings.get();
    if (!settings.vaultSaltB64) return { ok: false, reason: "No vault salt stored yet — enable encryption first." };
    try {
      this.vault.key = await deriveKey(passphrase, settings.vaultSaltB64);
      this.facts.setCodec(this.codec());
      // Verify by decrypting one encrypted fact when present.
      const encrypted = (await this.store.getAll<{ id: string; value: string; encrypted?: boolean }>("facts")).find((f) => f.encrypted);
      if (encrypted) await decryptString(parsePayload(encrypted.value), this.vault.key);
      return { ok: true };
    } catch {
      this.vault.key = null;
      this.facts.setCodec(this.codec());
      return { ok: false, reason: "That passphrase does not match the stored vault." };
    }
  }

  async enableEncryption(passphrase: string): Promise<{ ok: boolean; encrypted: number; reason?: string }> {
    let salt = this.vault.saltB64;
    if (!salt) {
      salt = toBase64(generateSalt());
      this.vault.saltB64 = salt;
      await this.settings.update({ vaultSaltB64: salt });
    }
    this.vault.key = await deriveKey(passphrase, salt);
    this.facts.setCodec(this.codec());
    const encrypted = await this.facts.encryptAll();
    await this.settings.update({ vaultEncryption: true });
    return { ok: true, encrypted };
  }

  async disableEncryption(passphrase: string): Promise<{ ok: boolean; decrypted: number; reason?: string }> {
    const unlocked = await this.unlock(passphrase);
    if (!unlocked.ok) return { ok: false, decrypted: 0, reason: unlocked.reason };
    const decrypted = await this.facts.decryptAll();
    this.vault.key = null;
    this.facts.setCodec(DISABLED_CODEC);
    await this.settings.update({ vaultEncryption: false });
    return { ok: true, decrypted };
  }

  lock(): void {
    this.vault.key = null;
    this.facts.setCodec(DISABLED_CODEC);
  }
}

function safeCreateStore(): KeyValueStore {
  try {
    return createStore();
  } catch {
    log.warn("IndexedDB unavailable, falling back to an in-memory store (data will not persist)");
    return new MemoryStore();
  }
}

let singleton: BackgroundState | null = null;

export function state(): BackgroundState {
  if (!singleton) singleton = new BackgroundState();
  return singleton;
}
