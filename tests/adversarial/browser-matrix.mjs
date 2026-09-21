#!/usr/bin/env node
/**
 * Adversarial real-browser suite.
 *
 * Runs the *built* extension in real Chrome against per-site DOM fixtures shaped
 * like the live sites, then attacks it: site redesigns, offline networks, missing
 * permissions, malformed HTML, huge answers, rapid navigation, big vaults and
 * repeated audits.
 *
 *   node tests/adversarial/browser-matrix.mjs
 *   node tests/adversarial/browser-matrix.mjs --headed
 *
 * Exit code 0 = all assertions passed, 1 = at least one failed.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createReporter,
  evaluate,
  extensionErrorsFor,
  launchAiGuard,
  navigate,
  openExtensionPage,
  openTarget,
  overlayState,
  projectRoot,
  serveFixtures,
  sleep,
  summarizeTimings,
  until,
} from "../e2e/harness.mjs";

const report = createReporter(
  "AI Guard — adversarial browser suite (real Chrome, built extension)",
  join(projectRoot, ".artifacts", "browser-matrix.json"),
);
const { check, section, record, note } = report;

/* ------------------------------- site fixtures ------------------------------ */

const LONG = "Your application uses MongoDB for persistence, so configure the connection URI accordingly before you deploy it to production.";

function page(body, head = "") {
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
}

/** One assistant turn per site, shaped like the real DOM each adapter targets. */
const SITES = [
  {
    id: "chatgpt",
    url: "https://chatgpt.com/c/adv-chatgpt",
    expects: { site: "ChatGPT", generic: false, minBadges: 1 },
    html: page(`
      <div id="thread">
        <article data-testid="conversation-turn-1"><div data-message-author-role="user"><div>How do I configure MySQL?</div></div></article>
        <article data-testid="conversation-turn-2">
          <div data-message-author-role="assistant">
            <div class="markdown">${LONG}</div>
            <button data-testid="copy-turn-action-button">Copy</button>
          </div>
        </article>
      </div>
      <form><div id="prompt-textarea" contenteditable="true" role="textbox"></div><button data-testid="send-button">Send</button></form>`),
  },
  {
    id: "gemini",
    url: "https://gemini.google.com/app/adv",
    expects: { site: "Google Gemini", generic: false, minBadges: 1 },
    html: page(`
      <user-query>Tell me how the database should be configured for my project.</user-query>
      <model-response><div class="markdown">${LONG}</div></model-response>
      <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>`),
  },
  {
    id: "claude",
    url: "https://claude.ai/chat/adv",
    expects: { site: "Claude", generic: false, minBadges: 1 },
    html: page(`
      <div class="font-user-message">Explain the deployment plan for my application.</div>
      <div data-is-streaming="false" class="font-claude-message"><div class="prose">${LONG}</div></div>
      <fieldset><div class="ProseMirror" contenteditable="true"></div></fieldset>`),
  },
  {
    id: "grok",
    url: "https://grok.com/chat/adv",
    expects: { site: "Grok", generic: false, minBadges: 1 },
    html: page(`
      <div class="message-bubble user">Which database should my application use?</div>
      <div class="message-bubble"><div class="markdown">${LONG}</div></div>
      <textarea aria-label="Ask Grok"></textarea>`),
  },
  {
    id: "deepseek",
    url: "https://chat.deepseek.com/adv",
    expects: { site: "DeepSeek", generic: false, minBadges: 1 },
    html: page(`
      <div class="user-message">How should I configure the persistence layer?</div>
      <div class="ds-markdown">${LONG}</div>
      <textarea id="chat-input" placeholder="Message DeepSeek"></textarea>`),
  },
  {
    id: "perplexity",
    url: "https://www.perplexity.ai/search/adv",
    expects: { site: "Perplexity", generic: false, minBadges: 1 },
    html: page(`
      <div class="query">What database should my application use?</div>
      <div class="prose">${LONG}</div>
      <div class="sources">Source: https://example.com/notes</div>
      <textarea placeholder="Ask anything"></textarea>`),
  },
  {
    id: "copilot",
    url: "https://copilot.microsoft.com/chats/adv",
    expects: { site: "Microsoft Copilot", generic: false, minBadges: 1 },
    html: page(`
      <div data-content="user-message">Which database fits my project?</div>
      <div data-content="ai-message"><div class="ac-textBlock">${LONG}</div></div>
      <textarea id="userInput"></textarea>`),
  },
  {
    id: "mistral",
    url: "https://chat.mistral.ai/chat/adv",
    expects: { site: "Le Chat (Mistral)", generic: false, minBadges: 1 },
    html: page(`
      <div class="user">Which database should I use?</div>
      <div class="prose">${LONG}</div>
      <textarea placeholder="Ask Le Chat"></textarea>`),
  },
  {
    id: "generic",
    url: "https://example.com/ai/adv",
    expects: { site: "Generic AI page", generic: true, minBadges: 1 },
    html: page(`
      <main>
        <div class="user-message">Explain how the persistence layer should be configured.</div>
        <article class="markdown">${LONG}</article>
      </main>
      <textarea placeholder="Type your message"></textarea>`),
  },
];

const SIGNIN_WALL = page(`<div class="sign-in-wall"><span>Sign in to continue</span></div>`);

/* ---------------------------------- runner ---------------------------------- */

let activeApp = null;

// Hard watchdog: if any single step loses its reply (e.g. an unanswered
// chrome.runtime.sendMessage), the suite must still exit — CI shells otherwise
// wait on the open CDP WebSocket until their own timeout kills the run.
const WATCHDOG_MS = 15 * 60_000;
const watchdog = setTimeout(() => {
  console.error(`\n[watchdog] suite exceeded ${WATCHDOG_MS / 1000}s — forcing exit`);
  try {
    activeApp?.close();
  } catch {
    /* best effort */
  }
  process.exit(2);
}, WATCHDOG_MS);
watchdog.unref?.();

async function main() {
  const app = await launchAiGuard({ headless: !process.argv.includes("--headed") });
  activeApp = app;
  record("chrome", app.chromePath);
  record("extension", app.extensionId);

  const ui = await openExtensionPage(app.cdp, app.extensionId, "ui/dashboard/index.html");
  await ui.call("settings.set", { autoAudit: true, citationChecking: true, securityLevel: "standard", autoAuditDelayMs: 600 });

  // Preflight: this suite's generic row calls the real sites.enable handler on
  // example.com, which only completes without a user dialog when the loaded
  // build is the test-host variant (`npm run build -- --test-hosts`). On the
  // shipped build the handler waits on an unanswerable permission dialog and
  // the dashboard evaluate hangs until timeout — so detect that here and fail
  // with instructions instead of a cryptic 60-second CDP timeout later.
  const manifest = JSON.parse(await ui.evaluate(`fetch(chrome.runtime.getURL("manifest.json")).then((r) => r.text())`));
  const manifestHosts = JSON.stringify(manifest.content_scripts?.[0]?.matches ?? []);
  if (!manifestHosts.includes("example.com")) {
    throw new Error(
      "The loaded extension is the production build. The adversarial matrix needs the test-host build:\n" +
      "  npm run build -- --test-hosts\n" +
      "(the shipped manifest intentionally excludes example.com; see PRODUCTION_AUDIT.md)",
    );
  }

  const pageSession = await openTarget(app.cdp, "about:blank", { enableFetch: true });
  const { sessionId } = pageSession;
  // Served from a *mutable* map: pages added mid-run (SPA routes, dynamics) must
  // resolve too, so the lookup has to happen at request time (serveFixtures does).
  const fixtureMap = {};
  const add = (url, html) => {
    fixtureMap[url] = { html };
    return url;
  };
  for (const site of SITES) add(site.url, site.html);
  add("https://chatgpt.com/c/signin-wall", SIGNIN_WALL);
  add(
    "https://chatgpt.com/c/malformed",
    `<!doctype html><html><body><div class="unknown"><span>broken<</span><script>this is not javascript(((</script>
      <div data-message-author-role="assistant"><div class="markdown">${LONG}</div></div>
      <div id="prompt-textarea" contenteditable="true"></div></body>`,
  );
  serveFixtures(app.cdp, sessionId, fixtureMap);

  const auditsFor = async (urlFragment) => {
    const history = await ui.call("audit.history", { limit: 200 });
    return history.filter((entry) => String(entry.url ?? "").includes(urlFragment));
  };

  /* ---------------------------- 1. adapter matrix ---------------------------- */
  section("1. Adapter matrix — every supported site, live extension, fixture DOM");
  for (const site of SITES) {
    // The generic row runs the real permission flow first: sites.enable is the exact
    // production handler (settings update + dynamic content-script registration). In
    // the test build example.com is host-permitted, so permissions.request resolves
    // without a dialog and the handler completes genuinely. A runtime error (e.g. the
    // shipped build, which does not admit example.com) is reported, not hidden.
    if (site.id === "generic") {
      const enable = await ui.raw("sites.enable", { origin: "https://example.com" });
      let parsed = null;
      try {
        parsed = JSON.parse(enable);
      } catch {
        parsed = { ok: false, error: String(enable).slice(0, 120) };
      }
      check(
        "generic: sites.enable completed through the real handler",
        parsed?.ok === true,
        JSON.stringify(parsed).slice(0, 140),
      );
    }
    await navigate(app.cdp, sessionId, site.url);
    const state = await until(() => overlayState(app.cdp, sessionId), { timeoutMs: 20_000 });
    const badgeList = await until(
      async () => {
        const list = await evaluate(
          app.cdp,
          sessionId,
          `JSON.stringify([...document.querySelectorAll('button[data-status]')].map((b) => ({ status: b.dataset.status, text: b.textContent })))`,
        );
        return list && JSON.parse(list).length > 0 ? JSON.parse(list) : null;
      },
      { timeoutMs: 25_000 },
    );
    const audits = await auditsFor(site.url.split("://")[1]);
    const injectionCount = await evaluate(app.cdp, sessionId, "document.querySelectorAll('#ai-guard-root').length");
    check(`${site.id}: content script injected exactly once`, injectionCount === 1, `count=${injectionCount}`);
    check(`${site.id}: adapter resolved to “${site.expects.site}”`, state?.site === site.expects.site, `got ${state?.site}`);
    check(`${site.id}: generic flag is ${site.expects.generic}`, state?.generic === String(site.expects.generic), `got ${state?.generic}`);
    check(`${site.id}: adapter reported success`, state?.adapterFailed === "false", `adapterFailed=${state?.adapterFailed}`);
    check(`${site.id}: assistant response detected and badged`, (badgeList?.length ?? 0) >= site.expects.minBadges, `${badgeList?.length ?? 0} badge(s)`);
    check(`${site.id}: audit recorded for this conversation`, audits.length >= 1, `${audits.length} audit(s)`);
    check(`${site.id}: no duplicate badges for one turn`, (badgeList?.length ?? 0) <= 2, `${badgeList?.length ?? 0} badges`);
    const swErrors = extensionErrorsFor(app.cdp, sessionId);
    check(`${site.id}: no extension exception on the page`, swErrors.length === 0, swErrors.slice(0, 1).map((e) => e.text).join(" "));
  }

  /* ------------------------ 2. conversation dynamics ----------------------- */
  section("2. Conversation dynamics (ChatGPT fixture)");
  const dynUrl = "https://chatgpt.com/c/dynamics";
  add(
    dynUrl,
    page(`
      <div id="thread">
        <article data-testid="conversation-turn-1"><div data-message-author-role="user"><div>First question about my project.</div></div></article>
        <article data-testid="conversation-turn-2"><div data-message-author-role="assistant"><div class="markdown">${LONG}</div></div></article>
      </div>
      <div id="prompt-textarea" contenteditable="true"></div>`),
  );
  await navigate(app.cdp, sessionId, dynUrl);
  await until(() => overlayState(app.cdp, sessionId), { timeoutMs: 20_000 });
  await until(async () => (await evaluate(app.cdp, sessionId, "document.querySelectorAll('button[data-status]').length")) > 0, { timeoutMs: 25_000 });

  // Streaming: append text progressively to the live answer.
  await evaluate(
    app.cdp,
    sessionId,
    `(() => {
      const target = document.querySelector('[data-message-author-role="assistant"] .markdown');
      for (const chunk of [" Additional", " streaming", " text", " arrives"]) target.append(chunk);
      return true;
    })()`,
  );
  await sleep(2_500);
  const afterStreaming = await evaluate(app.cdp, sessionId, "document.querySelectorAll('button[data-status]').length");
  check("streaming text does not create duplicate badges", afterStreaming === 1, `${afterStreaming} badge(s)`);

  // Regeneration: replace the answer text in place.
  await evaluate(
    app.cdp,
    sessionId,
    `(() => { document.querySelector('[data-message-author-role="assistant"] .markdown').textContent = "A regenerated answer that is long enough to be audited automatically by AI Guard in this test."; return true; })()`,
  );
  await sleep(2_500);
  const afterRegen = await evaluate(app.cdp, sessionId, "document.querySelectorAll('button[data-status]').length");
  check("regenerated response keeps exactly one badge", afterRegen === 1, `${afterRegen} badge(s)`);

  // Multiple responses plus an edited user message.
  await evaluate(
    app.cdp,
    sessionId,
    `(() => {
      const user = document.querySelector('[data-message-author-role="user"] div');
      user.textContent = "Edited question about my project.";
      const thread = document.getElementById("thread");
      for (let i = 0; i < 2; i++) {
        const turn = document.createElement("article");
        turn.dataset.testid = "conversation-turn-" + (i + 3);
        turn.innerHTML = '<div data-message-author-role="user"><div>Follow-up question ' + (i + 1) + '</div></div>' +
          '<div data-message-author-role="assistant"><div class="markdown">Follow-up answer number ' + (i + 1) + ' that is comfortably longer than the sixty character threshold used for automatic auditing.</div></div>';
        thread.append(turn);
      }
      return true;
    })()`,
  );
  const multiBadges = await until(
    async () => {
      const count = await evaluate(app.cdp, sessionId, "document.querySelectorAll('button[data-status]').length");
      return count >= 3 ? count : null;
    },
    { timeoutMs: 30_000 },
  );
  check("three assistant turns get three badges (no duplicates)", multiBadges === 3, `${multiBadges} badge(s)`);

  // SPA route change into a new conversation.
  add("https://chatgpt.com/c/spa-route", page(`<div id="thread"></div><div id="prompt-textarea" contenteditable="true"></div>`));
  await evaluate(
    app.cdp,
    sessionId,
    `(() => {
      history.pushState({}, "", "/c/spa-route");
      document.getElementById("thread").innerHTML = '<div data-message-author-role="user"><div>New conversation</div></div>' +
        '<div data-message-author-role="assistant"><div class="markdown">${LONG}</div></div>';
      return location.pathname;
    })()`,
  );
  const spaAudit = await until(async () => {
    const audits = await auditsFor("/c/spa-route");
    return audits.length > 0 ? audits : null;
  }, { timeoutMs: 30_000 });
  check("SPA route change is audited as a new conversation", Boolean(spaAudit), "no audit for /c/spa-route");

  // Refresh.
  await app.cdp.send("Page.reload", {}, sessionId);
  const afterReload = await until(
    async () => {
      const count = await evaluate(app.cdp, sessionId, "document.querySelectorAll('#ai-guard-root').length");
      return count === 1 ? count : null;
    },
    { timeoutMs: 20_000 },
  );
  check("page refresh re-injects exactly one overlay (no duplicate observers)", afterReload === 1, `count=${afterReload}`);

  // Second tab on the same site.
  const second = await openTarget(app.cdp, "about:blank", { enableFetch: true });
  serveFixtures(app.cdp, second.sessionId, fixtureMap);
  await navigate(app.cdp, second.sessionId, dynUrl);
  const secondState = await until(() => overlayState(app.cdp, second.sessionId), { timeoutMs: 20_000 });
  const firstState = await overlayState(app.cdp, sessionId);
  check("second tab gets its own overlay while the first stays alive", Boolean(secondState) && Boolean(firstState), `tab2=${secondState?.site} tab1=${firstState?.site}`);
  const secondBadges = await until(async () => {
    const count = await evaluate(app.cdp, second.sessionId, "document.querySelectorAll('button[data-status]').length");
    return count >= 1 ? count : null;
  }, { timeoutMs: 25_000 });
  check("second tab audits independently", (secondBadges ?? 0) >= 1, `${secondBadges ?? 0} badge(s)`);

  /* --------------------------- 3. failure injection -------------------------- */
  section("3. Failure injection");

  await navigate(app.cdp, sessionId, "https://chatgpt.com/c/signin-wall");
  const walled = await until(() => overlayState(app.cdp, sessionId), { timeoutMs: 20_000 });
  check("unparseable page still gets the overlay", Boolean(walled), "no overlay");
  check("adapter failure is reported instead of crashing", walled?.adapterFailed === "true", JSON.stringify(walled));
  const stillWorks = await ui.call("tab.ping", null);
  check("background worker still answers after an adapter failure", typeof stillWorks?.version === "string", JSON.stringify(stillWorks));

  await navigate(app.cdp, sessionId, "https://chatgpt.com/c/malformed");
  const malformedState = await until(() => overlayState(app.cdp, sessionId), { timeoutMs: 20_000 });
  check("malformed HTML does not stop injection", Boolean(malformedState), "no overlay");
  await until(async () => (await evaluate(app.cdp, sessionId, "document.querySelectorAll('button[data-status]').length")) > 0, { timeoutMs: 25_000 });
  const malformedExtErrors = extensionErrorsFor(app.cdp, sessionId);
  check("malformed HTML raises no extension exceptions", malformedExtErrors.length === 0, malformedExtErrors.map((e) => e.text).join(" | ").slice(0, 200));

  // Permission-denied citation: must be reported, not fetched. The production
  // manifest only holds permissions for the AI hosts, so third-party sources are
  // refused until the user opts in (live reachability tests run in a separate
  // suite that grants the permission).
  const requestsBefore = app.cdp.requests.length;
  const noPermissionAudit = await ui.call("audit.run", {
    text: "The migration guide lives at https://en.wikipedia.org/wiki/PostgreSQL and is authoritative.",
    prompt: "",
    site: "ChatGPT",
    url: "https://chatgpt.com/c/no-permission",
    checkCitations: true,
  });
  const newRequests = app.cdp.requests.slice(requestsBefore);
  const citationItems = noPermissionAudit.sections.find((s) => s.id === "citations")?.items ?? [];
  const notFetched = !newRequests.some((url) => url.includes("wikipedia.org"));
  check(
    "citation to a domain without host permission is refused, not fetched",
    citationItems.length > 0 && notFetched,
    `${citationItems.length} item(s), requested=${newRequests.filter((u) => u.includes("wikipedia")).length}`,
  );

  // Malformed citation URLs must never be fetched.
  const malformedRequestStart = app.cdp.requests.length;
  const malformedAudit = await ui.call("audit.run", {
    text: "See javascript:alert(1) and ftp://example.com/x and http://localhost:8080/admin and https://10.0.0.5/internal for details.",
    prompt: "",
    site: "ChatGPT",
    url: "https://chatgpt.com/c/malformed-urls",
    checkCitations: true,
  });
  const malformedRequests = app.cdp.requests.slice(malformedRequestStart);
  check("malformed/private URLs are rejected before any request", malformedRequests.every((u) => !/localhost|10\.0\.0\.5|ftp:\/\/|javascript:/i.test(u)), malformedRequests.join(", "));
  check("audit still completes with malformed URLs present", Boolean(malformedAudit.verdict), JSON.stringify(malformedAudit.counts));
  check(
    "malformed URLs are reported as not checked (never silently dropped)",
    (malformedAudit.sections.find((s) => s.id === "citations")?.items ?? []).length > 0,
    JSON.stringify((malformedAudit.sections.find((s) => s.id === "citations")?.items ?? []).map((i) => i.kind)),
  );

  // Huge answer.
  const hugeStart = Date.now();
  const hugeAudit = await ui.call("audit.run", { text: "The latency report says 120 ms under load. ".repeat(12_000), prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/huge" });
  const hugeMs = Date.now() - hugeStart;
  record("audit:300k-char-answer-ms", hugeMs);
  check("very large answer is audited without crashing", Boolean(hugeAudit.verdict) && hugeMs < 30_000, `${hugeMs}ms, verdict ${hugeAudit.verdict}`);
  const swExceptions = app.errors.filter((e) => e.sessionId === app.workerSession && /chrome-extension:\/\//.test(String(e.text)));
  record("page-errors-total", app.errors.length);
  check("failure injection raised no exception inside the extension", swExceptions.length === 0, swExceptions.slice(0, 2).map((e) => e.text).join(" | ").slice(0, 200));

  /* ------------------------------- 4. the vault ------------------------------ */
  section("4. Knowledge vault behaviour through the real UI/background path");

  const seeded = await ui.call("data.wipe", { keepSettings: true });
  void seeded;
  const projectFact = await ui.call("facts.add", { label: "Project database", value: "MySQL", category: "project", provenance: "USER_CONFIRMED", aliases: ["db", "database"], confirm: true });
  await ui.call("facts.add", { label: "Operating system", value: "Windows", category: "personal", provenance: "MANUAL_ENTRY", confirm: true });
  await ui.call("facts.add", { label: "Budget", value: "0", category: "constraints", provenance: "USER_CONFIRMED", confirm: true });
  await ui.call("facts.add", { label: "Exam date", value: "20 September 2026", category: "important-facts", provenance: "MANUAL_ENTRY", expiresAt: Date.parse("2026-09-14T00:00:00Z"), confirm: true });
  await ui.call("facts.add", { label: "Frontend framework", value: "React", category: "decisions", provenance: "AI_GENERATED", confirm: true });
  const vaultFacts = await ui.call("facts.list", null);
  check("vault stores project/OS/budget/deadline/decision facts", vaultFacts.length >= 5, `${vaultFacts.length} fact(s)`);

  const exact = await ui.call("audit.run", { text: "Since your application uses MongoDB, here is how to configure it.", prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/exact-conflict" });
  const exactItem = exact.sections.find((s) => s.id === "context")?.items?.[0];
  check("exact conflict (vault MySQL vs answer MongoDB) is detected", exact.counts.conflicts >= 1, JSON.stringify(exact.counts));
  check("conflict shows AI value, stored value and provenance", exactItem?.data?.candidate === "MongoDB" && exactItem?.comparison === "MySQL" && exactItem?.data?.provenance === "USER_CONFIRMED", JSON.stringify(exactItem?.data ?? {}));
  check("conflict wording never claims hallucination", !/hallucinat/i.test(String(exactItem?.why ?? "")), String(exactItem?.why ?? "").slice(0, 80));

  const paraphrased = await ui.call("audit.run", { text: "The database layer is implemented using MongoDB for the persistence tier.", prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/paraphrased" });
  const paraphrasedDetected = paraphrased.counts.conflicts >= 1;
  record("paraphrased-conflict-detected", paraphrasedDetected);
  check("paraphrased conflict (no subject noun) is detected via the entity vocabulary", paraphrasedDetected, JSON.stringify(paraphrased.counts));
  note(paraphrasedDetected
    ? "paraphrases that name a known database product are caught because the vault declares the subject domain"
    : "paraphrases are NOT detected — documented limitation");

  const trueParaphrase = await ui.call("audit.run", {
    text: "The persistence layer is backed by a relational engine hosted on the same box.",
    prompt: "",
    site: "ChatGPT",
    url: "https://chatgpt.com/c/true-paraphrase",
  });
  record("pure-prose-paraphrase-detected", trueParaphrase.counts.conflicts > 0);
  note("a paraphrasis that never names a known product value is not detectable deterministically — reported as a limitation, not a bug");

  const stale = await ui.call("audit.run", { text: "Regarding the exam date, plan for it soon.", prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/stale" });
  const staleItems = stale.sections.find((s) => s.id === "context")?.items ?? [];
  check("expired fact is flagged as possibly outdated", staleItems.some((item) => item.kind === "EXPIRING-FACT" || /outdated/i.test(item.message)), JSON.stringify(staleItems.map((i) => i.kind)));
  const staleStillThere = (await ui.call("facts.list", null)).some((f) => f.label === "Exam date");
  check("expired fact is never auto-deleted", staleStillThere, "fact missing from the vault");

  const versionsBefore = await ui.call("facts.versions", { factId: projectFact.fact.id });
  const updated = await ui.call("facts.update", { id: projectFact.fact.id, patch: { value: "PostgreSQL", confirm: true }, reason: "migrated" });
  const versionsAfter = await ui.call("facts.versions", { factId: projectFact.fact.id });
  const currentFacts = await ui.call("facts.list", null);
  const current = currentFacts.find((f) => f.id === projectFact.fact.id);
  check("value change keeps the previous version in the ledger", versionsAfter.length > versionsBefore.length, `${versionsBefore.length} → ${versionsAfter.length}`);
  check("new value becomes the only current value", current?.value === "PostgreSQL", `current=${current?.value}`);
  check("the ledger keeps MySQL as history", versionsAfter.some((v) => v.value === "MySQL"), versionsAfter.map((v) => v.value).join(","));

  const afterVersionChange = await ui.call("audit.run", { text: "Your project uses MySQL, so keep that connection string.", prompt: "", site: "ChatGPT", url: "https://chatgpt.com/c/after-version" });
  const versionConflict = afterVersionChange.sections.find((s) => s.id === "context")?.items ?? [];
  const bothValuesPresent = versionConflict.some((item) => String(item.comparison).includes("MySQL") && String(item.message).includes("PostgreSQL"));
  check("history is not treated as current after a value change", versionConflict.length > 0 && !bothValuesPresent, JSON.stringify(versionConflict.map((i) => i.comparison)));

  const aiAttempt = await ui.call("facts.update", { id: projectFact.fact.id, patch: { value: "MongoDB", provenance: "AI_GENERATED" } });
  const afterAiAttempt = (await ui.call("facts.list", null)).find((f) => f.id === projectFact.fact.id);
  check("AI-generated value does not silently replace a user-confirmed fact", afterAiAttempt?.value === "PostgreSQL", `value=${afterAiAttempt?.value}, reason=${String(aiAttempt?.reason ?? "").slice(0, 60)}`);

  // Sample provenance chips on the real Vault tab (the rows live there, not on Overview).
  await ui.evaluate(`[...document.querySelectorAll("button.tab")].find((b) => b.textContent.trim() === "Knowledge Vault")?.click()`);
  await sleep(400);
  const provenanceRows = await ui.evaluate(
    `JSON.stringify([...document.querySelectorAll('[data-provenance]')].map((el) => el.dataset.provenance))`,
  );
  const provenanceSet = new Set(JSON.parse(provenanceRows));
  check(
    "dashboard distinguishes provenance per fact row",
    provenanceSet.has("USER_CONFIRMED"),
    `rows=[${[...provenanceSet].join(", ")}]`,
  );

  /* -------------------------------- 5. stress -------------------------------- */
  section("5. Stress");

  const auditTimes = [];
  let failures = 0;
  for (let i = 0; i < 100; i++) {
    const started = Date.now();
    const result = await ui.call("audit.run", {
      text: `Stress answer ${i}: the total is ${i} * 3 = ${i * 3} and the database is MySQL. See https://example.com/stress/${i} for details.`,
      prompt: `stress ${i}`,
      site: "ChatGPT",
      url: `https://chatgpt.com/c/stress-${i}`,
    });
    auditTimes.push(Date.now() - started);
    if (!result?.verdict) failures++;
  }
  const timing = summarizeTimings(auditTimes);
  record("audit:100-runs-ms", JSON.stringify(timing));
  check("100 consecutive audits all succeed", failures === 0, `${failures} failure(s)`);
  const history100 = await ui.call("audit.history", { limit: 500 });
  check("audit history is intact after 100 audits", history100.length >= 100, `${history100.length} stored`);
  const statsAfter = await ui.call("stats.get", { window: "all" });
  check("statistics read back from IndexedDB after stress", statsAfter.audits >= 100, `audits=${statsAfter.audits}`);

  // Vault growth: measure the audit path with 100 / 1_000 / 10_000 facts.
  const vaultTimings = [];
  for (const size of [100, 1_000, 10_000]) {
    await evaluate(
      app.cdp,
      ui.sessionId,
      `(() => new Promise((resolve, reject) => {
        const request = indexedDB.open("ai_guard", 1);
        request.onerror = () => reject(new Error("open failed"));
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("facts", "readwrite");
          const store = tx.objectStore("facts");
          for (let i = 0; i < ${size}; i++) {
            store.put({
              id: "synthetic-" + i,
              key: "synthetic field " + i,
              label: "Synthetic field " + i,
              value: "value-" + i,
              aliases: [],
              category: "project",
              provenance: "USER_CONFIRMED",
              source: "stress",
              projectId: null,
              status: "active",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              lastConfirmedAt: Date.now(),
              expiresAt: null,
              version: 1,
              matchCount: 0,
              encrypted: false,
            });
          }
          tx.oncomplete = () => { db.close(); resolve("ok"); };
          tx.onerror = () => reject(new Error("write failed"));
        };
      }))()`,
    );
    const listStart = Date.now();
    const all = await ui.call("facts.list", null);
    const listMs = Date.now() - listStart;
    const auditStart = Date.now();
    const result = await ui.call("audit.run", { text: "Your application uses MongoDB for persistence.", prompt: "", site: "ChatGPT", url: `https://chatgpt.com/c/vault-${size}` });
    const auditMs = Date.now() - auditStart;
    vaultTimings.push({ size, facts: all.length, listMs, auditMs, conflicts: result.counts.conflicts });
    check(`vault at ${size} facts: audit still completes and still detects the conflict`, result.counts.conflicts >= 1, JSON.stringify({ listMs, auditMs }));
  }
  record("vault:scale", JSON.stringify(vaultTimings));

  // Rapid navigation with the 10k vault still loaded. A freshly navigating page
  // may legitimately have no DOM yet, so "exactly one overlay" is asserted once the
  // document is complete, not the instant after Page.navigate returns.
  let navigationErrors = 0;
  for (let i = 0; i < 20; i++) {
    await navigate(app.cdp, sessionId, i % 2 === 0 ? SITES[0].url : SITES[1].url);
    const count = await until(async () => {
      const ready = await evaluate(app.cdp, sessionId, "document.readyState").catch(() => "loading");
      if (ready !== "complete") return null;
      const value = await evaluate(app.cdp, sessionId, "document.querySelectorAll('#ai-guard-root').length").catch(() => 0);
      return value === 1 ? value : null;
    }, { timeoutMs: 8_000 });
    if (count !== 1) {
      navigationErrors++;
      const snap = await evaluate(
        app.cdp,
        sessionId,
        `JSON.stringify({ href: location.href, ready: document.readyState, host: !!document.getElementById("ai-guard-root"), url: location.href })`,
      ).catch((err) => `EVAL-ERR: ${String(err).slice(0, 80)}`);
      record(`nav-step-${i}-bad`, typeof snap === "string" ? snap : String(snap));
    }
    await sleep(1_000);
  }
  check("20 rapid navigations leave exactly one overlay each", navigationErrors === 0, `${navigationErrors} bad navigation(s)`);
  const finalPing = await ui.call("tab.ping", null);
  check("service worker survives the stress run", typeof finalPing?.version === "string", JSON.stringify(finalPing));
  const lateErrors = extensionErrorsFor(app.cdp, sessionId);
  check("no extension exceptions after the stress run", lateErrors.length === 0, lateErrors.slice(0, 2).map((e) => e.text).join(" | ").slice(0, 200));

  const summary = report.finish();
  app.close();
  clearTimeout(watchdog);
  return summary.failed === 0 ? 0 : 1;
}

main()
  .then((code) => {
    clearTimeout(watchdog);
    process.exitCode = code;
  })
  .catch((err) => {
    clearTimeout(watchdog);
    console.error("adversarial suite error:", err);
    // Without an explicit kill the open CDP WebSocket and the Chrome child keep
    // Node alive forever — close the browser, then force-exit with the failure.
    try {
      activeApp?.close();
    } catch {
      /* best effort */
    }
    process.exit(1);
  });
