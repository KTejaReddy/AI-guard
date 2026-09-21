/**
 * Shared real-browser harness for the adversarial test suite.
 *
 * Launches a real Chrome (found automatically), loads the *built* unpacked
 * extension, and exposes the DevTools Protocol plumbing the adversarial scripts
 * need: target/session handling, execution-context bookkeeping, offline fixture
 * serving, network emulation and a result reporter.
 *
 * No browser-automation dependency: raw CDP over Node's global WebSocket.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const distDir = join(projectRoot, "dist");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(fn, { timeoutMs = 20_000, intervalMs = 250 } = {}) {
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

/* -------------------------------- reporting ------------------------------- */

export function createReporter(title, jsonPath) {
  const results = [];
  const notes = [];
  console.log(`\n${title}`);
  return {
    check(name, condition, detail = "") {
      const ok = Boolean(condition);
      results.push({ name, ok, detail: String(detail).slice(0, 500) });
      console.log(`${ok ? "  ✓" : "  ✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
      return ok;
    },
    record(name, value) {
      results.push({ name, ok: null, detail: String(value).slice(0, 500) });
      console.log(`  · ${name}: ${value}`);
      return value;
    },
    note(text) {
      notes.push(text);
      console.log(`  … ${text}`);
    },
    section(text) {
      console.log(`\n${text}`);
    },
    finish() {
      const failed = results.filter((r) => r.ok === false);
      const passed = results.filter((r) => r.ok === true).length;
      const total = passed + failed.length;
      console.log(`\n${failed.length === 0 ? "PASSED" : "FAILED"} — ${passed}/${total} assertions passed`);
      for (const failure of failed) console.log(`  ✗ ${failure.name}${failure.detail ? ` — ${failure.detail}` : ""}`);
      if (jsonPath) {
        mkdirSync(dirname(jsonPath), { recursive: true });
        writeFileSync(jsonPath, `${JSON.stringify({ at: new Date().toISOString(), title, passed, total, notes, results }, null, 2)}\n`);
      }
      return { passed, total, failed: failed.length };
    },
  };
}

/* --------------------------------- Chrome --------------------------------- */

export function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  const cache = join(homedir(), ".cache", "puppeteer", "chrome");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      candidates.push(
        join(cache, dir, "chrome-win64", "chrome.exe"),
        join(cache, dir, "chrome-linux64", "chrome"),
        join(cache, dir, "mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
      );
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

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export function unpackedExtensionId(path) {
  const digest = createHash("sha256").update(path, "utf8").digest("hex").slice(0, 32);
  return Array.from(digest, (nibble) => String.fromCharCode(97 + parseInt(nibble, 16))).join("");
}

/* ------------------------------ CDP transport ----------------------------- */

export class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.pageErrors = [];
    this.requests = [];
    /** sessionId → short target description, filled via Target.attachToTarget replies. */
    this.targetNames = new Map();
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
      const { resolve, reject, method } = this.pending.get(message.id);
      this.pending.delete(message.id);
      // Name the failing CDP call — the raw protocol error alone has the reject
      // site as its stack, which points nowhere useful.
      if (message.error) reject(new Error(`${method}: ${message.error.message} (${message.error.code})`));
      else resolve(message.result ?? {});
      return;
    }
    if (message.method) {
      if (message.method === "Target.attachedToTarget") {
        const info = message.params?.targetInfo;
        if (info && message.sessionId !== undefined) {
          this.targetNames.set(message.sessionId, `${info.type}:${String(info.url).slice(0, 80)}`);
        }
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params?.exceptionDetails;
        this.pageErrors.push({
          sessionId: message.sessionId ?? null,
          url: String(details?.url ?? details?.exception?.url ?? ""),
          text: String(details?.exception?.description ?? details?.text ?? "exception").slice(0, 300),
        });
      }
      if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") {
        this.pageErrors.push({
          sessionId: message.sessionId ?? null,
          url: String(message.params.entry.url ?? ""),
          text: String(message.params.entry.text).slice(0, 300),
        });
      }
      if (message.method === "Network.requestWillBeSent") {
        this.requests.push(message.params?.request?.url ?? "");
      }
      for (const handler of this.listeners.get(message.method) ?? []) handler(message.params ?? {}, message.sessionId);
    }
  }

  send(method, params = {}, sessionId, timeoutMs = 60_000) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.delete(id)) {
          const target = sessionId ? (this.targetNames.get(sessionId) ?? "unknown-or-flat-session") : "browser";
          reject(new Error(`CDP timeout: ${method} (session ${sessionId ?? "-"}, target ${target})`));
        }
      }, timeoutMs);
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

/* ---------------------------- execution contexts -------------------------- */

const contextsBySession = new Map();
const runtimeEnabledSessions = new Set();
/** sessionId → main frame id, learned from Page.getFrameTree (real sites use subframes). */
const mainFrameBySession = new Map();

export function trackContext(cdp, sessionId) {
  if (contextsBySession.has(sessionId)) return;
  const map = new Map();
  contextsBySession.set(sessionId, map);
  cdp.on("Runtime.executionContextCreated", (params, eventSession) => {
    if (eventSession !== sessionId || !params.context) return;
    // Delete-then-set keeps Map iteration in creation order so the newest
    // context is always last — IDs are NOT monotonic across renderer swaps.
    map.delete(params.context.id);
    map.set(params.context.id, {
      id: params.context.id,
      origin: params.context.origin ?? "",
      isDefault: params.context.auxData?.isDefault === true,
      // Frames matter on real sites: Gemini, Copilot and friends keep several frames in
      // one page, and "the newest context" is then often a subframe, not the page.
      frameId: params.context.auxData?.frameId ?? null,
    });
  });
  cdp.on("Runtime.executionContextDestroyed", (params, eventSession) => {
    if (eventSession !== sessionId) return;
    map.delete(params.executionContextId);
  });
  cdp.on("Runtime.executionContextsCleared", (_params, eventSession) => {
    if (eventSession === sessionId) map.clear();
  });
}

/** Ask Chrome to re-deliver executionContextCreated for a session (self-heal). */
export async function refreshContexts(cdp, sessionId) {
  if (!runtimeEnabledSessions.has(sessionId)) {
    await cdp.send("Runtime.enable", {}, sessionId).catch(() => undefined);
    runtimeEnabledSessions.add(sessionId);
    return;
  }
  // Runtime.disable/enable re-broadcasts every live execution context.
  await cdp.send("Runtime.disable", {}, sessionId).catch(() => undefined);
  await cdp.send("Runtime.enable", {}, sessionId).catch(() => undefined);
}

export function contextIdFor(sessionId) {
  const list = [...(contextsBySession.get(sessionId)?.values() ?? [])];
  const defaults = list.filter((c) => c.isDefault);
  const pool = defaults.length > 0 ? defaults : list;
  // Most recently created wins (Map preserves insertion order), never max ID.
  return pool.at(-1)?.id;
}

/** Remember which frame is the page's main frame (Page.getFrameTree). */
export async function refreshMainFrameId(cdp, sessionId) {
  const tree = await cdp.send("Page.getFrameTree", {}, sessionId).catch(() => null);
  const id = tree?.frameTree?.frame?.id ?? null;
  if (id) mainFrameBySession.set(sessionId, id);
  return id;
}

/** Main-frame context of a session, so real pages with subframes are read correctly. */
export async function contextIdForMainFrame(cdp, sessionId) {
  const list = [...(contextsBySession.get(sessionId)?.values() ?? [])];
  const frameIds = new Set(list.filter((c) => c.frameId).map((c) => c.frameId));
  if (frameIds.size <= 1) return contextIdFor(sessionId); // single frame: no ambiguity
  let mainFrameId = mainFrameBySession.get(sessionId);
  if (!mainFrameId) mainFrameId = await refreshMainFrameId(cdp, sessionId);
  const pool = list.filter((c) => c.isDefault && c.frameId === mainFrameId);
  return (pool.at(-1) ?? list.find((c) => c.frameId === mainFrameId))?.id ?? contextIdFor(sessionId);
}

/** Errors attributable to the extension itself (not to the host page). */
export function extensionErrorsFor(cdp, sessionId) {
  return cdp.pageErrors.filter(
    (e) => e.sessionId === sessionId && (String(e.url).startsWith("chrome-extension://") || /chrome-extension:\/\//.test(e.text)),
  );
}

/** All errors recorded for one page session, extension-caused or not. */
export function pageErrorsFor(cdp, sessionId) {
  return cdp.pageErrors.filter((e) => e.sessionId === sessionId);
}

export function extensionWorldsFor(sessionId) {
  return [...(contextsBySession.get(sessionId)?.values() ?? [])]
    .filter((c) => c.origin.startsWith("chrome-extension://"))
    .map((c) => c.origin);
}

const resolveContext = async (cdp, sessionId, options) => {
  if (options.mainFrame) return contextIdForMainFrame(cdp, sessionId);
  return contextIdFor(sessionId) ?? (await until(() => contextIdFor(sessionId), { timeoutMs: 4000, intervalMs: 100 }));
};

/** Evaluate in the page's main frame (real sites keep subframes around). */
export function evaluateMainFrame(cdp, sessionId, expression, options = {}) {
  return evaluate(cdp, sessionId, expression, { ...options, mainFrame: true });
}

export async function evaluate(cdp, sessionId, expression, options = {}) {
  const deadline = Date.now() + (options.deadlineMs ?? 10_000);
  for (;;) {
    const params = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
    const contextId = await resolveContext(cdp, sessionId, options);
    if (contextId !== undefined) params.contextId = contextId;
    try {
      const result = await cdp.send("Runtime.evaluate", params, sessionId);
      if (result.exceptionDetails) {
        const details = result.exceptionDetails;
        throw new Error(details.exception?.description ?? details.text ?? "evaluation failed");
      }
      return result.result?.value;
    } catch (err) {
      // A navigation destroys the context an in-flight evaluate targeted. Chrome
      // reports that either as "Cannot find context…" or as a plain -32602
      // "Invalid parameters" when the contextId no longer exists. Re-resolve and
      // retry until the deadline instead of crashing the whole suite. The retry
      // also re-syncs the context map from Chrome — a renderer swap can leave
      // stale entries behind, so blindly retrying with the same id would spin
      // forever. -32602 only triggers the retry when we actually passed a
      // contextId, so genuine parameter bugs still surface as errors.
      const raw = String(err?.message ?? err);
      const stale =
        /cannot find context|context with specified id|execution context/i.test(raw) ||
        (params.contextId !== undefined && raw.includes("-32602"));
      if (stale && Date.now() < deadline) {
        contextsBySession.get(sessionId)?.clear();
        await refreshContexts(cdp, sessionId).catch(() => undefined);
        await sleep(250);
        continue;
      }
      throw err;
    }
  }
}

/* --------------------------------- launch --------------------------------- */

async function connectToChrome(port) {
  const endpoint = await until(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (!response.ok) return null;
        return (await response.json()).webSocketDebuggerUrl ?? null;
      } catch {
        return null;
      }
    },
    { timeoutMs: 25_000, intervalMs: 300 },
  );
  return endpoint ? Cdp.connect(endpoint) : null;
}

export async function findAiGuardWorker(cdp, timeoutMs = 15_000) {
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
      } catch {
        /* not ours */
      }
    }
    await sleep(300);
  }
  return null;
}

export async function loadUnpacked(cdp, path) {
  try {
    return (await cdp.send("Extensions.loadUnpacked", { path }))?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Start Chrome with the built extension loaded and return a session bundle.
 * `headless: true` uses Chrome's new headless mode, which supports extensions.
 */
export async function launchAiGuard({ headless = true, extraArgs = [], dist = distDir } = {}) {
  const chromePath = findChrome();
  if (!chromePath) throw new Error("no Chrome binary found");
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "ai-guard-adv-"));
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-background-networking",
    "--enable-unsafe-extension-debugging",
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    ...(headless ? ["--headless=new"] : []),
    ...extraArgs,
    "about:blank",
  ];
  const child = spawn(chromePath, args, { stdio: "ignore" });
  const cdp = await connectToChrome(port);
  if (!cdp) {
    child.kill();
    throw new Error("could not attach to Chrome");
  }
  await cdp.send("Target.setDiscoverTargets", { discover: true });

  let worker = await findAiGuardWorker(cdp, 15_000);
  let extensionId = worker ? worker.target.url.split("/")[2] : null;
  if (!extensionId) {
    extensionId = (await loadUnpacked(cdp, dist)) ?? unpackedExtensionId(dist);
    worker = await findAiGuardWorker(cdp, 10_000);
  }

  return {
    cdp,
    chromePath,
    extensionId,
    workerSession: worker?.sessionId ?? null,
    requests: cdp.requests,
    errors: cdp.pageErrors,
    close() {
      cdp.close();
      child.kill();
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    },
  };
}

/** Create a page target and attach to it with Runtime/Page/Log enabled. */
export async function openTarget(cdp, url = "about:blank", { enableFetch = false } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url });
  const sessionId = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  trackContext(cdp, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Log.enable", {}, sessionId).catch(() => undefined);
  if (enableFetch) await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, sessionId);
  return { targetId, sessionId };
}

export async function closeTarget(cdp, targetId) {
  await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
}

/** Attach to an extension UI page (dashboard/popup/settings…) and give it an API helper. */
export async function openExtensionPage(cdp, extensionId, path) {
  const { targetId, sessionId } = await openTarget(cdp, `chrome-extension://${extensionId}/${path}`);
  await until(
    async () => {
      const ready = await evaluate(cdp, sessionId, "typeof chrome !== 'undefined' && !!chrome.runtime").catch(() => false);
      return ready || null;
    },
    { timeoutMs: 15_000 },
  );
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      window.__aig = (type, payload) => new Promise((resolve, reject) =>
        chrome.runtime.sendMessage({ type, payload }, (response) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          if (!response || !response.ok) return reject(new Error(response?.error ?? "no response"));
          resolve(response.data);
        }));
      return "ready";
    })()`,
  );
  return {
    targetId,
    sessionId,
    async call(type, payload = null) {
      const json = await evaluate(
        cdp,
        sessionId,
        `window.__aig(${JSON.stringify(type)}, ${JSON.stringify(payload)}).then((d) => JSON.stringify(d === undefined ? null : d))`,
      );
      return json === undefined ? null : JSON.parse(json);
    },
    async raw(type, payload = null) {
      return evaluate(
        cdp,
        sessionId,
        `new Promise((resolve) => chrome.runtime.sendMessage({ type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, (r) => resolve(JSON.stringify(r ?? null))))`,
      );
    },
    evaluate: (expression) => evaluate(cdp, sessionId, expression),
  };
}

/**
 * Serve offline fixtures for a page session.
 * `fixtures` maps an exact URL to `{ html }` or `{ status, body, contentType }`.
 * Use `{ html }` for the SPA-style pages the adapters are tested against.
 */
export function serveFixtures(cdp, sessionId, fixtures) {
  cdp.on("Fetch.requestPaused", async (params, eventSession) => {
    if (eventSession !== sessionId) return;
    const spec = fixtures[params.request.url];
    try {
      if (!spec) {
        await cdp.send("Fetch.continueRequest", { requestId: params.requestId }, sessionId);
        return;
      }
      if (spec.abort) {
        await cdp.send("Fetch.failRequest", { requestId: params.requestId, errorReason: spec.abort }, sessionId);
        return;
      }
      const body = spec.html ?? spec.body ?? "";
      await cdp.send(
        "Fetch.fulfillRequest",
        {
          requestId: params.requestId,
          responseCode: spec.status ?? 200,
          responseHeaders: [{ name: "Content-Type", value: spec.contentType ?? "text/html; charset=utf-8" }],
          body: Buffer.from(body, "utf8").toString("base64"),
        },
        sessionId,
      );
    } catch {
      /* already handled */
    }
  });
}

export async function navigate(cdp, sessionId, url) {
  await cdp.send("Page.navigate", { url }, sessionId);
}

export async function setOffline(cdp, sessionId, offline) {
  await cdp.send("Network.enable", {}, sessionId).catch(() => undefined);
  await cdp.send(
    "Network.emulateNetworkConditions",
    { offline, latency: 0, downloadThroughput: offline ? 0 : -1, uploadThroughput: offline ? 0 : -1 },
    sessionId,
  );
}

/** Read the light-DOM mirror AI Guard writes onto its overlay host element. */
export async function overlayState(cdp, sessionId) {
  const json = await evaluate(
    cdp,
    sessionId,
    `(() => { const el = document.getElementById("ai-guard-root"); return el ? JSON.stringify({ ...el.dataset }) : ""; })()`,
  ).catch(() => "");
  return json ? JSON.parse(json) : null;
}

export async function badges(cdp, sessionId, selector = "button[data-status]") {
  const json = await evaluate(
    cdp,
    sessionId,
    `JSON.stringify([...document.querySelectorAll(${JSON.stringify(selector)})].map((b) => ({ text: b.textContent, status: b.dataset.status, title: b.title })))`,
  ).catch(() => null);
  return json ? JSON.parse(json) : [];
}

export function summarizeTimings(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))] ?? 0;
  return {
    count: sorted.length,
    min: Math.round(sorted[0] ?? 0),
    p50: Math.round(at(0.5)),
    p95: Math.round(at(0.95)),
    max: Math.round(sorted[sorted.length - 1] ?? 0),
  };
}
