/** @vitest-environment jsdom */

/**
 * Regression tests for a bug found only on a real website.
 *
 * Live grok.com (signed out) renders the user's own message with the same typography
 * classes as an answer (`message-bubble … prose`), so the heuristic response discovery
 * matched the user's message. AI Guard then audited the user's own prompt and showed a
 * "⚠ review" badge for it — a genuine false positive on the user's own words.
 *
 * Two guards are covered here:
 *   1. `isPromptEcho` — the deterministic text comparison.
 *   2. `ResponseWatcher` — never reports the user's turn, nor anything in/around the
 *      composer, as an answer.
 */

import { describe, expect, it } from "vitest";
import { isPromptEcho } from "../src/utils/text";
import { ResponseWatcher, type ResponseRecord } from "../src/content/observer";
import { createAdapter } from "../src/adapters/shared/factory";

const PROMPT = "Reply with one short sentence only: 250 × 3 = 750 and 10 km is 6.21371 miles.";

describe("isPromptEcho", () => {
  it("detects an exact echo after whitespace/case normalisation", () => {
    expect(isPromptEcho(`  reply with one   short sentence only: 250 × 3 = 750 and 10 KM is 6.21371 miles. `, PROMPT)).toBe(true);
  });

  it("detects a near-identical echo with a site-added prefix", () => {
    expect(isPromptEcho(`You said: ${PROMPT}`, PROMPT)).toBe(true);
  });

  it("detects a truncated echo when the text is long enough", () => {
    expect(isPromptEcho(PROMPT.replace(/ miles\.$/, ""), PROMPT)).toBe(true);
  });

  it("does not treat a real answer that quotes the prompt as an echo", () => {
    const answer = `${PROMPT} The answer is 750, which is what ${"the arithmetic gives"} for that product.`;
    expect(isPromptEcho(answer, PROMPT)).toBe(false);
  });

  it("does not treat unrelated text as an echo", () => {
    expect(isPromptEcho("Your application uses MongoDB for persistence, so configure the URI accordingly.", PROMPT)).toBe(false);
  });

  it("never guesses from short texts", () => {
    expect(isPromptEcho("750", "750")).toBe(false);
    expect(isPromptEcho("", "")).toBe(false);
  });
});

/* ------------------------------- watcher guard ------------------------------ */

const FLAT_ADAPTER = createAdapter({
  id: "flat-test",
  name: "Flat test site",
  hosts: ["flat.test"],
  packVersion: 1,
  domVerified: "2026-09",
  note: "test",
  selectors: {
    // Deliberately loose, like the generic fallback: everything prose-ish matches.
    composer: ["#composer"],
    responses: [".prose"],
    userMessages: ["#last-user"],
    badgeAnchor: [".prose"],
  },
});

async function scanOnce(watcher: ResponseWatcher): Promise<void> {
  watcher.rescan();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("ResponseWatcher ignores the user's own turn and the composer", () => {
  it("reports only the assistant answer, never the echoed prompt", async () => {
    document.body.innerHTML = `
      <div id="wrap">
        <div class="prose" id="user-echo">${PROMPT}</div>
        <div class="prose" id="answer">Your application uses MongoDB for persistence, so configure the connection URI accordingly.</div>
        <div id="composer-panel"><div id="composer" contenteditable="true" role="textbox"></div></div>
      </div>`;

    const seen: string[] = [];
    const watcher = new ResponseWatcher(
      FLAT_ADAPTER,
      {
        onNewResponse: (record: ResponseRecord) => seen.push(record.element.id),
        onUpdatedResponse: () => undefined,
        onHealthChange: () => undefined,
      },
      { isUserTurn: (element, text) => element.id === "user-echo" || isPromptEcho(text, PROMPT) },
    );
    await scanOnce(watcher);
    watcher.stop();

    expect(seen).toEqual(["answer"]);
    expect(watcher.list().map((record) => record.element.id)).toEqual(["answer"]);
  });

  it("still reports the answer when no user-turn predicate is supplied", async () => {
    document.body.innerHTML = `
      <div>
        <div class="prose" id="answer">Your application uses MongoDB for persistence, so configure the connection URI accordingly.</div>
      </div>`;
    const seen: string[] = [];
    const watcher = new ResponseWatcher(FLAT_ADAPTER, {
      onNewResponse: (record: ResponseRecord) => seen.push(record.element.id),
      onUpdatedResponse: () => undefined,
      onHealthChange: () => undefined,
    });
    await scanOnce(watcher);
    watcher.stop();
    expect(seen).toEqual(["answer"]);
  });

  it("does not audit a container that holds the composer", async () => {
    document.body.innerHTML = `
      <div class="prose" id="container-with-composer">
        <div id="composer" contenteditable="true" role="textbox"></div>
        <div>Some long prose that is well over the twenty character floor for a response.</div>
      </div>`;
    const seen: string[] = [];
    const watcher = new ResponseWatcher(FLAT_ADAPTER, {
      onNewResponse: (record: ResponseRecord) => seen.push(record.element.id),
      onUpdatedResponse: () => undefined,
      onHealthChange: () => undefined,
    });
    await scanOnce(watcher);
    watcher.stop();
    expect(seen).toEqual([]);
  });
});
