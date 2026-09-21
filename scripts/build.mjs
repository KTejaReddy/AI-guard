/**
 * Build pipeline.
 *
 * Bundles the service worker, content script and every UI page with esbuild, copies
 * the static HTML/CSS, writes the generated manifest and renders the icons.
 *
 *   npm run build      — minified production build
 *   npm run build:dev  — unminified with inline source maps
 *   npm run watch      — rebuild on change
 */

import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");
const dev = process.argv.includes("--dev");
const watch = process.argv.includes("--watch");
// Test-only: admit extra hosts (e.g. example.com) so the generic adapter and the
// real sites.enable registration path can be exercised in headless Chrome, where
// permission dialogs cannot be approved. Never used by npm run build/release.
const testHosts = process.argv.includes("--test-hosts")
  ? ["example.com"]
  : [];

const shared = {
  bundle: true,
  target: ["chrome116", "firefox115"],
  logLevel: "info",
  minify: !dev,
  sourcemap: dev ? "inline" : false,
  legalComments: "none",
  define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
};

const targets = [
  { in: "src/background/index.ts", out: "dist/background/background.js", format: "esm" },
  { in: "src/content/index.ts", out: "dist/content/content.js", format: "iife" },
  { in: "src/ui/popup/popup.ts", out: "dist/ui/popup/popup.js", format: "esm" },
  { in: "src/ui/dashboard/dashboard.ts", out: "dist/ui/dashboard/dashboard.js", format: "esm" },
  { in: "src/ui/settings/settings.ts", out: "dist/ui/settings/settings.js", format: "esm" },
  { in: "src/ui/welcome/welcome.ts", out: "dist/ui/welcome/welcome.js", format: "esm" },
  { in: "src/ui/privacy/privacy.ts", out: "dist/ui/privacy/privacy.js", format: "esm" },
  { in: "src/ui/sandbox/sandbox.ts", out: "dist/ui/sandbox/sandbox.js", format: "esm" },
];

const staticFiles = [
  ["src/ui/popup/index.html", "dist/ui/popup/index.html"],
  ["src/ui/dashboard/index.html", "dist/ui/dashboard/index.html"],
  ["src/ui/settings/index.html", "dist/ui/settings/index.html"],
  ["src/ui/welcome/index.html", "dist/ui/welcome/index.html"],
  ["src/ui/privacy/index.html", "dist/ui/privacy/index.html"],
  ["src/ui/sandbox/index.html", "dist/ui/sandbox/index.html"],
  ["src/ui/shared/app.css", "dist/ui/shared/app.css"],
  ["src/content/content.css", "dist/content/content.css"],
];

function copyStatic() {
  for (const [from, to] of staticFiles) {
    mkdirSync(dirname(join(root, to)), { recursive: true });
    cpSync(join(root, from), join(root, to));
  }
}

async function writeManifest() {
  // The manifest is authored in TypeScript; bundle it to a temp module and import it.
  const outfile = join(dist, ".manifest-builder.mjs");
  await build({
    entryPoints: [join(root, "src/manifest.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node18",
    logLevel: "silent",
  });
  const module = await import(`file://${outfile}?t=${Date.now()}`);
  const manifest = module.buildManifest(testHosts);
  writeFileSync(join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(outfile, { force: true });
  console.log(`manifest.json written (${manifest.content_scripts[0].matches.length} host matches${testHosts.length > 0 ? ", TEST-HOST VARIANT" : ""})`);
}

function generateIcons() {
  const result = spawnSync(process.execPath, [join(root, "scripts/icons.mjs"), join(dist, "icons")], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("icon generation failed");
}

async function runOnce() {
  if (existsSync(dist)) rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  copyStatic();
  await Promise.all(targets.map((t) => build({ ...shared, entryPoints: [join(root, t.in)], outfile: join(root, t.out), format: t.format })));
  await writeManifest();
  generateIcons();
  const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
  console.log(`✓ build complete — ${manifest.name} v${manifest.version} → dist/`);
}

async function runWatch() {
  copyStatic();
  const contexts = await Promise.all(
    targets.map((t) => context({ ...shared, entryPoints: [join(root, t.in)], outfile: join(root, t.out), format: t.format })),
  );
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  await writeManifest();
  generateIcons();
  console.log("watching for changes…");
}

try {
  if (watch) await runWatch();
  else await runOnce();
} catch (err) {
  console.error("build failed:", err);
  process.exit(1);
}
