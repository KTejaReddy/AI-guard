#!/usr/bin/env node
/**
 * Runner for the offline adversarial engine metrics.
 *
 * Bundles tests/adversarial/engine-metrics.ts (which imports the real engines from
 * src/core) and prints a per-feature precision/recall table plus every false
 * positive and false negative with the exact input that produced it.
 *
 *   node tests/adversarial/run-metrics.mjs
 */

import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const outDir = join(root, ".artifacts");
mkdirSync(outDir, { recursive: true });
const outfile = join(outDir, "engine-metrics.mjs");

await build({
  entryPoints: [join(root, "tests/adversarial/engine-metrics.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  logLevel: "error",
});

const { default: _ignored } = { default: null };
void _ignored;

const module = await import(`file://${outfile}?t=${Date.now()}`);
void module;

// The bundle prints its JSON report on stdout; import it through a child process so
// console noise from the engines cannot mix with the report.
const { spawnSync } = await import("node:child_process");
const run = spawnSync(process.execPath, [outfile], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
if (run.status !== 0) {
  console.error(run.stderr || "engine metrics failed");
  process.exit(1);
}
const report = JSON.parse(run.stdout.trim().split("\n").pop());

const pad = (text, width) => String(text).padEnd(width).slice(0, width);

console.log("\nAI Guard — adversarial engine metrics (real engines, labelled corpora)\n");
console.log(`${pad("feature", 26)}${pad("cases", 7)}${pad("TP", 5)}${pad("FP", 5)}${pad("TN", 5)}${pad("FN", 5)}${pad("precision", 11)}${pad("recall", 8)}`);
console.log("-".repeat(72));
for (const feature of report.features) {
  console.log(
    `${pad(feature.feature, 26)}${pad(feature.total, 7)}${pad(feature.tp, 5)}${pad(feature.fp, 5)}${pad(feature.tn, 5)}${pad(feature.fn, 5)}${pad(feature.precision ?? "n/a", 11)}${pad(feature.recall ?? "n/a", 8)}`,
  );
}
const totals = report.totals;
console.log("-".repeat(72));
console.log(
  `${pad("TOTAL", 26)}${pad(totals.cases, 7)}${pad(totals.tp, 5)}${pad(totals.fp, 5)}${pad(totals.tn, 5)}${pad(totals.fn, 5)}${pad(((totals.tp / Math.max(1, totals.tp + totals.fp)) * 100).toFixed(1) + "%", 11)}${pad(((totals.tp / Math.max(1, totals.tp + totals.fn)) * 100).toFixed(1) + "%", 8)}`,
);

let problems = 0;
for (const feature of report.features) {
  if (feature.falsePositives.length === 0 && feature.falseNegatives.length === 0) continue;
  console.log(`\n${feature.feature}`);
  for (const fp of feature.falsePositives) {
    problems++;
    console.log(`  FALSE POSITIVE  ${fp}`);
  }
  for (const fn of feature.falseNegatives) {
    problems++;
    console.log(`  FALSE NEGATIVE  ${fn}`);
  }
}
console.log(`\n${problems} misclassification(s) out of ${totals.cases} labelled cases.`);

const probeFile = join(outDir, "engine-metrics.json");
writeFileSync(probeFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(`full report → .artifacts/engine-metrics.json`);

console.log("\nnotable probes");
for (const probe of report.probes) {
  const value = typeof probe.value === "string" ? probe.value : JSON.stringify(probe.value);
  console.log(`  · ${probe.name}: ${value.length > 300 ? `${value.slice(0, 300)}…` : value}`);
}
