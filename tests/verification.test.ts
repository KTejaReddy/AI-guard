import { describe, expect, it } from "vitest";
import { detectClaims } from "../src/core/verification/claims";
import { findNumericInconsistencies, extractNumberMentions } from "../src/core/verification/numbers";
import { detectActionClaims, unverifiedActionSummary } from "../src/core/verification/actions";
import { detectLanguage, extractCodeBlocks, normalizeLanguage } from "../src/core/code/detect";
import { checkCodeBlock, checkJson, checkStructure } from "../src/core/code/staticCheck";

describe("claim detection", () => {
  it("marks statements with concrete signals as likely claims", () => {
    const claims = detectClaims("The Eiffel Tower was completed in 1889 and is 330 metres tall. See https://example.com/tower for details.");
    expect(claims.length).toBeGreaterThan(0);
    const kinds = claims.flatMap((c) => c.kinds);
    expect(kinds).toContain("DATE");
    expect(kinds).toContain("URL");
    expect(claims[0].classification).toBe("likely-claim");
  });

  it("does not call every statement a factual claim", () => {
    const claims = detectClaims("Sure, I can help with that. Let me know what you need.");
    expect(claims).toHaveLength(0);
  });

  it("records hedging and attribution instead of treating them as facts", () => {
    const claims = detectClaims("The population may be around 10 million, according to estimates from 2019.");
    expect(claims[0].hedged).toBe(true);
    expect(claims[0].attributed).toBe(true);
    expect(claims[0].score).toBeLessThan(3);
  });
});

describe("numerical consistency", () => {
  it("detects two different values for the same subject", () => {
    const issues = findNumericInconsistencies("The population is 10 million. Later, the population reached 12 million.");
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0].message).toContain("Possible numerical inconsistency");
    expect(issues[0].why).toContain("does not decide");
  });

  it("does not flag consistent repeats", () => {
    expect(findNumericInconsistencies("The server has 8 cores. The 8 cores are busy.")).toHaveLength(0);
  });

  it("flags the same subject with different measurement kinds", () => {
    const issues = findNumericInconsistencies("The distance is 5 km, and later the distance is 5 kg.");
    expect(issues.some((i) => i.kind === "different-units")).toBe(true);
  });

  it("associates numbers with their preceding subject", () => {
    const mentions = extractNumberMentions("The latency is 250 ms and the payload is 12 MB.");
    expect(mentions.some((m) => m.subject.includes("latency"))).toBe(true);
    expect(mentions.some((m) => m.subject.includes("payload"))).toBe(true);
  });
});

describe("action verification", () => {
  it("marks claimed actions as unverified", () => {
    const claims = detectActionClaims("I have created the file src/app.ts and all tests now pass.");
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.every((c) => c.status !== "not-claimed")).toBe(true);
    expect(claims[0].status).toBe("claimed-unverified");
    expect(claims[0].message).toContain("no way to confirm");
    expect(claims[0].why).toContain("cannot read your filesystem");
    expect(unverifiedActionSummary(claims)).toContain("could not be verified");
  });

  it("distinguishes a site-reported artifact from real verification", () => {
    const claims = detectActionClaims("I created src/app.ts for you.", [
      { text: "app.ts written to disk (12 lines)", origin: "chatgpt:tool-result" },
    ]);
    expect(claims[0].status).toBe("site-reported");
    expect(claims[0].message).toContain("did not verify it independently");
  });

  it("ignores text without action claims", () => {
    expect(detectActionClaims("Here is how you could create such a file yourself.")).toHaveLength(0);
  });
});

describe("code reliability", () => {
  it("extracts fenced blocks and normalises languages", () => {
    const blocks = extractCodeBlocks("Example:\n```ts\nconst a: number = 1;\n```\nand json:\n```\n{\"a\": 1}\n```");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].language).toBe("typescript");
    expect(normalizeLanguage("py")).toBe("python");
    expect(blocks[1].languageSource).toBe("heuristic");
  });

  it("guesses languages deterministically", () => {
    expect(detectLanguage("def main():\n    return None").language).toBe("python");
    expect(detectLanguage("SELECT id FROM users WHERE id = 1").language).toBe("sql");
  });

  it("validates JSON with the real parser", () => {
    expect(checkJson('{"a": 1}').ok).toBe(true);
    expect(checkJson('{"a": }').ok).toBe(false);
    const result = checkCodeBlock({
      id: "c1",
      language: "json",
      languageSource: "fence",
      code: '{"a": }',
      index: 0,
      lines: 1,
      info: "json",
    });
    expect(result.parsedOk).toBe(false);
    expect(result.issues.some((i) => i.kind === "syntax")).toBe(true);
    expect(result.note).toContain("JSON.parse");
  });

  it("finds unbalanced brackets and unterminated strings", () => {
    const issues = checkStructure("function f() {\n  return (1 + 2;\n}", "javascript");
    expect(issues.some((i) => i.level === "error")).toBe(true);
    const strings = checkStructure('const a = "unterminated\nconst b = 2;', "javascript");
    expect(strings.some((i) => i.message.includes("never closed"))).toBe(true);
  });

  it("reports dangerous code patterns", () => {
    const result = checkCodeBlock({
      id: "c2",
      language: "javascript",
      languageSource: "fence",
      code: 'const { execSync } = require("child_process");\nexecSync("rm -rf /tmp/x");',
      index: 0,
      lines: 2,
      info: "js",
    });
    expect(result.issues.some((i) => i.level === "danger")).toBe(true);
  });

  it("labels languages it cannot parse instead of faking a check", () => {
    const result = checkCodeBlock({
      id: "c3",
      language: "rust",
      languageSource: "fence",
      code: "fn main() { println!(\"hi\"); }",
      index: 0,
      lines: 1,
      info: "rust",
    });
    expect(result.fullySupported).toBe(false);
    expect(result.issues.some((i) => i.message.includes("Static verification unavailable"))).toBe(true);
  });
});
