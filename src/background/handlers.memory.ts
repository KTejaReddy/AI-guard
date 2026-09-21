/**
 * Background handlers for memory, requirements, goals, projects, sources and vault.
 * Every handler is a thin, honest wrapper over the repositories.
 */

import type { ApiMap } from "../utils/messaging";
import { PROVENANCE_WEIGHT, type Provenance } from "../core/types";
import { suggestRequirement } from "../core/requirements/engine";
import { state } from "./state";

export type Handler<K extends keyof ApiMap> = (
  payload: ApiMap[K]["request"],
  sender: chrome.runtime.MessageSender,
) => Promise<ApiMap[K]["response"]>;

const bg = () => state();

export const memoryHandlers = {
  "settings.get": (async () => {
    const s = await bg().init().then(() => bg().settings.get());
    return s;
  }) as Handler<"settings.get">,

  "settings.set": (async (payload) => {
    await bg().init();
    const next = await bg().settings.update(payload);
    await bg().events.record({
      type: "settings-changed",
      detail: Object.keys(payload).join(", ").slice(0, 120),
    });
    return next;
  }) as Handler<"settings.set">,

  "settings.reset": (async () => {
    await bg().init();
    return bg().settings.reset();
  }) as Handler<"settings.reset">,

  "facts.list": (async () => {
    await bg().init();
    return bg().facts.list();
  }) as Handler<"facts.list">,

  "facts.add": (async (payload) => {
    await bg().init();
    const result = await bg().facts.add({
      label: payload.label,
      value: payload.value,
      ...(payload.category ? { category: payload.category } : {}),
      ...(payload.provenance ? { provenance: payload.provenance } : {}),
      ...(payload.source ? { source: payload.source } : {}),
      ...(payload.aliases ? { aliases: payload.aliases } : {}),
      ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}),
    });
    if (result.action === "needs_confirmation" && payload.confirm && result.fact) {
      const replaced = await bg().facts.replaceValue(result.fact, payload.value, {
        reason: "Confirmed by the user after a provenance-priority conflict",
        provenance: payload.provenance ?? "USER_CONFIRMED",
        confirm: true,
      });
      await bg().events.record({ type: "fact-updated", detail: `replaced ${result.fact.label}` });
      return { fact: replaced, action: "updated", reason: "Value replaced after explicit confirmation." };
    }
    if (result.action === "created") await bg().events.record({ type: "fact-created", detail: payload.label.slice(0, 80) });
    return { fact: result.fact, action: result.action, reason: result.reason };
  }) as Handler<"facts.add">,

  "facts.addMany": (async (payload) => {
    await bg().init();
    const result = await bg().facts.addMany(
      (payload.facts ?? []).slice(0, 20_000).map((f) => ({
        label: String(f?.label ?? ""),
        value: String(f?.value ?? ""),
        ...(f?.category ? { category: f.category } : {}),
        ...(f?.provenance ? { provenance: f.provenance } : {}),
      })),
    );
    return result;
  }) as Handler<"facts.addMany">,

  "facts.update": (async (payload) => {
    await bg().init();
    const { id, patch } = payload;
    const existing = await bg().facts.get(id);
    if (!existing) return { fact: null, reason: "Fact not found" };
    if (typeof patch.value === "string" && patch.value !== existing.value) {
      // Provenance priority still applies to explicit edits: a weaker-provenance
      // value (e.g. AI generated) must not silently overwrite a user-confirmed
      // fact unless the caller explicitly confirms the change as a human.
      const incomingProvenance: Provenance = patch.provenance ?? existing.provenance;
      const needsExplicitConfirm =
        !patch.confirm && PROVENANCE_WEIGHT[incomingProvenance] < PROVENANCE_WEIGHT[existing.provenance];
      if (needsExplicitConfirm) {
        return {
          fact: existing,
          reason:
            `Not applied: the stored fact is “${existing.value}” (${existing.provenance}) and the new value is “${patch.value}” (${incomingProvenance}). ` +
            "Confirm the change explicitly (as a human) to apply it — it will be written to the change ledger.",
        };
      }
      const updated = await bg().facts.replaceValue(existing, patch.value, {
        reason: payload.reason ?? "Manual edit from the dashboard",
        ...(patch.provenance ? { provenance: patch.provenance } : {}),
        ...(patch.source ? { source: patch.source } : {}),
        confirm: patch.confirm ?? false,
      });
      const { value: _ignoredValue, confirm: _ignoredConfirm, ...metaPatch } = patch;
      const finalFact = Object.keys(metaPatch).length > 0 ? await bg().facts.updateMeta(id, metaPatch) : updated;
      await bg().events.record({ type: "fact-updated", detail: `edited ${existing.label}`.slice(0, 120) });
      return { fact: finalFact ?? updated, reason: "Value changed; the previous value was written to the change ledger." };
    }
    const { confirm: _confirm, ...rest } = patch;
    const updated = await bg().facts.updateMeta(id, rest);
    return { fact: updated ?? null, reason: updated ? "Metadata updated." : "Fact not found" };
  }) as Handler<"facts.update">,

  "facts.delete": (async (payload) => {
    await bg().init();
    const result = await bg().facts.remove(payload.id);
    return { removed: result.factRemoved };
  }) as Handler<"facts.delete">,

  "facts.confirm": (async (payload) => {
    await bg().init();
    const fact = await bg().facts.confirmFact(payload.id);
    return { fact: fact ?? null };
  }) as Handler<"facts.confirm">,

  "facts.versions": (async (payload) => {
    await bg().init();
    return bg().facts.listVersions(payload.factId);
  }) as Handler<"facts.versions">,

  "facts.restore": (async (payload) => {
    await bg().init();
    const result = await bg().facts.restoreVersion(payload.factId, payload.versionId);
    if (result.fact) await bg().events.record({ type: "fact-restored", detail: `v${result.fact.version}` });
    return result;
  }) as Handler<"facts.restore">,

  "facts.recordMatch": (async (payload) => {
    await bg().init();
    await bg().facts.recordMatch(payload.ids);
    return { updated: payload.ids.length };
  }) as Handler<"facts.recordMatch">,

  "requirements.list": (async () => {
    await bg().init();
    return bg().requirements.list();
  }) as Handler<"requirements.list">,

  "requirements.create": (async (payload) => {
    await bg().init();
    const created = await bg().requirements.create({
      label: payload.label,
      kind: payload.kind,
      terms: payload.terms,
      pattern: payload.pattern ?? null,
      ...(payload.rationale ? { rationale: payload.rationale } : {}),
      projectId: payload.projectId ?? null,
    });
    return created;
  }) as Handler<"requirements.create">,

  "requirements.update": (async (payload) => {
    await bg().init();
    const updated = await bg().requirements.update(payload.id, payload.patch);
    return updated ?? null;
  }) as Handler<"requirements.update">,

  "requirements.delete": (async (payload) => {
    await bg().init();
    const before = await bg().store.get("requirements", payload.id);
    await bg().requirements.remove(payload.id);
    return { removed: Boolean(before) };
  }) as Handler<"requirements.delete">,

  "requirements.suggest": (async (payload) => {
    const suggestion = suggestRequirement(payload.label);
    return { kind: suggestion.kind, terms: suggestion.terms, rationale: suggestion.rationale };
  }) as Handler<"requirements.suggest">,

  "goals.list": (async () => {
    await bg().init();
    return bg().goals.list();
  }) as Handler<"goals.list">,

  "goals.save": (async (payload) => {
    await bg().init();
    const goal = await bg().goals.save({
      ...(payload.id ? { id: payload.id } : {}),
      text: payload.text,
      ...(payload.keywords ? { keywords: payload.keywords } : {}),
      projectId: payload.projectId ?? null,
      ...(payload.active !== undefined ? { active: payload.active } : {}),
    });
    return goal;
  }) as Handler<"goals.save">,

  "goals.delete": (async (payload) => {
    await bg().init();
    const before = await bg().store.get("goals", payload.id);
    await bg().goals.remove(payload.id);
    return { removed: Boolean(before) };
  }) as Handler<"goals.delete">,

  "projects.list": (async () => {
    await bg().init();
    return bg().projects.list();
  }) as Handler<"projects.list">,

  "projects.create": (async (payload) => {
    await bg().init();
    return bg().projects.create(payload.name, payload.description ?? "");
  }) as Handler<"projects.create">,

  "projects.update": (async (payload) => {
    await bg().init();
    const updated = await bg().projects.update(payload.id, payload.patch);
    return updated ?? null;
  }) as Handler<"projects.update">,

  "projects.delete": (async (payload) => {
    await bg().init();
    const before = await bg().store.get("projects", payload.id);
    await bg().projects.remove(payload.id);
    return { removed: Boolean(before) };
  }) as Handler<"projects.delete">,

  "sources.list": (async () => {
    await bg().init();
    return bg().sources.list();
  }) as Handler<"sources.list">,

  "sources.trust": (async (payload) => {
    await bg().init();
    await bg().sources.setTrusted(payload.id, payload.trusted);
    return (await bg().store.get("sources", payload.id)) ?? null;
  }) as Handler<"sources.trust">,

  "sources.delete": (async (payload) => {
    await bg().init();
    const before = await bg().store.get("sources", payload.id);
    await bg().sources.remove(payload.id);
    return { removed: Boolean(before) };
  }) as Handler<"sources.delete">,

  "dismiss.add": (async (payload) => {
    await bg().init();
    await bg().dismissals.add(payload.key, payload.url, payload.note ?? "");
    return { ok: true } as const;
  }) as Handler<"dismiss.add">,

  "dismiss.check": (async (payload) => {
    await bg().init();
    return { dismissed: await bg().dismissals.has(payload.key) };
  }) as Handler<"dismiss.check">,

  "dismiss.list": (async () => {
    await bg().init();
    return bg().dismissals.list();
  }) as Handler<"dismiss.list">,

  "dismiss.remove": (async (payload) => {
    await bg().init();
    await bg().dismissals.remove(payload.key);
    return { ok: true } as const;
  }) as Handler<"dismiss.remove">,

  "vault.status": (async () => {
    await bg().init();
    return bg().status();
  }) as Handler<"vault.status">,

  "vault.enable": (async (payload) => {
    await bg().init();
    const result = await bg().enableEncryption(payload.passphrase);
    return {
      enabled: true,
      unlocked: bg().unlocked,
      factCount: (await bg().store.count("facts")),
      encryptedCount: result.encrypted,
      saltConfigured: true,
    };
  }) as Handler<"vault.enable">,

  "vault.unlock": (async (payload) => {
    await bg().init();
    await bg().unlock(payload.passphrase);
    return bg().status();
  }) as Handler<"vault.unlock">,

  "vault.lock": (async () => {
    await bg().init();
    bg().lock();
    return bg().status();
  }) as Handler<"vault.lock">,

  "vault.disable": (async (payload) => {
    await bg().init();
    const result = await bg().disableEncryption(payload.passphrase);
    const status = await bg().status();
    return { ...status, encryptedCount: result.decrypted === 0 ? status.encryptedCount : 0 };
  }) as Handler<"vault.disable">,

  "events.list": (async (payload) => {
    await bg().init();
    return bg().events.list(payload.limit ?? 200);
  }) as Handler<"events.list">,

  "events.clear": (async () => {
    await bg().init();
    await bg().events.clear();
    return { cleared: true } as const;
  }) as Handler<"events.clear">,

  "tab.ping": (async () => ({ version: "1.0.0", context: "background" as const })) as Handler<"tab.ping">,
};
