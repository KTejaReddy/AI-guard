import { describe, expect, it } from "vitest";
import { checkGoal, checkRequirements, suggestRequirement } from "../src/core/requirements/engine";
import { checkCompliance, extractConstraints } from "../src/core/requirements/compliance";
import { buildChecklist, checkCompleteness } from "../src/core/requirements/completeness";
import type { Goal, Requirement } from "../src/core/types";

function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    id: "r1",
    projectId: null,
    label: "No paid APIs",
    kind: "forbid",
    terms: ["paid api", "subscription", "credit card"],
    pattern: null,
    rationale: "The project must stay free.",
    active: true,
    createdAt: 0,
    updatedAt: 0,
    violations: 0,
    checks: 0,
    ...overrides,
  };
}

describe("requirement lock", () => {
  it("detects a forbidden term with evidence", () => {
    const report = checkRequirements("You could use the paid API from that vendor for faster results.", [requirement()]);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0].matched[0]).toBe("paid api");
    expect(report.violations[0].evidence).toContain("paid API");
    expect(report.violations[0].message).toContain("Possible requirement conflict");
  });

  it("passes when nothing forbidden appears", () => {
    const report = checkRequirements("Use the open-source library with a local model.", [requirement()]);
    expect(report.violations).toHaveLength(0);
    expect(report.satisfied).toBe(1);
  });

  it("reports a missing required element as “not detected”, not as proof of absence", () => {
    const report = checkRequirements("Here is a long answer that never mentions the framework you asked about, and it keeps going for quite a while to exceed the minimum length used by the checker.", [
      requirement({ kind: "require", label: "Must use React", terms: ["react", "jsx"] }),
    ]);
    expect(report.missing).toHaveLength(1);
    expect(report.missing[0].message).toContain("not detected");
    expect(report.missing[0].why).toContain("not detected");
  });

  it("supports regex rules and inactive requirements", () => {
    const report = checkRequirements("Cost: $49/month for the pro tier.", [requirement({ kind: "forbid", terms: [], pattern: "\\$\\d+\\s*/\\s*month" })]);
    expect(report.violations).toHaveLength(1);
    const inactive = checkRequirements("Anything.", [requirement({ active: false })]);
    expect(inactive.results[0].status).toBe("inactive");
  });

  it("suggests deterministic terms from a requirement sentence", () => {
    const suggestion = suggestRequirement("Must be free with no API key");
    expect(suggestion.kind).toBe("forbid");
    expect(suggestion.terms).toContain("paid");
    expect(suggestion.terms).toContain("api key");
    const fallback = suggestRequirement("The report must mention wombats");
    expect(fallback.terms.length).toBeGreaterThan(0);
    expect(fallback.rationale).toContain("No rule matched");
  });
});

describe("goal lock", () => {
  const goal: Goal = {
    id: "g1",
    projectId: null,
    text: "Build a completely free browser extension with no AI model inside",
    keywords: ["browser", "extension"],
    active: true,
    createdAt: 0,
    updatedAt: 0,
  };

  it("flags a response that recommends a paid service", () => {
    const report = checkGoal("For production you should use the paid plan of that service.", [goal], []);
    expect(report.conflicts.length).toBeGreaterThan(0);
    expect(report.conflicts[0].message).toContain("paid plan");
    expect(report.conflicts[0].why).toContain("your own");
  });

  it("flags AI-model recommendations against a no-AI constraint", () => {
    const report = checkGoal("You can call gpt-4 through the OpenAI API for this.", [goal], ["No AI: no LLM allowed"]);
    expect(report.conflicts.some((c) => c.ruleId === "no-ai")).toBe(true);
  });

  it("reports keyword coverage without judging relevance absolutely", () => {
    const report = checkGoal("This extension for the browser is fine.", [goal]);
    expect(report.keywordCoverage).toBeGreaterThan(0.5);
    const weak = checkGoal("Totally unrelated content about gardening.", [goal]);
    expect(weak.keywordCoverage).toBeLessThan(0.5);
    expect(weak.missingKeywords.length).toBeGreaterThan(0);
  });

  it("does not invent conflicts when the goal does not mention the topic", () => {
    const report = checkGoal("Use the paid enterprise plan.", [goal], []);
    expect(report.conflicts).toHaveLength(0);
  });
});

describe("instruction compliance", () => {
  it("extracts explicit constraints from a prompt", () => {
    const constraints = extractConstraints("Give 3 points in a table, keep it under 50 words, use Python and include code.");
    const kinds = constraints.map((c) => c.kind);
    expect(kinds).toContain("count");
    expect(kinds).toContain("table");
    expect(kinds).toContain("max-words");
    expect(kinds).toContain("language");
    expect(kinds).toContain("code-block");
    expect(constraints.find((c) => c.kind === "count")?.value).toBe(3);
  });

  it("detects wrong counts, missing tables and length overruns", () => {
    const constraints = extractConstraints("Give 3 points in a table.");
    const results = checkCompliance("Just one sentence without any table structure.", constraints);
    const count = results.find((r) => r.constraint.kind === "count");
    const table = results.find((r) => r.constraint.kind === "table");
    expect(count?.status).toBe("violated");
    expect(table?.status).toBe("violated");

    const long = checkCompliance("word ".repeat(60), extractConstraints("Keep it under 20 words."));
    expect(long[0].status).toBe("violated");
  });

  it("passes when the response satisfies the constraints", () => {
    const response = "Intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    const results = checkCompliance(response, extractConstraints("Show a table."));
    expect(results[0].status).toBe("passed");
  });

  it("validates JSON with the real parser", () => {
    const good = checkCompliance('```json\n{"a": 1}\n```', extractConstraints("Answer in JSON."));
    expect(good[0].status).toBe("passed");
    const bad = checkCompliance('```json\n{"a": }\n```', extractConstraints("Answer in JSON."));
    expect(bad[0].status).toBe("violated");
    expect(bad[0].message).toContain("parsing failed");
  });

  it("checks the requested language against fenced code", () => {
    const results = checkCompliance("```python\nprint('hi')\n```", extractConstraints("Write it in Python."));
    expect(results[0].status).toBe("passed");
    const wrong = checkCompliance("```javascript\nconsole.log('hi')\n```", extractConstraints("Write it in Python."));
    expect(wrong[0].status).toBe("violated");
  });
});

describe("response completeness", () => {
  it("builds a checklist from the user's request and finds coverage", () => {
    const checklist = buildChecklist("Explain the feature, give the architecture, and include setup instructions.");
    expect(checklist.length).toBeGreaterThanOrEqual(2);
    const response =
      "The feature is a local reliability layer. Architecture: a background worker with an adapter layer. Setup instructions: load the unpacked extension in Chrome.";
    const checked = checkCompleteness(response, checklist);
    expect(checked.some((c) => c.status === "found")).toBe(true);
  });

  it("marks unanswered requests as not detected", () => {
    const checklist = buildChecklist("Give the architecture and include setup instructions.");
    const checked = checkCompleteness("The weather is nice today and the garden looks good.", checklist);
    expect(checked.every((c) => c.status === "not-detected")).toBe(true);
    expect(checked[0].message).toContain("Not detected");
  });
});
