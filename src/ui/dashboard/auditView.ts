/**
 * Audit detail renderer (used by the dashboard history and the overview).
 * Shows every section with its evidence, the "why" explanation and the concrete
 * action buttons. Also offers the sandbox check for code blocks.
 */

import type { AuditResult, CheckItem, CheckSection } from "../../core/types";
import { chip, clear, h, statusChip } from "../shared/ui";
import { verifyInSandbox } from "./sandboxClient";

export interface AuditViewHooks {
  onCopy?: (text: string) => void;
}

export function renderVerdict(audit: AuditResult): HTMLElement {
  const verdictChip =
    audit.verdict === "OK" ? chip("OK", "ok") : audit.verdict === "REVIEW_RECOMMENDED" ? chip("REVIEW RECOMMENDED", "warn") : chip("ATTENTION REQUIRED", "fail");
  return h("div", { class: "row wrap", style: { gap: "8px" } }, [
    verdictChip,
    chip(`${audit.counts.claims} claim signals`, "muted"),
    chip(`${audit.counts.conflicts} conflicts`, audit.counts.conflicts > 0 ? "fail" : "muted"),
    chip(`${audit.counts.mathChecked - audit.counts.mathFailed}/${audit.counts.mathChecked} math ok`, audit.counts.mathFailed > 0 ? "fail" : "ok"),
    chip(`${audit.counts.requirementChecked - audit.counts.requirementFailed}/${audit.counts.requirementChecked} requirements`, audit.counts.requirementFailed > 0 ? "fail" : "ok"),
    chip(`${audit.counts.citationsChecked} sources checked`, "muted"),
    chip(`${audit.counts.sensitiveHits} sensitive`, audit.counts.sensitiveHits > 0 ? "warn" : "muted"),
    chip(`${audit.counts.injections} injection signals`, audit.counts.injections > 0 ? "warn" : "muted"),
    chip(`${audit.counts.unverifiedActions} unverified actions`, audit.counts.unverifiedActions > 0 ? "warn" : "muted"),
  ]);
}

function sectionBlock(section: CheckSection): HTMLElement {
  const failures = section.items.filter((i) => i.status === "fail");
  const warnings = section.items.filter((i) => i.status === "warn");
  const interesting = [...failures, ...warnings];
  const showAll = interesting.length === 0;
  const items = showAll ? section.items.slice(0, 8) : interesting;
  if (items.length === 0) return h("div");

  const details = h("details", { class: "card" });
  details.open = failures.length > 0;
  const summary = h("summary", { style: { cursor: "pointer", display: "flex", alignItems: "center", gap: "8px" } }, [
    statusChip(section.status),
    h("strong", { text: section.title }),
    chip(`${section.items.length} item(s)`, "muted"),
    interesting.length > 0 ? chip(`${interesting.length} flagged`, failures.length > 0 ? "fail" : "warn") : chip("all clear", "ok"),
  ]);
  details.appendChild(summary);
  const list = h("div", { class: "list", style: { marginTop: "10px" } });
  for (const item of items) list.appendChild(itemBlock(item, section.id));
  details.appendChild(list);
  if (section.note) details.appendChild(h("small", { text: section.note }));
  return details;
}

function itemBlock(item: CheckItem, sectionId: CheckSection["id"]): HTMLElement {
  const wrap = h("div", { class: "item" }, [
    h("div", { class: "item-body" }, [
      h("div", { class: "row wrap", style: { gap: "6px" } }, [chip(item.kind, item.status === "fail" ? "fail" : item.status === "warn" ? "warn" : "muted"), statusChip(item.status)]),
      h("p", { text: item.message }),
      item.comparison ? h("small", { text: `Compared with: ${item.comparison}` }) : null,
      item.evidence ? h("div", { class: "evidence", text: item.evidence }) : null,
      item.why ? h("details", {}, [h("summary", { style: { cursor: "pointer" }, text: "Why AI Guard flagged this" }), h("p", { style: { marginTop: "6px" }, text: item.why })]) : null,
      renderItemExtras(item, sectionId),
    ]),
  ]);
  return wrap;
}

function renderItemExtras(item: CheckItem, sectionId: CheckSection["id"]): HTMLElement | null {
  const actions = h("div", { class: "actions" });
  const url = typeof item.data?.url === "string" ? item.data.url : null;
  if (url) {
    const open = h("button", { class: "btn sm", text: "Open source" });
    open.addEventListener("click", () => window.open(url, "_blank", "noopener,noreferrer"));
    actions.appendChild(open);
  }
  if (sectionId === "code" && typeof item.data?.language === "string" && item.data.language && typeof item.data?.code === "string") {
    const verify = h("button", { class: "btn sm", text: "Verify in sandbox" });
    const output = h("div", { class: "evidence", style: { display: "none" } });
    verify.addEventListener("click", async () => {
      verify.disabled = true;
      verify.textContent = "Running…";
      const result = await verifyInSandbox(String(item.data?.code ?? ""), "run");
      verify.disabled = false;
      verify.textContent = "Verify in sandbox";
      output.style.display = "block";
      clear(output);
      output.append(h("div", { text: result.ok ? "✅ Sandbox check passed" : "❌ Sandbox reported a problem" }));
      output.append(h("div", { text: result.error ? `Error: ${result.error}` : `Result: ${result.value ?? "(no value)"}` }));
      output.append(h("div", { text: `Ran in ${result.durationMs}ms inside an isolated Web Worker (no chrome APIs, no DOM).` }));
      if (result.logs.length > 0) output.append(h("div", { text: `console: ${result.logs.slice(0, 20).join(" | ")}` }));
    });
    actions.appendChild(verify);
    actions.appendChild(output);
  }
  if (actions.childElementCount === 0) return null;
  return actions;
}

export function renderAuditDetail(audit: AuditResult): HTMLElement {
  const wrap = h("div", { class: "stack" });
  wrap.appendChild(renderVerdict(audit));
  wrap.appendChild(
    h("div", { class: "row wrap", style: { gap: "6px" } }, [
      chip(audit.site, "muted"),
      chip(new Date(audit.createdAt).toLocaleString(), "muted"),
      h("small", { text: "No single accuracy score is computed — every indicator is reported separately." }),
    ]),
  );
  if (audit.suggestions.length > 0) {
    wrap.appendChild(
      h("div", { class: "card tight" }, [h("h3", { text: "Suggested next steps" }), ...audit.suggestions.map((s) => h("p", { style: { margin: "0 0 4px" }, text: `• ${s}` }))]),
    );
  }
  for (const section of audit.sections) wrap.appendChild(sectionBlock(section));
  return wrap;
}
