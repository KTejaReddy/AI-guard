#!/usr/bin/env node
/**
 * End-to-end test: load the *built* extension into a real Chromium browser and
 * exercise it through the browser's own DevTools Protocol.
 *
 * What it proves (not simulated — the real unpacked extension, real IndexedDB,
 * real service worker, real content script, real messaging):
 *   1. Chrome accepts the built dist/ folder as a Manifest V3 extension.
 *   2. The background service worker starts and answers real API calls.
 *   3. The vault / audit / requirement-lock / token-optimizer flows work through
 *      chrome.runtime messaging, and the results are persisted.
 *   4. The content script injects on chatgpt.com, the ChatGPT adapter detects the
 *      assistant turn, and an audit runs automatically and renders a badge.
 *   5. A page whose DOM no longer matches the adapter degrades gracefully: the
 *      extension keeps working and reports adapterFailed instead of breaking.
 *
 * No browser-automation dependency is required: the harness drives the DevTools
 * Protocol directly over Node's built-in WebSocket. Chrome is discovered from
 * CHROME_PATH, the Puppeteer browser cache, or the standard install locations.
 *
 *   node tests/e2e/run-e2e.mjs            # uses dist/ (run `npm run build` first)
 *   CHROME_PATH=/path/to/chrome node tests/e2e/run-e2e.mjs
 *
 * Exit codes: 0 = all checks passed, 1 = a check failed, 2 = no Chrome available.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const dist = join(root, "dist");
const results = [];
const consoleErrors = [];
let passed = 0;

/* ------------------------------- assertions ------------------------------- */

function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  if (ok) passed++;
  results.push({ name, ok, detail: String(detail).slice(0, 400) });
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  return ok;
}

function section(title) {
  console.log(`\n${title}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(fn, { timeoutMs = 20_000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(intervalMs);
  }
  return null;
}

/* --------------------------------- Chrome --------------------------------- */

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);

  const cache = join(homedir(), ".cache", "puppeteer", "chrome");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      for (const rel of [
        ["chrome-win64", "chrome.exe"],
        ["chrome-linux64", "chrome"],
        ["chrome-headless-shell-linux64", "chrome-headless-shell"],
        ["mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
      ]) {
        candidates.push(join(cache, dir, ...rel));
      }
    }
  }

  candidates.push(
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  );
  return candidates.find((path) => path && existsSync(path)) ?? null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * Chrome derives the id of an unpacked extension from the SHA-256 of its absolute
 * path (first 16 bytes, each nibble mapped to a–p). Used only as a fallback when
 * the service-worker target is not listed.
 */
function unpackedExtensionId(path) {
  const digest = createHash("sha256").update(path, "utf8").digest("hex").slice(0, 32);
  return Array.from(digest, (nibble) => String.fromCharCode(97 + parseInt(nibble, 16))).join("");
}

/* ------------------------------ CDP transport ----------------------------- */

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    socket.addEventListener("message", (event) => this.onMessage(event.data));
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
    return new Cdp(socket);
  }

  on(method, handler) {
    const list = this.listeners.get(method) ?? [];
    list.push(handler);
    this.listeners.set(method, list);
  }

  onMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id && this.pending.has(message.id)) {
      const { resolve, reject } = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
      else resolve(message.result ?? {});
      return;
    }
    if (message.method) {
      for (const handler of this.listeners.get(message.method) ?? []) handler(message.params ?? {}, message.sessionId);
      for (const handler of this.listeners.get("*") ?? []) handler(message);
      if (message.method === "Runtime.exceptionThrown") {
        const text = message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text;
        consoleErrors.push(String(text).slice(0, 300));
      }
    }
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 30_000);
    }).catch((err) => {
      throw err;
    });
  }

  close() {
    try {
      this.socket.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Execution contexts, keyed by session.
 *
 * `Runtime.evaluate` without a contextId can land on an unrelated context (for
 * example an about:blank context or a content script's isolated world), so the
 * harness tracks the contexts Chrome reports and always evaluates in an explicit
 * one: the main world of an extension/page target, or the worker's own context.
 */
const contextsBySession = new Map();

function trackContext(cdp, sessionId) {
  if (contextsBySession.has(sessionId)) return;
  const map = new Map();
  contextsBySession.set(sessionId, map);
  cdp.on("Runtime.executionContextCreated", (params, eventSession) => {
    if (eventSession !== sessionId || !params.context) return;
    map.set(params.context.id, {
      id: params.context.id,
      origin: params.context.origin ?? "",
      isDefault: params.context.auxData?.isDefault === true,
    });
  });
  cdp.on("Runtime.executionContextDestroyed", (params, eventSession) => {
    if (eventSession !== sessionId) return;
    map.delete(params.executionContextId);
  });
}

/** The most recently created main-world context of a target. */
function contextIdFor(sessionId) {
  const list = [...(contextsBySession.get(sessionId)?.values() ?? [])];
  const defaults = list.filter((c) => c.isDefault);
  const pool = defaults.length > 0 ? defaults : list;
  return pool.sort((a, b) => b.id - a.id)[0]?.id;
}

async function waitForContext(sessionId, timeoutMs = 4_000) {
  const found = await until(() => contextIdFor(sessionId), { timeoutMs, intervalMs: 100 });
  return found ?? undefined;
}

async function evaluate(cdp, sessionId, expression, options = {}) {
  const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
  const contextId = contextIdFor(sessionId) ?? (await waitForContext(sessionId));
  if (contextId !== undefined) params.contextId = contextId;
  try {
    const result = await cdp.send("Runtime.evaluate", params, sessionId);
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(details.exception?.description ?? details.text ?? "evaluation failed");
    }
    return result.result?.value;
  } catch (err) {
    // A navigation destroys the context; resolve a fresh one and try once more.
    if (options.retry !== false && /context/i.test(String(err?.message ?? err))) {
      await sleep(300);
      return evaluate(cdp, sessionId, expression, { retry: false });
    }
    throw err;
  }
}

/* -------------------------------- fixtures -------------------------------- */

const CHATGPT_FIXTURE = `<!doctype html>
<html><head><meta charset="utf-8"><title>ChatGPT</title></head>
<body>
  <div id="thread">
    <article data-testid="conversation-turn-1">
      <div data-message-author-role="user"><div>How do I configure MySQL?</div></div>
    </article>
    <article data-testid="conversation-turn-2">
      <div data-message-author-role="assistant">
        <div class="markdown">Your application uses MongoDB for persistence, so configure the connection URI accordingly before you deploy it to production.</div>
        <button data-testid="copy-turn-action-button">Copy</button>
      </div>
    </article>
  </div>
  <form>
    <div id="prompt-textarea" contenteditable="true" role="textbox"></div>
    <button data-testid="send-button">Send</button>
  </form>
</body></html>`;

/** A page on the same host whose DOM no longer matches the ChatGPT adapter. */
const CHANGED_DOM_FIXTURE = `<!doctype html>
<html><head><meta charset="utf-8"><title>ChatGPT</title></head>
<body><div class="sign-in-wall"><span>Sign in to continue</span></div></body></html>`;

/* --------------------------------- runner --------------------------------- */

async function main() {
  if (!existsSync(join(dist, "manifest.json"))) {
    console.error("dist/manifest.json not found — run `npm run build` first.");
    return 1;
  }
  const chromePath = findChrome();
  if (!chromePath) {
    console.error("No Chrome/Chromium binary found. Set CHROME_PATH to run the end-to-end suite.");
    return 2;
  }

  console.log(`AI Guard end-to-end run\n  chrome: ${chromePath}\n  dist:   ${dist}`);

  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "ai-guard-e2e-"));
  const baseArgs = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-background-networking",
    "--enable-unsafe-extension-debugging",
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    "about:blank",
  ];

  let child = spawn(chromePath, [...baseArgs, "--headless=new"], { stdio: "ignore" });
  let cdp = await connectToChrome(port);

  // Older/newer builds differ on which switches load unpacked extensions; if the
  // flag did not take effect, reload it through the Extensions CDP domain.
  let extensionId = await findExtensionId(cdp, 12_000);
  if (!extensionId && cdp) {
    extensionId = await loadUnpacked(cdp, dist);
  }
  if (!extensionId) {
    child.kill();
    cdp?.close();
    child = spawn(chromePath, baseArgs, { stdio: "ignore" }); // headed retry
    cdp = await connectToChrome(port);
    extensionId = (await findExtensionId(cdp, 12_000)) ?? (await loadUnpacked(cdp, dist));
  }
  if (!extensionId) extensionId = unpackedExtensionId(dist);

  if (!cdp) {
    console.error("Could not attach to Chrome's DevTools endpoint.");
    child.kill();
    return 1;
  }

  const cleanup = () => {
    cdp?.close();
    child.kill();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  };

  try {
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    const targets = [];
    cdp.on("Target.targetCreated", (info) => targets.push(info.targetInfo));
    cdp.on("Target.targetInfoChanged", (info) => {
      const index = targets.findIndex((t) => t.targetId === info.targetInfo.targetId);
      if (index >= 0) targets[index] = info.targetInfo;
    });

    section("1. Extension installation");
    const worker = await findAiGuardWorker(cdp, 15_000);
    check("Chrome loads the unpacked MV3 extension and starts its service worker", Boolean(worker), worker?.target?.url ?? extensionId);
    const workerSession = worker?.sessionId ?? null;
    if (worker) extensionId = worker.target.url.split("/")[2];

    if (worker) {
      const manifest = JSON.parse(await evaluate(cdp, worker.sessionId, "JSON.stringify(chrome.runtime.getManifest())"));
      check("background service worker answers chrome.runtime", manifest.manifest_version === 3, `version ${manifest.version ?? "?"}`);
      check("manifest declares no invasive API permissions", !(manifest.permissions ?? []).some((p) => ["webRequestBlocking", "cookies", "history", "bookmarks", "downloads"].includes(p)), (manifest.permissions ?? []).join(","));
      check("manifest registers the content script for the supported AI hosts", (manifest.content_scripts?.[0]?.matches ?? []).length >= 8, `${(manifest.content_scripts?.[0]?.matches ?? []).length} host patterns`);
    }

    /* ------------------------- extension UI + messaging ------------------------ */
    section("2. Dashboard, vault, audits and statistics (extension pages)");

    const dashboard = await cdp.send("Target.createTarget", { url: `chrome-extension://${extensionId}/ui/dashboard/index.html` });
    const dashSession = (await cdp.send("Target.attachToTarget", { targetId: dashboard.targetId, flatten: true })).sessionId;
    trackContext(cdp, dashSession);
    await cdp.send("Runtime.enable", {}, dashSession);
    await cdp.send("Page.enable", {}, dashSession);

    const uiReady = await until(async () => {
      const text = await evaluate(cdp, dashSession, "document.body.innerText.length");
      return text > 40 ? text : null;
    });
    check("dashboard page loads and renders", uiReady, `rendered characters: ${uiReady}`);
    const probe = await until(async () => {
      const json = await evaluate(
        cdp,
        dashSession,
        `JSON.stringify({ href: location.href, title: document.title, chrome: typeof chrome, runtime: typeof chrome?.runtime, text: document.body.innerText.slice(0, 80) })`,
      );
      return json ?? null;
    }, { timeoutMs: 10_000 });
    check("dashboard runs with the extension APIs available", /"runtime":"object"/.test(String(probe)), String(probe));

    const api = `(async () => {
      const send = (type, payload) => new Promise((resolve, reject) =>
        chrome.runtime.sendMessage({ type, payload }, (response) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          if (!response || !response.ok) return reject(new Error(response?.error ?? "no response"));
          resolve(response.data);
        }));
      window.__aig = send;
      return "ready";
    })()`;
    await evaluate(cdp, dashSession, api);

    const call = (type, payload) => evaluate(cdp, dashSession, `window.__aig(${JSON.stringify(type)}, ${JSON.stringify(payload)}).then((d) => JSON.stringify(d))`);

    const ping = JSON.parse(await call("tab.ping", null));
    check("background router answers a real request/response round trip", ping && typeof ping.version === "string", JSON.stringify(ping));

    const settings = JSON.parse(await call("settings.get", null));
    check("settings.get returns stored settings", typeof settings.securityLevel === "string", `securityLevel=${settings.securityLevel}`);
    await call("settings.set", { autoAudit: true, securityLevel: "standard", factExpiryWarnings: true, tokenOptimizerEnabled: true });

    const added = JSON.parse(await call("facts.add", { label: "Database", value: "MySQL", category: "project", provenance: "USER_CONFIRMED", confirm: true }));
    check("facts.add stores a user-confirmed fact in IndexedDB", added.action === "created" && added.fact?.value === "MySQL", JSON.stringify(added.action));
    const facts = JSON.parse(await call("facts.list", null));
    check("facts.list reads the vault back", facts.length >= 1 && facts.some((f) => f.value === "MySQL"), `${facts.length} fact(s)`);

    const req = JSON.parse(await call("requirements.create", { label: "No paid APIs", kind: "forbid", terms: ["paid api", "paid plan"], rationale: "project must stay free" }));
    check("requirements.create stores a requirement lock", typeof req.id === "string");

    const mathAudit = JSON.parse(await call("audit.run", { text: "The total cost is 250 * 3 = 700 dollars.", prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/math" }));
    check("audit.run detects a wrong calculation with AI Guard's own arithmetic", mathAudit.counts.mathFailed === 1, JSON.stringify(mathAudit.counts));
    check("verdict escalates to ATTENTION_REQUIRED on a math mismatch", mathAudit.verdict === "ATTENTION_REQUIRED", mathAudit.verdict);
    check("no fabricated accuracy percentage anywhere in the audit result", !JSON.stringify(mathAudit).toLowerCase().includes("accuracy"), "");

    const conflictAudit = JSON.parse(await call("audit.run", { text: "Your application uses MongoDB for persistence.", prompt: "How do I configure the database?", site: "ChatGPT", url: "https://chatgpt.com/c/conflict" }));
    const contextItem = conflictAudit.sections.find((s) => s.id === "context")?.items?.[0];
    check("audit.run reports the stored-fact conflict against the live vault", conflictAudit.counts.conflicts === 1, JSON.stringify(conflictAudit.counts));
    check("conflict keeps provenance and the stored value visible", contextItem?.data?.provenance === "USER_CONFIRMED" && contextItem?.comparison === "MySQL", `${contextItem?.data?.provenance} / ${contextItem?.comparison}`);

    const reqAudit = JSON.parse(await call("audit.run", { text: "You should buy the paid API plan for this.", prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/req" }));
    check("requirement lock blocks a forbidden recommendation", reqAudit.counts.requirementFailed === 1, JSON.stringify(reqAudit.counts));

    const stats = JSON.parse(await call("stats.get", { window: "today" }));
    check("dashboard statistics come from the real local database", stats.audits >= 3, `audits=${stats.audits} conflicts=${stats.potentialConflicts} claims=${stats.claimsChecked}`);

    const optimized = JSON.parse(
      await call("optimizer.run", {
        query: "mysql database for the browser extension",
        aggressiveness: "balanced",
        blocks: [
          { id: "goal", kind: "goal", text: "Build a completely free browser extension", pinned: true },
          { id: "f1", kind: "fact", text: "Database = MySQL", provenance: "USER_CONFIRMED" },
          { id: "n1", kind: "note", text: "The extension must stay local. The extension must stay local. See https://example.com/docs/very/long/path and https://example.com/docs/very/long/path again." },
        ],
      }),
    );
    check("token optimizer produces a smaller context with a documented method", optimized.stats.before > optimized.stats.after && optimized.method === "heuristic-bpe-v1", `${optimized.stats.before} → ${optimized.stats.after} tokens (${optimized.stats.reductionPercent}% est.)`);
    check("token savings carry the estimator caveat instead of claiming exact counts", String(optimized.stats.caveat).toLowerCase().includes("approximate"), optimized.stats.caveat);

    const history = JSON.parse(await call("audit.history", { limit: 10 }));
    check("audit history is persisted locally", Array.isArray(history) && history.length >= 3, `${history.length} audit(s) stored`);

    /* ---------------------------- content script ----------------------------- */
    section("3. Content script on a chatgpt.com page (intercepted, offline)");

    const pageTarget = await cdp.send("Target.createTarget", { url: "about:blank" });
    const pageSession = (await cdp.send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true })).sessionId;
    trackContext(cdp, pageSession);
    await cdp.send("Runtime.enable", {}, pageSession);
    await cdp.send("Page.enable", {}, pageSession);

    const fixtures = new Map([
      ["https://chatgpt.com/c/e2e", CHATGPT_FIXTURE],
      ["https://chatgpt.com/c/changed-dom", CHANGED_DOM_FIXTURE],
    ]);
    const extensionWorlds = new Set();
    cdp.on("Runtime.executionContextCreated", (params, sessionId) => {
      if (sessionId !== pageSession) return;
      const origin = params.context?.origin ?? "";
      if (origin.startsWith("chrome-extension://")) extensionWorlds.add(origin);
    });
    cdp.on("Fetch.requestPaused", async (params, sessionId) => {
      if (sessionId !== pageSession) return;
      const body = fixtures.get(params.request.url);
      try {
        if (body) {
          await cdp.send(
            "Fetch.fulfillRequest",
            {
              requestId: params.requestId,
              responseCode: 200,
              responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
              body: Buffer.from(body, "utf8").toString("base64"),
            },
            sessionId,
          );
        } else {
          await cdp.send("Fetch.continueRequest", { requestId: params.requestId }, sessionId);
        }
      } catch {
        /* request already handled */
      }
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "https://chatgpt.com/*", requestStage: "Request" }] }, pageSession);

    await cdp.send("Page.navigate", { url: "https://chatgpt.com/c/e2e" }, pageSession);
    const injected = await until(() => evaluate(cdp, pageSession, "!!document.getElementById('ai-guard-root')"), { timeoutMs: 20_000 });
    check("content script injects its control into the page", injected, "no #ai-guard-root element");
    check("content script runs in an isolated extension world", extensionWorlds.size > 0, [...extensionWorlds].join(", "));

    const rootState = await until(async () => {
      const json = await evaluate(
        cdp,
        pageSession,
        `(() => { const el = document.getElementById("ai-guard-root"); return el ? JSON.stringify({ ...el.dataset }) : ""; })()`,
      );
      const state = json ? JSON.parse(json) : null;
      return state && state.verdict && state.verdict !== "none" ? state : null;
    }, { timeoutMs: 25_000 });
    check("ChatGPT adapter detected this page as ChatGPT (not the generic fallback)", rootState?.site === "ChatGPT" && rootState?.generic === "false", JSON.stringify(rootState));
    check("automatic audit produced a verdict in the page", Boolean(rootState?.verdict) && rootState.verdict !== "none", JSON.stringify(rootState));

    const badge = await until(
      () => evaluate(
        cdp,
        pageSession,
        `(() => { const b = document.querySelector('[data-message-author-role="assistant"] button[data-status]'); return b ? JSON.stringify({ text: b.textContent, status: b.dataset.status, title: b.title }) : ""; })()`,
      ),
      { timeoutMs: 15_000 },
    );
    const badgeInfo = badge ? JSON.parse(badge) : null;
    check("an audit badge is anchored to the AI answer in the page DOM", Boolean(badgeInfo), "no badge found");
    check("badge reflects the detected conflict", ["warn", "fail"].includes(badgeInfo?.status), JSON.stringify(badgeInfo));

    const pageAudit = JSON.parse(await call("audit.history", { limit: 5 }));
    const fromPage = pageAudit.find((entry) => (entry.url ?? "").includes("/c/e2e"));
    check("the in-page audit was recorded by the background worker", Boolean(fromPage), `${pageAudit.length} recent audit(s)`);
    check("the in-page audit found the stored-fact conflict", fromPage?.counts?.conflicts === 1, JSON.stringify(fromPage?.counts ?? {}));

    /* --------------------------- graceful degradation ------------------------- */
    section("4. Graceful degradation when a site changes its DOM");

    await cdp.send("Page.navigate", { url: "https://chatgpt.com/c/changed-dom" }, pageSession);
    const degraded = await until(
      () => evaluate(
        cdp,
        pageSession,
        `(() => { const el = document.getElementById("ai-guard-root"); return el && el.dataset.adapterFailed === "true" ? JSON.stringify({ ...el.dataset }) : ""; })()`,
      ),
      { timeoutMs: 25_000 },
    );
    check("extension still injects on a page the adapter cannot parse", Boolean(degraded), "no adapterFailed flag seen");
    check("adapter reports failure instead of breaking", Boolean(degraded) && JSON.parse(degraded).adapterFailed === "true", degraded || "");
    const stillAlive = await evaluate(cdp, dashSession, `window.__aig("tab.ping", null).then((d) => JSON.stringify(d))`);
    check("background worker and generic tools remain available", /"version":"[\d.]+"/.test(String(stillAlive)), stillAlive);

    section("5. Page health");
    check("no uncaught exceptions in any page during the run", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
  } finally {
    cleanup();
  }

  const total = results.length;
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length === 0 ? "E2E PASSED" : "E2E FAILED"} — ${passed}/${total} checks passed`);
  if (failed.length > 0) {
    for (const failure of failed) console.log(`  ✗ ${failure.name}${failure.detail ? ` — ${failure.detail}` : ""}`);
  }
  writeFileSync(
    join(root, "tests", "e2e", "last-run.json"),
    `${JSON.stringify({ at: new Date().toISOString(), chrome: chromePath, extensionId, passed, total, results }, null, 2)}\n`,
  );
  return failed.length === 0 ? 0 : 1;
}

async function connectToChrome(port) {
  const endpoint = await until(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (!response.ok) return null;
      const info = await response.json();
      return info.webSocketDebuggerUrl ?? null;
    } catch {
      return null;
    }
  }, { timeoutMs: 25_000, intervalMs: 300 });
  if (!endpoint) return null;
  return Cdp.connect(endpoint);
}

async function findExtensionId(cdp, timeoutMs) {
  const worker = await findAiGuardWorker(cdp, timeoutMs);
  return worker ? worker.target.url.split("/")[2] : null;
}

/**
 * Find *our* service worker.
 *
 * Chrome also runs component extensions, so targets are filtered by the bundled
 * worker path and then confirmed by asking the worker for its own manifest name.
 */
async function findAiGuardWorker(cdp, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let targetInfos = [];
    try {
      ({ targetInfos } = await cdp.send("Target.getTargets"));
    } catch {
      targetInfos = [];
    }
    const candidates = targetInfos.filter(
      (t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://") && t.url.endsWith("/background/background.js"),
    );
    for (const candidate of candidates) {
      try {
        const sessionId = (await cdp.send("Target.attachToTarget", { targetId: candidate.targetId, flatten: true })).sessionId;
        trackContext(cdp, sessionId);
        await cdp.send("Runtime.enable", {}, sessionId);
        const name = String(await evaluate(cdp, sessionId, "chrome.runtime.getManifest().name"));
        if (name.includes("AI Guard")) return { target: candidate, sessionId, name };
        await cdp.send("Runtime.disable", {}, sessionId).catch(() => undefined);
      } catch {
        /* not our worker — keep looking */
      }
    }
    await sleep(300);
  }
  return null;
}

/** Load the unpacked extension through the Extensions domain (Chrome 130+). */
async function loadUnpacked(cdp, path) {
  try {
    const result = await cdp.send("Extensions.loadUnpacked", { path });
    return result?.id ?? null;
  } catch {
    return null;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error("e2e harness error:", err);
    process.exitCode = 1;
  });
