/**
 * Dashboard.
 *
 * The full control surface: real statistics, knowledge vault, requirements, goals,
 * audit history, source registry, cross-AI comparison, security policies and
 * settings. Every panel reads and writes real local data through the background
 * worker, and every empty state explains what to do next.
 */

import type { AuditResult, Settings } from "../../core/types";
import { call, tryCall, type CompareResult } from "../../utils/messaging";
import type { DashboardStats } from "../../database/stats";
import type { ResponseRecord } from "../../database/telemetry";
import {
  applyTheme,
  button,
  chip,
  clear,
  field,
  formatDate,
  h,
  loadSettings,
  originPattern,
  requestOriginPermission,
  relativeTime,
  select,
  statCard,
  textInput,
  toast,
} from "../shared/ui";
import { renderAuditDetail, renderVerdict } from "./auditView";
import { renderVaultTab } from "./vault";
import { renderGoalsTab, renderRequirementsTab } from "./requirements";
import { renderSecurityTab } from "./security";
import { renderSettingsTab } from "./settingsTab";

export interface DashboardContext {
  settings: Settings;
  refresh(): Promise<void>;
}

type TabId = "overview" | "vault" | "requirements" | "goals" | "audits" | "sources" | "compare" | "security" | "settings" | "about";

const root = document.getElementById("root")!;

async function main(): Promise<void> {
  const loaded = await loadSettings();
  let settings: Settings = loaded ?? ({} as Settings);
  if (!loaded) {
    clear(root);
    root.appendChild(
      h("div", { class: "wrap" }, [
        h("div", { class: "notice fail" }, ["AI Guard could not reach its background worker. Reload the extension from chrome://extensions and try again."]),
      ]),
    );
    return;
  }
  applyTheme(settings.theme, settings.reduceMotion);
  void loaded;

  const context: DashboardContext = {
    settings,
    async refresh() {
      settings = (await loadSettings()) ?? settings;
      context.settings = settings;
      applyTheme(settings.theme, settings.reduceMotion);
      await renderShell(context, currentTab);
    },
  };

  let currentTab: TabId = "overview";
  const hashTab = window.location.hash.replace("#", "") as TabId;
  if (hashTab) currentTab = hashTab;

  await renderShell(context, currentTab, (tab) => {
    currentTab = tab;
  });
}

async function renderShell(context: DashboardContext, tab: TabId, onTabChange?: (tab: TabId) => void): Promise<void> {
  const tabs: Array<{ id: TabId; label: string }> = [
    { id: "overview", label: "Overview" },
    { id: "vault", label: "Knowledge Vault" },
    { id: "requirements", label: "Requirements" },
    { id: "goals", label: "Goals" },
    { id: "audits", label: "Audit History" },
    { id: "sources", label: "Sources" },
    { id: "compare", label: "Compare" },
    { id: "security", label: "Security" },
    { id: "settings", label: "Settings" },
    { id: "about", label: "Limitations" },
  ];

  clear(root);
  const shell = h("div", { class: "app" });
  shell.appendChild(
    h("div", { class: "head" }, [
      h("div", { class: "brand" }, [h("span", { class: "logo", text: "AG" }), h("span", { text: "AI Guard" })]),
      h("div", { class: "grow" }),
      chip(settingsLabel(context.settings), "muted"),
      button("Privacy", () => void call("ui.open", { page: "privacy" }), { size: "sm" }),
    ]),
  );

  const body = h("div", { class: "wrap stack" });
  const tabRow = h("div", { class: "tabs", attrs: { role: "tablist" } });
  for (const entry of tabs) {
    const node = h("button", { class: "tab", text: entry.label, attrs: { role: "tab", "aria-selected": String(entry.id === tab) } });
    node.addEventListener("click", () => {
      window.location.hash = entry.id;
      onTabChange?.(entry.id);
      void renderShell(context, entry.id, onTabChange);
    });
    tabRow.appendChild(node);
  }
  shell.appendChild(body);
  const host = h("div", { class: "stack" });
  body.append(tabRow, host);
  root.appendChild(shell);

  switch (tab) {
    case "overview":
      await renderOverview(host, context);
      break;
    case "vault":
      await renderVaultTab(host, context);
      break;
    case "requirements":
      await renderRequirementsTab(host, context);
      break;
    case "goals":
      await renderGoalsTab(host, context);
      break;
    case "audits":
      await renderAudits(host, context);
      break;
    case "sources":
      await renderSources(host);
      break;
    case "compare":
      await renderCompare(host);
      break;
    case "security":
      await renderSecurityTab(host, context);
      break;
    case "settings":
      await renderSettingsTab(host, context);
      break;
    case "about":
      renderAbout(host);
      break;
    default:
      await renderOverview(host, context);
      break;
  }
}

function settingsLabel(settings: Settings): string {
  return `security: ${settings.securityLevel} · auto-audit: ${settings.autoAudit ? "on" : "off"}`;
}

/* -------------------------------- overview -------------------------------- */

async function renderOverview(host: HTMLElement, context: DashboardContext): Promise<void> {
  const [today, week, audits, facts] = await Promise.all([
    tryCall("stats.get", { window: "today" }, null as unknown as DashboardStats),
    tryCall("stats.get", { window: "7d" }, null as unknown as DashboardStats),
    tryCall("audit.history", { limit: 5 }, [] as AuditResult[]),
    tryCall("facts.list", undefined, []),
  ]);

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "AI GUARD" }),
      h("p", {
        text:
          "A deterministic reliability, memory, security, verification and token-efficiency layer for the AI sites you already use. " +
          "AI Guard contains no AI model and calls no AI API.",
      }),
      h("div", { class: "row wrap", style: { gap: "8px" } }, [
        chip(`${facts.length} stored facts`, "muted"),
        chip(`${audits.length} recent audits`, "muted"),
        chip(context.settings.vaultEncryption ? (context.settings.vaultSaltB64 ? "vault encryption: on" : "vault encryption: on") : "vault encryption: off", context.settings.vaultEncryption ? "ok" : "muted"),
      ]),
    ]),
  );

  if (!today) {
    host.appendChild(h("div", { class: "empty", text: "Statistics are unavailable — the background worker did not answer." }));
    return;
  }

  host.appendChild(h("h3", { text: "Today" }));
  host.appendChild(
    h("div", { class: "grid cols-4" }, [
      statCard(today.audits, "audits"),
      statCard(today.potentialConflicts, "potential conflicts"),
      statCard(today.claimsChecked, "claim signals checked"),
      statCard(today.sensitiveWarnings, "sensitive-data warnings"),
      statCard(`${today.tokenSavingsPercent}%`, "token savings (est.)", `${today.tokenBefore} → ${today.tokenAfter} tokens`),
      statCard(today.requirementChecks - today.requirementViolations, "requirements protected"),
      statCard(`${today.mathChecked - today.mathFailed}/${today.mathChecked}`, "math verified"),
      statCard(today.unverifiedActions, "unverified action claims"),
    ]),
  );
  host.appendChild(
    h("small", {
      text:
        "Every figure is computed from audits saved locally. Token numbers use AI Guard's own approximate estimator, " +
        "so they are labelled “estimated”.",
    }),
  );

  if (week) {
    const max = Math.max(1, ...week.daily.map((d) => d.audits));
    host.appendChild(
      h("div", { class: "card" }, [
        h("h3", { text: "Last 7 days" }),
        h(
          "div",
          { class: "row", style: { alignItems: "flex-end", gap: "10px", height: "90px" } },
          week.daily.map((day) =>
            h("div", { class: "grow", style: { textAlign: "center" } }, [
              h("div", {
                style: {
                  height: `${Math.round((day.audits / max) * 62)}px`,
                  background: day.conflicts > 0 ? "var(--warn)" : "var(--accent)",
                  borderRadius: "6px",
                  minHeight: "3px",
                },
                title: `${day.audits} audits, ${day.conflicts} conflicts`,
              }),
              h("small", { text: day.date.slice(5) }),
            ]),
          ),
        ),
        h("div", { class: "row wrap", style: { gap: "8px", marginTop: "8px" } }, [
          chip(`${week.audits} audits`, "muted"),
          chip(`${week.verdicts.OK} clear`, "ok"),
          chip(`${week.verdicts.REVIEW_RECOMMENDED} review`, "warn"),
          chip(`${week.verdicts.ATTENTION_REQUIRED} attention`, "fail"),
        ]),
      ]),
    );
  }

  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: "Quick actions" }),
      h("div", { class: "actions" }, [
        button("Open the knowledge vault", () => {
          window.location.hash = "vault";
          void renderShell(context, "vault");
        }),
        button("Build a hand-off package", async () => {
          const result = await call("handoff.build", { fromSite: "dashboard", toSite: "another AI" });
          await navigator.clipboard?.writeText(result.text).catch(() => undefined);
          toast(`Package copied — ${result.tokensBefore} → ${result.tokensAfter} estimated tokens (${result.stats.reductionPercent}% smaller)`, "ok");
        }),
        button("Export all local data", async () => {
          const snapshot = await call("data.export", undefined);
          downloadJson("ai-guard-export.json", snapshot);
          toast("Export downloaded. The file stays on your machine.", "ok");
        }),
      ]),
    ]),
  );

  if (audits.length > 0) {
    host.appendChild(h("h3", { text: "Latest audits" }));
    for (const audit of audits.slice(0, 3)) {
      host.appendChild(
        h("div", { class: "card tight" }, [
          h("div", { class: "row between wrap" }, [renderVerdict(audit), h("small", { text: `${audit.site} · ${formatDate(audit.createdAt)}` })]),
          h("details", {}, [
            h("summary", { style: { cursor: "pointer" }, text: "Show full detail" }),
            renderAuditDetail(audit),
          ]),
        ]),
      );
    }
  } else {
    host.appendChild(
      h("div", { class: "empty" }, [
        h("p", { text: "No audits yet." }),
        h("p", { text: "Open a supported AI site, ask a question, and press the floating AI Guard control (or “Audit answer”)." }),
      ]),
    );
  }
}

/* ----------------------------- audit history ------------------------------ */

async function renderAudits(host: HTMLElement, context: DashboardContext): Promise<void> {
  const audits = await tryCall("audit.history", { limit: 100 }, [] as AuditResult[]);
  host.appendChild(
    h("div", { class: "row between wrap" }, [
      h("div", {}, [h("h2", { text: "Audit history" }), h("p", { text: `${audits.length} audits stored locally (the response text is truncated to 400 characters to keep the database small).` })]),
      h("div", { class: "actions" }, [
        button("Clear history", async () => {
          await call("audit.clear", undefined);
          toast("Audit history cleared", "ok");
          await context.refresh();
        }, { variant: "danger" }),
      ]),
    ]),
  );

  if (audits.length === 0) {
    host.appendChild(h("div", { class: "empty", text: "Nothing recorded yet." }));
    return;
  }

  const filter = textInput("Filter by site, verdict or text…");
  filter.addEventListener("input", () => renderList());
  host.appendChild(field("Filter", filter));

  const listHost = h("div", { class: "stack" });
  host.appendChild(listHost);

  const renderList = () => {
    clear(listHost);
    const needle = filter.value.trim().toLowerCase();
    const filtered = audits.filter((audit) => {
      if (!needle) return true;
      return (
        audit.site.toLowerCase().includes(needle) ||
        audit.verdict.toLowerCase().includes(needle) ||
        audit.text.toLowerCase().includes(needle) ||
        audit.sections.some((section) => section.items.some((item) => item.message.toLowerCase().includes(needle)))
      );
    });
    if (filtered.length === 0) {
      listHost.appendChild(h("div", { class: "empty", text: "No audits match that filter." }));
      return;
    }
    for (const audit of filtered.slice(0, 60)) {
      const card = h("div", { class: "card tight" });
      card.appendChild(
        h("div", { class: "row between wrap" }, [
          h("div", { class: "row wrap", style: { gap: "8px" } }, [
            chip(audit.verdict === "OK" ? "OK" : audit.verdict === "REVIEW_RECOMMENDED" ? "REVIEW" : "ATTENTION", audit.verdict === "OK" ? "ok" : audit.verdict === "REVIEW_RECOMMENDED" ? "warn" : "fail"),
            h("strong", { text: audit.site }),
            h("small", { text: `${formatDate(audit.createdAt)} · ${relativeTime(audit.createdAt)}` }),
          ]),
          h("div", { class: "actions" }, [
            button("Copy JSON", () => void navigator.clipboard?.writeText(JSON.stringify(audit, null, 2)).then(() => toast("Audit JSON copied", "ok"))),
          ]),
        ]),
      );
      card.appendChild(h("details", {}, [h("summary", { style: { cursor: "pointer" }, text: "Show detail" }), renderAuditDetail(audit)]));
      listHost.appendChild(card);
    }
  };
  renderList();
}

/* --------------------------------- sources -------------------------------- */

async function renderSources(host: HTMLElement): Promise<void> {
  const sources = await tryCall("sources.list", undefined, []);
  const permission = await originPermissionState();

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Sources & citation checking" }),
      h("p", {
        text:
          "When citation checking is enabled, AI Guard downloads cited pages (once, without cookies or referrer) to answer two separate questions: " +
          "does the source exist, and do the claim's words appear in it? Existence is factual; support is always labelled unclear unless the wording is very close.",
      }),
      h("div", { class: "row wrap", style: { gap: "8px" } }, [
        chip(permission ? "host permission granted for source checking" : "host permission not granted yet", permission ? "ok" : "warn"),
        chip(`${sources.filter((s) => s.trusted).length} trusted domains`, "muted"),
      ]),
      h("div", { class: "actions" }, [
        permission
          ? button("Revoke source-checking permission", async () => {
              const chromeApi = globalThis.chrome;
              await chromeApi?.permissions?.remove({ origins: ["https://*/*", "http://*/*"] });
              toast("Permission revoked. Citation checks will report “not checked”.", "ok");
              window.location.reload();
            }, { variant: "danger" })
          : button("Grant permission for source checking", async () => {
              const granted = await requestOriginPermission("https://*/*");
              toast(granted ? "Permission granted" : "Permission not granted", granted ? "ok" : "fail");
              window.location.reload();
            }, { variant: "primary" }),
      ]),
    ]),
  );

  if (sources.length === 0) {
    host.appendChild(h("div", { class: "empty", text: "No sources checked yet. Run an audit on an answer that cites links." }));
    return;
  }

  const table = h("table");
  table.appendChild(
    h("thead", {}, [
      h("tr", {}, [h("th", { text: "Domain" }), h("th", { text: "Status" }), h("th", { text: "HTTP" }), h("th", { text: "Checks" }), h("th", { text: "Published" }), h("th", { text: "Actions" })]),
    ]),
  );
  const tbody = h("tbody");
  for (const source of sources) {
    const trustButton = button(source.trusted ? "Untrust" : "Trust", async () => {
      await call("sources.trust", { id: source.id, trusted: !source.trusted });
      toast(source.trusted ? `${source.domain} untrusted` : `${source.domain} marked as trusted (local only)`, "ok");
      window.location.reload();
    }, { size: "sm" });
    tbody.appendChild(
      h("tr", {}, [
        h("td", {}, [
          h("a", {
            text: source.domain,
            title: source.url,
            attrs: { href: source.url, target: "_blank", rel: "noopener noreferrer" },
          }),
        ]),
        h("td", {}, [chip(source.lastStatus, source.lastStatus === "ok" ? "ok" : source.lastStatus === "unreachable" ? "fail" : "warn")]),
        h("td", { text: source.lastHttpStatus === null ? "—" : String(source.lastHttpStatus) }),
        h("td", { text: String(source.checkCount) }),
        h("td", { text: source.publishedYear ? String(source.publishedYear) : "—" }),
        h("td", {}, [trustButton]),
      ]),
    );
  }
  table.appendChild(tbody);
  host.appendChild(h("div", { class: "card" }, [h("h3", { text: `Checked sources (${sources.length})` }), table]));
}

async function originPermissionState(): Promise<boolean> {
  const chromeApi = globalThis.chrome;
  try {
    return Boolean(await chromeApi?.permissions?.contains({ origins: ["https://*/*"] }));
  } catch {
    return false;
  }
}

/* -------------------------------- compare --------------------------------- */

async function renderCompare(host: HTMLElement): Promise<void> {
  const [result, records] = await Promise.all([
    tryCall("compare.run", {}, null as unknown as CompareResult),
    tryCall("responses.list", undefined, [] as ResponseRecord[]),
  ]);

  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "Cross-AI comparison" }),
      h("p", {
        text:
          "AI Guard compares answers from AI tabs you already have open. It lists numbers that several answers share, numbers only one mentions, " +
          "and recommendations that disagree. It never declares which answer is true — majority agreement is not evidence.",
      }),
      h("div", { class: "actions" }, [
        button("Refresh comparison", () => window.location.reload(), { variant: "primary" }),
        button("Clear collected answers", async () => {
          await call("responses.clear", undefined);
          toast("Collected answers cleared", "ok");
          window.location.reload();
        }, { variant: "danger" }),
      ]),
    ]),
  );

  if (records.length === 0) {
    host.appendChild(h("div", { class: "empty", text: "No answers collected yet. Open two or more supported AI sites and ask the same question." }));
    return;
  }

  host.appendChild(
    h("div", { class: "card" }, [
      h("h3", { text: `Collected answers (${records.length})` }),
      h(
        "div",
        { class: "list" },
        records.map((record) =>
          h("div", { class: "item" }, [
            h("div", { class: "item-body" }, [
              h("div", { class: "row wrap", style: { gap: "6px" } }, [chip(record.site, "muted"), h("small", { text: relativeTime(record.at) }), h("small", { text: `${record.text.length} characters` })]),
              record.prompt ? h("p", { text: `Prompt: ${record.prompt.slice(0, 160)}` }) : null,
              h("details", {}, [h("summary", { style: { cursor: "pointer" }, text: "Show answer text" }), h("div", { class: "evidence", text: record.text.slice(0, 2000) })]),
            ]),
          ]),
        ),
      ),
    ]),
  );

  if (!result) return;

  host.appendChild(
    h("div", { class: "grid cols-2" }, [
      h("div", { class: "card" }, [
        h("h3", { text: `Agreement (${result.agreements.length})` }),
        result.agreements.length === 0
          ? h("p", { class: "hint", text: "No values were stated by more than one answer." })
          : renderLineList(result.agreements),
      ]),
      h("div", { class: "card" }, [
        h("h3", { text: `Differences (${result.conflicts.length})` }),
        result.conflicts.length === 0
          ? h("p", { class: "hint", text: "No differences detected in the compared values." })
          : renderLineList(result.conflicts),
      ]),
    ]),
  );
  host.appendChild(h("div", { class: "notice" }, [h("span", { text: result.note })]));
}

/* --------------------------------- about ---------------------------------- */

function renderLineList(lines: string[]): HTMLElement {
  const list = h("div", { class: "list" });
  for (const line of lines) {
    list.appendChild(h("div", { class: "item" }, [h("div", { class: "item-body" }, [h("p", { text: line })])]));
  }
  return list;
}

function renderAbout(host: HTMLElement): void {
  host.appendChild(
    h("div", { class: "card" }, [
      h("h2", { text: "What AI Guard can and cannot do" }),
      h("p", { text: "AI Guard is deterministic. Where a check cannot be done reliably without an AI model, the feature is either labelled partial or left out entirely." }),
      h("h3", { text: "Works completely (no AI involved)" }),
      h("ul", {}, [
        h("li", { text: "Knowledge vault, fact provenance, change ledger, expiring facts and context-conflict detection (keyword + value matching)." }),
        h("li", { text: "Requirement lock and goal lock (explicit terms, regex and a fixed rule table)." }),
        h("li", { text: "Math, percentage, unit and date verification (own parser, conversion table and calendar arithmetic)." }),
        h("li", { text: "Numerical consistency checking for repeated subjects." }),
        h("li", { text: "Claim signal detection (numbers, dates, URLs, citations, entities, hedging)." }),
        h("li", { text: "Privacy guard (rule-based secret detection with Luhn validation) and prompt-injection shield (multi-signal scoring)." }),
        h("li", { text: "Dangerous-action guard, instruction compliance, completeness checklist and the token optimizer." }),
      ]),
      h("h3", { text: "Partial by design (limitations are shown in the UI)" }),
      h("ul", {}, [
        h("li", { text: "Citation checking can prove a page exists and count keyword overlap. It cannot prove the page supports the claim." }),
        h("li", { text: "Code checking is real for JSON (browser parser) and structural for other languages; JS can be parsed and run in the isolated sandbox only when you ask." }),
        h("li", { text: "Code sandboxing is a Web Worker isolation boundary, not a hardened OS sandbox — never run code you do not trust." }),
        h("li", { text: "Conflict detection matches subjects and values it can see; different wording may be missed, and it never claims the AI is wrong." }),
        h("li", { text: "Token counts are estimates from AI Guard's own tokenizer, not a model's tokenizer." }),
        h("li", { text: "Action claims (“file created”) stay unverified unless the site itself exposes tool output, and even then it is only a site report." }),
      ]),
      h("h3", { text: "Never done" }),
      h("ul", {}, [
        h("li", { text: "No AI model, no AI API, no prompt is ever sent to a third party by AI Guard." }),
        h("li", { text: "No conversation, password, key or browsing history is collected, logged or uploaded." }),
        h("li", { text: "No dangerous command is ever executed, and no message is ever sent on your behalf." }),
      ]),
    ]),
  );
}

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export { downloadJson, renderShell };
export { originPattern, select };
void main();
