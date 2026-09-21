/**
 * Content script.
 *
 * Responsibilities:
 *  - resolve the adapter for this page (generic fallback included),
 *  - watch for AI responses and (optionally) audit them automatically,
 *  - render the floating AI Guard control and audit panel,
 *  - guard the composer: privacy of outgoing text + prompt-injection shield,
 *  - register responses with the background worker for cross-AI comparison.
 *
 * It performs the fast deterministic checks itself (privacy, injection, dangerous
 * commands, arithmetic preview) and asks the background worker for the full audit,
 * which has access to the knowledge vault, requirements and (optionally) the network.
 */

import type { AuditResult, CheckItem, Fact, Settings } from "../core/types";
import { adapterForUrlOrGeneric } from "../adapters/registry";
import type { SiteAdapter } from "../adapters/types";
import { detectActionClaims } from "../core/verification/actions";
import { scanForDangerousActions } from "../core/security/dangerous";
import type { OptimizeResult } from "../core/token/optimizer";
import { call, tryCall } from "../utils/messaging";
import { log, setLogLevel } from "../utils/log";
import { ResponseWatcher, type ResponseRecord } from "./observer";
import { Overlay, type OverlayAction } from "./overlay";
import { checkInjection, checkPrivacy, redactText, severityForInjection, severityForPrivacy, shouldIntercept } from "./guardian";
import { insertIntoComposer, readComposer } from "./inject";
import { isPromptEcho } from "../utils/text";

const adapter: SiteAdapter = adapterForUrlOrGeneric(location.href);
const overlay = new Overlay(handleAction);
let watcher: ResponseWatcher | null = null;
let settings: Settings | null = null;
let facts: Fact[] = [];
let lastAudit: AuditResult | null = null;
let lastAuditAt: number | null = null;
let busy = false;
let handoff: { text: string; stats: OptimizeResult["stats"] } | null = null;
let stats: { audits: number; conflicts: number; claims: number } | null = null;
const auditedFingerprints = new Map<string, string>();
const badges = new Map<HTMLElement, HTMLElement>();
let pendingPaste: { text: string; target: HTMLElement | null } | null = null;
let interceptedSend = false;
/**
 * The last text the user actually sent from the composer, and when. Real sites render
 * the user's own turn with the same markdown/typography classes as the answer, so
 * without this an adapter can "find" the user's message and audit it as an AI answer
 * (observed live on grok.com). Kept in memory only; never persisted.
 */
let lastSent: { text: string; at: number } | null = null;

/* --------------------------------- startup -------------------------------- */

async function boot(): Promise<void> {
  setLogLevel("warn");
  try {
    settings = await call("settings.get", undefined);
  } catch (err) {
    log.warn("settings unavailable, using conservative defaults", err);
    settings = null;
  }

  if (settings) {
    overlay.setCompact(settings.compactMode);
    const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? true;
    overlay.setTheme(settings.theme === "dark" ? "dark" : settings.theme === "light" ? "light" : prefersDark ? "dark" : "light");
  }

  overlay.setState({
    siteName: adapter.name,
    adapterNote: adapter.note,
    adapterFailed: false,
    generic: adapter.generic,
    enabled: true,
    busy: false,
    audit: null,
    lastAuditAt: null,
    facts: [],
    handoff: null,
    policies: {
      privacyGuard: settings?.privacyGuard ?? "warn",
      injectionShield: settings?.injectionShield ?? "warn",
      dangerousActionGuard: settings?.dangerousActionGuard ?? "warn",
      auditMode: settings?.auditMode ?? (settings?.autoAudit === false ? "off" : "smart"),
    },
    stats: null,
  });

  facts = await tryCall("facts.list", undefined, []);

  watcher = new ResponseWatcher(
    adapter,
    {
      onNewResponse: (record) => void onNewResponse(record),
      // A changed fingerprint means the answer was regenerated/edited in place:
      // the old badge was attached to the old content, so re-audit and re-badge.
      onUpdatedResponse: (record) => void onRegeneratedResponse(record),
      onHealthChange: (health) => onHealthChange(health),
    },
    {
      stabilityMs: settings?.autoAuditDelayMs ?? 1200,
      isUserTurn: (element, text) => isUserTurnEcho(element, text),
    },
  );
  watcher.start();
  installComposerGuards();
  refreshStats();
}

function onHealthChange(health: { responsesVisible: number; adapterFailed: boolean }): void {
  overlay.setState({
    siteName: adapter.name,
    adapterNote: adapter.note,
    adapterFailed: health.adapterFailed,
    generic: adapter.generic,
    enabled: true,
    busy,
    audit: lastAudit,
    lastAuditAt,
    facts,
    handoff,
    policies: {
      privacyGuard: settings?.privacyGuard ?? "warn",
      injectionShield: settings?.injectionShield ?? "warn",
      dangerousActionGuard: settings?.dangerousActionGuard ?? "warn",
      auditMode: settings?.auditMode ?? (settings?.autoAudit === false ? "off" : "smart"),
    },
    stats,
  });
}

async function refreshStats(): Promise<void> {
  const today = await tryCall("stats.get", { window: "today" }, null as never);
  if (today && typeof today === "object" && "audits" in today) {
    stats = { audits: today.audits, conflicts: today.potentialConflicts, claims: today.claimsChecked };
  }
}

/* -------------------------------- auditing -------------------------------- */

async function onNewResponse(record: ResponseRecord): Promise<void> {
  const mode = settings?.auditMode ?? (settings?.autoAudit === false ? "off" : "smart");
  if (mode === "off") {
    // Still register the response so cross-AI comparison works.
    void registerResponse(record);
    return;
  }
  // Smart mode keeps a length floor; strict audits every supported response.
  const minChars = mode === "strict" ? 1 : 60;
  if (record.text.trim().length < minChars) return;
  if (isSelfTurn(record)) return;
  if (auditedFingerprints.get(location.href) === record.fingerprint) return;
  // Wait for the response to stop changing (streaming).
  await new Promise((resolve) => setTimeout(resolve, settings?.autoAuditDelayMs ?? 1200));
  const latest = watcher?.latest();
  const text = latest && latest.element === record.element ? latest.text : record.text;
  if (text.trim().length < minChars) return;
  auditedFingerprints.set(location.href, record.fingerprint);
  await runAudit(text, record);
}

/**
 * True when the candidate "answer" is really the user's own turn: either the text the
 * user just sent, or the prompt the adapter recovered for this very element. Auditing
 * the user's own words produced a bogus warning on live grok.com, so this is checked
 * before any audit runs (and before a badge is attached).
 */
function isSelfTurn(record: ResponseRecord): boolean {
  return isPromptEcho(record.text, record.prompt) || isUserTurnEcho(record.element, record.text);
}

/**
 * The answer's content changed in place (regenerate / edit-and-resend). The old
 * badge described stale content, so the audit is re-run once the new text settles.
 * Guarded against concurrent audits so streaming bursts don't stack runs.
 */
async function onRegeneratedResponse(record: ResponseRecord): Promise<void> {
  const mode = settings?.auditMode ?? (settings?.autoAudit === false ? "off" : "smart");
  if (mode === "off") return;
  if (record.text.trim().length < (mode === "strict" ? 1 : 60)) return;
  if (isSelfTurn(record)) return;
  if (busy) return; // an audit is already running; the watcher will re-report if content changes again
  auditedFingerprints.set(location.href, record.fingerprint);
  await runAudit(record.text, record);
}

async function runAudit(text: string, record: ResponseRecord | null): Promise<void> {
  busy = true;
  pushState();
  try {
    const toolEvidence = adapter.findToolEvidence(document);
    const result = await call("audit.run", {
      text,
      prompt: record?.prompt ?? "",
      site: adapter.name,
      url: location.href,
      toolEvidence,
      checkCitations: settings?.citationChecking ?? true,
    });
    lastAudit = result;
    lastAuditAt = Date.now();
    if (record?.element) attachBadge(record.element, result);
    await handleHighSeverity(result);
    void registerResponse({ text, prompt: record?.prompt ?? "" });
    void refreshStats();
  } catch (err) {
    log.warn("audit failed", err);
    overlay.toast({
      id: "audit-failed",
      severity: "medium",
      title: "AI Guard could not complete the audit",
      detail: err instanceof Error ? err.message : "Unknown error",
      actions: [{ label: "Open dashboard", onClick: () => void handleAction({ kind: "open-dashboard" }) }],
    });
  } finally {
    busy = false;
    pushState();
  }
}

async function registerResponse(record: Pick<ResponseRecord, "text" | "prompt">): Promise<void> {
  if (!record.text || record.text.length < 40) return;
  try {
    await call("responses.register", {
      site: adapter.name,
      url: location.href,
      tabId: null,
      text: record.text,
      prompt: record.prompt ?? "",
    });
  } catch {
    /* comparison registry is best-effort */
  }
}

function attachBadge(element: HTMLElement, result: AuditResult): void {
  const existing = badges.get(element);
  existing?.remove();
  const preferredAnchor = adapter.badgeAnchor(element);
  const target = preferredAnchor && element.contains(preferredAnchor) ? preferredAnchor : element;
  const badge = overlay.badgeFor(element, result.verdict, result.counts, () => {
    overlay.setOpen(true);
  });
  try {
    target.prepend(badge);
    badges.set(element, badge);
  } catch {
    /* ignore DOM race */
  }
}

async function handleHighSeverity(result: AuditResult): Promise<void> {
  const policies = {
    privacy: settings?.privacyGuard ?? "warn",
    injection: settings?.injectionShield ?? "warn",
    dangerous: settings?.dangerousActionGuard ?? "warn",
  };

  const failing = result.sections.flatMap((section) =>
    section.items.filter((item) => item.status === "fail").map((item) => ({ section: section.id, item })),
  );

  for (const { section, item } of failing.slice(0, 4)) {
    const policyForSection = section === "privacy" ? policies.privacy : section === "injection" ? policies.injection : section === "dangerous" ? policies.dangerous : "warn";
    if (!shouldIntercept(policyForSection)) continue;
    const dismissKey = `${section}:${item.id}:${location.hostname}`;
    const dismissed = await tryCall("dismiss.check", { key: dismissKey }, { dismissed: false });
    if (dismissed.dismissed) continue;

    overlay.toast({
      id: dismissKey,
      severity: item.status === "fail" ? "high" : "medium",
      title: toastTitleFor(section, item),
      detail: `${item.message}\n\n${item.evidence ? `Evidence: ${item.evidence.slice(0, 220)}` : ""}`,
      actions: [
        { label: "Why?", onClick: () => overlay.toast({ id: `why-${dismissKey}`, severity: "low", title: "How this was detected", detail: item.why, autoDismissMs: 30_000 }) },
        { label: "Review", onClick: () => overlay.setOpen(true) },
        { label: "Ignore", onClick: () => void call("dismiss.add", { key: dismissKey, url: location.href, note: item.kind }) },
      ],
    });
  }
}

function toastTitleFor(section: string, item: CheckItem): string {
  switch (section) {
    case "privacy":
      return `🔐 Possible sensitive data: ${item.kind}`;
    case "injection":
      return "🛡️ Possible prompt injection";
    case "dangerous":
      return `⚠️ ${item.kind === "RISK-HIGH" ? "High-risk operation" : "Operation to review"}`;
    case "context":
      return "⚠️ Context conflict";
    case "requirements":
      return "⚠️ Requirement conflict";
    case "math":
      return "❌ Calculation mismatch";
    case "units":
      return "❌ Incorrect conversion";
    case "actions":
      return "⚠️ Unverified action claim";
    default:
      return `AI Guard: ${item.kind}`;
  }
}

/* ---------------------------- composer guards ----------------------------- */

function installComposerGuards(): void {
  document.addEventListener("paste", onPaste, true);
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("click", onClickCapture, true);
}

/** Remember what the user sent, so the watcher can drop the user's own turn. */
function rememberSent(text: string): void {
  if (text.trim().length < 12) return;
  lastSent = { text, at: Date.now() };
}

/**
 * True when a matched element is the user's own turn rather than the AI's answer:
 * either it is the exact text just sent (a normalised echo), or it is the element the
 * sent text lives in. Bounded in time so an old prompt cannot suppress a real answer.
 */
function isUserTurnEcho(element: HTMLElement, text: string): boolean {
  if (!lastSent) return false;
  if (Date.now() - lastSent.at > 10 * 60 * 1000) return false;
  if (element.isConnected === false) return false;
  return isPromptEcho(text, lastSent.text);
}

function currentComposer(): HTMLElement | null {
  try {
    return adapter.findComposer(document);
  } catch {
    return null;
  }
}

function composerContains(composer: HTMLElement | null, target: EventTarget | null): boolean {
  if (!composer || !(target instanceof Node)) return false;
  return composer.contains(target) || target === composer;
}

async function onPaste(event: ClipboardEvent): Promise<void> {
  const composer = currentComposer();
  if (!composerContains(composer, event.target)) return;
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (text.length < 8) return;
  const privacyPolicy = settings?.privacyGuard ?? "warn";
  const injectionPolicy = settings?.injectionShield ?? "warn";
  if (!shouldIntercept(privacyPolicy) && !shouldIntercept(injectionPolicy)) return;

  const privacy = checkPrivacy(text, privacyPolicy);
  const injection = checkInjection(text, injectionPolicy);
  const privacyInteresting = privacy.hits.level === "high" || privacy.hits.level === "medium";
  const injectionInteresting = injection.hits.report.level === "moderate" || injection.hits.report.level === "strong";
  if (!privacyInteresting && !injectionInteresting) return;

  // Hold the paste: the user decides what reaches the AI.
  event.preventDefault();
  event.stopPropagation();
  const target = composer ?? currentComposer();
  if (privacyInteresting) {
    overlay.toast({
      id: "privacy-paste",
      severity: severityForPrivacy(privacy.hits.level),
      title: "🔐 Possible sensitive data in this paste",
      detail:
        `${privacy.summary}\n${privacy.hits.hits
          .slice(0, 5)
          .map((hit) => `• ${hit.label} (${hit.confidence}): ${hit.context}`)
          .join("\n")}`,
      actions: [
        {
          label: "Remove & paste",
          primary: true,
          onClick: () => {
            const redacted = redactText(text, privacy.hits.hits);
            pendingPaste = { text: redacted.text, target };
            insertIntoComposer(target, redacted.text);
            flushPending();
          },
        },
        { label: "Paste anyway", onClick: () => { pendingPaste = { text, target }; insertIntoComposer(target, text); flushPending(); } },
        { label: "Cancel", danger: true, onClick: () => { pendingPaste = null; } },
        { label: "Why?", onClick: () => overlay.toast({ id: "privacy-why", severity: "low", title: "How the privacy guard works", detail: privacy.why, autoDismissMs: 30_000 }) },
      ],
      autoDismissMs: 60_000,
    });
    return;
  }

  overlay.toast({
    id: "injection-paste",
    severity: severityForInjection(injection.hits.report),
    title: "🛡️ Possible prompt injection in pasted content",
    detail: `${injection.summary}\n${injection.hits.report.signals
      .slice(0, 4)
      .map((signal) => `• ${signal.label}: “${signal.matches[0]?.slice(0, 90) ?? ""}”`)
      .join("\n")}`,
    actions: [
      { label: "View details", primary: true, onClick: () => overlay.setOpen(true) },
      { label: "Paste anyway", onClick: () => { pendingPaste = { text, target }; insertIntoComposer(target, text); flushPending(); } },
      { label: "Cancel", danger: true, onClick: () => { pendingPaste = null; } },
    ],
    autoDismissMs: 60_000,
  });
}

function flushPending(): void {
  const pending = pendingPaste;
  pendingPaste = null;
  if (!pending) return;
  void pending;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== "Enter" || event.shiftKey) return;
  const composer = currentComposer();
  if (!composerContains(composer, event.target)) return;
  interceptSendIfNeeded(event, composer);
}

function onClickCapture(event: MouseEvent): void {
  const composer = currentComposer();
  if (!composer) return;
  const sendButton = (() => {
    try {
      return adapter.findSendButton(document);
    } catch {
      return null;
    }
  })();
  if (!sendButton || !(event.target instanceof Node) || !sendButton.contains(event.target)) return;
  interceptSendIfNeeded(event, composer);
}

/**
 * Sending is only ever blocked when the policy is "block" and the outgoing text is
 * high risk. Otherwise the user is warned and can continue.
 */
function interceptSendIfNeeded(event: Event, composer: HTMLElement | null): void {
  if (interceptedSend) {
    interceptedSend = false;
    return;
  }
  const text = readComposer(composer);
  if (!text || text.length < 12) return;
  // Record the outgoing text before any policy decision: this is what the response
  // watcher compares against so the user's own turn is never audited as an answer.
  rememberSent(text);
  const privacyPolicy = settings?.privacyGuard ?? "warn";
  const injectionPolicy = settings?.injectionShield ?? "warn";
  const privacy = checkPrivacy(text, privacyPolicy);
  const injection = checkInjection(text, injectionPolicy);
  const privacyBlocking = privacyPolicy === "block" && privacy.hits.level === "high";
  const injectionBlocking = injectionPolicy === "block" && injection.hits.report.level === "strong";
  if (!privacyBlocking && !injectionBlocking) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  overlay.toast({
    id: `send-block-${Date.now()}`,
    severity: "high",
    title: privacyBlocking ? "🔐 Send blocked: sensitive data" : "🛡️ Send blocked: injection risk",
    detail: privacyBlocking
      ? `${privacy.summary}\n\nYour privacy policy is “Block”, so AI Guard stopped this message. Remove the flagged items and try again.`
      : `${injection.summary}\n\nYour injection policy is “Block”, so AI Guard stopped this message.`,
    actions: [
      {
        label: "Send anyway",
        danger: true,
        onClick: () => {
          interceptedSend = true;
          const button = (() => {
            try {
              return adapter.findSendButton(document);
            } catch {
              return null;
            }
          })();
          if (button) button.click();
          else composer?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        },
      },
      {
        label: "Remove & send",
        primary: true,
        onClick: () => {
          const redacted = redactText(text, privacy.hits.hits);
          insertIntoComposer(composer, redacted.text);
          interceptedSend = true;
          const button = (() => {
            try {
              return adapter.findSendButton(document);
            } catch {
              return null;
            }
          })();
          button?.click();
        },
      },
      { label: "Cancel", onClick: () => undefined },
    ],
  });
}

/* ----------------------------- overlay actions ---------------------------- */

async function handleAction(action: OverlayAction): Promise<void> {
  switch (action.kind) {
    case "audit-now": {
      const latest = watcher?.latest() ?? null;
      if (latest) await runAudit(latest.text, latest);
      else
        overlay.toast({
          id: "no-response",
          severity: "medium",
          title: "No AI response detected yet",
          detail:
            "AI Guard could not find a response container on this page. Generic tools (context optimizer, privacy guard, memory) are still available.",
        });
      break;
    }
    case "why": {
      const item = findItem(action.itemId ?? "");
      if (item) overlay.toast({ id: `why-${Date.now()}`, severity: "low", title: `Why ${item.kind}`, detail: item.why, autoDismissMs: 30_000 });
      break;
    }
    case "ignore": {
      if (action.key) await call("dismiss.add", { key: action.key, url: location.href, note: action.itemId ?? "" });
      break;
    }
    case "update-memory": {
      if (action.factId) {
        const result = await call("facts.update", { id: action.factId, patch: { value: action.value ?? "", confirm: true } });
        overlay.toast({
          id: "fact-updated",
          severity: "low",
          title: result.fact ? `Memory updated: ${result.fact.label}` : "Memory not updated",
          detail: result.reason,
        });
      } else if (action.label && action.value) {
        const result = await call("facts.add", { label: action.label, value: action.value, provenance: "USER_CONFIRMED" });
        overlay.toast({
          id: "fact-added",
          severity: "low",
          title: result.fact ? `Fact saved: ${action.label} = ${action.value}` : "Fact not saved",
          detail: result.reason,
        });
      }
      facts = await tryCall("facts.list", undefined, []);
      pushState();
      break;
    }
    case "confirm-fact": {
      if (action.factId) await call("facts.confirm", { id: action.factId });
      facts = await tryCall("facts.list", undefined, []);
      pushState();
      break;
    }
    case "edit-fact":
      await call("ui.open", { page: "dashboard" });
      break;
    case "show-versions": {
      if (!action.factId) break;
      const versions = await call("facts.versions", { factId: action.factId });
      overlay.toast({
        id: `versions-${action.factId}`,
        severity: "low",
        title: "Fact history",
        detail:
          versions.length === 0
            ? "No previous versions recorded."
            : versions.map((v) => `v${v.version}: ${v.value} — ${new Date(v.changedAt).toLocaleString()} (${v.reason})`).join("\n"),
        autoDismissMs: 40_000,
      });
      break;
    }
    case "trust-source": {
      const sources = await tryCall("sources.list", undefined, []);
      const match = sources.find((s) => action.url && s.url === action.url);
      if (match) {
        await call("sources.trust", { id: match.id, trusted: true });
        overlay.toast({ id: "trusted", severity: "low", title: `Trusted ${match.domain}`, detail: "This domain is now marked as trusted locally." });
      } else {
        overlay.toast({ id: "trusted-none", severity: "medium", title: "Source not in the local list yet", detail: "Run an audit with source checking enabled first." });
      }
      break;
    }
    case "open-url": {
      if (action.url) window.open(action.url, "_blank", "noopener,noreferrer");
      break;
    }
    case "highlight": {
      highlightInPage(action.text ?? "");
      break;
    }
    case "copy": {
      await navigator.clipboard?.writeText(action.text ?? "").catch(() => undefined);
      overlay.toast({ id: "copied", severity: "low", title: "Copied to clipboard", detail: "Nothing was sent anywhere." });
      break;
    }
    case "build-handoff": {
      const result = await call("handoff.build", { fromSite: adapter.name, toSite: "another AI" });
      handoff = { text: result.text, stats: result.stats };
      pushState();
      break;
    }
    case "insert-context": {
      const composer = currentComposer();
      const insert = insertIntoComposer(composer, action.text ?? handoff?.text ?? "");
      overlay.toast({
        id: "inserted",
        severity: insert.ok ? "low" : "medium",
        title: insert.ok ? "Context inserted into the composer" : "Could not insert context",
        detail: insert.ok
          ? `Method: ${insert.method}. Review the text and send it yourself — AI Guard never sends messages for you.`
          : insert.reason ?? "The composer was not found on this page.",
      });
      break;
    }
    case "set-policy": {
      if (!action.policyName || !action.policy) break;
      settings = await call("settings.set", { [action.policyName]: action.policy });
      pushState();
      break;
    }
    case "set-audit-mode": {
      if (!action.mode) break;
      settings = await call("settings.set", { auditMode: action.mode, autoAudit: action.mode !== "off" });
      pushState();
      break;
    }
    case "open-dashboard":
      await call("ui.open", { page: "dashboard" });
      break;
    case "open-settings":
      await call("ui.open", { page: "settings" });
      break;
    case "open-privacy":
      await call("ui.open", { page: "privacy" });
      break;
    case "remove-secrets": {
      const composer = currentComposer();
      const text = readComposer(composer);
      const verdict = checkPrivacy(text, "warn");
      if (verdict.hits.hits.length > 0) insertIntoComposer(composer, redactText(text, verdict.hits.hits).text);
      break;
    }
    default:
      break;
  }
}

function findItem(itemId: string): CheckItem | null {
  if (!lastAudit) return null;
  for (const section of lastAudit.sections) {
    const found = section.items.find((item) => item.id === itemId);
    if (found) return found;
  }
  return null;
}

function highlightInPage(text: string): void {
  const needle = text.replace(/\s+/g, " ").trim().slice(0, 120);
  if (needle.length < 8) return;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    const value = node.nodeValue ?? "";
    const index = value.indexOf(needle);
    if (index >= 0 && node.parentElement) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, Math.min(value.length, index + needle.length));
      const mark = document.createElement("mark");
      mark.className = "ag-hl";
      try {
        range.surroundContents(mark);
        mark.scrollIntoView({ block: "center", behavior: "smooth" });
        setTimeout(() => {
          const parent = mark.parentNode;
          if (!parent) return;
          parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
          parent.normalize();
        }, 6000);
      } catch {
        /* ranges spanning elements cannot be wrapped — ignore */
      }
      return;
    }
    node = walker.nextNode();
  }
}

function pushState(): void {
  overlay.setState({
    siteName: adapter.name,
    adapterNote: adapter.note,
    adapterFailed: false,
    generic: adapter.generic,
    enabled: true,
    busy,
    audit: lastAudit,
    lastAuditAt,
    facts,
    handoff,
    policies: {
      privacyGuard: settings?.privacyGuard ?? "warn",
      injectionShield: settings?.injectionShield ?? "warn",
      dangerousActionGuard: settings?.dangerousActionGuard ?? "warn",
      auditMode: settings?.auditMode ?? (settings?.autoAudit === false ? "off" : "smart"),
    },
    stats,
  });
}

/* --------------------------- content-script API --------------------------- */

chrome?.runtime?.onMessage?.addListener((message: unknown, _sender, sendResponse: (response: unknown) => void) => {
  const request = message as { type?: string; payload?: unknown } | null;
  if (!request?.type?.startsWith("content.")) return false;
  void (async () => {
    try {
      switch (request.type) {
        case "content.ping":
        case "content.getStatus":
          sendResponse({
            ok: true,
            data: {
              adapterId: adapter.id,
              adapterName: adapter.name,
              generic: adapter.generic,
              capabilities: adapter.capabilities(document),
              enabled: true,
              responseCount: watcher?.list().length ?? 0,
              lastAuditVerdict: lastAudit?.verdict ?? null,
              lastAuditAt,
            },
          });
          break;
        case "content.auditNow": {
          const latest = watcher?.latest() ?? null;
          if (latest) await runAudit(latest.text, latest);
          sendResponse({ ok: true, data: { audit: lastAudit } });
          break;
        }
        case "content.insertText": {
          const payload = request.payload as { text?: string } | undefined;
          const result = insertIntoComposer(currentComposer(), payload?.text ?? "");
          sendResponse({ ok: result.ok, data: result, error: result.reason });
          break;
        }
        case "content.scanSelection": {
          const selection = window.getSelection()?.toString() ?? "";
          const payload = request.payload as { mode?: string } | undefined;
          if (payload?.mode === "injection") sendResponse({ ok: true, data: checkInjection(selection, "warn").hits.report });
          else if (payload?.mode === "privacy") sendResponse({ ok: true, data: checkPrivacy(selection, "warn").hits });
          else if (payload?.mode === "danger") sendResponse({ ok: true, data: scanForDangerousActions(selection) });
          else sendResponse({ ok: true, data: { selection, actions: detectActionClaims(selection) } });
          break;
        }
        case "content.highlight": {
          const payload = request.payload as { text?: string } | undefined;
          highlightInPage(payload?.text ?? "");
          sendResponse({ ok: true, data: { highlighted: true } });
          break;
        }
        case "content.setEnabled": {
          const payload = request.payload as { enabled?: boolean } | undefined;
          if (payload?.enabled === false) watcher?.stop();
          else watcher?.start();
          sendResponse({ ok: true, data: { enabled: payload?.enabled !== false } });
          break;
        }
        default:
          sendResponse({ ok: false, error: `Unknown content request: ${request.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : "content request failed" });
    }
  })();
  return true;
});

/* --------------------------------- start ---------------------------------- */

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void boot(), { once: true });
} else {
  void boot();
}
