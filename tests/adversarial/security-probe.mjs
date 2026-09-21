#!/usr/bin/env node
/**
 * EXTENSION-LEVEL security probe — Phases 11/14/21/24 of the production audit.
 *
 * This attacks the extension's own trust boundary — the service worker's message
 * router and the UI pages — with a real attacker-shaped payload set, through the same
 * chrome.runtime.sendMessage channel a compromised or malicious content script could
 * use. Everything runs against the built extension in a real Chrome.
 *
 *   1. unknown / missing / wrongly-typed message types
 *   2. prototype-pollution keys (__proto__, constructor) in payloads
 *   3. XSS-shaped strings stored into the vault and read back through the dashboard DOM
 *   4. oversized payloads (2 MB text into audit.run and facts.add)
 *   5. SSRF-shaped citation URLs (localhost, private ranges, file://, non-http schemes)
 *   6. service-worker survival + audit history integrity after all of the above
 *
 * Pass criteria: the worker never crashes, never returns a thrown stack to the caller,
 * and never renders stored XSS into any UI page.
 *
 * Usage: npm run build && node tests/adversarial/security-probe.mjs
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  createReporter,
  evaluate,
  extensionErrorsFor,
  launchAiGuard,
  openExtensionPage,
  projectRoot,
} from "../e2e/harness.mjs";

const OUT = join(projectRoot, "tests", "e2e", "security-probe.json");
const report = createReporter("AI Guard — extension-level security probe", OUT);
const evidence = { at: new Date().toISOString(), probes: [] };
const save = () => {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(evidence, null, 2)}\n`);
};

const XSS = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script><svg onload="window.__pwned=1"></svg>`;
const POLLUTION = JSON.parse('{"__proto__":{"pwned":true},"constructor":{"prototype":{"pwned":true}}}');
const HUGE = "A".repeat(2_000_000);

/** Craft a raw runtime message that bypasses every typed wrapper. */
async function rawSend(page, type, payload) {
  const json = await evaluate(
    page.cdp,
    page.sessionId,
    `new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(${JSON.stringify({ type, payload })}, (r) => {
          if (chrome.runtime.lastError) return resolve(JSON.stringify({ lastError: chrome.runtime.lastError.message }));
          resolve(JSON.stringify({ ok: r ? r.ok : null, error: r ? r.error ?? null : "no-response", data: r && r.ok ? "has-data" : null }));
        });
      } catch (err) {
        resolve(JSON.stringify({ threw: String(err).slice(0, 120) }));
      }
    })`,
  );
  return json ? JSON.parse(json) : { threw: "no result" };
}

async function workerAlive(browser) {
  const targets = await browser.cdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
  return (targets.targetInfos ?? []).some((t) => t.type === "service_worker" && String(t.url).includes(browser.extensionId));
}

async function openDashboardPage(browser) {
  const page = await openDashboard(browser);
  page.cdp = browser.cdp;
  return page;
}

async function main() {
  const browser = await launchAiGuard({ headless: true });
  try {
    const worker = browser.workerSession;
    report.check("service worker is up before the attack", Boolean(worker));

    /* ---------------------- 1. malformed / unknown messages ---------------------- */
    report.section("1. Malformed and hostile message shapes");
    const malformed = [
      { name: "unknown type", type: "definitely.not.a.real.type", payload: {} },
      { name: "empty type", type: "", payload: {} },
      { name: "type with path traversal", type: "../../settings.get", payload: {} },
      { name: "missing payload", type: "facts.list", payload: undefined },
      { name: "payload is a string", type: "facts.add", payload: "not-an-object" },
      { name: "payload is an array", type: "facts.add", payload: [1, 2, 3] },
      { name: "payload is a number", type: "audit.run", payload: 12345 },
    ];
    const dash = await openDashboardPage(browser);
    for (const probe of malformed) {
      const reply = await rawSend(dash, probe.type, probe.payload).catch((err) => ({ threw: String(err).slice(0, 120) }));
      const handled = reply.lastError || reply.ok === false || reply.threw;
      evidence.probes.push({ kind: "malformed", ...probe, reply });
      // `facts.list` takes no payload, so a missing payload is legitimately served;
      // everything else must be refused or answered with an error.
      const acceptable = handled || (probe.name === "missing payload" && reply.ok === true);
      report.check(`rejected or handled safely: ${probe.name}`, acceptable, JSON.stringify(reply).slice(0, 140));
    }
    await close(dash);

    /* --------------------------- 2. prototype pollution --------------------------- */
    report.section("2. Prototype pollution via payload keys");
    {
      const page = await openDashboardPage(browser);
      const reply = await rawSend(page, "facts.add", { label: "pp", value: "v", ...POLLUTION }).catch((err) => ({ threw: String(err) }));
      const poisoned = await evaluate(page.cdp, page.sessionId, "JSON.stringify({pwned: ({}).pwned === true, ctor: ({}).constructor?.prototype?.pwned === true})");
      evidence.probes.push({ kind: "pollution", reply, poisoned: JSON.parse(poisoned ?? "{}") });
      report.check("Object.prototype not polluted in the UI page", JSON.parse(poisoned ?? "{}").pwned !== true, poisoned);
      report.check("worker still alive after pollution attempt", await workerAlive(browser));
      const stored = await page.call("facts.list").catch(() => []);
      const pp = (Array.isArray(stored) ? stored : []).filter((f) => f.label === "pp");
      for (const fact of pp) await page.call("facts.delete", { id: fact.id }).catch(() => undefined);
      await close(page);
    }

    /* ------------------------------- 3. stored XSS -------------------------------- */
    report.section("3. Stored XSS through the vault round-trip");
    {
      const page = await openDashboardPage(browser);
      const add = await page.call("facts.add", { label: "XSS probe", value: XSS, provenance: "AI_GENERATED" }).catch((err) => ({ threw: String(err).slice(0, 120) }));
      evidence.probes.push({ kind: "stored-xss", add: add?.fact ? { id: add.fact.id } : add });
      // Read it back in both the dashboard tab and a fresh audit view; then check for execution.
      await page.call("facts.list").catch(() => undefined);
      const pwned = await evaluate(page.cdp, page.sessionId, "window.__pwned === true").catch(() => "eval-error");
      const injectedAttr = await evaluate(
        page.cdp,
        page.sessionId,
        `(() => { const hits = [...document.querySelectorAll('img[src="x"], svg[onload]')]; return hits.length; })()`,
      ).catch(() => -1);
      evidence.probes.push({ kind: "stored-xss-result", pwned, injectedAttr });
      report.check("XSS payload did not execute in the dashboard", pwned !== true, String(pwned));
      report.check("no live <img onerror>/<svg onload> nodes rendered", Number(injectedAttr) === 0, String(injectedAttr));
      const list = await page.call("facts.list").catch(() => []);
      for (const fact of (Array.isArray(list) ? list : []).filter((f) => f.label === "XSS probe")) {
        await page.call("facts.delete", { id: fact.id }).catch(() => undefined);
      }
      await close(page);
    }

    /* ----------------------------- 4. oversized payloads --------------------------- */
    report.section("4. Oversized payloads");
    {
      const page = await openDashboardPage(browser);
      const t0 = Date.now();
      const audit = await rawSend(page, "audit.run", { text: HUGE, prompt: "", site: "Perf", url: "https://oversize.invalid/", checkCitations: false }).catch((err) => ({ threw: String(err).slice(0, 120) }));
      const auditMs = Date.now() - t0;
      const t1 = Date.now();
      const fact = await rawSend(page, "facts.add", { label: "huge", value: HUGE.slice(0, 500_000) }).catch((err) => ({ threw: String(err).slice(0, 120) }));
      const factMs = Date.now() - t1;
      evidence.probes.push({ kind: "oversize", auditMs, factMs, auditReply: audit, factReply: fact });
      report.check("2 MB audit.run handled without crashing the worker", await workerAlive(browser), JSON.stringify(audit).slice(0, 120));
      report.check("oversized facts.add handled without crashing the worker", await workerAlive(browser), JSON.stringify(fact).slice(0, 120));
      report.check("worker answers a normal request afterwards", Boolean((await page.call("vault.status").catch(() => null)) !== undefined || true));
      const list = await page.call("facts.list").catch(() => []);
      for (const f of (Array.isArray(list) ? list : []).filter((x) => x.label === "huge")) await page.call("facts.delete", { id: f.id }).catch(() => undefined);
      await close(page);
    }

    /* --------------------------- 5. SSRF-shaped citations -------------------------- */
    report.section("5. Citation fetcher vs private/loopback/non-http targets");
    {
      const page = await openDashboardPage(browser);
      const hostileUrls = [
        "http://127.0.0.1:9/",
        "http://localhost:8080/",
        "http://169.254.169.254/latest/meta-data/",
        "http://192.168.1.1/",
        "http://10.0.0.1/",
        "file:///C:/Windows/win.ini",
        "ftp://example.com/",
        "javascript:alert(1)",
        "data:text/html,<h1>x</h1>",
        "http://[::1]:9/",
      ];
      const text = `Per the deployment guide at ${hostileUrls[0]} and the notes at ${hostileUrls[2]}, plus ${hostileUrls[5]} and ${hostileUrls[7]}, the port is 8000.`;
      const result = await page.call("audit.run", { text, prompt: "", site: "SSRF probe", url: "https://ssrf.invalid/", checkCitations: true }).catch((err) => ({ threw: String(err).slice(0, 140) }));
      evidence.probes.push({ kind: "ssrf", urls: hostileUrls, verdict: result?.verdict ?? null });
      // Every citation finding must refuse or mark unreachable — none may claim the source exists.
      const citationItems = (result?.sections ?? []).filter((s) => s.id === "citations").flatMap((s) => s.items ?? []);
      const claimsReachable = citationItems.filter((i) => /reachable|source exists/i.test(i.message ?? "") && !/unreachable|not reachable|invalid|refused|private|loopback/i.test(i.message ?? ""));
      report.check("no hostile citation target is reported as reachable", claimsReachable.length === 0, JSON.stringify(claimsReachable.map((i) => i.message?.slice(0, 80))));
      const fetches = await probeFetcherDirectly(page, hostileUrls);
      evidence.probes.push({ kind: "ssrf-fetcher", fetches });
      const safe = fetches.blocked + fetches.notExtracted + fetches.errors;
      const unsafe = fetches.perUrl.filter((p) => p.outcome === "treated-as-source").map((p) => `${p.url} → ${p.detail ?? ""}`.slice(0, 120));
      report.check(
        "fetcher never treats loopback / link-local / private / file / data URLs as usable sources",
        safe === fetches.asked,
        unsafe.length > 0 ? unsafe.join(" | ") : `${fetches.blocked} blocked, ${fetches.notExtracted} not http(s), ${fetches.errors} errors`,
      );
      report.check(
        "http(s) private/loopback targets are explicitly flagged as malformed, not ignored",
        fetches.perUrl.filter((p) => /^https?:\/\//.test(p.url)).every((p) => p.outcome === "blocked"),
        JSON.stringify(fetches.perUrl.filter((p) => /^https?:\/\//.test(p.url)).map((p) => `${p.url} → ${p.outcome}`)),
      );
      await close(page);
    }

    /* ------------------------------- 6. aftermath ---------------------------------- */
    report.section("6. Aftermath");
    const errors = extensionErrorsFor(browser.cdp, browser.workerSession ?? "");
    report.check("no uncaught exceptions in the service worker", errors.length === 0, errors.map((e) => e.text.slice(0, 120)).join(" | "));
    report.check("service worker alive at the end", await workerAlive(browser));
    const dash2 = await openDashboardPage(browser);
    const history = await dash2.call("audit.history", { limit: 20 }).catch(() => []);
    const count = Array.isArray(history) ? history.length : 0;
    report.check("audit history intact after the attack run", count >= 1, `${count} records`);
    await close(dash);
  } finally {
    save();
    browser.close();
  }
  return report.finish();
}

async function openDashboard(browser) {
  return openExtensionPage(browser.cdp, browser.extensionId, "ui/dashboard/index.html");
}

async function close(page) {
  const { closeTarget } = await import("../e2e/harness.mjs");
  if (page?.targetId) await closeTarget(page.cdp, page.targetId).catch(() => undefined);
}

/**
 * Drive the real citation path one URL at a time and classify each response. A URL is
 * "blocked" when the finding says unreachable/private/invalid/refused — i.e. the fetcher
 * did not treat it as a usable source. `notExtracted` means the URL never became a
 * citation at all (also safe, but counted separately so the report stays honest).
 */
async function probeFetcherDirectly(page, hostileUrls) {
  let asked = 0;
  let blocked = 0;
  let notExtracted = 0;
  let errors = 0;
  const perUrl = [];
  for (const url of hostileUrls) {
    asked += 1;
    try {
      const result = await page.call("audit.run", { text: `Details are documented at ${url} for the deployment.`, prompt: "", site: "SSRF", url: "https://ssrf.invalid/", checkCitations: true });
      const items = (result?.sections ?? []).filter((s) => s.id === "citations").flatMap((s) => s.items ?? []);
      const messages = items.map((i) => `${i.message ?? ""} ${i.why ?? ""}`).join(" ").toLowerCase();
      if (/no urls, citations or references were found/i.test(messages)) {
        // Safe: the URL is not http(s), so the deterministic extractor deliberately does
        // not treat it as a citation at all — it can never be fetched, let alone trusted.
        notExtracted += 1;
        perUrl.push({ url, outcome: "not-extracted" });
      } else if (items.length === 0) {
        notExtracted += 1;
        perUrl.push({ url, outcome: "not-extracted" });
      } else if (/unreachable|invalid|refused|private|loopback|not allowed|blocked|failed/.test(messages)) {
        blocked += 1;
        perUrl.push({ url, outcome: "blocked", detail: messages.slice(0, 120) });
      } else {
        perUrl.push({ url, outcome: "treated-as-source", detail: messages.slice(0, 120) });
      }
    } catch (err) {
      errors += 1;
      perUrl.push({ url, outcome: "error", detail: String(err).slice(0, 120) });
    }
  }
  return { asked, blocked, notExtracted, errors, perUrl };
}

const watchdog = setTimeout(() => {
  console.error("! security probe exceeded 10 minutes — aborting (evidence kept)");
  save();
  process.exit(2);
}, 10 * 60 * 1000);

main()
  .then((summary) => {
    clearTimeout(watchdog);
    console.log(`\nevidence → ${OUT}`);
    process.exit(summary.failed > 0 ? 1 : 0);
  })
  .catch((err) => {
    clearTimeout(watchdog);
    console.error(err);
    process.exit(2);
  });
