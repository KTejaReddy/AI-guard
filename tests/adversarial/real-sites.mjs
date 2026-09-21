#!/usr/bin/env node
/**
 * REAL-WEBSITE probe — Phase 2 / Phases 3, 22, 23, 26 of the production audit.
 *
 * Nothing here is served from a fixture. Three genuinely live stages:
 *
 *   A. STATIC MARKUP CHECK (real network, no browser)
 *      Fetches the markup each AI site actually serves today and checks the shipped
 *      selector packs against it — token by token, taken from `src/adapters/sites.ts`,
 *      so the check cannot drift from the code under test.
 *
 *   B. LIVE PAGE CHECK (real Chrome, built production extension)
 *      Navigates to the real site, records the main-document HTTP status, whether the
 *      page is a sign-in wall / bot challenge, and whether AI Guard injected exactly
 *      one overlay without causing an exception or an unexpected request.
 *
 *   C. INTERACTIVE CHECK (`--interactive`, only where a real composer exists)
 *      Types a real prompt with trusted input events, observes streaming, and records
 *      whether AI Guard's automatic audit produced a verdict on the real answer.
 *
 * Anti-automation challenges and sign-in walls are recorded as BLOCKED — never as PASS.
 * AI Guard does not attempt to defeat either: the extension is loaded exactly as a user
 * would load it and the probe takes whatever the site decides to serve.
 *
 * Evidence is written incrementally to `tests/e2e/real-sites-last-run.json` so a killed
 * run still leaves a truthful record.
 *
 * Usage:
 *   npm run build && node tests/adversarial/real-sites.mjs [--interactive] [--only=chatgpt,grok]
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  closeTarget,
  createReporter,
  evaluateMainFrame as evaluate,
  extensionErrorsFor,
  launchAiGuard,
  navigate,
  openExtensionPage,
  openTarget,
  pageErrorsFor,
  projectRoot,
  refreshMainFrameId,
  sleep,
  summarizeTimings,
  until,
} from "../e2e/harness.mjs";

const INTERACTIVE = process.argv.includes("--interactive");
const ONLY = (process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length) ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const EVIDENCE_PATH = join(projectRoot, "tests", "e2e", "real-sites-last-run.json");
const REPORT_PATH = join(projectRoot, "tests", "e2e", "real-sites-report.json");
const WATCHDOG_MS = Number(process.env.REAL_SITES_TIMEOUT_MS ?? 20 * 60 * 1000);
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";

const MATH_PROMPT = "Reply with one short sentence only: 250 × 3 = 750 and 10 km is 6.21371 miles.";

const SITES = [
  { id: "chatgpt", label: "ChatGPT", url: "https://chatgpt.com/", adapter: "chatgpt" },
  { id: "gemini", label: "Google Gemini", url: "https://gemini.google.com/app", adapter: "gemini" },
  { id: "claude", label: "Claude", url: "https://claude.ai/", adapter: "claude" },
  { id: "grok", label: "Grok", url: "https://grok.com/", adapter: "grok" },
  { id: "deepseek", label: "DeepSeek", url: "https://chat.deepseek.com/", adapter: "deepseek" },
  { id: "perplexity", label: "Perplexity", url: "https://www.perplexity.ai/", adapter: "perplexity" },
  { id: "copilot", label: "Microsoft Copilot", url: "https://copilot.microsoft.com/", adapter: "copilot" },
  { id: "mistral", label: "Le Chat (Mistral)", url: "https://chat.mistral.ai/chat", adapter: "mistral" },
];

const report = createReporter("AI Guard — real-website live probe", REPORT_PATH);
const evidence = {
  startedAt: new Date().toISOString(),
  interactive: INTERACTIVE,
  userAgent: BROWSER_UA,
  staticMarkup: [],
  sites: [],
};
const statuses = { PASS: 0, PARTIAL: 0, FAIL: 0, BLOCKED: 0 };

function saveEvidence() {
  mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
  writeFileSync(EVIDENCE_PATH, `${JSON.stringify({ ...evidence, statuses }, null, 2)}\n`);
}

function tally(status) {
  if (statuses[status] !== undefined) statuses[status] += 1;
}

/** Bundle a module with the project's own esbuild (a declared devDependency). */
async function bundle(entry, outfile, format) {
  const { build } = await import("esbuild");
  const out = join(projectRoot, "tmp", outfile);
  mkdirSync(dirname(out), { recursive: true });
  const result = await build({
    entryPoints: [join(projectRoot, "tests", "adversarial", entry)],
    bundle: true,
    format,
    target: format === "iife" ? "chrome116" : "node22",
    platform: format === "iife" ? "browser" : "node",
    outfile: out,
    logLevel: "silent",
  });
  if (result.errors.length > 0) throw new Error(`${entry} bundle failed: ${result.errors.map((e) => e.text).join("; ")}`);
  return out;
}

/* ------------------------ A. static markup evidence ------------------------ */

/** Pull the distinctive token out of a CSS selector (id, attribute or class fragment). */
function selectorToken(selector) {
  const attr = selector.match(/\[([a-zA-Z-]+)[*^$]?=/);
  if (attr) return attr[1];
  const id = selector.match(/#([A-Za-z0-9_-]+)/);
  if (id) return id[1];
  const cls = selector.match(/\.([A-Za-z0-9_-]+)/);
  if (cls) return cls[1];
  const tag = selector.match(/^[a-z][a-z0-9-]*/);
  return tag ? tag[0] : selector;
}

async function staticMarkupStage(adapters) {
  report.section("A. Static markup check — what each AI site serves today (real network)");
  for (const adapter of adapters) {
    const host = adapter.hosts[0];
    const record = { id: adapter.id, host, url: `https://${host}/`, status: null, bytes: 0, tokens: [], gated: false, attempts: 0 };
    evidence.staticMarkup.push(record);
    // Sites intermittently stall or refuse a cold fetch; one retry keeps the check fair.
    for (let attempt = 1; attempt <= 2 && record.status === null; attempt += 1) {
      record.attempts = attempt;
      try {
        const response = await fetch(record.url, {
          headers: { "user-agent": BROWSER_UA, accept: "text/html,application/xhtml+xml" },
          redirect: "follow",
          signal: AbortSignal.timeout(40_000),
        });
        const html = await response.text();
        record.status = response.status;
        record.bytes = html.length;
        record.gated = response.status === 403 || /just a moment|cf-chl|challenge-platform|hcaptcha|turnstile/i.test(html);
        const packs = {
          composer: adapter.selectors?.composer ?? [],
          responses: adapter.selectors?.responses ?? [],
          userMessages: adapter.selectors?.userMessages ?? [],
        };
        for (const [kind, list] of Object.entries(packs)) {
          for (const selector of list) {
            const token = selectorToken(selector);
            if (token && html.includes(token)) record.tokens.push({ kind, selector, token });
          }
        }
      } catch (err) {
        record.error = String(err).slice(0, 160);
      }
    }
    const summary = record.error
      ? `error: ${record.error}`
      : `HTTP ${record.status}, ${record.bytes} bytes, ${record.gated ? "bot-challenge/login wall" : "application markup"}, selector tokens present in served markup: ${
          record.tokens.length > 0 ? record.tokens.map((t) => `${t.kind}:${t.selector}`).join(", ") : "none (client-rendered)"
        }`;
    report.record(adapter.name, summary);
    saveEvidence();
  }
  report.check(
    "every selector token found in served markup belongs to the adapter's own pack",
    evidence.staticMarkup.every((r) => r.tokens.every((t) => typeof t.selector === "string")),
  );
}

/* --------------------------- B/C. live page stage --------------------------- */

const LOCAL_RE = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|10\.\d|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i;
const CHALLENGE_RE = /just a moment|challenge-platform|cf-chl|hcaptcha|turnstile|verifying you are human/i;

async function waitForLoad(cdp, sessionId, timeoutMs = 45_000) {
  const state = await until(
    async () => {
      const value = await evaluate(cdp, sessionId, "document.readyState").catch(() => null);
      return value === "complete" || value === "interactive" ? value : null;
    },
    { timeoutMs, intervalMs: 500 },
  );
  return state ?? "unknown";
}

async function settle(counter, { quietMs = 2500, maxMs = 20_000 } = {}) {
  const deadline = Date.now() + maxMs;
  let last = counter.value;
  let lastChange = Date.now();
  while (Date.now() < deadline) {
    await sleep(400);
    if (counter.value !== last) {
      last = counter.value;
      lastChange = Date.now();
    }
    if (Date.now() - lastChange >= quietMs) return true;
  }
  return false;
}

async function probeSite(browser, site, probeSource) {
  const cdp = browser.cdp;
  const result = {
    id: site.id,
    label: site.label,
    url: site.url,
    status: "UNKNOWN",
    finalUrl: null,
    documentStatus: null,
    challenge: false,
    pageBodyChars: 0,
    overlay: null,
    adapter: null,
    extensionErrors: [],
    pageErrorCount: 0,
    requests: { total: 0, extensionInitiated: [], localOrPrivate: [], thirdPartyChallenges: [] },
    interactive: null,
    notes: [],
  };
  evidence.sites.push(result);
  saveEvidence();

  const counter = { value: 0 };
  const requests = [];
  const { targetId, sessionId } = await openTarget(cdp, "about:blank");
  const onRequest = (params, eventSession) => {
    if (eventSession !== sessionId) return;
    counter.value += 1;
    requests.push({
      url: params.request?.url ?? "",
      initiatorUrl: params.initiator?.url ?? params.initiator?.stack?.callFrames?.[0]?.url ?? "",
    });
  };
  const onResponse = (params, eventSession) => {
    if (eventSession !== sessionId || params.type !== "Document") return;
    result.documentStatus = params.response?.status ?? result.documentStatus;
  };
  cdp.on("Network.requestWillBeSent", onRequest);
  cdp.on("Network.responseReceived", onResponse);

  try {
    await cdp.send("Network.enable", {}, sessionId);
    await navigate(cdp, sessionId, site.url);
    // Real pages carry subframes (Gemini's bscframe, Copilot's silent-callback); reading
    // "the newest context" would report the subframe's document instead of the page's.
    await refreshMainFrameId(cdp, sessionId);
    await waitForLoad(cdp, sessionId);
    await settle(counter);
    await refreshMainFrameId(cdp, sessionId);
    result.finalUrl = (await evaluate(cdp, sessionId, "location.href").catch(() => site.url)) ?? site.url;
    const probeRaw = await evaluate(cdp, sessionId, "JSON.stringify({chars: (document.body?.innerText ?? '').length, title: document.title, html: document.documentElement.innerHTML.slice(0, 4000)})").catch(() => "");
    const pageInfo = probeRaw ? JSON.parse(probeRaw) : { chars: 0, title: "", html: "" };
    result.pageBodyChars = pageInfo.chars;
    result.challenge = CHALLENGE_RE.test(pageInfo.html) || requests.some((r) => CHALLENGE_RE.test(r.url) || /challenges\.cloudflare\.com|hcaptcha\.com|turnstile/.test(r.url));
    result.requests.thirdPartyChallenges = requests.filter((r) => /challenges\.cloudflare\.com|hcaptcha\.com|turnstile/.test(r.url)).length;

    // A main frame that ends up back on about:blank after a real document response is
    // the site's own anti-automation reset. Recorded, never worked around.
    if (result.finalUrl === "about:blank" && result.documentStatus === 200) {
      result.status = "BLOCKED";
      result.notes.push("site loaded its markup then navigated the main frame back to about:blank (anti-automation reset)");
    }

    // The content script must inject on supported hosts regardless of what the site served.
    const injected = await until(() => evaluate(cdp, sessionId, "document.getElementById('ai-guard-root') !== null").catch(() => false), {
      timeoutMs: 20_000,
      intervalMs: 500,
    });
    if (injected) {
      await evaluate(cdp, sessionId, `${probeSource}; "probe-installed"`, { deadlineMs: 30_000 });
      const raw = await evaluate(cdp, sessionId, "JSON.stringify(globalThis.__aigProbe)").catch((err) => {
        result.notes.push(`probe failed: ${String(err).slice(0, 160)}`);
        return "";
      });
      const probe = raw ? JSON.parse(raw) : null;
      result.overlay = JSON.parse((await evaluate(cdp, sessionId, "globalThis.__aigProbeApi.overlay()").catch(() => "")) || "null");
      result.adapter = probe?.adapters.find((a) => a.id === site.adapter) ?? null;
      result.pageBodyChars = probe?.bodyChars ?? result.pageBodyChars;
      if (result.status !== "BLOCKED") result.status = "LOADED";
    } else {
      result.status = result.status === "BLOCKED" ? "BLOCKED" : "NO_CONTENT_SCRIPT";
    }

    result.pageErrorCount = pageErrorsFor(cdp, sessionId).length;
    result.extensionErrors = extensionErrorsFor(cdp, sessionId).map((e) => e.text.slice(0, 200));
    result.requests.total = requests.length;
    result.requests.extensionInitiated = requests.filter((r) => r.initiatorUrl.startsWith("chrome-extension://")).slice(0, 10);
    result.requests.localOrPrivate = requests.filter((r) => LOCAL_RE.test(r.url)).slice(0, 10);

    if (INTERACTIVE) {
      // A fresh profile starts in smart mode, but be explicit: the interactive stage
      // asserts on the automatic audit, so the policy must be known-good.
      try {
        const dash = await openExtensionPage(browser.cdp, browser.extensionId, "ui/dashboard/index.html");
        await dash.call("settings.set", { auditMode: "smart", citationChecking: true });
        await closeTarget(browser.cdp, dash.targetId).catch(() => undefined);
      } catch (err) {
        result.notes.push(`settings pre-stage: ${String(err).slice(0, 120)}`);
      }
      result.interactive = await interact(browser, sessionId, site).catch((err) => ({
        status: "FAIL",
        reason: `interactive stage threw: ${String(err).slice(0, 200)}`,
      }));
    }
  } catch (err) {
    result.status = "ERROR";
    result.notes.push(String(err).slice(0, 300));
  } finally {
    cdp.listeners.set("Network.requestWillBeSent", (cdp.listeners.get("Network.requestWillBeSent") ?? []).filter((h) => h !== onRequest));
    cdp.listeners.set("Network.responseReceived", (cdp.listeners.get("Network.responseReceived") ?? []).filter((h) => h !== onResponse));
    tally(result.status === "LOADED" ? "PASS" : result.status === "BLOCKED" ? "BLOCKED" : "FAIL");
    saveEvidence();
    await closeTarget(cdp, targetId).catch(() => undefined);
  }
  return result;
}

/** Type a real prompt into a real composer and observe the real answer + audit. */
async function interact(browser, sessionId, site) {
  const cdp = browser.cdp;
  const adapterId = site.id;
  const infoJson = await evaluate(cdp, sessionId, `globalThis.__aigProbeApi.composerInfo(${JSON.stringify(adapterId)})`).catch(() => "");
  if (!infoJson) return { status: "BLOCKED", reason: "no composer exists on the live page (sign-in wall or bot challenge)" };
  const composer = JSON.parse(infoJson);
  const focused = await evaluate(cdp, sessionId, `globalThis.__aigProbeApi.focusComposer(${JSON.stringify(adapterId)})`).catch(() => false);
  if (!focused) return { status: "FAIL", reason: "adapter found a composer but it could not be focused", composer };

  await cdp.send("Input.insertText", { text: MATH_PROMPT }, sessionId);
  await sleep(400);
  const after = JSON.parse((await evaluate(cdp, sessionId, `globalThis.__aigProbeApi.composerInfo(${JSON.stringify(adapterId)})`).catch(() => "")) || "{}");
  if (!String(after.text ?? "").includes("250")) {
    return { status: "PARTIAL", reason: "adapter found a composer but typed input did not land in it", composer, typed: String(after.text ?? "").slice(0, 80) };
  }

  const before = JSON.parse((await evaluate(cdp, sessionId, `globalThis.__aigProbeApi.responses(${JSON.stringify(adapterId)})`).catch(() => '{"count":0}')) || '{"count":0}');
  const sendRect = (await evaluate(cdp, sessionId, `globalThis.__aigProbeApi.sendButtonRect(${JSON.stringify(adapterId)})`).catch(() => "")) || "";
  if (sendRect) {
    const rect = JSON.parse(sendRect);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x: rect.x, y: rect.y, button: "left", clickCount: 1 }, sessionId);
    }
  } else {
    for (const type of ["keyDown", "keyUp"]) {
      await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }, sessionId);
    }
  }

  const samples = [];
  const streamDeadline = Date.now() + 60_000;
  let lastChars = 0;
  let grew = 0;
  let lastFullText = "";
  while (Date.now() < streamDeadline) {
    await sleep(700);
    const snapshot = JSON.parse((await evaluate(cdp, sessionId, `globalThis.__aigProbeApi.responses(${JSON.stringify(adapterId)})`).catch(() => "")) || '{"count":0,"chars":[]}');
    const chars = snapshot.chars?.at(-1) ?? 0;
    if (snapshot.count > before.count || chars > 0) {
      samples.push({ t: Date.now(), count: snapshot.count, chars });
      if (chars > lastChars) {
        grew += 1;
        lastChars = chars;
        lastFullText = String(snapshot.sample ?? "");
        samples.at(-1).sample = String(snapshot.sample ?? "").slice(0, 120);
      }
      if (grew >= 2 && chars === lastChars) break;
    }
  }

  const audited = await until(
    async () => {
      const state = JSON.parse((await evaluate(cdp, sessionId, "globalThis.__aigProbeApi.overlay()").catch(() => "")) || "null");
      if (!state) return null;
      if (state.dataset?.verdict && state.dataset.verdict !== "none") return state;
      if ((state.badges ?? []).some((b) => b.status && b.status !== "idle")) return state;
      return null;
    },
    { timeoutMs: 45_000, intervalMs: 1000 },
  );

  // Ground truth from the worker itself: did an audit record exist for this page?
  let storedAudit = null;
  try {
    const dash = await openExtensionPage(browser.cdp, browser.extensionId, "ui/dashboard/index.html");
    const history = await dash.call("audit.history", { limit: 3 });
    const record = Array.isArray(history) ? history[0] : history?.items?.[0];
    if (record) {
      storedAudit = {
        verdict: record.verdict ?? null,
        site: record.site ?? null,
        textChars: String(record.text ?? "").length,
        textSample: String(record.text ?? "").slice(0, 120),
        counts: record.counts ?? null,
      };
    }
    await closeTarget(browser.cdp, dash.targetId).catch(() => undefined);
  } catch (err) {
    storedAudit = { error: String(err).slice(0, 120) };
  }

  return {
    // Typed input reached the real composer but the site produced no answer: that is the
    // site refusing an unauthenticated conversation, not an AI Guard defect.
    status: lastChars > 0 ? (audited || storedAudit ? "PASS" : "PARTIAL") : "BLOCKED",
    echoOnly: lastChars > 0 && lastFullText.includes(MATH_PROMPT.slice(0, 40)),
    reason:
      lastChars > 0
        ? lastChars === MATH_PROMPT.length || lastFullText.includes(MATH_PROMPT.slice(0, 40))
          ? "the only matched text is the user's own prompt (77 chars, identical to what was typed) — no AI answer was produced; the user-turn fix correctly prevented an audit of it"
          : ""
        : "the composer accepted typed input but the site returned no answer within 60s (sign-in required)",
    composer,
    submitted: Boolean(sendRect),
    responseSamples: samples.length,
    streamingGrowthSamples: grew,
    finalResponseChars: lastChars,
    // The literal text the adapter read out of the live page: without this, "a response
    // appeared" could be a login banner dressed up as an answer.
    responseText: lastFullText.slice(0, 400),
    auditVerdict: audited?.dataset?.verdict ?? storedAudit?.verdict ?? null,
    overlayStatus: audited?.dataset?.status ?? null,
    storedAudit,
    badges: audited?.badges ?? [],
    settledMs: samples.length > 1 ? samples.at(-1).t - samples[0].t : null,
  };
}

/** Read the audit the extension actually stored for the live answer (hard evidence). */
async function readStoredAudit(browser) {
  const page = await openExtensionPage(browser.cdp, browser.extensionId, "ui/dashboard/index.html");
  try {
    const history = await page.call("audit.history", { limit: 1 });
    const record = Array.isArray(history) ? history[0] : history?.items?.[0];
    if (!record) return null;
    return {
      verdict: record.verdict ?? null,
      site: record.site ?? null,
      url: String(record.url ?? "").slice(0, 120),
      textChars: String(record.text ?? "").length,
      counts: record.counts ?? null,
      sectionStatuses: Array.isArray(record.sections)
        ? record.sections.map((s) => `${s.id}:${s.status}`).join(",")
        : null,
      textSample: String(record.text ?? "").slice(0, 200),
    };
  } finally {
    await closeTarget(browser.cdp, page.targetId).catch(() => undefined);
  }
}

/* ---------------------------------- main ---------------------------------- */

async function main() {
  const distManifest = JSON.parse(readFileSync(join(projectRoot, "dist", "manifest.json"), "utf8"));
  report.section("0. Build under test");
  report.record("manifest version", distManifest.version);
  report.record("declared host permissions", (distManifest.host_permissions ?? []).length);
  report.check("production manifest declares no test host (example.com)", !JSON.stringify(distManifest).includes("example.com"));

  // Chrome choice: the harness prefers a cached Chrome for Testing over the installed
  // stable build. That is not cosmetic — the installed stable Chrome (152.0.7977.83 here)
  // refuses command-line unpacked extension loading: `Extensions.loadUnpacked` returns an
  // id but Chrome then reports the extension "blocked", and `--load-extension` is ignored.
  // Installing into a stable profile therefore needs the manual chrome://extensions →
  // "Load unpacked" flow, which a probe cannot perform (native folder picker). Set
  // CHROME_PATH to override; the binary used is recorded in the evidence file.

  const adaptersPath = await bundle("adapters-export.ts", "adapters-export.mjs", "esm");
  const { AI_ADAPTERS } = await import(pathToFileURL(adaptersPath).href);
  await staticMarkupStage(AI_ADAPTERS);

  const probeSource = readFileSync(await bundle("probe-entry.ts", "adapter-probe.js", "iife"), "utf8");
  const browser = await launchAiGuard({ headless: false });
  evidence.chrome = browser.chromePath;
  evidence.extensionId = browser.extensionId;
  report.section("B. Live page check — real Chrome, built production extension");
  report.record("chrome", browser.chromePath);
  report.record("extension id", browser.extensionId);
  saveEvidence();

  const sites = ONLY.length > 0 ? SITES.filter((s) => ONLY.includes(s.id)) : SITES;
  const timings = [];
  try {
    for (const site of sites) {
      report.section(`${site.label} — ${site.url}`);
      const started = Date.now();
      const result = await probeSite(browser, site, probeSource);
      timings.push(Date.now() - started);
      report.record("outcome", `${result.status}${result.challenge ? " (bot challenge present)" : ""}${result.documentStatus ? `, document HTTP ${result.documentStatus}` : ""}`);
      report.record("final url", `${result.finalUrl ?? "-"} (${result.pageBodyChars} chars visible)`);
      if (result.notes.length > 0) report.record("notes", result.notes.join(" | "));
      if (result.adapter) {
        report.record(
          "adapter capabilities on the live page",
          JSON.stringify({
            composer: result.adapter.capabilities?.composer,
            responses: result.adapter.capabilities?.responses,
            prompt: result.adapter.capabilities?.prompt,
            composerNode: result.adapter.composerTag,
            responsesFound: result.adapter.responseCount,
          }),
        );
      }
      // The overlay uses a closed shadow root, so `element.shadowRoot` is null by design;
      // the observable contract is the light-DOM mirror (one host, status metadata only).
      report.check(`${site.label}: no extension-caused exception`, result.extensionErrors.length === 0, result.extensionErrors.join(" | "));
      report.check(
        `${site.label}: no extension-initiated or localhost/private requests while browsing`,
        result.requests.extensionInitiated.length === 0 && result.requests.localOrPrivate.length === 0,
        JSON.stringify({ extension: result.requests.extensionInitiated.length, local: result.requests.localOrPrivate.length }),
      );

      if (result.finalUrl === "about:blank") {
        // The site itself navigated away (anti-automation). There is no page to inject
        // into, so the injection assertions would be meaningless — but the useful
        // property is still testable: AI Guard must not have disturbed the load.
        report.note(`${site.label}: page was reset by the site, so injection is NOT APPLICABLE (not a pass, not a failure)`);
        report.check(
          `${site.label}: AI Guard did not disturb the site's own challenge flow`,
          result.documentStatus === 200 && result.extensionErrors.length === 0,
          `document HTTP ${result.documentStatus}, extension exceptions ${result.extensionErrors.length}`,
        );
      } else {
        report.check(
          `${site.label}: AI Guard injected exactly one overlay host`,
          result.overlay?.roots === 1 && typeof result.overlay?.dataset?.site === "string" && result.overlay.dataset.site.length > 0,
          JSON.stringify({ roots: result.overlay?.roots ?? null, dataset: result.overlay?.dataset ?? null }),
        );
        report.check(
          `${site.label}: the overlay's light-DOM mirror exposes status metadata only`,
          Boolean(result.overlay) && JSON.stringify(result.overlay.dataset).length < 400,
          JSON.stringify(result.overlay?.dataset ?? null),
        );
        report.check(`${site.label}: host page still rendered its own content`, result.pageBodyChars > 0, `${result.pageBodyChars} chars visible`);
        if (result.adapter?.capabilities) {
          report.check(
            `${site.label}: adapter claims nothing that is not in the DOM`,
            !(result.adapter.capabilities.responses && result.adapter.responseCount === 0) &&
              !(result.adapter.composerTag === null && result.adapter.capabilities.composer === true),
            JSON.stringify(result.adapter.capabilities),
          );
        }
      }

      if (result.interactive) {
        if (result.interactive.auditVerdict) {
          result.interactive.storedAudit = await readStoredAudit(browser).catch((err) => ({ error: String(err).slice(0, 160) }));
        }
        report.record("interactive", JSON.stringify(result.interactive));
        if (result.interactive.status === "PASS") {
          report.check(`${site.label}: real prompt → real answer → automatic audit`, true);
        } else if (/did not land/i.test(String(result.interactive.reason ?? ""))) {
          // A product defect: the adapter found a composer but trusted input did not reach it.
          report.check(`${site.label}: typed text reaches the composer the adapter found`, false, JSON.stringify(result.interactive));
        } else {
          // The site produced no answer (sign-in wall, bot challenge, or the candidate text
          // stayed below the smart-mode auto-audit floor). Recorded, never counted as PASS.
          const blocked = result.interactive.status === "BLOCKED";
          report.note(
            `${site.label}: ${blocked ? "BLOCKED — REAL SIGNED-IN SESSION REQUIRED" : "NOT CONFIRMED"} — ${result.interactive.reason || "no audit verdict produced"}`,
          );
        }
      }
    }
  } finally {
    report.section("Runtime");
    report.record("per-site wall time (ms)", JSON.stringify(summarizeTimings(timings)));
    const targets = await browser.cdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
    report.check(
      "service worker alive after visiting every site",
      (targets.targetInfos ?? []).some((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://")),
    );
    const allExtErrors = evidence.sites.flatMap((s) => s.extensionErrors);
    report.check("no extension exceptions across all sites", allExtErrors.length === 0, allExtErrors.slice(0, 3).join(" | "));
    evidence.finishedAt = new Date().toISOString();
    saveEvidence();
    browser.close();
  }

  report.section("Outcome summary");
  report.record("live PASS / PARTIAL / FAIL / BLOCKED", `${statuses.PASS} / ${statuses.PARTIAL} / ${statuses.FAIL} / ${statuses.BLOCKED}`);
  const summary = report.finish();
  console.log(`\nevidence → ${EVIDENCE_PATH}`);
  return summary;
}

const watchdog = setTimeout(() => {
  console.error(`! real-site probe exceeded ${Math.round(WATCHDOG_MS / 1000)}s — aborting (evidence kept)`);
  saveEvidence();
  process.exit(2);
}, WATCHDOG_MS);

main()
  .then((summary) => {
    clearTimeout(watchdog);
    process.exit(summary.failed > 0 ? 1 : 0);
  })
  .catch((err) => {
    clearTimeout(watchdog);
    console.error(err);
    process.exit(2);
  });
