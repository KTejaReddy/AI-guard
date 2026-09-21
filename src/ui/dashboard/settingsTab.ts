/**
 * Settings tab: preferences, supported sites, token optimizer, citation checking,
 * notifications and data management (export / import / wipe).
 */

import type { Settings } from "../../core/types";
import type { DataSnapshot } from "../../utils/messaging";
import { SUPPORTED_SITES } from "../../database/settings";
import { adapterById } from "../../adapters/registry";
import { call, tryCall } from "../../utils/messaging";
import { button, chip, confirmDialog, field, h, originPattern, requestOriginPermission, select, textInput, toast, toggle } from "../shared/ui";
import type { DashboardContext } from "./dashboard";

export async function renderSettingsTab(host: HTMLElement, context: DashboardContext): Promise<void> {
  const settings: Settings = context.settings;
  const save = async (patch: Partial<Settings>, message?: string) => {
    await call("settings.set", patch);
    if (message) toast(message, "ok");
    await context.refresh();
  };

  /* ------------------------------- appearance ------------------------------ */
  const themeSelect = select(
    [
      { value: "system", label: "Match system" },
      { value: "dark", label: "Dark" },
      { value: "light", label: "Light" },
    ],
    settings.theme,
  );
  themeSelect.addEventListener("change", () => void save({ theme: themeSelect.value as Settings["theme"], }, "Theme updated"));

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Settings" }),
      h("p", { text: "Everything is stored locally. Defaults are privacy-first: local processing, no analytics, no accounts." }),
      h("div", { class: "tabs" }, []),
      field("Theme", themeSelect),
      toggle("Reduced motion", "Disable animations in AI Guard's own interfaces.", settings.reduceMotion, (value) => void save({ reduceMotion: value })),
      toggle("Compact floating control", "Show a smaller on-page button.", settings.compactMode, (value) => void save({ compactMode: value })),
      toggle("Notifications", "Show a desktop notification for right-click audits.", settings.notifications, (value) => void save({ notifications: value })),
    ]),
  );

  /* ------------------------------- auditing -------------------------------- */
  const delayInput = h("input", { attrs: { type: "number", min: "300", max: "8000", step: "100" } });
  delayInput.value = String(settings.autoAuditDelayMs);
  delayInput.addEventListener("change", () => void save({ autoAuditDelayMs: Number(delayInput.value) || 1200 }));

  const modeSelect = select(
    [
      { value: "off", label: "Off — manual audits only" },
      { value: "smart", label: "Smart — audit significant answers (recommended)" },
      { value: "strict", label: "Strict — audit every supported answer" },
    ],
    settings.auditMode ?? (settings.autoAudit ? "smart" : "off"),
  );
  modeSelect.addEventListener("change", () =>
    void save({ auditMode: modeSelect.value as Settings["auditMode"], autoAudit: modeSelect.value !== "off" }),
  );

  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Auditing" }),
      field("Automatic audits", modeSelect, "Off audits only when you click. Smart waits for a significant answer. Strict audits every supported answer (noisier)."),
      field("Settle delay (ms)", delayInput, "How long to wait after a response stops changing before auditing it (streaming answers)."),
      toggle("Expiration warnings", "Flag stored facts whose expiration date has passed.", settings.factExpiryWarnings, (value) => void save({ factExpiryWarnings: value })),
    ]),
  );

  /* ---------------------------- audit checks ------------------------------- */
  const SECTION_OPTIONS: Array<{ id: string; label: string }> = [
    { id: "claims", label: "Claim signals" },
    { id: "context", label: "Context conflicts (vault)" },
    { id: "requirements", label: "Requirements & goal lock" },
    { id: "math", label: "Math verification" },
    { id: "units", label: "Unit verification" },
    { id: "dates", label: "Date & timeline checks" },
    { id: "numbers", label: "Numerical consistency" },
    { id: "citations", label: "Source & citation verification" },
    { id: "outdated", label: "Outdated information" },
    { id: "privacy", label: "Sensitive data" },
    { id: "injection", label: "Prompt-injection shield" },
    { id: "dangerous", label: "Dangerous action guard" },
    { id: "actions", label: "Action claims" },
    { id: "code", label: "Code reliability" },
    { id: "compliance", label: "Instruction compliance" },
    { id: "completeness", label: "Response completeness" },
  ];
  const disabledSections = new Set(settings.disabledSections ?? []);
  const sectionRows = h("div", { class: "list" });
  for (const option of SECTION_OPTIONS) {
    sectionRows.appendChild(
      h("div", { class: "item" }, [
        h("div", { class: "item-body" }, [h("p", { text: option.label }), h("small", { text: `section id: ${option.id}` })]),
        toggle(
          disabledSections.has(option.id) ? "Off" : "On",
          disabledSections.has(option.id) ? "Run this check group during audits." : "Skip this check group during audits.",
          !disabledSections.has(option.id),
          (value) => {
            if (value) disabledSections.delete(option.id);
            else disabledSections.add(option.id);
            void save({ disabledSections: [...disabledSections] });
          },
        ),
      ]),
    );
  }
  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Audit checks" }),
      h("p", { class: "hint", text: "Turn individual check groups on or off. A disabled group is skipped entirely and marked as such in every report — it never silently disappears." }),
      sectionRows,
    ]),
  );

  /* ---------------------------- token optimizer ---------------------------- */
  const aggressiveness = select(
    [
      { value: "light", label: "Light — only obvious duplicates" },
      { value: "balanced", label: "Balanced (recommended)" },
      { value: "aggressive", label: "Aggressive — filters hard on relevance" },
    ],
    settings.tokenOptimizerAggressiveness,
  );
  aggressiveness.addEventListener("change", () => void save({ tokenOptimizerAggressiveness: aggressiveness.value as Settings["tokenOptimizerAggressiveness"] }));

  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Token optimizer" }),
      h("p", {
        text:
          "Builds compact context packages from your memory. AI Guard never modifies the requests your browser sends to an AI site — " +
          "you review the optimized text and decide whether to insert it.",
      }),
      toggle("Enable the optimizer", "Show the context optimizer in the on-page panel and dashboard.", settings.tokenOptimizerEnabled, (value) => void save({ tokenOptimizerEnabled: value })),
      field("Aggressiveness", aggressiveness),
    ]),
  );

  /* ------------------------------ citations -------------------------------- */
  const timeoutInput = h("input", { attrs: { type: "number", min: "2000", max: "20000", step: "500" } });
  timeoutInput.value = String(settings.citationTimeoutMs);
  timeoutInput.addEventListener("change", () => void save({ citationTimeoutMs: Number(timeoutInput.value) || 8000 }));
  const maxInput = h("input", { attrs: { type: "number", min: "0", max: "20", step: "1" } });
  maxInput.value = String(settings.maxCitationChecks);
  maxInput.addEventListener("change", () => void save({ maxCitationChecks: Number(maxInput.value) || 0 }));

  const permission = await (async () => {
    const chromeApi = globalThis.chrome;
    try {
      return Boolean(await chromeApi?.permissions?.contains({ origins: ["https://*/*"] }));
    } catch {
      return false;
    }
  })();

  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Source & citation checking" }),
      h("p", { text: "Downloads cited pages without cookies or referrer, to check existence and keyword overlap. Requires host permission, requested only when you ask for it." }),
      toggle("Check citations during audits", "Runs up to the limit below per audit.", settings.citationChecking, (value) => void save({ citationChecking: value })),
      field("Request timeout (ms)", timeoutInput),
      field("Maximum links per audit", maxInput),
      h("div", { class: "row wrap", style: { gap: "8px" } }, [chip(permission ? "host permission granted" : "host permission not granted", permission ? "ok" : "warn")]),
      h("div", { class: "actions" }, [
        button(permission ? "Revoke permission" : "Grant permission for https pages", async () => {
          const chromeApi = globalThis.chrome;
          if (permission) {
            await chromeApi?.permissions?.remove({ origins: ["https://*/*", "http://*/*"] });
            toast("Permission revoked", "ok");
          } else {
            const granted = await requestOriginPermission("https://*/*");
            toast(granted ? "Permission granted" : "Permission not granted", granted ? "ok" : "fail");
          }
          await context.refresh();
        }),
      ]),
    ]),
  );

  /* -------------------------------- sites ---------------------------------- */
  const siteRows = h("div", { class: "list" });
  for (const site of SUPPORTED_SITES) {
    const enabled = settings.enabledSites.some((s) => site.hosts.some((host) => s.includes(host)));
    const pack = adapterById(site.id);
    siteRows.appendChild(
      h("div", { class: "item" }, [
        h("div", { class: "item-body" }, [
          h("p", { text: site.label }),
          h("small", { text: site.hosts.join(", ") }),
          h("small", { text: pack ? `selector pack v${pack.packVersion} · DOM verified ${pack.domVerified}` : "generic heuristics" }),
        ]),
        enabled ? chip("enabled", "ok") : chip("disabled", "muted"),
      ]),
    );
  }
  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Supported AI websites" }),
      h("p", { class: "hint", text: "Adapters are built in for these sites. Each selector pack carries a version and a verification month, so a site redesign can be triaged to the pack that drifted. Any other AI page can be enabled with the generic adapter from the popup." }),
      siteRows,
    ]),
  );

  /* ------------------------- extra origin registration --------------------- */
  const originInput = textInput("https://example.ai", "", { type: "text" });
  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Enable AI Guard on another site" }),
      h("p", { class: "hint", text: "Requests host permission for that origin only and registers the content script dynamically. The generic adapter is used." }),
      field("Origin", originInput),
      h("div", { class: "actions" }, [
        button("Enable on this origin", async () => {
          const raw = originInput.value.trim();
          if (!raw) {
            toast("Enter an origin such as https://example.ai", "fail");
            return;
          }
          const origin = originPattern(/^https?:\/\//.test(raw) ? raw : `https://${raw}`);
          const result = await call("sites.enable", { origin });
          toast(result.message, result.ok ? "ok" : "fail");
          await context.refresh();
        }, { variant: "primary" }),
      ]),
    ]),
  );

  /* ------------------------------ data control ----------------------------- */
  const importArea = h("textarea", { attrs: { placeholder: "Paste an AI Guard export JSON here to import facts, requirements, goals and projects." } });
  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Your data" }),
      h("p", { text: "Export a snapshot, import one back, or wipe everything. AI Guard has no server, so a backup is a file you keep yourself." }),
      h("div", { class: "actions" }, [
        button("Export JSON", async () => {
          const snapshot = await call("data.export", undefined);
          const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = `ai-guard-export-${new Date().toISOString().slice(0, 10)}.json`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          toast("Export downloaded", "ok");
        }, { variant: "primary" }),
        button("Clear audit history", async () => {
          await call("audit.clear", undefined);
          toast("Audit history cleared", "ok");
          await context.refresh();
        }),
        button("Clear activity ledger", async () => {
          await call("events.clear", undefined);
          toast("Activity ledger cleared", "ok");
          await context.refresh();
        }),
        button("Clear collected AI answers", async () => {
          await call("responses.clear", undefined);
          toast("Collected answers cleared", "ok");
          await context.refresh();
        }),
      ]),
      field("Import", importArea),
      h("div", { class: "actions" }, [
        button("Import from pasted JSON", async () => {
          try {
            const parsed = JSON.parse(importArea.value);
            const result = await call("data.import", { snapshot: parsed });
            toast(`Imported ${result.imported.facts} facts, ${result.imported.requirements} requirements, ${result.imported.goals} goals`, "ok");
            await context.refresh();
          } catch (err) {
            toast(`Import failed: ${err instanceof Error ? err.message : "invalid JSON"}`, "fail");
          }
        }),
        button(
          "Delete everything",
          async () => {
            const ok = await confirmDialog(
              "Delete all local AI Guard data?",
              "This removes facts, versions, requirements, goals, audits, events, sources and collected answers from this browser. It cannot be undone.",
              "Delete everything",
            );
            if (!ok) return;
            const result = await call("data.wipe", { keepSettings: false });
            toast(`Cleared ${result.cleared.length} stores`, "ok");
            await context.refresh();
          },
          { variant: "danger" },
        ),
      ]),
    ]),
  );

  /* -------------------------------- storage -------------------------------- */
  const counts = await tryCall("data.export", undefined, null as unknown as DataSnapshot);
  if (counts) {
    host.appendChild(
      h("div", { class: "card" }, [
        h("h3", { text: "Local storage contents" }),
        h("dl", { class: "kv" }, [
          h("dt", { text: "Facts" }), h("dd", { text: String(counts.facts.length) }),
          h("dt", { text: "Versions" }), h("dd", { text: String(counts.versions.length) }),
          h("dt", { text: "Requirements" }), h("dd", { text: String(counts.requirements.length) }),
          h("dt", { text: "Goals" }), h("dd", { text: String(counts.goals.length) }),
          h("dt", { text: "Projects" }), h("dd", { text: String(counts.projects.length) }),
          h("dt", { text: "Sources" }), h("dd", { text: String(counts.sources.length) }),
          h("dt", { text: "Audits" }), h("dd", { text: String(counts.auditCount) }),
          h("dt", { text: "Activity events" }), h("dd", { text: String(counts.eventCount) }),
        ]),
      ]),
    );
  }
}
