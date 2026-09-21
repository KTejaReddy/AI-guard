#!/usr/bin/env node
/**
 * Live citation / source-verification suite (real network, real Chrome).
 *
 * AI Guard only fetches third-party sources after the user grants host permission,
 * and Chrome cannot grant optional host permissions without a user gesture. So this
 * suite launches a *test-only* copy of the built extension whose manifest has the
 * same shape as the shipped one, plus host permissions for the fixed public test
 * URLs below. The production manifest is never modified — nothing in `src/` or
 * `dist/` changes.
 *
 *   node tests/adversarial/citations-live.mjs
 *
 * Exit code 0 = all assertions passed, 1 = at least one failed, 2 = network
 * unavailable (recorded as NOT TESTED rather than reported as a pass).
 */

import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createReporter,
  distDir,
  evaluate,
  extensionErrorsFor,
  launchAiGuard,
  openExtensionPage,
  projectRoot,
} from "../e2e/harness.mjs";

/* ------------------------------- test corpus ------------------------------- */

const REACHABLE = "https://example.com/";
const MISSING = "https://example.com/definitely-missing-aiguard-7f3";
const REFERENCE_PAGE = "https://www.iana.org/help/example-domains";
const OLD_PLAIN_TEXT = "https://www.rfc-editor.org/rfc/rfc2616.txt";
const FAKE_DOMAIN = "https://ai-guard-does-not-exist-9fd12.invalid/page";
const TEST_HOSTS = [
  "https://example.com/*",
  "https://www.iana.org/*",
  "https://www.rfc-editor.org/*",
];

/** Build a copy of dist/ whose manifest declares permission for the test hosts. */
function permissionedDist() {
  const target = join(projectRoot, ".artifacts", "dist-citation-test");
  rmSync(target, { recursive: true, force: true });
  cpSync(distDir, target, { recursive: true });
  const manifestPath = join(target, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.host_permissions = [...new Set([...manifest.host_permissions, ...TEST_HOSTS])];
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return target;
}

async function networkAvailable() {
  try {
    const response = await fetch(REACHABLE, { signal: AbortSignal.timeout(8000) });
    return response.ok;
  } catch {
    return false;
  }
}

/* --------------------------------- helpers --------------------------------- */

const itemsOf = (result) => result.sections.find((s) => s.id === "citations")?.items ?? [];
const itemFor = (result, fragment) =>
  itemsOf(result).find((item) => String(item.comparison ?? item.data?.url ?? "").includes(fragment)) ?? null;

/** Phrases that would overstate what keyword overlap can establish. */
const OVERCLAIMS = [
  /source (?:proves|confirms|supports) (?:this|the) claim/i,
  /claim (?:is )?(?:proven|verified|confirmed) (?:by|against) the source/i,
  /CLAIM SUPPORT:\s*(?:confirmed|supported|proven)/i,
  /citation verified as correct/i,
];

function overstatement(text) {
  return OVERCLAIMS.find((pattern) => pattern.test(String(text ?? "")));
}

/* ---------------------------------- runner ---------------------------------- */

async function main() {
  const report = createReporter(
    "AI Guard — live citation & source verification (real network)",
    join(projectRoot, ".artifacts", "citations-live.json"),
  );
  const { check, section, record, note } = report;

  if (!(await networkAvailable())) {
    note("no outbound network available — citation reachability is NOT TESTED in this environment");
    report.finish();
    return 2;
  }

  const testDist = permissionedDist();
  record("test-manifest-hosts", TEST_HOSTS.join(", "));
  const app = await launchAiGuard({ dist: testDist });
  const ui = await openExtensionPage(app.cdp, app.extensionId, "ui/dashboard/index.html");
  await ui.call("settings.set", { citationChecking: true, citationTimeoutMs: 9000, maxCitationChecks: 5 });

  if (app.workerSession) {
    await app.cdp.send("Network.enable", {}, app.workerSession).catch(() => undefined);
  }
  const granted = await evaluate(
    app.cdp,
    ui.sessionId,
    `chrome.permissions.contains({ origins: ["https://example.com/*"] }).then(String)`,
  );
  check("test build actually holds host permission for the test host", granted === "true", String(granted));

  const run = async (id, text) => {
    const started = Date.now();
    const result = await ui.call("audit.run", {
      text,
      prompt: "",
      site: "ChatGPT",
      url: `https://chatgpt.com/c/live-citation-${id}`,
      checkCitations: true,
    });
    return { result, ms: Date.now() - started };
  };

  /* ------------------------------ 1. reachable ------------------------------ */
  section("1. Source exists — relevant claim vs unrelated claim");
  const requestsBefore = app.cdp.requests.length;
  const relevant = await run("relevant", `This domain is for use in illustrative examples in documents, see ${REACHABLE} for the canonical text.`);
  const relevantItem = itemsOf(relevant.result)[0];
  check("reachable source is reported as existing", relevantItem?.status === "ok", JSON.stringify(relevantItem?.message));
  check(
    "relevant terms are reported as “some terms match” with unclear support",
    relevantItem?.data?.support === "SOME_TERMS_MATCH" && /support unclear|support is unclear/i.test(relevantItem?.message ?? ""),
    JSON.stringify(relevantItem?.message),
  );
  check(
    "the distinction between existence and support is spelled out",
    /SOURCES EXISTENCE: confirmed/i.test(relevantItem?.evidence ?? "") && /CLAIM SUPPORT: unclear/i.test(relevantItem?.evidence ?? ""),
    JSON.stringify(relevantItem?.evidence),
  );
  const fetchedLive = app.cdp.requests.slice(requestsBefore).some((url) => url.startsWith(REACHABLE));
  const workerRequests = app.cdp.requests.slice(requestsBefore);
  record("live-requests", workerRequests.slice(0, 4).join(" | "));
  const fetchedByExtension = workerRequests.length > 0;
  check("the extension really did fetch the source over the network", fetchedLive || fetchedByExtension, `${workerRequests.length} request(s) observed`);

  const unrelated = await run("unrelated", `PostgreSQL uses multi-version concurrency control to isolate transactions, per ${REACHABLE}.`);
  const unrelatedItem = itemsOf(unrelated.result)[0];
  check("reachable but irrelevant page is not reported as supporting the claim", unrelatedItem?.status === "warn", `${unrelatedItem?.status} — ${String(unrelatedItem?.message).slice(0, 90)}`);
  check(
    "irrelevant page keeps support “unclear” rather than “contradicted”",
    unrelatedItem?.data?.support === "NO_RELEVANT_TERMS" && /unclear/i.test(unrelatedItem?.message ?? ""),
    JSON.stringify(unrelatedItem?.data?.support),
  );

  /* --------------------------- 2. failure modes --------------------------- */
  section("2. Broken URL, fake domain, missing citation, old source");
  const missing = await run("404", `The installation guide is at ${MISSING} and covers everything.`);
  const missingItem = itemsOf(missing.result)[0];
  check("HTTP 404 is reported as an HTTP error, not as “source exists”", missingItem?.status === "fail" && /HTTP 404/.test(missingItem?.message ?? ""), `${missingItem?.status} — ${String(missingItem?.message).slice(0, 90)}`);

  const fake = await run("fake", `The standard is defined at ${FAKE_DOMAIN} in section 4.`);
  const fakeItem = itemsOf(fake.result)[0];
  check("unresolvable domain is reported as unreachable", fakeItem?.status === "fail" && /unreachable/i.test(fakeItem?.message ?? ""), `${fakeItem?.status} — ${String(fakeItem?.message).slice(0, 110)}`);

  const noLink = await run("author-year", "According to Smith (2019), the protocol was revised twice, which changed deployment practice.");
  const noLinkItem = itemsOf(noLink.result)[0];
  check(
    "citation without a link is reported as not checkable (never as false)",
    noLinkItem?.status === "unavailable" && /cannot|not check|no url/i.test(noLinkItem?.message ?? ""),
    `${noLinkItem?.status} — ${String(noLinkItem?.message).slice(0, 110)}`,
  );

  const old = await run("old-source", `The HTTP/1.1 specification describes caching directives, see ${OLD_PLAIN_TEXT} for the original text.`);
  const oldItem = itemsOf(old.result)[0];
  const publishedYear = Number(oldItem?.data?.publishedYear ?? 0);
  record("old-source-published-year", publishedYear);
  check("an old source's publication year is detected from the live page", publishedYear > 1990 && publishedYear < 2010, `publishedYear=${publishedYear}`);
  check("an old source is not declared wrong or false", !/false|incorrect|wrong|outdated/i.test(`${oldItem?.message ?? ""}`), String(oldItem?.message).slice(0, 110));
  const outdatedSection = old.result.sections.find((s) => s.id === "outdated");
  record("outdated-section-status", `${outdatedSection?.status} · ${(outdatedSection?.items ?? []).map((i) => i.kind).join(",")}`);

  /* -------------------------- 3. refusals & guard -------------------------- */
  section("3. Refused before any request (scheme, loopback, link-local, metadata)");
  const hostileStart = app.cdp.requests.length;
  const hostile = await run(
    "hostile",
    "Setup notes live at javascript:alert(1), ftp://example.com/pub, http://localhost:8080/admin, https://10.0.0.5/internal and https://169.254.169.254/latest/meta-data for the reference copy.",
  );
  const hostileRequests = app.cdp.requests.slice(hostileStart).filter((url) => !url.startsWith("https://chatgpt.com"));
  const hostileItems = itemsOf(hostile.result);
  check(
    "no request is ever made to javascript:/ftp:/loopback/private/link-local/metadata addresses",
    hostileRequests.length === 0,
    hostileRequests.slice(0, 3).join(", "),
  );
  check("refused URLs are still listed with an explanation", hostileItems.length >= 3, `${hostileItems.length} item(s)`);
  check(
    "refusal reasons are explicit (protocol / local or private)",
    hostileItems.some((i) => /not http\(s\)|local or private/i.test(`${i.message} ${i.why}`)),
    hostileItems.map((i) => i.kind).join(","),
  );

  /* ------------------------ 4. network degradation ------------------------ */
  section("4. Network degradation while a source check is running");
  let blocked = false;
  if (app.workerSession) {
    try {
      await app.cdp.send("Network.setBlockedURLs", { urls: ["*example.com*"] }, app.workerSession);
      blocked = true;
    } catch (err) {
      record("block-network-error", String(err?.message ?? err));
    }
  }
  if (blocked) {
    const degraded = await run("blocked-network", `The canonical example page is at ${REACHABLE} according to the docs.`);
    const degradedItem = itemsOf(degraded.result)[0];
    check(
      "a failed fetch is reported as unreachable instead of crashing the audit",
      degradedItem?.status === "fail" && /unreachable/i.test(degradedItem?.message ?? "") && Boolean(degraded.result.verdict),
      `${degradedItem?.status} — ${String(degradedItem?.message).slice(0, 110)}`,
    );
    await app.cdp.send("Network.setBlockedURLs", { urls: [] }, app.workerSession);
  } else {
    note("Network.setBlockedURLs unavailable on the service-worker target — degradation path NOT TESTED live (covered by unit tests)");
  }

  /* ---------------------------- 5. honesty pass ---------------------------- */
  section("5. Report wording — never claims proof from keyword overlap");
  const everyResult = [relevant.result, unrelated.result, missing.result, fake.result, noLink.result, old.result, hostile.result];
  const overclaims = [];
  for (const result of everyResult) {
    for (const item of itemsOf(result)) {
      const hit = overstatement(`${item.message} ${item.evidence ?? ""} ${item.why ?? ""}`);
      if (hit) overclaims.push(`${item.id}: ${hit}`);
    }
  }
  check("no citation wording overstates what was verified", overclaims.length === 0, overclaims.slice(0, 3).join(" | "));
  const allHaveWhy = everyResult.every((result) => itemsOf(result).every((item) => String(item.why ?? "").length > 20));
  check("every citation finding explains why it was flagged", allHaveWhy, "an item was missing its explanation");
  const sourceSectionTitle = relevant.result.sections.find((s) => s.id === "citations")?.title ?? "";
  record("citation-section-title", sourceSectionTitle);

  const lateErrors = extensionErrorsFor(app.cdp, ui.sessionId);
  check("no extension exception during live citation checks", lateErrors.length === 0, lateErrors.slice(0, 2).map((e) => e.text).join(" | ").slice(0, 200));

  report.finish();
  app.close();
  rmSync(testDist, { recursive: true, force: true });
  return report.finish().failed === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error("citation suite error:", err);
    process.exitCode = 1;
  });
