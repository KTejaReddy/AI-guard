#!/usr/bin/env node
/**
 * PERFORMANCE audit — Phase 20 / Phase 21 of the production audit.
 *
 * Every number here is measured on this machine, in a real Chrome, against a real
 * website — not estimated. Three parts:
 *
 *   A. OVERHEAD ON A REAL PAGE. The same real URL is loaded twice with a fresh profile:
 *      once with the built extension and once with none. Chrome's own counters
 *      (`Performance.getMetrics`) are sampled before and after an identical observation
 *      window, so the reported overhead is a difference of two real measurements.
 *
 *   B. AUDIT LATENCY vs RESPONSE SIZE, measured end-to-end through the real background
 *      worker (`audit.run`), with citation checking disabled so the numbers are pure
 *      local-engine latency, then once more with the network path enabled.
 *
 *   C. VAULT SCALE. Facts are added through the real background handlers and the audit
 *      latency is re-measured at 100 / 1,000 / 10,000 stored facts.
 *
 * Usage: npm run build -- --test-hosts && node tests/adversarial/perf-audit.mjs [--quick]
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  closeTarget,
  createReporter,
  evaluateMainFrame as evaluate,
  launchAiGuard,
  navigate,
  openExtensionPage,
  openTarget,
  projectRoot,
  sleep,
  summarizeTimings,
  until,
} from "../e2e/harness.mjs";

const QUICK = process.argv.includes("--quick");
// `--vault-only` re-runs just stage C (used when a previous run already produced A/B).
const VAULT_ONLY = process.argv.includes("--vault-only");
const OUT = join(projectRoot, "tests", "e2e", "perf-audit.json");
const OBSERVE_MS = QUICK ? 8_000 : 20_000;
const REAL_PAGES = [
  { label: "ChatGPT (chatgpt.com)", url: "https://chatgpt.com/" },
  { label: "Copilot (copilot.microsoft.com)", url: "https://copilot.microsoft.com/" },
];

const report = createReporter("AI Guard — performance audit", null);
const evidence = { at: new Date().toISOString(), observeMs: OBSERVE_MS, overhead: [], latency: {}, vault: [], chrome: null };

function save() {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(evidence, null, 2)}\n`);
}

/* ------------------------------ A. page overhead ----------------------------- */

async function metricsOf(cdp, sessionId) {
  await cdp.send("Performance.enable", {}, sessionId).catch(() => undefined);
  const { metrics } = await cdp.send("Performance.getMetrics", {}, sessionId);
  const map = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  return {
    taskDuration: map.TaskDuration ?? 0,
    scriptDuration: map.ScriptDuration ?? 0,
    layoutDuration: map.LayoutDuration ?? 0,
    recalcStyleDuration: map.RecalcStyleDuration ?? 0,
    heapUsed: map.JSHeapUsedSize ?? 0,
    nodes: map.Nodes ?? 0,
    listeners: map.JSEventListeners ?? 0,
    layoutCount: map.LayoutCount ?? 0,
  };
}

async function measurePage(browser, url, { expectExtension }) {
  const { sessionId, targetId } = await openTarget(browser.cdp, "about:blank");
  try {
    await navigate(browser.cdp, sessionId, url);
    await until(async () => (await evaluate(browser.cdp, sessionId, "document.readyState").catch(() => null)) === "complete", { timeoutMs: 45_000 });
    await sleep(4000);
    const injected = await evaluate(browser.cdp, sessionId, "document.querySelectorAll('#ai-guard-root').length").catch(() => 0);
    const before = await metricsOf(browser.cdp, sessionId);
    await sleep(OBSERVE_MS); // identical observation window in both modes
    const after = await metricsOf(browser.cdp, sessionId);
    return {
      injected: Number(injected) || 0,
      extensionExpected: expectExtension,
      cpuMs: (after.taskDuration - before.taskDuration) * 1000,
      scriptMs: (after.scriptDuration - before.scriptDuration) * 1000,
      layoutMs: (after.layoutDuration - before.layoutDuration) * 1000,
      styleMs: (after.recalcStyleDuration - before.recalcStyleDuration) * 1000,
      heapDeltaKb: (after.heapUsed - before.heapUsed) / 1024,
      nodes: after.nodes,
      listeners: after.listeners,
      layoutCount: after.layoutCount - before.layoutCount,
      measurements: { before, after },
    };
  } finally {
    await closeTarget(browser.cdp, targetId).catch(() => undefined);
  }
}

async function overheadStage() {
  report.section("A. Overhead on real pages — extension on vs off (identical 20s window)");
  const emptyDist = mkdtempSync(join(tmpdir(), "ai-guard-no-ext-"));
  for (const page of REAL_PAGES) {
    const withExt = await launchAiGuard({ headless: true });
    const withoutExt = await launchAiGuard({ headless: true, dist: emptyDist });
    evidence.chrome = withExt.chromePath;
    try {
      const on = await measurePage(withExt, page.url, { expectExtension: true });
      const off = await measurePage(withoutExt, page.url, { expectExtension: false });
      const entry = { page: page.label, url: page.url, extensionOn: on, extensionOff: off };
      entry.delta = {
        cpuMs: +(on.cpuMs - off.cpuMs).toFixed(1),
        scriptMs: +(on.scriptMs - off.scriptMs).toFixed(1),
        layoutMs: +(on.layoutMs - off.layoutMs).toFixed(1),
        styleMs: +(on.styleMs - off.styleMs).toFixed(1),
        heapKb: +(on.heapDeltaKb - off.heapDeltaKb).toFixed(1),
        nodes: on.nodes - off.nodes,
        listeners: on.listeners - off.listeners,
      };
      entry.cpuOverheadPercent = off.cpuMs > 0 ? +(((on.cpuMs - off.cpuMs) / off.cpuMs) * 100).toFixed(1) : null;
      entry.cpuOverheadOfWallClockPercent = +((entry.delta.cpuMs / OBSERVE_MS) * 100).toFixed(2);
      evidence.overhead.push(entry);
      save();
      report.record(
        page.label,
        `extension=${on.injected} overlay host(es) — CPU ${on.cpuMs.toFixed(0)}ms vs ${off.cpuMs.toFixed(0)}ms over ${OBSERVE_MS / 1000}s ` +
          `(Δ ${entry.delta.cpuMs}ms = ${entry.cpuOverheadOfWallClockPercent}% of wall clock), script Δ ${entry.delta.scriptMs}ms, ` +
          `heap Δ ${entry.delta.heapKb}KB, DOM nodes Δ ${entry.delta.nodes}, listeners Δ ${entry.delta.listeners}`,
      );
      report.check(`${page.label}: overlay host present exactly once while measuring`, on.injected === 1, `injected=${on.injected}`);
      report.check(`${page.label}: no extension host when the extension is not loaded`, off.injected === 0, `injected=${off.injected}`);
    } finally {
      withExt.close();
      withoutExt.close();
    }
  }
}

/* ------------------------------ B. audit latency ----------------------------- */

function bodyOfSize(size) {
  const unit =
    "The application uses PostgreSQL 14 for persistence and the deployment target is Windows Server 2019. Latency stayed under 120 ms in our tests. See https://example.com/docs for details. ";
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

async function latencyStage() {
  report.section("B. Audit latency through the real background worker");
  const browser = await launchAiGuard({ headless: true });
  try {
    const page = await openExtensionPage(browser.cdp, browser.extensionId, "ui/dashboard/index.html");
    await page.call("settings.set", { citationChecking: false, auditMode: "off" });
    for (const size of [2_000, 10_000, 50_000, 200_000]) {
      const samples = [];
      for (let run = 0; run < (QUICK ? 2 : 5); run += 1) {
        const started = Date.now();
        const result = await page.call("audit.run", { text: bodyOfSize(size), prompt: "", site: "Synthetic", url: "https://perf.invalid/", checkCitations: false });
        samples.push(Date.now() - started);
        if (!result?.verdict) report.check(`audit returns a verdict at ${size} chars`, false, JSON.stringify(result).slice(0, 120));
      }
      const stats = summarizeTimings(samples);
      evidence.latency[`chars_${size}`] = stats;
      save();
      report.record(`${size.toLocaleString()} chars`, `p50 ${stats.p50} ms, p95 ${stats.p95} ms, max ${stats.max} ms (${stats.count} runs, citations off)`);
    }
    // With the network path enabled, on a small text containing one URL.
    await page.call("settings.set", { citationChecking: true });
    const noisySamples = [];
    for (let run = 0; run < (QUICK ? 1 : 3); run += 1) {
      const started = Date.now();
      await page.call("audit.run", {
        text: `The service is documented at https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods/GET and it is fast. ${bodyOfSize(1_500)}`,
        prompt: "",
        site: "Synthetic",
        url: "https://perf.invalid/",
        checkCitations: true,
      });
      noisySamples.push(Date.now() - started);
    }
    const noisy = summarizeTimings(noisySamples);
    evidence.latency.withOneCitation = noisy;
    save();
    report.record("with 1 citation fetch (real network)", `p50 ${noisy.p50} ms, max ${noisy.max} ms on ~1.5k chars`);
    await closeTarget(browser.cdp, page.targetId).catch(() => undefined);
  } finally {
    browser.close();
  }
}

/* -------------------------------- C. vault scale ------------------------------ */

async function vaultStage() {
  report.section("C. Vault scale — audit latency as stored facts grow");
  const browser = await launchAiGuard({ headless: true });
  try {
    const page = await openExtensionPage(browser.cdp, browser.extensionId, "ui/dashboard/index.html");
    await page.call("settings.set", { citationChecking: false });
    const first = await page.call("facts.list");
    if (Array.isArray(first) && first.length > 0) {
      // Start from a clean vault so the scale numbers are unambiguous.
      for (const fact of first) await page.call("facts.delete", { id: fact.id });
    }
    for (const target of [100, 1_000, 10_000]) {
      const existing = await page.call("facts.list");
      const have = Array.isArray(existing) ? existing.length : 0;
      // Seeding one fact per runtime message costs a full IndexedDB transaction each;
      // 9,000 of those take minutes. `addMany` batches them into one transaction.
      if (target - have > 0) {
        const batch = [];
        for (let i = have; i < target; i += 1) {
          batch.push({ label: `Perf fact ${i}`, value: `value-${i}`, category: "perf", provenance: "USER_CONFIRMED" });
        }
        const seeded = await page.call("facts.addMany", { facts: batch }).catch((err) => ({ threw: String(err).slice(0, 120) }));
        if (seeded?.threw) throw new Error(`facts.addMany unavailable: ${seeded.threw}`);
      }
      const listMs = [];
      for (let run = 0; run < 3; run += 1) {
        const started = Date.now();
        await page.call("facts.list");
        listMs.push(Date.now() - started);
      }
      const auditMs = [];
      for (let run = 0; run < (QUICK ? 2 : 5); run += 1) {
        const started = Date.now();
        await page.call("audit.run", { text: bodyOfSize(4_000), prompt: "", site: "Synthetic", url: "https://perf.invalid/", checkCitations: false });
        auditMs.push(Date.now() - started);
      }
      const entry = { facts: target, list: summarizeTimings(listMs), audit: summarizeTimings(auditMs) };
      evidence.vault.push(entry);
      save();
      report.record(
        `${target.toLocaleString()} facts`,
        `facts.list p50 ${entry.list.p50} ms — audit of 4k chars p50 ${entry.audit.p50} ms, p95 ${entry.audit.p95} ms, max ${entry.audit.max} ms`,
      );
    }
    await closeTarget(browser.cdp, page.targetId).catch(() => undefined);
  } finally {
    browser.close();
  }
}

const watchdog = setTimeout(() => {
  console.error("! perf audit exceeded 20 minutes — aborting (evidence kept)");
  save();
  process.exit(2);
}, 20 * 60 * 1000);

try {
  if (!VAULT_ONLY) {
    await overheadStage();
    await latencyStage();
  }
  await vaultStage();
} finally {
  clearTimeout(watchdog);
}
save();
report.finish();
console.log(`\nevidence → ${OUT}`);
