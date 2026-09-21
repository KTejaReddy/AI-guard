/**
 * AI Guard service worker.
 *
 * Owns all persistent state, performs network work (citation checks), keeps the
 * cross-AI response registry, and answers messages from content scripts and UI
 * pages. It never contacts an AI service and never uploads user data.
 */

import { route } from "./router";
import { state } from "./state";
import { registerDynamicContentScripts } from "./handlers.audit";
import { adapterForUrl } from "../adapters/registry";
import { log, setLogLevel } from "../utils/log";

const VERSION = "1.0.0";
const chromeApi = globalThis.chrome;

setLogLevel("warn");

void state()
  .init()
  .catch((err) => log.error("startup failed", err));

/* ------------------------------- messaging -------------------------------- */

chromeApi?.runtime?.onMessage?.addListener(
  (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void) => {
    const envelope = message as { type?: string; payload?: unknown } | null;
    if (!envelope || typeof envelope.type !== "string") return false;
    if (envelope.type.startsWith("content.")) return false;
    void route(envelope.type, envelope.payload, sender).then(sendResponse);
    return true;
  },
);

/* --------------------------------- lifecycle ------------------------------ */

chromeApi?.runtime?.onInstalled?.addListener((details: chrome.runtime.InstalledDetails) => {
  void (async () => {
    await state().init();
    const settings = await state().settings.get();
    if (details.reason === "install" && !settings.onboarded) {
      await chromeApi.tabs.create({ url: chromeApi.runtime.getURL("welcome/index.html") });
    }
    if (details.reason === "update") log.info(`updated to ${VERSION}`);
    const extraOrigins = settings.enabledSites.filter((s) => s.includes("://"));
    if (extraOrigins.length > 0) await registerDynamicContentScripts(extraOrigins);
  })().catch((err) => log.error("onInstalled failed", err));
});

chromeApi?.runtime?.onStartup?.addListener(() => {
  void state().init().catch(() => undefined);
});

chromeApi?.tabs?.onRemoved?.addListener((tabId: number) => {
  void state()
    .init()
    .then(() => state().responses.removeByTab(tabId))
    .catch(() => undefined);
});

/** Keep-alive port used during long citation batches (MV3 idle timeout). */
chromeApi?.runtime?.onConnect?.addListener((port: chrome.runtime.Port) => {
  if (port.name !== "ai-guard-keepalive") return;
  const timer = setInterval(() => {
    try {
      port.postMessage({ type: "ping", at: Date.now() });
    } catch {
      clearInterval(timer);
    }
  }, 20_000);
  port.onDisconnect.addListener(() => clearInterval(timer));
});

/* ------------------------------ context menu ------------------------------ */

chromeApi?.contextMenus?.onClicked?.addListener((info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => {
  if (info.menuItemId !== "ai-guard-audit-selection") return;
  const text = info.selectionText ?? "";
  if (text.length < 20) return;
  const site = tab?.url ? (adapterForUrl(tab.url)?.name ?? "browser") : "browser";
  void route(
    "audit.run",
    { text, prompt: "", site, url: tab?.url ?? "", checkCitations: true },
    { tab } as unknown as chrome.runtime.MessageSender,
  ).then(async (response) => {
    if (!response.ok) return;
    const result = response.data as { verdict: string; counts: { conflicts: number; claims: number } };
    const settings = await state().settings.get();
    if (!settings.notifications || !chromeApi.notifications) return;
    chromeApi.notifications.create(`audit-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: `AI Guard audit: ${result.verdict}`,
      message: `${result.counts.claims} claim signals, ${result.counts.conflicts} context conflicts`,
    });
  });
});

chromeApi?.runtime?.onInstalled?.addListener(() => {
  if (!chromeApi.contextMenus) return;
  chromeApi.contextMenus.removeAll(() => {
    chromeApi.contextMenus.create(
      { id: "ai-guard-audit-selection", title: "Audit selection with AI Guard", contexts: ["selection"] },
      () => void chromeApi.runtime.lastError,
    );
  });
});
