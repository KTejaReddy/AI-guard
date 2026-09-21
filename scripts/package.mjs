/**
 * Packaging.
 *
 * Zips `dist/` into `release/ai-guard-<version>.zip` (loadable as an unpacked
 * extension or uploadable to the Chrome Web Store / Edge Add-ons). Pure JavaScript
 * zip creation via fflate — no external `zip` binary required.
 */

import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
const releaseDir = join(root, "release");

if (!existsSync(dist)) {
  console.error("dist/ not found — run `npm run build` first.");
  process.exit(1);
}

function walkFiles(dir, base = dir, files = {}) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) walkFiles(full, base, files);
    else files[relative(base, full).replace(/\\/g, "/")] = new Uint8Array(readFileSync(full));
  }
  return files;
}

const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
if (manifest.manifest_version !== 3) {
  console.error("manifest_version must be 3");
  process.exit(1);
}

/* --------------------- production-release assertions ---------------------- */
// The shipped archive must never contain test-only hosts, development URLs or
// source maps. These checks run on every packaging so a wrong build variant can
// never silently become the release.
const problems = [];

// 1. No test hosts in the manifest (test-variant builds add example.com).
const matches = (manifest.content_scripts ?? []).flatMap((script) => script.matches ?? []);
const TEST_HOSTS = ["example.com", "localhost", "127.0.0.1"];
for (const pattern of matches) {
  if (TEST_HOSTS.some((host) => pattern.includes(host))) problems.push(`manifest content script matches test host: ${pattern}`);
}
for (const origin of manifest.host_permissions ?? []) {
  if (TEST_HOSTS.some((host) => origin.includes(host))) problems.push(`manifest host_permissions contains test host: ${origin}`);
}

// 2. No development URLs in any packaged file.
const DEV_URLS = [/http:\/\/localhost[:/'"\s]/, /http:\/\/127\.0\.0\.1[:/'"\s]/, /ws:\/\/localhost/];

function walkPaths(dir, base = dir, files = {}) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) walkPaths(full, base, files);
    else files[relative(base, full).replace(/\\/g, "/")] = full;
  }
  return files;
}

const distFiles = walkPaths(dist);
for (const [name, full] of Object.entries(distFiles)) {
  if (name.endsWith(".map")) problems.push(`source map file present: ${name}`);
  if (!/\.(js|mjs|html|css|json)$/.test(name)) continue;
  const text = readFileSync(full, "utf8");
  if (name.endsWith(".js") && text.includes("sourceMappingURL=")) problems.push(`source map reference in ${name}`);
  for (const re of DEV_URLS) {
    if (re.test(text)) problems.push(`development URL matching ${re} found in ${name}`);
  }
}

if (problems.length > 0) {
  console.error("production-release assertions failed:");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error("Refusing to package. Build the production variant (npm run build, no --test-hosts).\n");
  process.exit(1);
}
console.log("✓ production assertions passed (no test hosts, no dev URLs, no source maps)");

const files = walkFiles(dist);
const zipped = zipSync(files, { level: 9 });
mkdirSync(releaseDir, { recursive: true });
const outFile = join(releaseDir, `ai-guard-${manifest.version}.zip`);
writeFileSync(outFile, Buffer.from(zipped));
// Stable alias required by the release process (same bytes as the versioned zip).
writeFileSync(join(releaseDir, "ai-guard-production.zip"), Buffer.from(zipped));

const totalBytes = Object.values(files).reduce((sum, file) => sum + file.length, 0);
console.log(`✓ packaged ${Object.keys(files).length} files (${(totalBytes / 1024).toFixed(1)} KiB uncompressed) → ${relative(root, outFile)} + release/ai-guard-production.zip (${(zipped.length / 1024).toFixed(1)} KiB)`);

// A tiny load-check: the manifest's referenced files must exist in the archive.
const required = [
  manifest.background.service_worker,
  ...manifest.content_scripts.flatMap((script) => [...(script.js ?? []), ...(script.css ?? [])]),
  manifest.action.default_popup,
  manifest.options_ui.page,
  ...Object.values((manifest.icons ?? {})),
  ...(manifest.sandbox?.pages ?? []),
];
const missing = required.filter((path) => !files[path]);
if (missing.length > 0) {
  console.error(`missing referenced files: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`✓ manifest references verified (${required.length} paths)`);
