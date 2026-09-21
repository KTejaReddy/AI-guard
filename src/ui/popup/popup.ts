/**
 * Popup.
 *
 * Compact control surface: status of the active tab, quick audit, today's real
 * statistics, a fast fact entry and the most recent conflicts. Every button performs
 * a real operation through the background worker.
 */

import type { AuditResult, Fact, Settings } from "../../core/types";
import { adapterForUrl } from "../../adapters/registry";
import { call, callTab, tryCall, type ContentStatus } from "../../utils/messaging";
import {
  applyTheme,
  button,
  chip,
  clear,
  confirmDialog,
  field,
  formatDate,
  h,
  loadSettings,
  pageHeader,
  relativeTime,
  select,
  statCard,
  statusChip,
  toast,
  toggle,
} from "../shared/ui";

const root = document.getElementById("root")!;
let settings: Settings | null = null;
let activeTabId: number | null = null;
let activeStatus: ContentStatus | null = null;

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.tabs?.query) return null;
  const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

async function main(): Promise<void> {
  settings = await loadSettings();
  if (settings) applyTheme(settings.theme, settings.reduceMotion);
  const tab = await activeTab();
  activeTabId = tab?.id ?? null;
  activeStatus = activeTabId !== null ? await callTab<ContentStatus>(activeTabId, { type: "content.getStatus" }) : null;
  await render(tab?.url ?? "");
}

async function render(url: string): Promise<void> {
  const adapter = url ? adapterForUrl(url) : null;
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();

  const container = h("div", { class: "app" });
  container.appendChild(
    h("div", { class: "head" }, [
      h("div", { class: "brand" }, [h("span", { class: "logo", text: "AG" }), h("span", { text: "AI Guard" })]),
      h("div", { class: "grow" }),
      chip(settings?.securityLevel ? `security: ${settings.securityLevel}` : "security: standard", "muted"),
    ]),
  );

  const body = h("div", { class: "wrap stack" });
  container.appendChild(body);

  body.appendChild(
    pageHeader(activeStatus ? activeStatus.adapterName : adapter?.name ?? "No AI site detected", "Your AI answers are drafts. AI Guard verifies and protects them.", [
      button("🔍 Audit now", async () => {
        if (activeTabId === null) return toast("No active tab", "fail");
        const result = await callTab<{ audit: AuditResult | null }>(activeTabId, { type: "content.auditNow" });
        if (!result?.audit) {
          toast("AI Guard could not find a response on this page. Generic tools are still available.", "fail");
          return;
        }
        await render(url);
        toast(`Audit finished: ${result.audit.verdict}`, result.audit.verdict === "OK" ? "ok" : "fail");
      }, { variant: "primary" }),
    ]),
  );

  if (!adapter) {
    body.appendChild(
      h("div", { class: "notice warn" }, [
        h("strong", { text: "This page is not a supported AI site. " }),
        h("span", {
          text:
            "AI Guard supports ChatGPT, Gemini, Claude, Grok, DeepSeek, Perplexity, Copilot and Le Chat. " +
            "You can enable the generic tools on any other AI page.",
        }),
      ]),
    );
    const enable = button("Enable AI Guard on this site", async () => {
      if (!host) return;
      const result = await call("sites.enable", { origin: `https://${host}` });
      toast(result.message, result.ok ? "ok" : "fail");
    });
    body.appendChild(h("div", { class: "actions" }, [enable]));
  } else if (activeStatus === null) {
    body.appendChild(
      h("div", { class: "notice warn" }, [
        h("strong", { text: "The content script is not answering on this tab. " }),
        h("span", { text: "Reload the page so AI Guard can attach to it, then reopen this popup." }),
      ]),
    );
  } else {
    const caps = activeStatus.capabilities;
    body.appendChild(
      h("div", { class: "card tight row wrap", style: { gap: "8px" } }, [
        chip(caps.responses ? "responses detected" : "no responses yet", caps.responses ? "ok" : "warn"),
        chip(caps.composer ? "composer detected" : "composer not found", caps.composer ? "ok" : "warn"),
        chip(caps.prompt ? "prompt recovery" : "prompt unavailable", caps.prompt ? "ok" : "muted"),
        chip(caps.toolEvidence ? "tool output visible" : "no tool output", caps.toolEvidence ? "ok" : "muted"),
        chip(`${activeStatus.responseCount} response(s)`, "muted"),
        chip(`pack v${adapter?.packVersion ?? 1} · DOM verified ${adapter?.domVerified ?? "n/a"}`, "muted"),
      ]),
    );
    if (activeStatus.generic) {
      body.appendChild(
        h("div", { class: "notice" }, [
          h("strong", { text: "Generic adapter in use. " }),
          h("span", { text: adapterForUrl(url)?.note ?? "Heuristics only — some detections may be limited on this layout." }),
        ]),
      );
    }
  }

  /* ------------------------------- statistics ------------------------------ */
  const stats = await tryCall("stats.get", { window: "today" }, null as never);
  const statsGrid = h("div", { class: "grid cols-3" });
  if (stats) {
    statsGrid.append(
      statCard(stats.audits, "audits today"),
      statCard(stats.potentialConflicts, "potential conflicts"),
      statCard(stats.claimsChecked, "claim signals"),
      statCard(stats.sensitiveWarnings, "sensitive-data warnings"),
      statCard(`${stats.tokenSavingsPercent}%`, "est. token savings", `${stats.tokenBefore} → ${stats.tokenAfter} (estimated)`),
      statCard(stats.requirementChecks - stats.requirementViolations, "requirements protected"),
    );
  } else {
    statsGrid.appendChild(h("div", { class: "empty", text: "Statistics are unavailable — the background worker did not answer." }));
  }
  body.appendChild(h("div", { class: "stack" }, [h("h3", { text: "Today" }), statsGrid, h("small", { text: "All figures come from audits stored locally on this device." })]));

  /* ---------------------------- recent conflicts --------------------------- */
  const history = await tryCall("audit.history", { limit: 6 }, [] as AuditResult[]);
  const conflicts = history.flatMap((audit) =>
    (audit.sections.find((s) => s.id === "context")?.items ?? [])
      .filter((item) => item.kind === "CONTEXT-CONFLICT" || item.kind === "NUMERIC-CONFLICT")
      .map((item) => ({ audit, item })),
  );
  const conflictCard = h("div", { class: "card" }, [
    h("h3", { text: `Recent conflicts (${conflicts.length})` }),
    conflicts.length === 0
      ? h("p", { class: "hint", text: "No context conflicts recorded yet. Add facts to your vault so AI Guard has something to compare against." })
      : h(
          "div",
          { class: "list" },
          conflicts.slice(0, 4).map(({ audit, item }) =>
            h("div", { class: "item" }, [
              h("div", { class: "item-body" }, [
                h("div", { class: "row wrap", style: { gap: "6px" } }, [statusChip(item.status === "fail" ? "fail" : "warn"), chip(audit.site, "muted"), h("small", { text: relativeTime(audit.createdAt) })]),
                h("p", { text: item.message }),
                item.evidence ? h("div", { class: "evidence", text: item.evidence }) : null,
                item.comparison ? h("small", { text: `Stored: ${item.comparison}` }) : null,
              ]),
            ]),
          ),
        ),
  ]);
  body.appendChild(conflictCard);

  /* ------------------------------ quick fact ------------------------------ */
  const labelInput = h("input", { attrs: { type: "text", placeholder: "Subject (e.g. Database)" } });
  const valueInput = h("input", { attrs: { type: "text", placeholder: "Value (e.g. MySQL)" } });
  const categorySelect = h("select");
  for (const category of ["personal", "project", "requirements", "preferences", "decisions", "constraints", "important"]) {
    const option = h("option", { text: category });
    option.value = category;
    categorySelect.appendChild(option);
  }
  categorySelect.value = "important";
  const saveFact = button("Save fact locally", async () => {
    if (!labelInput.value.trim() || !valueInput.value.trim()) {
      toast("A fact needs both a subject and a value", "fail");
      return;
    }
    const result = await call("facts.add", {
      label: labelInput.value.trim(),
      value: valueInput.value.trim(),
      category: categorySelect.value as Fact["category"],
      provenance: "USER_CONFIRMED",
    });
    toast(
      result.fact
        ? result.action === "created"
          ? `Saved “${result.fact.label} = ${result.fact.value}”`
          : result.reason
        : "Fact not saved",
      result.fact ? "ok" : "fail",
    );
    if (result.action === "needs_confirmation") {
      const confirmed = await confirmDialog(
        "Replace stored value?",
        result.reason,
        "Replace and record a version",
      );
      if (confirmed && result.fact) {
        await call("facts.update", { id: result.fact.id, patch: { value: valueInput.value.trim(), confirm: true } });
        toast("Value replaced; previous value kept in the change ledger", "ok");
      }
    }
    await render(url);
  }, { variant: "primary" });
  body.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Add to the knowledge vault" }),
      field("Subject", labelInput),
      field("Value", valueInput),
      field("Category", categorySelect),
      h("div", { class: "actions" }, [saveFact]),
      h("small", { text: "Facts stay in your browser's local database. They are never uploaded and never sent to the AI." }),
    ]),
  );

  /* ------------------------------- quick prefs ---------------------------- */
  if (settings) {
    const prefs = h("div", { class: "card" }, [
      h("h3", { text: "Quick settings" }),
      field(
        "Automatic audits",
        (() => {
          const modeSelect = select(
            [
              { value: "off", label: "Off — manual only" },
              { value: "smart", label: "Smart — significant answers" },
              { value: "strict", label: "Strict — every answer" },
            ],
            settings.auditMode ?? (settings.autoAudit ? "smart" : "off"),
          );
          modeSelect.addEventListener("change", () => {
            void (async () => {
              settings = await call("settings.set", {
                auditMode: modeSelect.value as Settings["auditMode"],
                autoAudit: modeSelect.value !== "off",
              });
              toast(`Automatic audits: ${modeSelect.value}`, "ok");
            })();
          });
          return modeSelect;
        })(),
      ),
      toggle("Source & citation checking", "Download cited pages to check that they exist (needs host permission).", settings.citationChecking, async (value) => {
        settings = await call("settings.set", { citationChecking: value });
        toast(`Citation checking ${value ? "enabled" : "disabled"}`, "ok");
      }),
      toggle("Token optimizer", "Build compact context packages from your memory.", settings.tokenOptimizerEnabled, async (value) => {
        settings = await call("settings.set", { tokenOptimizerEnabled: value });
        toast(`Token optimizer ${value ? "enabled" : "disabled"}`, "ok");
      }),
    ]);
    body.appendChild(prefs);
  }

  /* -------------------------------- footer -------------------------------- */
  const footer = h("div", { class: "row wrap", style: { justifyContent: "space-between" } }, [
    h("div", { class: "row wrap" }, [
      button("Dashboard", () => void call("ui.open", { page: "dashboard" })),
      button("Settings", () => void call("ui.open", { page: "settings" })),
      button("Privacy", () => void call("ui.open", { page: "privacy" })),
    ]),
    h("small", { text: `v1.0.0 · local-only · ${settings ? formatDate(Date.now()) : ""}` }),
  ]);
  body.appendChild(footer);

  clear(root);
  root.appendChild(container);
}

void main();
