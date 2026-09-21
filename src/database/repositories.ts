/**
 * Repositories.
 *
 * All memory logic lives here: provenance rules, versioning (change ledger),
 * expiration handling and confirmation policy. Repositories are storage-agnostic
 * (IndexedDB in the extension, in-memory in tests).
 */

import type {
  Fact,
  FactCategory,
  FactStatus,
  FactVersion,
  Goal,
  Project,
  Provenance,
  Requirement,
  RequirementKind,
  Settings,
  SourceRecord,
} from "../core/types";
import { PROVENANCE_WEIGHT } from "../core/types";
import { normalize } from "../utils/text";
import { uid } from "../utils/util";
import { parsePayload, serializePayload, type EncryptedPayload } from "./crypto";
import type { KeyValueStore } from "./store";

/** Optional vault encryption. When enabled, fact values are encrypted at rest. */
export interface VaultCodec {
  enabled: boolean;
  encrypt(plaintext: string): Promise<string>;
  decrypt(serialized: string): Promise<string>;
}

export const DISABLED_CODEC: VaultCodec = {
  enabled: false,
  encrypt: async (text) => text,
  decrypt: async (text) => text,
};

export const LOCKED_VALUE = "🔒 (encrypted — unlock the vault to read)";

/* --------------------------------- Facts ---------------------------------- */

export interface NewFactInput {
  label: string;
  value: string;
  category?: FactCategory;
  provenance?: Provenance;
  source?: string;
  projectId?: string | null;
  aliases?: string[];
  expiresAt?: number | null;
  status?: FactStatus;
}

export interface FactWriteResult {
  fact: Fact | null;
  /** Decision taken by the confirmation policy. */
  action: "created" | "updated" | "needs_confirmation" | "unchanged" | "rejected";
  reason: string;
  previous?: Fact;
}

/** Deterministic policy: never overwrite stronger provenance without confirmation. */
export function decideFactWrite(
  existing: Fact | undefined,
  incoming: { value: string; provenance: Provenance; confirm?: boolean; force?: boolean },
): { action: FactWriteResult["action"]; reason: string } {
  if (!existing) return { action: "created", reason: "No stored fact for this subject yet." };
  if (normalize(existing.value) === normalize(incoming.value)) {
    return { action: "unchanged", reason: "Stored value is identical." };
  }
  const existingWeight = PROVENANCE_WEIGHT[existing.provenance];
  const incomingWeight = PROVENANCE_WEIGHT[incoming.provenance];
  if (incoming.confirm || incoming.force) {
    return {
      action: "updated",
      reason: `Value replaced after explicit confirmation (${existing.provenance} → ${incoming.provenance}). A version entry was written to the ledger.`,
    };
  }
  if (incomingWeight >= existingWeight) {
    return {
      action: "updated",
      reason: `Updated by an entry with equal or stronger provenance (${existing.provenance} → ${incoming.provenance}).`,
    };
  }
  return {
    action: "needs_confirmation",
    reason:
      `The stored fact is “${existing.value}” (${existing.provenance}) and the new claim is “${incoming.value}” (${incoming.provenance}). ` +
      "AI Guard does not overwrite a stronger-provenance fact automatically — confirm to apply.",
  };
}

export class FactsRepo {
  constructor(private store: KeyValueStore, private codec: VaultCodec = DISABLED_CODEC) {}

  setCodec(codec: VaultCodec): void {
    this.codec = codec;
  }

  private async decodeFact(fact: Fact): Promise<Fact> {
    if (!fact.encrypted) return fact;
    try {
      const value = await this.codec.decrypt(fact.value);
      return { ...fact, value };
    } catch {
      return { ...fact, value: LOCKED_VALUE };
    }
  }

  private async encodeValue(value: string): Promise<{ value: string; encrypted: boolean }> {
    if (!this.codec.enabled) return { value, encrypted: false };
    return { value: await this.codec.encrypt(value), encrypted: true };
  }

  async list(): Promise<Fact[]> {
    const all = await this.store.getAll<Fact>("facts");
    const decoded = await Promise.all(all.map((f) => this.decodeFact(f)));
    return decoded.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(id: string): Promise<Fact | undefined> {
    const fact = await this.store.get<Fact>("facts", id);
    return fact ? this.decodeFact(fact) : undefined;
  }

  /** Find a fact by its normalized subject key. */
  async findByKey(key: string): Promise<Fact | undefined> {
    const target = normalize(key);
    const all = await this.list();
    return all.find((f) => normalize(f.key) === target);
  }

  async add(input: NewFactInput): Promise<FactWriteResult> {
    const label = input.label.trim();
    if (!label) return { fact: null, action: "rejected", reason: "A fact needs a subject (label)." };
    const key = normalize(label);
    const existing = await this.findByKey(key);
    const provenance = input.provenance ?? "MANUAL_ENTRY";
    if (existing && input.projectId !== undefined && existing.projectId !== (input.projectId ?? null)) {
      // Same subject in a different project is a distinct fact.
      return this.insert({ ...input, label }, provenance);
    }
    const decision = decideFactWrite(existing, { value: input.value, provenance, confirm: false });
    if (decision.action === "unchanged" && existing) {
      return { fact: existing, action: "unchanged", reason: decision.reason };
    }
    if (decision.action === "needs_confirmation" && existing) {
      return { fact: existing, action: "needs_confirmation", reason: decision.reason, previous: existing };
    }
    if (existing) {
      const updated = await this.replaceValue(existing, input.value, {
        reason: "Value replaced by a new entry with stronger or equal provenance",
        provenance,
        source: input.source ?? existing.source,
        confirm: true,
      });
      return { fact: updated, action: "updated", reason: decision.reason, previous: existing };
    }
    return this.insert({ ...input, label }, provenance);
  }

  private async insert(input: NewFactInput, provenance: Provenance): Promise<FactWriteResult> {
    const now = Date.now();
    const encoded = await this.encodeValue(input.value);
    const fact: Fact = {
      id: uid("fact"),
      key: normalize(input.label),
      label: input.label.trim(),
      value: encoded.value,
      aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
      category: input.category ?? "important",
      provenance,
      source: input.source ?? "manual entry",
      projectId: input.projectId ?? null,
      status: input.status ?? (provenance === "USER_CONFIRMED" ? "active" : "unverified"),
      createdAt: now,
      updatedAt: now,
      lastConfirmedAt: provenance === "USER_CONFIRMED" ? now : now,
      expiresAt: input.expiresAt ?? null,
      version: 1,
      matchCount: 0,
      encrypted: encoded.encrypted,
    };
    await this.store.put("facts", fact);
    await this.writeVersion({
      factId: fact.id,
      version: 1,
      key: fact.key,
      label: fact.label,
      value: input.value,
      provenance: fact.provenance,
      source: fact.source,
      reason: "Initial value",
    });
    return { fact, action: "created", reason: "New fact stored locally." };
  }

  /**
   * Bulk seed unique facts in one pass. Used by scale tests; NOT used by the UI, which
   * always goes through `add` so every conflict/provenance rule applies per fact.
   * Duplicate keys within the batch (or against the vault) are skipped, never merged.
   */
  async addMany(inputs: NewFactInput[]): Promise<{ created: number; skipped: number }> {
    const known = new Set((await this.store.getAll<Fact>("facts")).map((f) => normalize(f.key)));
    const now = Date.now();
    let created = 0;
    const toPut: Fact[] = [];
    const versions: Parameters<FactsRepo["writeVersion"]>[0][] = [];
    for (const input of inputs) {
      const label = input.label.trim();
      const key = normalize(label);
      if (!label || known.has(key)) {
        continue;
      }
      known.add(key);
      const encoded = await this.encodeValue(input.value);
      const provenance = input.provenance ?? "MANUAL_ENTRY";
      const fact: Fact = {
        id: uid("fact"),
        key,
        label,
        value: encoded.value,
        aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
        category: input.category ?? "important",
        provenance,
        source: input.source ?? "manual entry",
        projectId: input.projectId ?? null,
        status: input.status ?? (provenance === "USER_CONFIRMED" ? "active" : "unverified"),
        createdAt: now,
        updatedAt: now,
        lastConfirmedAt: now,
        expiresAt: input.expiresAt ?? null,
        version: 1,
        matchCount: 0,
        encrypted: encoded.encrypted,
      };
      toPut.push(fact);
      versions.push({ factId: fact.id, version: 1, key: fact.key, label: fact.label, value: input.value, provenance: fact.provenance, source: fact.source, reason: "Initial value" });
      created += 1;
    }
    await this.store.putMany("facts", toPut);
    for (const version of versions) await this.writeVersion(version);
    return { created, skipped: inputs.length - created };
  }

  /** Replace the value, recording the old value in the change ledger. */
  async replaceValue(
    fact: Fact,
    newValue: string,
    options: { reason: string; provenance?: Provenance; source?: string; confirm?: boolean; expiresAt?: number | null } = { reason: "manual edit" },
  ): Promise<Fact> {
    const previous = await this.get(fact.id);
    if (!previous) throw new Error(`Fact ${fact.id} not found`);
    const now = Date.now();
    const previousPlain = await this.plainValue(previous);
    const encoded = await this.encodeValue(newValue);
    const updated: Fact = {
      ...previous,
      value: encoded.value,
      encrypted: encoded.encrypted,
      provenance: options.provenance ?? previous.provenance,
      source: options.source ?? previous.source,
      version: previous.version + 1,
      updatedAt: now,
      lastConfirmedAt: options.confirm ? now : previous.lastConfirmedAt,
      expiresAt: options.expiresAt === undefined ? previous.expiresAt : options.expiresAt,
      status: previous.status === "archived" ? "archived" : "active",
    };
    await this.store.put("facts", updated);
    await this.writeVersion({
      factId: previous.id,
      version: previous.version,
      key: previous.key,
      label: previous.label,
      value: previousPlain,
      provenance: previous.provenance,
      source: previous.source,
      reason: options.reason,
    });
    return this.decodeFact(updated);
  }

  async updateMeta(
    id: string,
    patch: Partial<Pick<Fact, "label" | "aliases" | "category" | "source" | "status" | "expiresAt" | "projectId" | "provenance">>,
  ): Promise<Fact | undefined> {
    const fact = await this.get(id);
    if (!fact) return undefined;
    const updated: Fact = { ...fact, ...patch, updatedAt: Date.now() };
    if (patch.label) updated.key = normalize(patch.label);
    if (patch.provenance === "USER_CONFIRMED") updated.lastConfirmedAt = Date.now();
    // Keep the stored (possibly encrypted) value intact when the read value is masked.
    if (fact.value === LOCKED_VALUE && !patch.label) {
      const stored = await this.store.get<Fact>("facts", id);
      if (stored) updated.value = stored.value;
      updated.encrypted = stored?.encrypted ?? false;
    } else {
      const encoded = await this.encodeValue(fact.value);
      updated.value = encoded.value;
      updated.encrypted = encoded.encrypted;
    }
    await this.store.put("facts", updated);
    return updated;
  }

  /** Restore a previous value from the ledger (writes a new version, never deletes). */
  async restoreVersion(factId: string, versionId: string): Promise<{ fact: Fact | null; reason: string }> {
    const fact = await this.get(factId);
    if (!fact) return { fact: null, reason: "Fact not found" };
    const versions = await this.listVersions(factId);
    const version = versions.find((v) => v.id === versionId);
    if (!version) return { fact: null, reason: "Version not found in the ledger" };
    const restored = await this.replaceValue(fact, version.value, {
      reason: `Restored from v${version.version} (was recorded ${new Date(version.changedAt).toISOString()})`,
      provenance: version.provenance,
      source: version.source,
      confirm: true,
    });
    return { fact: restored, reason: `Restored v${version.version} as v${restored.version}.` };
  }

  async confirmFact(id: string): Promise<Fact | undefined> {
    return this.updateMeta(id, { provenance: "USER_CONFIRMED", status: "active" });
  }

  async archive(id: string): Promise<void> {
    await this.updateMeta(id, { status: "archived" });
  }

  async unarchive(id: string): Promise<void> {
    await this.updateMeta(id, { status: "active" });
  }

  /** Hard delete (also removes the version ledger for that fact). */
  async remove(id: string): Promise<{ factRemoved: boolean; versionsRemoved: number }> {
    const exists = await this.store.get<Fact>("facts", id);
    if (!exists) return { factRemoved: false, versionsRemoved: 0 };
    await this.store.remove("facts", id);
    const versionsRemoved = await this.store.removeWhere("fact_versions", (v) => (v as FactVersion).factId === id);
    return { factRemoved: true, versionsRemoved };
  }

  async recordMatch(ids: string[], now = Date.now()): Promise<void> {
    for (const id of ids) {
      const fact = await this.get(id);
      if (!fact) continue;
      await this.store.put("facts", { ...fact, matchCount: fact.matchCount + 1, updatedAt: now });
    }
  }

  async listVersions(factId: string): Promise<FactVersion[]> {
    const all = await this.store.getAll<FactVersion>("fact_versions");
    const mine = all.filter((v) => v.factId === factId).sort((a, b) => b.version - a.version);
    return Promise.all(mine.map((v) => this.decodeVersion(v)));
  }

  async allVersions(): Promise<FactVersion[]> {
    const all = await this.store.getAll<FactVersion>("fact_versions");
    const sorted = all.sort((a, b) => b.changedAt - a.changedAt);
    return Promise.all(sorted.map((v) => this.decodeVersion(v)));
  }

  /** Read a fact's value as plaintext (decrypting when needed). */
  private async plainValue(fact: Fact): Promise<string> {
    if (!fact.encrypted) return fact.value;
    try {
      return await this.codec.decrypt(fact.value);
    } catch {
      return LOCKED_VALUE;
    }
  }

  /** Append an immutable ledger entry (values follow the vault encryption policy). */
  private async writeVersion(entry: {
    factId: string;
    version: number;
    key: string;
    label: string;
    value: string;
    provenance: Provenance;
    source: string;
    reason: string;
  }): Promise<void> {
    const encoded = await this.encodeValue(entry.value);
    const version: FactVersion = {
      id: uid("fv"),
      factId: entry.factId,
      version: entry.version,
      key: entry.key,
      label: entry.label,
      value: encoded.value,
      encoded: encoded.encrypted,
      provenance: entry.provenance,
      source: entry.source,
      changedAt: Date.now(),
      reason: entry.reason,
    };
    await this.store.put("fact_versions", version);
  }

  private async decodeVersion(version: FactVersion): Promise<FactVersion> {
    if (!version.encoded) return version;
    try {
      return { ...version, value: await this.codec.decrypt(version.value) };
    } catch {
      return { ...version, value: LOCKED_VALUE };
    }
  }

  /** Encrypt any plaintext facts (after the user enables encryption). */
  async encryptAll(): Promise<number> {
    const stored = await this.store.getAll<Fact>("facts");
    let count = 0;
    for (const fact of stored) {
      if (fact.encrypted) continue;
      const encrypted = await this.codec.encrypt(fact.value);
      await this.store.put("facts", { ...fact, value: encrypted, encrypted: true });
      count++;
    }
    return count;
  }

  /** Decrypt every fact (when the user disables encryption or exports). */
  async decryptAll(): Promise<number> {
    const stored = await this.store.getAll<Fact>("facts");
    const versions = await this.store.getAll<FactVersion>("fact_versions");
    let count = 0;
    for (const fact of stored) {
      if (!fact.encrypted) continue;
      const plain = await this.codec.decrypt(fact.value);
      await this.store.put("facts", { ...fact, value: plain, encrypted: false });
      count++;
    }
    for (const version of versions) {
      if (!version.encoded) continue;
      const plain = await this.codec.decrypt(version.value);
      await this.store.put("fact_versions", { ...version, value: plain, encoded: false });
    }
    return count;
  }

  /** Validate that a stored value is a well-formed encrypted payload (diagnostics). */
  static isEncryptedPayload(value: string): boolean {
    try {
      const payload = parsePayload(value) as EncryptedPayload;
      return typeof payload.iv === "string" && payload.alg === "AES-GCM/256-PBKDF2-SHA256";
    } catch {
      return false;
    }
  }
}

/* ------------------------------- Projects --------------------------------- */

export class ProjectsRepo {
  constructor(private store: KeyValueStore) {}

  async list(): Promise<Project[]> {
    const all = await this.store.getAll<Project>("projects");
    return all.sort((a, b) => Number(a.archived) - Number(b.archived) || b.updatedAt - a.updatedAt);
  }

  async create(name: string, description = ""): Promise<Project> {
    const now = Date.now();
    const project: Project = { id: uid("proj"), name: name.trim(), description, createdAt: now, updatedAt: now, archived: false };
    await this.store.put("projects", project);
    return project;
  }

  async update(id: string, patch: Partial<Pick<Project, "name" | "description" | "archived">>): Promise<Project | undefined> {
    const project = await this.store.get<Project>("projects", id);
    if (!project) return undefined;
    const updated = { ...project, ...patch, updatedAt: Date.now() };
    await this.store.put("projects", updated);
    return updated;
  }

  async remove(id: string): Promise<void> {
    await this.store.remove("projects", id);
  }
}

/* --------------------------------- Goals ---------------------------------- */

export class GoalsRepo {
  constructor(private store: KeyValueStore) {}

  async list(): Promise<Goal[]> {
    const all = await this.store.getAll<Goal>("goals");
    return all.sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt);
  }

  async active(): Promise<Goal | null> {
    const all = await this.list();
    return all.find((g) => g.active) ?? null;
  }

  async save(input: { id?: string; text: string; keywords?: string[]; projectId?: string | null; active?: boolean }): Promise<Goal> {
    const now = Date.now();
    if (input.id) {
      const existing = await this.store.get<Goal>("goals", input.id);
      if (existing) {
        const updated: Goal = {
          ...existing,
          text: input.text,
          keywords: input.keywords ?? existing.keywords,
          projectId: input.projectId === undefined ? existing.projectId : input.projectId,
          active: input.active ?? existing.active,
          updatedAt: now,
        };
        if (updated.active) await this.deactivateOthers(updated.id);
        await this.store.put("goals", updated);
        return updated;
      }
    }
    const goal: Goal = {
      id: uid("goal"),
      projectId: input.projectId ?? null,
      text: input.text.trim(),
      keywords: input.keywords ?? [],
      active: input.active ?? true,
      createdAt: now,
      updatedAt: now,
    };
    if (goal.active) await this.deactivateOthers(goal.id);
    await this.store.put("goals", goal);
    return goal;
  }

  private async deactivateOthers(keepId: string): Promise<void> {
    const all = await this.store.getAll<Goal>("goals");
    for (const goal of all) {
      if (goal.id !== keepId && goal.active) await this.store.put("goals", { ...goal, active: false });
    }
  }

  async remove(id: string): Promise<void> {
    await this.store.remove("goals", id);
  }
}

/* ------------------------------ Requirements ------------------------------- */

export class RequirementsRepo {
  constructor(private store: KeyValueStore) {}

  async list(): Promise<Requirement[]> {
    const all = await this.store.getAll<Requirement>("requirements");
    return all.sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt);
  }

  async active(): Promise<Requirement[]> {
    return (await this.list()).filter((r) => r.active);
  }

  async create(input: {
    label: string;
    kind: RequirementKind;
    terms: string[];
    pattern?: string | null;
    rationale?: string;
    projectId?: string | null;
  }): Promise<Requirement> {
    const now = Date.now();
    const requirement: Requirement = {
      id: uid("req"),
      projectId: input.projectId ?? null,
      label: input.label.trim(),
      kind: input.kind,
      terms: input.terms.map((t) => t.trim()).filter(Boolean),
      pattern: input.pattern ?? null,
      rationale: input.rationale ?? "",
      active: true,
      createdAt: now,
      updatedAt: now,
      violations: 0,
      checks: 0,
    };
    await this.store.put("requirements", requirement);
    return requirement;
  }

  async update(id: string, patch: Partial<Omit<Requirement, "id" | "createdAt">>): Promise<Requirement | undefined> {
    const existing = await this.store.get<Requirement>("requirements", id);
    if (!existing) return undefined;
    const updated = { ...existing, ...patch, updatedAt: Date.now() };
    await this.store.put("requirements", updated);
    return updated;
  }

  async recordChecks(results: Array<{ id: string; violation: boolean }>): Promise<void> {
    for (const result of results) {
      const existing = await this.store.get<Requirement>("requirements", result.id);
      if (!existing) continue;
      await this.store.put("requirements", {
        ...existing,
        checks: existing.checks + 1,
        violations: existing.violations + (result.violation ? 1 : 0),
      });
    }
  }

  async remove(id: string): Promise<void> {
    await this.store.remove("requirements", id);
  }
}

/* --------------------------------- Sources -------------------------------- */

export class SourcesRepo {
  constructor(private store: KeyValueStore) {}

  async list(): Promise<SourceRecord[]> {
    const all = await this.store.getAll<SourceRecord>("sources");
    return all.sort((a, b) => b.lastCheckedAt - a.lastCheckedAt);
  }

  async findByUrl(url: string): Promise<SourceRecord | undefined> {
    const all = await this.store.getAll<SourceRecord>("sources");
    return all.find((s) => s.url === url);
  }

  async record(input: Omit<SourceRecord, "id" | "firstSeenAt" | "checkCount" | "trusted"> & { id?: string }): Promise<SourceRecord> {
    const existing = await this.findByUrl(input.url);
    const record: SourceRecord = existing
      ? { ...existing, ...input, checkCount: existing.checkCount + 1 }
      : {
          id: input.id ?? uid("src"),
          url: input.url,
          domain: input.domain,
          firstSeenAt: Date.now(),
          lastCheckedAt: input.lastCheckedAt,
          lastStatus: input.lastStatus,
          lastHttpStatus: input.lastHttpStatus,
          title: input.title,
          publishedYear: input.publishedYear,
          trusted: false,
          checkCount: 1,
        };
    await this.store.put("sources", record);
    return record;
  }

  async setTrusted(id: string, trusted: boolean): Promise<void> {
    const record = await this.store.get<SourceRecord>("sources", id);
    if (!record) return;
    await this.store.put("sources", { ...record, trusted });
  }

  async trustedDomains(): Promise<Set<string>> {
    const all = await this.store.getAll<SourceRecord>("sources");
    return new Set(all.filter((s) => s.trusted).map((s) => s.domain));
  }

  async remove(id: string): Promise<void> {
    await this.store.remove("sources", id);
  }
}
