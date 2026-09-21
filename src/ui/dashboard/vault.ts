/**
 * Knowledge vault tab.
 *
 * Add / edit / confirm / archive / delete facts, inspect and restore versions from the
 * change ledger, set expiration dates, search the vault, seed a project template and
 * manage vault encryption. Nothing here overwrites a stronger-provenance fact without
 * an explicit confirmation.
 */

import type { Fact, FactCategory, FactVersion, Provenance } from "../../core/types";
import { PROVENANCE_LABEL } from "../../core/types";
import { call, tryCall } from "../../utils/messaging";
import { button, chip, clear, confirmDialog, field, formatDate, h, select, textInput, toast, toggle } from "../shared/ui";
import type { DashboardContext } from "./dashboard";

const CATEGORIES: FactCategory[] = ["personal", "project", "requirements", "preferences", "decisions", "constraints", "important"];
const PROVENANCES: Provenance[] = [
  "USER_CONFIRMED",
  "USER_UPDATED",
  "VERIFIED_SOURCE",
  "DOCUMENT",
  "MANUAL_ENTRY",
  "WEB_SOURCE",
  "AI_GENERATED",
  "UNVERIFIED",
];

const TEMPLATES: Array<{ name: string; facts: Array<{ label: string; value: string; category: FactCategory; aliases?: string[] }> }> = [
  {
    name: "Web project stack",
    facts: [
      { label: "Frontend", value: "React", category: "project", aliases: ["front-end", "ui framework"] },
      { label: "Backend", value: "FastAPI", category: "project", aliases: ["back-end", "api server"] },
      { label: "Database", value: "MySQL", category: "project", aliases: ["db"] },
      { label: "Platform", value: "Windows", category: "constraints", aliases: ["os", "operating system"] },
      { label: "Paid APIs", value: "not allowed", category: "constraints", aliases: ["paid api", "budget"] },
    ],
  },
  {
    name: "Study schedule",
    facts: [
      { label: "Exam date", value: "20 September 2026", category: "personal", aliases: ["exam", "test date"] },
      { label: "Study hours per day", value: "2", category: "preferences" },
    ],
  },
];

export async function renderVaultTab(host: HTMLElement, context: DashboardContext): Promise<void> {
  const facts = await tryCall("facts.list", undefined, [] as Fact[]);
  const vault = await tryCall("vault.status", undefined, { enabled: false, unlocked: false, factCount: facts.length, encryptedCount: 0, saltConfigured: false });

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Knowledge Vault" }),
      h("p", {
        text:
          "The facts AI Guard compares AI answers against. Everything is stored in this browser's local database — there is no account, no sync and no upload. " +
          "User-confirmed facts always take priority over AI-generated claims.",
      }),
      h("div", { class: "row wrap", style: { gap: "8px" } }, [
        chip(`${facts.length} facts`, "muted"),
        chip(`${facts.filter((f) => f.provenance === "USER_CONFIRMED").length} user confirmed`, "ok"),
        chip(`${facts.filter((f) => f.status === "archived").length} archived`, "muted"),
        chip(`encryption ${vault.enabled ? (vault.unlocked ? "on (unlocked)" : "on (locked)") : "off"}`, vault.enabled ? "ok" : "muted"),
      ]),
    ]),
  );

  host.appendChild(renderAddForm(context));
  host.appendChild(renderEncryptionCard(vault, context));
  host.appendChild(renderTemplates(context, facts));

  const search = textInput("Search subject, value, alias or source…");
  const filterCategory = select([{ value: "all", label: "All categories" }, ...CATEGORIES.map((c) => ({ value: c, label: c }))], "all");
  const listHost = h("div", { class: "list" });
  const renderList = () => {
    clear(listHost);
    const needle = search.value.trim().toLowerCase();
    const filtered = facts.filter((fact) => {
      if (filterCategory.value !== "all" && fact.category !== filterCategory.value) return false;
      if (!needle) return true;
      return (
        fact.label.toLowerCase().includes(needle) ||
        fact.value.toLowerCase().includes(needle) ||
        fact.aliases.join(" ").toLowerCase().includes(needle) ||
        fact.source.toLowerCase().includes(needle)
      );
    });
    if (filtered.length === 0) {
      listHost.appendChild(h("div", { class: "empty", text: facts.length === 0 ? "The vault is empty. Add your first fact above, or seed a template." : "No facts match this filter." }));
      return;
    }
    for (const fact of filtered) listHost.appendChild(renderFactRow(fact, context));
  };
  search.addEventListener("input", renderList);
  filterCategory.addEventListener("change", renderList);

  host.appendChild(h("div", { class: "card" }, [h("h3", { text: "Stored facts" }), h("div", { class: "row wrap", style: { gap: "8px", marginBottom: "10px" } }, [search, filterCategory]), listHost]));
  renderList();
}

function renderAddForm(context: DashboardContext): HTMLElement {
  const label = textInput("Subject, e.g. Database");
  const value = textInput("Value, e.g. MySQL");
  const aliasesInput = textInput("db, datastore (comma separated)");
  const category = select(CATEGORIES.map((c) => ({ value: c, label: c })), "important");
  const provenance = select(PROVENANCES.map((p) => ({ value: p, label: PROVENANCE_LABEL[p] })), "USER_CONFIRMED");
  const source = textInput("where this came from (e.g. project notes, a doc name)");
  const expiry = h("input", { attrs: { type: "date" } });

  const save = button(
    "Save fact locally",
    async () => {
      if (!label.value.trim() || !value.value.trim()) {
        toast("A fact needs a subject and a value", "fail");
        return;
      }
      const expiresAt = expiry.value ? new Date(`${expiry.value}T00:00:00`).getTime() : null;
      const result = await call("facts.add", {
        label: label.value.trim(),
        value: value.value.trim(),
        category: category.value as FactCategory,
        provenance: provenance.value as Provenance,
        aliases: aliasesInput.value
          .split(",")
          .map((a) => a.trim())
          .filter(Boolean),
        source: source.value.trim() || "manual entry",
        expiresAt,
        confirm: true,
      });
      toast(result.fact ? `${result.action === "updated" ? "Updated" : "Saved"}: ${result.fact.label}` : result.reason, result.fact ? "ok" : "fail");
      await context.refresh();
    },
    { variant: "primary" },
  );

  return h("div", { class: "card" }, [
    h("h3", { text: "Add a fact" }),
    h("div", { class: "grid cols-2" }, [
      field("Subject", label, "The subject AI answers are compared against."),
      field("Value", value, "The value you consider correct."),
      field("Aliases (optional)", aliasesInput, "Other names for the same subject, e.g. “db”."),
      field("Category", category),
      field("Provenance", provenance, "User-confirmed facts outrank everything else."),
      field("Source", source),
      field("Expires on (optional)", expiry, "Expired facts are flagged, never deleted."),
    ]),
    h("div", { class: "actions" }, [save]),
  ]);
}

function renderEncryptionCard(
  vault: { enabled: boolean; unlocked: boolean; factCount: number; encryptedCount: number; saltConfigured: boolean },
  context: DashboardContext,
): HTMLElement {
  const passphrase = h("input", { attrs: { type: "password", placeholder: "Vault passphrase" } });
  const card = h("div", { class: "card" }, [
    h("h3", { text: "Vault encryption (optional)" }),
    h("p", {
      text:
        "Encrypts fact values at rest with AES-256-GCM. The key is derived from your passphrase with PBKDF2-SHA256 (210,000 iterations) and lives only in memory while the vault is unlocked. " +
        "Nothing is hard-coded and AI Guard cannot recover a lost passphrase.",
    }),
    h("div", { class: "row wrap", style: { gap: "8px", marginBottom: "10px" } }, [
      chip(vault.enabled ? "encryption enabled" : "encryption disabled", vault.enabled ? "ok" : "muted"),
      chip(vault.unlocked ? "unlocked this session" : "locked", vault.unlocked ? "ok" : "warn"),
      chip(`${vault.encryptedCount} encrypted values`, "muted"),
    ]),
    field("Passphrase", passphrase, "Use at least 16 characters. Store it in a password manager."),
  ]);

  const actions = h("div", { class: "actions" });
  actions.appendChild(
    button(
      vault.enabled ? "Unlock vault" : "Enable encryption",
      async () => {
        if (passphrase.value.length < 8) {
          toast("Choose a longer passphrase (8+ characters)", "fail");
          return;
        }
        if (vault.enabled) {
          const status = await call("vault.unlock", { passphrase: passphrase.value });
          toast(status.unlocked ? "Vault unlocked for this session" : "Could not unlock the vault", status.unlocked ? "ok" : "fail");
        } else {
          const status = await call("vault.enable", { passphrase: passphrase.value });
          toast(`Encryption enabled — ${status.encryptedCount} values encrypted`, "ok");
        }
        passphrase.value = "";
        await context.refresh();
      },
      { variant: "primary" },
    ),
  );
  if (vault.enabled) {
    actions.appendChild(
      button("Lock vault", async () => {
        await call("vault.lock", undefined);
        toast("Vault locked. Encrypted values are hidden until you unlock again.", "ok");
        await context.refresh();
      }),
    );
    actions.appendChild(
      button(
        "Disable encryption",
        async () => {
          const ok = await confirmDialog(
            "Disable vault encryption?",
            "Fact values will be stored unencrypted in this browser's local database. Your data still never leaves the device.",
            "Disable encryption",
          );
          if (!ok) return;
          if (passphrase.value.length === 0) {
            toast("Enter the passphrase first", "fail");
            return;
          }
          const status = await call("vault.disable", { passphrase: passphrase.value });
          toast("Encryption disabled; statements are now stored as plain text", "ok");
          void status;
          await context.refresh();
        },
        { variant: "danger" },
      ),
    );
  }
  card.appendChild(actions);
  return card;
}

function renderTemplates(context: DashboardContext, facts: Fact[]): HTMLElement {
  const card = h("div", { class: "card" }, [h("h3", { text: "Seed a starting set" }), h("p", { class: "hint", text: "Adds example facts you can edit. Nothing is added without you clicking." })]);
  const actions = h("div", { class: "actions" });
  for (const template of TEMPLATES) {
    const existing = template.facts.filter((f) => facts.some((fact) => fact.label.toLowerCase() === f.label.toLowerCase())).length;
    actions.appendChild(
      button(`${template.name} (${template.facts.length - existing} new)`, async () => {
        for (const fact of template.facts) {
          await call("facts.add", {
            label: fact.label,
            value: fact.value,
            category: fact.category,
            provenance: "MANUAL_ENTRY",
            aliases: fact.aliases ?? [],
            source: `template: ${template.name}`,
          });
        }
        toast(`${template.name} seeded`, "ok");
        await context.refresh();
      }),
    );
  }
  card.appendChild(actions);
  return card;
}

function renderFactRow(fact: Fact, context: DashboardContext): HTMLElement {
  const expired = fact.expiresAt !== null && fact.expiresAt < Date.now();
  const expiringSoon = fact.expiresAt !== null && fact.expiresAt >= Date.now() && fact.expiresAt - Date.now() < 7 * 86_400_000;
  const body = h("div", { class: "item-body" }, [
    h("div", { class: "row wrap", style: { gap: "6px" }, dataset: { provenance: fact.provenance } }, [
      h("strong", { text: `${fact.label} = ${fact.value}` }),
      chip(
        PROVENANCE_LABEL[fact.provenance],
        fact.provenance === "USER_CONFIRMED" || fact.provenance === "USER_UPDATED" || fact.provenance === "VERIFIED_SOURCE"
          ? "ok"
          : fact.provenance === "AI_GENERATED" || fact.provenance === "UNVERIFIED"
            ? "warn"
            : "muted",
      ),
      chip(fact.category, "muted"),
      chip(`v${fact.version}`, "muted"),
      fact.status === "archived" ? chip("archived", "muted") : null,
      expired ? chip("🟡 possibly outdated", "warn") : expiringSoon ? chip("expires soon", "warn") : null,
    ]),
    h("small", { text: `Source: ${fact.source} · created ${formatDate(fact.createdAt)} · updated ${formatDate(fact.updatedAt)} · matched in ${fact.matchCount} audit(s)` }),
    fact.expiresAt ? h("small", { text: `Expires: ${formatDate(fact.expiresAt)}${expired ? " (expired — facts are never deleted automatically)" : ""}` }) : null,
    fact.aliases.length > 0 ? h("small", { text: `Aliases: ${fact.aliases.join(", ")}` }) : null,
  ]);

  const actions = h("div", { class: "actions" });
  actions.appendChild(button("Edit value", async () => {
    const next = window.prompt(`New value for “${fact.label}”:`, fact.value);
    if (next === null || next.trim().length === 0) return;
    const result = await call("facts.update", { id: fact.id, patch: { value: next.trim(), confirm: true } });
    toast(result.reason, result.fact ? "ok" : "fail");
    await context.refresh();
  }));
  actions.appendChild(button("Confirm", async () => {
    await call("facts.confirm", { id: fact.id });
    toast("Marked as user confirmed — it now outranks AI-generated claims", "ok");
    await context.refresh();
  }));
  actions.appendChild(button("History", () => void showVersions(fact, context)));
  actions.appendChild(
    button(fact.status === "archived" ? "Restore" : "Archive", async () => {
      await call("facts.update", { id: fact.id, patch: { status: fact.status === "archived" ? "active" : "archived" } });
      toast(fact.status === "archived" ? "Fact restored" : "Fact archived (kept, not deleted)", "ok");
      await context.refresh();
    }),
  );
  actions.appendChild(
    button(
      "Delete",
      async () => {
        const ok = await confirmDialog("Delete this fact?", `“${fact.label}” and its version ledger entry will be permanently removed from this browser.`, "Delete");
        if (!ok) return;
        await call("facts.delete", { id: fact.id });
        toast("Fact deleted", "ok");
        await context.refresh();
      },
      { variant: "danger" },
    ),
  );

  return h("div", { class: "item" }, [body, actions]);
}

async function showVersions(fact: Fact, context: DashboardContext): Promise<void> {
  const versions = await call("facts.versions", { factId: fact.id });
  const backdrop = h("div", { class: "modal-backdrop" });
  const modal = h("div", { class: "modal" });
  const close = () => backdrop.remove();
  modal.appendChild(h("h3", { text: `${fact.label} — change ledger` }));
  modal.appendChild(h("p", { text: "Every value change is recorded. Restoring writes a new version, so nothing is lost." }));
  if (versions.length === 0) modal.appendChild(h("div", { class: "empty", text: "No versions recorded yet." }));
  for (const version of versions as FactVersion[]) {
    modal.appendChild(
      h("div", { class: "item" }, [
        h("div", { class: "item-body" }, [
          h("div", { class: "row wrap", style: { gap: "6px" } }, [
            chip(`v${version.version}`, "muted"),
            chip(PROVENANCE_LABEL[version.provenance], "muted"),
            version.version === fact.version ? chip("current", "ok") : null,
          ]),
          h("p", { text: version.value }),
          h("small", { text: `${formatDate(version.changedAt)} — ${version.reason}` }),
        ]),
        version.version === fact.version
          ? null
          : button("Restore this value", async () => {
              const result = await call("facts.restore", { factId: fact.id, versionId: version.id });
              toast(result.reason, result.fact ? "ok" : "fail");
              close();
              await context.refresh();
            }),
      ]),
    );
  }
  modal.appendChild(h("div", { class: "actions" }, [button("Close", close)]));
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  void toggle;
}
