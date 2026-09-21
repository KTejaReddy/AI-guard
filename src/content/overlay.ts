/**
 * In-page overlay (shadow DOM).
 *
 * A compact floating control plus an audit panel, rendered inside a closed shadow
 * root so page CSS can never affect it (and vice versa). All actions map to real
 * operations handled by the content script.
 */

import type { AuditResult, CheckItem, CheckSection, Fact } from "../core/types";
import type { OptimizeResult } from "../core/token/optimizer";
import { OVERLAY_STYLES } from "./styles";

export interface OverlayAction {
  kind:
    | "audit-now"
    | "why"
    | "ignore"
    | "update-memory"
    | "confirm-fact"
    | "edit-fact"
    | "trust-source"
    | "open-url"
    | "highlight"
    | "copy"
    | "insert-context"
    | "build-handoff"
    | "open-dashboard"
    | "open-settings"
    | "open-privacy"
    | "set-policy"
    | "set-audit-mode"
    | "show-versions"
    | "remove-secrets";
  itemId?: string;
  key?: string;
  url?: string;
  factId?: string;
  value?: string;
  label?: string;
  text?: string;
  policy?: "block" | "warn" | "allow";
  policyName?: "privacyGuard" | "injectionShield" | "dangerousActionGuard";
  mode?: "off" | "smart" | "strict";
}

export interface OverlayState {
  siteName: string;
  adapterNote: string;
  adapterFailed: boolean;
  generic: boolean;
  enabled: boolean;
  busy: boolean;
  audit: AuditResult | null;
  lastAuditAt: number | null;
  facts: Fact[];
  handoff: { text: string; stats: OptimizeResult["stats"] } | null;
  policies: { privacyGuard: string; injectionShield: string; dangerousActionGuard: string; auditMode: "off" | "smart" | "strict" };
  stats: { audits: number; conflicts: number; claims: number } | null;
}

export interface ToastOptions {
  id: string;
  severity: "low" | "medium" | "high";
  title: string;
  detail: string;
  actions?: Array<{ label: string; primary?: boolean; danger?: boolean; onClick: () => void }>;
  autoDismissMs?: number;
}

export type OverlayTab = "audit" | "memory" | "context" | "security";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string; dataset?: Record<string, string>; text?: string } = {},
  children: Array<Node | string | null> = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, dataset, text, ...rest } = props as Record<string, unknown> & { class?: string; dataset?: Record<string, string>; text?: string };
  if (className) node.className = className;
  if (text) node.textContent = text;
  if (dataset) for (const [k, v] of Object.entries(dataset)) node.dataset[k] = v;
  Object.assign(node, rest);
  for (const child of children) if (child) node.append(child);
  return node;
}

export class Overlay {
  private host: HTMLElement;
  private root: ShadowRoot;
  private pill: HTMLButtonElement;
  private panel: HTMLElement;
  private body: HTMLElement;
  private toastHost: HTMLElement;
  private tab: OverlayTab = "audit";
  private state: OverlayState | null = null;
  private open = false;
  private toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly onAction: (action: OverlayAction) => void) {
    this.host = el("div", { id: "ai-guard-root" });
    this.host.setAttribute("data-theme", "dark");
    this.root = this.host.attachShadow({ mode: "closed" });
    const style = el("style", { text: OVERLAY_STYLES });
    this.root.append(style);

    this.toastHost = el("div", { class: "ag-toasts" });
    this.toastHost.setAttribute("aria-live", "polite");
    this.toastHost.setAttribute("role", "status");
    this.pill = el(
      "button",
      {
        class: "ag-pill",
        dataset: { status: "idle" },
        title: "AI Guard — click to open the audit panel",
      },
      [el("span", { class: "ag-dot" }), el("span", { text: "AI Guard" })],
    );
    this.pill.setAttribute("aria-expanded", "false");
    this.pill.setAttribute("aria-haspopup", "dialog");
    this.pill.setAttribute("aria-label", "AI Guard — open audit panel");
    this.pill.addEventListener("click", () => this.toggle());

    this.panel = el("section", { class: "ag-panel", dataset: { open: "false" } });
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-label", "AI Guard audit panel");
    this.body = el("div", { class: "ag-body" });
    this.panel.append(this.renderHeader(), this.renderTabs(), this.body, this.renderFooter());

    this.root.append(this.pill, this.panel, this.toastHost);
    this.mount();
  }

  private mount(): void {
    const attach = () => {
      if (!document.body) return false;
      if (!document.body.contains(this.host)) document.body.append(this.host);
      return true;
    };
    if (!attach()) {
      document.addEventListener("DOMContentLoaded", () => void attach(), { once: true });
    }
  }

  destroy(): void {
    this.host.remove();
  }

  /* ------------------------------- chrome --------------------------------- */

  private renderHeader(): HTMLElement {
    const close = el("button", { class: "ag-close", text: "✕", title: "Close panel" });
    close.addEventListener("click", () => this.setOpen(false));
    const title = el("div", {}, [el("div", { class: "ag-title", text: "AI Guard" })]);
    const head = el("div", { class: "ag-head" }, [title, el("div", { class: "ag-grow" }), close]);
    head.dataset.role = "header";
    return head;
  }

  private renderTabs(): HTMLElement {
    const tabs: Array<{ id: OverlayTab; label: string }> = [
      { id: "audit", label: "Audit" },
      { id: "memory", label: "Memory" },
      { id: "context", label: "Context" },
      { id: "security", label: "Security" },
    ];
    const wrap = el("div", { class: "ag-tabs" });
    wrap.setAttribute("role", "tablist");
    wrap.setAttribute("aria-label", "Audit panel sections");
    for (const t of tabs) {
      const button = el("button", { class: "ag-tab", text: t.label });
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(this.tab === t.id));
      button.setAttribute("tabindex", this.tab === t.id ? "0" : "-1");
      button.dataset.tab = t.id;
      button.addEventListener("click", () => {
        this.tab = t.id;
        this.renderTabsState();
        this.render();
      });
      button.addEventListener("keydown", (event) => {
        const idx = tabs.findIndex((x) => x.id === this.tab);
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          const delta = event.key === "ArrowRight" ? 1 : -1;
          this.tab = tabs[(idx + delta + tabs.length) % tabs.length].id;
          this.renderTabsState();
          this.render();
          this.panel.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
        }
      });
      wrap.append(button);
    }
    return wrap;
  }

  private renderTabsState(): void {
    for (const button of Array.from(this.panel.querySelectorAll<HTMLButtonElement>(".ag-tab"))) {
      const selected = String(button.dataset.tab === this.tab);
      button.setAttribute("aria-selected", selected);
      button.setAttribute("tabindex", selected === "true" ? "0" : "-1");
    }
  }

  private renderFooter(): HTMLElement {
    const auditBtn = el("button", { class: "ag-btn", dataset: { primary: "true" }, text: "🔍 Audit answer" });
    auditBtn.addEventListener("click", () => this.onAction({ kind: "audit-now" }));
    const dash = el("button", { class: "ag-btn", text: "Dashboard" });
    dash.addEventListener("click", () => this.onAction({ kind: "open-dashboard" }));
    const settings = el("button", { class: "ag-btn", text: "Settings" });
    settings.addEventListener("click", () => this.onAction({ kind: "open-settings" }));
    return el("div", { class: "ag-foot" }, [auditBtn, dash, el("div", { class: "ag-grow" }), settings]);
  }

  /* ------------------------------- public API ----------------------------- */

  setOpen(open: boolean): void {
    this.open = open;
    this.panel.dataset.open = String(open);
    this.pill.setAttribute("aria-expanded", String(open));
    this.mirrorState();
    if (open) this.render();
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  setTheme(theme: "light" | "dark"): void {
    this.host.setAttribute("data-theme", theme);
  }

  setCompact(compact: boolean): void {
    this.pill.dataset.compact = String(compact);
  }

  setStatus(status: "idle" | "ok" | "warn" | "fail" | "busy"): void {
    this.pill.dataset.status = status;
    this.mirrorState();
  }

  setState(state: OverlayState): void {
    this.state = state;
    this.setStatus(state.busy ? "busy" : state.audit ? (state.audit.verdict === "OK" ? "ok" : state.audit.verdict === "REVIEW_RECOMMENDED" ? "warn" : "fail") : "idle");
    if (this.open) this.render();
  }

  /**
   * Mirror the current state onto the host element in the page's own DOM.
   *
   * The shadow root is closed, so this is the only page-visible signal of what AI
   * Guard detected. It carries no page data and no user data — only the adapter
   * name, whether detection succeeded and the current status. Page-level tooling
   * (including the end-to-end test suite) can observe it with a plain selector.
   */
  private mirrorState(): void {
    const state = this.state;
    this.host.dataset.status = this.pill.dataset.status ?? "idle";
    this.host.dataset.open = String(this.open);
    if (!state) return;
    this.host.dataset.site = state.siteName;
    this.host.dataset.generic = String(state.generic);
    this.host.dataset.adapterFailed = String(state.adapterFailed);
    this.host.dataset.verdict = state.audit ? state.audit.verdict : "none";
  }

  toast(options: ToastOptions): void {
    const existing = this.toastHost.querySelector<HTMLElement>(`[data-toast="${options.id}"]`);
    existing?.remove();
    const actions = el("div", { class: "ag-actions" });
    for (const action of options.actions ?? []) {
      const button = el("button", { class: "ag-btn", text: action.label });
      if (action.primary) button.dataset.primary = "true";
      if (action.danger) button.dataset.danger = "true";
      button.addEventListener("click", () => {
        action.onClick();
        this.dismissToast(options.id);
      });
      actions.append(button);
    }
    const node = el("div", { class: "ag-toast", dataset: { sev: options.severity, toast: options.id } }, [
      el("h5", { text: options.title }),
      el("p", { text: options.detail }),
      (options.actions ?? []).length > 0 ? actions : null,
    ]);
    this.toastHost.append(node);
    // Announce to assistive technology (Phase 27): the host is a polite live region
    // (set once at construction; repeated sets are harmless but avoided here).
    const timeout = options.autoDismissMs ?? (options.severity === "high" ? 18_000 : 9_000);
    this.toastTimers.set(
      options.id,
      setTimeout(() => this.dismissToast(options.id), timeout),
    );
    while (this.toastHost.children.length > 4) this.toastHost.firstElementChild?.remove();
  }

  dismissToast(id: string): void {
    const timer = this.toastTimers.get(id);
    if (timer) clearTimeout(timer);
    this.toastTimers.delete(id);
    this.toastHost.querySelector<HTMLElement>(`[data-toast="${id}"]`)?.remove();
  }

  /** Small inline badge anchored to a response container. */
  badgeFor(response: HTMLElement, verdict: AuditResult["verdict"], counts: AuditResult["counts"], onClick: () => void): HTMLElement {
    const badge = document.createElement("button");
    const status = verdict === "OK" ? "ok" : verdict === "REVIEW_RECOMMENDED" ? "warn" : "fail";
    badge.dataset.status = status;
    // Icon + word, never color alone (Phase 27).
    badge.textContent = `AI Guard: ${status === "ok" ? "✓ clear" : status === "warn" ? "⚠ review" : "❌ attention"}`;
    badge.title = `${counts.claims} claim signals · ${counts.conflicts} conflicts · ${counts.mathFailed} math errors`;
    Object.assign(badge.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      margin: "4px 0 6px",
      padding: "3px 8px",
      borderRadius: "999px",
      fontSize: "10.5px",
      fontWeight: "700",
      fontFamily: "Inter, -apple-system, Segoe UI, sans-serif",
      border: `1px solid ${status === "ok" ? "#17a673" : status === "warn" ? "#b4790b" : "#d63b3b"}`,
      color: status === "ok" ? "#17a673" : status === "warn" ? "#b4790b" : "#d63b3b",
      background: "rgba(15,18,24,0.06)",
      cursor: "pointer",
    } as CSSStyleDeclaration);
    badge.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return badge;
  }

  /* -------------------------------- render -------------------------------- */

  private render(): void {
    const state = this.state;
    this.body.replaceChildren();
    if (!state) {
      this.body.append(el("p", { class: "ag-empty", text: "Loading AI Guard…" }));
      return;
    }

    if (state.adapterFailed) {
      this.body.append(
        el("div", { class: "ag-card" }, [
          el("h4", { text: "⚠️ Page format not detected" }),
          el("p", {
            text:
              "AI Guard couldn't detect this page's response format (the site may have changed). " +
              "Generic tools are still available: paste text into the Context tab, or use “Audit selection” from the right-click menu.",
          }),
          this.actionRow([
            { label: "Try again", onClick: () => this.onAction({ kind: "audit-now" }) },
            { label: "Adapter notes", onClick: () => this.toggleWhyCard("adapter") },
          ]),
          this.whyCard("adapter", state.adapterNote),
        ]),
      );
    }

    switch (this.tab) {
      case "audit":
        this.renderAudit(state);
        break;
      case "memory":
        this.renderMemory(state);
        break;
      case "context":
        this.renderContext(state);
        break;
      case "security":
        this.renderSecurity(state);
        break;
      default:
        break;
    }
  }

  private toggleWhyCard(key: string): void {
    const node = this.body.querySelector<HTMLElement>(`[data-why="${key}"]`);
    if (!node) return;
    node.dataset.open = node.dataset.open === "true" ? "false" : "true";
  }

  private whyCard(key: string, text: string, open = false): HTMLElement {
    const card = el("div", { class: "ag-details", text });
    card.dataset.why = key;
    card.dataset.open = String(open);
    return card;
  }

  private actionRow(actions: Array<{ label: string; primary?: boolean; danger?: boolean; onClick: () => void }>): HTMLElement {
    const row = el("div", { class: "ag-actions" });
    for (const action of actions) {
      const button = el("button", { class: "ag-btn", text: action.label });
      if (action.primary) button.dataset.primary = "true";
      if (action.danger) button.dataset.danger = "true";
      button.addEventListener("click", action.onClick);
      row.append(button);
    }
    return row;
  }

  private renderAudit(state: OverlayState): void {
    const audit = state.audit;
    if (!audit) {
      this.body.append(
        el("div", { class: "ag-card" }, [
          el("h4", { text: "No audit yet" }),
          el("p", { text: "Press “Audit answer” to run every deterministic check against the newest response on this page." }),
        ]),
      );
      return;
    }

    const verdictText =
      audit.verdict === "OK" ? "No deterministic issues found" : audit.verdict === "REVIEW_RECOMMENDED" ? "Review recommended" : "Attention required";
    const verdict = el("div", { class: "ag-verdict" }, [
      el("span", { class: "ag-chip", dataset: { s: audit.verdict === "OK" ? "ok" : audit.verdict === "REVIEW_RECOMMENDED" ? "warn" : "fail" }, text: audit.verdict }),
      el("div", {}, [
        el("strong", { text: verdictText }),
        el("p", {
          text:
            `${audit.counts.claims} claim signals · ${audit.counts.conflicts} context conflicts · ` +
            `${audit.counts.mathChecked - audit.counts.mathFailed}/${audit.counts.mathChecked || 0} math verified · ` +
            `${audit.counts.requirementChecked - audit.counts.requirementFailed}/${audit.counts.requirementChecked || 0} requirements ok · ` +
            `${audit.counts.sensitiveHits} sensitive · ${audit.counts.injections} injection signals`,
        }),
      ]),
    ]);
    this.body.append(verdict);

    if (audit.suggestions.length > 0) {
      this.body.append(
        el("div", { class: "ag-card" }, [el("h4", { text: "What to do next" }), ...audit.suggestions.map((s) => el("p", { text: `• ${s}` }))]),
      );
    }

    for (const section of audit.sections) {
      const interesting = section.items.filter((i) => i.status === "fail" || i.status === "warn");
      const items = interesting.length > 0 ? interesting : section.items.slice(0, 3);
      if (items.length === 0) continue;
      this.body.append(this.renderSection(section, items, interesting.length === 0));
    }

    this.body.append(
      el("p", { class: "ag-subtle", text: `Audited ${new Date(audit.createdAt).toLocaleTimeString()} · ${audit.site} · no accuracy score is computed by design` }),
    );
  }

  private renderSection(section: CheckSection, items: CheckItem[], collapsed: boolean): HTMLElement {
    const card = el("div", { class: "ag-card" });
    const chip = el("span", {
      class: "ag-chip",
      dataset: { s: section.status === "ok" ? "ok" : section.status === "warn" ? "warn" : section.status === "fail" ? "fail" : "info" },
      text: section.status === "ok" ? "✓ OK" : section.status === "warn" ? "⚠ REVIEW" : section.status === "fail" ? "❌ FAIL" : "— INFO",
    });
    card.append(el("h4", {}, [el("span", { text: section.title }), chip, collapsed ? el("span", { class: "ag-subtle", text: "all clear" }) : null]));

    for (const item of items) {
      card.append(this.renderItem(item));
    }
    if (section.note) card.append(el("p", { class: "ag-subtle", text: section.note }));
    return card;
  }

  private renderItem(item: CheckItem): HTMLElement {
    const chip = el("span", { class: "ag-chip", dataset: { s: item.status === "ok" ? "ok" : item.status === "warn" ? "warn" : item.status === "fail" ? "fail" : "info" }, text: item.kind });
    const wrap = el("div", { class: "ag-item" }, [
      el("div", { class: "ag-grow" }, [
        el("p", {}, [chip, document.createTextNode(` ${item.message}`)]),
        item.evidence ? el("div", { class: "ag-evidence", text: item.evidence }) : null,
        item.comparison ? el("div", { class: "ag-subtle", text: `Compared with: ${item.comparison}` }) : null,
      ]),
    ]);
    const actions = this.itemActions(item);
    if (actions.childElementCount > 0) wrap.append(actions);
    return wrap;
  }

  private itemActions(item: CheckItem): HTMLElement {
    const actions: Array<{ label: string; primary?: boolean; danger?: boolean; onClick: () => void }> = [
      { label: "Why?", onClick: () => this.showWhy(item) },
    ];
    const kind = item.kind;

    if (kind === "CONTEXT-CONFLICT" || kind === "NUMERIC-CONFLICT") {
      const factId = typeof item.data?.factId === "string" ? item.data.factId : undefined;
      const candidate = typeof item.data?.candidate === "string" ? item.data.candidate : undefined;
      if (factId && candidate) {
        actions.push({ label: "Update memory", primary: true, onClick: () => this.onAction({ kind: "update-memory", factId, value: candidate, label: item.message }) });
      }
      if (factId) actions.push({ label: "Review fact", onClick: () => this.onAction({ kind: "edit-fact", factId }) });
      actions.push({ label: "Ignore", onClick: () => this.onAction({ kind: "ignore", itemId: item.id, key: item.id }) });
      if (item.evidence) actions.push({ label: "Show in page", onClick: () => this.onAction({ kind: "highlight", text: item.evidence ?? "" }) });
    } else if (kind === "GOAL-CONFLICT" || kind === "FORBIDDEN-TERM" || kind === "REQUIRED-TERM") {
      actions.push({ label: "Open requirements", onClick: () => this.onAction({ kind: "open-dashboard" }) });
      actions.push({ label: "Ignore", onClick: () => this.onAction({ kind: "ignore", itemId: item.id, key: item.id }) });
    } else if (kind === "SOURCE") {
      const url = typeof item.data?.url === "string" ? item.data.url : undefined;
      if (url) actions.push({ label: "Open source", onClick: () => this.onAction({ kind: "open-url", url }) });
      actions.push({ label: "Trust this source", onClick: () => this.onAction({ kind: "trust-source", url }) });
    } else if (item.kind === "ACTION-CLAIM") {
      actions.push({ label: "Open dashboard", onClick: () => this.onAction({ kind: "open-dashboard" }) });
    } else if (item.status === "fail" || item.status === "warn") {
      actions.push({ label: "Dismiss", onClick: () => this.onAction({ kind: "ignore", itemId: item.id, key: item.id }) });
    }

    const row = el("div", { class: "ag-actions" });
    for (const action of actions) {
      const button = el("button", { class: "ag-btn", text: action.label });
      if (action.primary) button.dataset.primary = "true";
      if (action.danger) button.dataset.danger = "true";
      button.addEventListener("click", action.onClick);
      row.append(button);
    }
    return row;
  }

  private showWhy(item: CheckItem): void {
    this.toast({
      id: `why-${item.id}-${Date.now()}`,
      severity: "low",
      title: `Why AI Guard flagged ${item.kind}`,
      detail: item.why,
      actions: [{ label: "Close", onClick: () => undefined }],
      autoDismissMs: 30_000,
    });
  }

  private renderMemory(state: OverlayState): void {
    const conflictItems = (state.audit?.sections.find((s) => s.id === "context")?.items ?? []).filter(
      (i) => i.kind === "CONTEXT-CONFLICT" || i.kind === "NUMERIC-CONFLICT" || i.kind === "EXPIRING-FACT",
    );
    this.body.append(
      el("div", { class: "ag-card" }, [
        el("h4", { text: `Matched memory (${conflictItems.length})` }),
        conflictItems.length === 0
          ? el("p", { class: "ag-empty", text: "No stored facts conflicted with the last audited answer." })
          : el("div", {}, conflictItems.map((item) => this.renderItem(item))),
      ]),
    );

    const label = el("input", { class: "ag-input", placeholder: "Subject (e.g. Database)" });
    const value = el("input", { class: "ag-input", placeholder: "Value (e.g. MySQL)" });
    const categorySelect = el("select", { class: "ag-input" });
    for (const option of ["personal", "project", "requirements", "preferences", "decisions", "constraints", "important"]) {
      categorySelect.append(el("option", { value: option, text: option }));
    }
    categorySelect.value = "important";
    const save = () => {
      if (!label.value.trim() || !value.value.trim()) return;
      this.onAction({ kind: "update-memory", label: label.value.trim(), value: value.value.trim() });
      label.value = "";
      value.value = "";
    };

    this.body.append(
      el("div", { class: "ag-card" }, [
        el("h4", { text: "Add a fact (stored locally)" }),
        el("span", { class: "ag-label", text: "Subject" }),
        label,
        el("span", { class: "ag-label", text: "Value" }),
        value,
        el("span", { class: "ag-label", text: "Category" }),
        categorySelect,
        this.actionRow([{ label: "Save fact locally", primary: true, onClick: save }]),
        el("p", { class: "ag-subtle", text: "Facts never leave your device and are never sent to the AI." }),
      ]),
    );

    this.body.append(
      el("div", { class: "ag-card" }, [
        el("h4", { text: `Vault (${state.facts.length} active facts)` }),
        state.facts.length === 0
          ? el("p", { class: "ag-empty", text: "Your knowledge vault is empty. Add facts to enable conflict detection." })
          : el("div", {}, state.facts.slice(0, 6).map((fact) =>
              el("div", { class: "ag-item" }, [
                el("div", { class: "ag-grow" }, [
                  el("p", { text: `${fact.label} = ${fact.value}` }),
                  el("div", { class: "ag-subtle", text: `${fact.provenance} · ${fact.category}${fact.expiresAt ? ` · expires ${new Date(fact.expiresAt).toLocaleDateString()}` : ""}` }),
                ]),
                this.actionRow([
                  { label: "Versions", onClick: () => this.onAction({ kind: "show-versions", factId: fact.id }) },
                  { label: "Confirm", onClick: () => this.onAction({ kind: "confirm-fact", factId: fact.id }) },
                ]),
              ]),
            )),
      ]),
    );
  }

  private renderContext(state: OverlayState): void {
    const build = el("button", { class: "ag-btn", dataset: { primary: "true" }, text: "Build optimized context package" });
    build.addEventListener("click", () => this.onAction({ kind: "build-handoff" }));
    this.body.append(
      el("div", { class: "ag-card" }, [
        el("h4", { text: "Context optimizer" }),
        el("p", {
          text:
            "Builds a compact context package from your goal, requirements and confirmed facts. " +
            "Text is de-duplicated, filtered for relevance and reference-compressed — then you decide whether to insert it into the chat.",
        }),
        this.actionRow([{ label: "Build optimized context package", primary: true, onClick: () => build.click() }, { label: "Privacy controls", onClick: () => this.onAction({ kind: "open-privacy" }) }]),
      ]),
    );

    if (!state.handoff) {
      this.body.append(el("p", { class: "ag-empty", text: "No package built yet in this session." }));
      return;
    }

    const { stats, text } = state.handoff;
    const textarea = el("textarea", { class: "ag-textarea" });
    textarea.value = text;
    this.body.append(
      el("div", { class: "ag-card" }, [
        el("h4", { text: "Optimized package" }),
        el("div", { class: "ag-stat-grid" }, [
          el("div", { class: "ag-stat" }, [el("b", { text: String(stats.before) }), el("span", { text: "tokens before (est.)" })]),
          el("div", { class: "ag-stat" }, [el("b", { text: String(stats.after) }), el("span", { text: "tokens after (est.)" })]),
          el("div", { class: "ag-stat" }, [el("b", { text: `${stats.reductionPercent}%` }), el("span", { text: "estimated reduction" })]),
          el("div", { class: "ag-stat" }, [el("b", { text: String(stats.saved) }), el("span", { text: "tokens saved (est.)" })]),
        ]),
        el("p", { class: "ag-subtle", text: stats.caveat }),
        textarea,
        this.actionRow([
          { label: "Copy", onClick: () => this.onAction({ kind: "copy", text }) },
          { label: "Insert into chat", primary: true, onClick: () => this.onAction({ kind: "insert-context", text }) },
        ]),
      ]),
    );
  }

  private renderSecurity(state: OverlayState): void {
    const audit = state.audit;
    const sectionIds = ["privacy", "injection", "dangerous", "actions"] as const;
    for (const id of sectionIds) {
      const section = audit?.sections.find((s) => s.id === id);
      if (!section) continue;
      this.body.append(this.renderSection(section, section.items.slice(0, 5), section.status === "ok"));
    }

    const policyRow = (name: OverlayAction["policyName"], label: string, current: string) =>
      el("div", { class: "ag-item" }, [
        el("div", { class: "ag-grow" }, [el("p", { text: label }), el("div", { class: "ag-subtle", text: `Current: ${current}` })]),
        this.actionRow(
          (["block", "warn", "allow"] as const).map((policy) => ({
            label: policy === "block" ? "Block" : policy === "warn" ? "Warn" : "Allow",
            primary: current === policy,
            onClick: () => this.onAction({ kind: "set-policy", policy, policyName: name }),
          })),
        ),
      ]);

    this.body.append(
      el("div", { class: "ag-card" }, [
        el("h4", { text: "Protection policy" }),
        policyRow("privacyGuard", "Sensitive data before sending", state.policies.privacyGuard),
        policyRow("injectionShield", "Prompt-injection in pasted content", state.policies.injectionShield),
        policyRow("dangerousActionGuard", "Dangerous commands in answers", state.policies.dangerousActionGuard),
        el("div", { class: "ag-item" }, [
          el("div", { class: "ag-grow" }, [
            el("p", { text: "Automatic auditing" }),
            el("div", { class: "ag-subtle", text:
              state.policies.auditMode === "off"
                ? "Off — only manual audits run"
                : state.policies.auditMode === "smart"
                  ? "Smart — significant answers are audited automatically"
                  : "Strict — every supported answer is audited",
            }),
          ]),
          this.actionRow([
            { label: "Off", primary: state.policies.auditMode === "off", onClick: () => this.onAction({ kind: "set-audit-mode", mode: "off" }) },
            { label: "Smart", primary: state.policies.auditMode === "smart", onClick: () => this.onAction({ kind: "set-audit-mode", mode: "smart" }) },
            { label: "Strict", primary: state.policies.auditMode === "strict", onClick: () => this.onAction({ kind: "set-audit-mode", mode: "strict" }) },
          ]),
          el("div", { class: "ag-actions" }, [
            el("button", { class: "ag-btn", text: "Privacy page", onclick: () => this.onAction({ kind: "open-privacy" }) }),
          ]),
        ]),
      ]),
    );
  }
}
