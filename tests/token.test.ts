import { describe, expect, it } from "vitest";
import { compareTokens, estimate, estimateTokens, ESTIMATOR_CAVEAT, estimatorMonotonic } from "./helpers/tokenHelpers";
import { optimizeContext, type ContextBlock } from "../src/core/token/optimizer";

describe("token estimator", () => {
  it("grows with text length and stays monotonic", () => {
    expect(estimateTokens("")).toBe(0);
    const short = estimateTokens("Hello world");
    const long = estimateTokens("Hello world. ".repeat(50));
    expect(short).toBeGreaterThan(0);
    expect(long).toBeGreaterThan(short);
    expect(estimatorMonotonic("The quick brown fox jumps over the lazy dog. ")).toBe(true);
  });

  it("keeps a documented approximation within a sane ratio of characters", () => {
    const text = "The deterministic verifier recomputes arithmetic with its own parser and compares the printed result.";
    const tokens = estimateTokens(text);
    expect(tokens).toBeGreaterThan(text.length / 8);
    expect(tokens).toBeLessThan(text.length / 2);
    expect(estimate(text).method).toBe("heuristic-bpe-v1");
    expect(ESTIMATOR_CAVEAT).toContain("approximate");
  });

  it("counts CJK characters and digits differently from latin words", () => {
    expect(estimateTokens("人工智能")).toBeGreaterThanOrEqual(4);
    expect(estimateTokens("123456789")).toBeGreaterThanOrEqual(3);
  });

  it("reports before/after savings", () => {
    const savings = compareTokens("word ".repeat(100), "word ".repeat(50));
    expect(savings.before).toBeGreaterThan(savings.after);
    expect(savings.reductionPercent).toBeGreaterThan(40);
    expect(savings.caveat).toContain("not the tokenizer of any specific model");
  });
});

describe("context optimizer", () => {
  const blocks: ContextBlock[] = [
    { id: "goal", kind: "goal", text: "Build a completely free browser extension", pinned: true },
    { id: "f1", kind: "fact", text: "Database = MySQL", provenance: "USER_CONFIRMED", pinned: true },
    { id: "f2", kind: "fact", text: "Database = MySQL", provenance: "USER_CONFIRMED" },
    { id: "f3", kind: "fact", text: "Frontend = React", provenance: "USER_CONFIRMED" },
    { id: "f4", kind: "fact", text: "Gardening club membership = expired", provenance: "WEB_SOURCE" },
    { id: "r1", kind: "requirement", text: "MUST NOT: paid APIs", pinned: true },
    {
      id: "n1",
      kind: "note",
      // The URL appears four times on purpose: below that, a reference legend
      // costs more than it saves and the optimizer refuses to use one.
      text:
        "The extension must stay local. The extension must stay local. It also mentions https://example.com/docs/very/long/path and again https://example.com/docs/very/long/path and once more https://example.com/docs/very/long/path and finally https://example.com/docs/very/long/path for reference.",
    },
  ];

  it("removes duplicates and reports every drop with a reason", () => {
    const result = optimizeContext(blocks, { query: "free browser extension database react", aggressiveness: "balanced" });
    expect(result.dropped.length).toBeGreaterThan(0);
    expect(result.dropped.every((d) => d.reason.length > 0)).toBe(true);
    const dedupeStep = result.steps.find((s) => s.id === "dedupe");
    expect(dedupeStep?.affected).toBeGreaterThan(0);
  });

  it("filters irrelevant context but keeps pinned and user-confirmed facts", () => {
    const result = optimizeContext(blocks, { query: "MySQL database for the browser extension", aggressiveness: "balanced" });
    const keptIds = result.kept.map((k) => k.id);
    expect(keptIds).toContain("goal");
    expect(keptIds).toContain("f1");
    expect(keptIds).not.toContain("f4");
    expect(result.dropped.some((d) => d.id === "f4" && d.reason.includes("relevance"))).toBe(true);
  });

  it("compresses repeated long entities into a reference legend", () => {
    const result = optimizeContext(blocks, { aggressiveness: "balanced" });
    expect(result.legend.length).toBeGreaterThan(0);
    expect(result.text).toContain("[R1]");
    expect(result.text).toContain("REFERENCE LEGEND");
  });

  it("never hands back a bigger context than it was given", () => {
    // Two mentions of a long entity are not enough to pay for a legend entry, so
    // the optimizer must leave the text alone and say so.
    const short: ContextBlock[] = [
      { id: "n1", kind: "note", text: "See https://example.com/docs/very/long/path and https://example.com/docs/very/long/path again." },
    ];
    const result = optimizeContext(short, { aggressiveness: "balanced" });
    expect(result.legend).toHaveLength(0);
    expect(result.stats.after).toBeLessThanOrEqual(result.stats.before);
    expect(result.steps.find((s) => s.id === "references")?.detail).toContain("Skipped");
    expect(result.steps.find((s) => s.id === "verdict")?.detail).toContain("already compact");
  });

  it("reports estimated savings with the documented caveat", () => {
    const result = optimizeContext(blocks, { query: "database", aggressiveness: "balanced" });
    expect(result.stats.before).toBeGreaterThan(result.stats.after);
    expect(result.stats.reductionPercent).toBeGreaterThan(0);
    expect(result.stats.caveat).toBe(ESTIMATOR_CAVEAT);
    expect(result.method).toBe("heuristic-bpe-v1");
  });

  it("compacts facts and requirements into short lines", () => {
    const result = optimizeContext(blocks, { aggressiveness: "light" });
    expect(result.text).toContain("database: MySQL");
    expect(result.text).toMatch(/- MUST NOT: paid APIs/);
  });

  it("never drops everything when no query is given", () => {
    const result = optimizeContext(blocks, { aggressiveness: "aggressive" });
    expect(result.kept.length).toBeGreaterThan(0);
    const relevance = result.steps.find((s) => s.id === "relevance");
    expect(relevance?.detail).toContain("skipped");
  });
});
