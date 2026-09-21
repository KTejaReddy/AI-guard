import { describe, expect, it } from "vitest";
import { matchFactSubjects, scanContext, subjectTerms, valueCandidates } from "../src/core/memory/matching";
import type { Fact } from "../src/core/types";

function fact(overrides: Partial<Fact> = {}): Fact {
  return {
    id: overrides.id ?? "f1",
    key: overrides.key ?? "database",
    label: overrides.label ?? "Database",
    value: overrides.value ?? "MySQL",
    aliases: overrides.aliases ?? ["db"],
    category: overrides.category ?? "project",
    provenance: overrides.provenance ?? "USER_CONFIRMED",
    source: overrides.source ?? "user",
    projectId: null,
    status: overrides.status ?? "active",
    createdAt: 0,
    updatedAt: 0,
    lastConfirmedAt: 0,
    expiresAt: overrides.expiresAt ?? null,
    version: 1,
    matchCount: 0,
    encrypted: false,
  };
}

describe("fact subject matching", () => {
  it("matches labels and aliases", () => {
    const matches = matchFactSubjects("Your app uses MongoDB for storage. The db layer is fast.", [fact()]);
    expect(matches.length).toBeGreaterThanOrEqual(1);
    expect(subjectTerms(fact()).some((t) => t.toLowerCase() === "db")).toBe(true);
  });

  it("ignores unrelated text", () => {
    expect(matchFactSubjects("This answer is about cooking pasta.", [fact()])).toHaveLength(0);
  });
});

describe("conflict detection", () => {
  it("detects a differing asserted value", () => {
    const scan = scanContext("Your application uses MongoDB as its primary store.", [fact()]);
    expect(scan.conflicts).toHaveLength(1);
    expect(scan.conflicts[0].candidate).toBe("MongoDB");
    expect(scan.conflicts[0].factValue).toBe("MySQL");
    expect(scan.conflicts[0].severity).toBe("high");
    expect(scan.conflicts[0].message).toContain("Stored information differs");
  });

  it("does not flag a sentence where the AI explicitly rules the value out", () => {
    const scan = scanContext("You should not use MongoDB here; MySQL is what your project uses.", [fact()]);
    expect(scan.conflicts.filter((c) => c.candidate === "MongoDB")).toHaveLength(0);
  });

  it("reports alternatives as low severity rather than a conflict", () => {
    const scan = scanContext("Options for the database include MongoDB, Redis or SQLite.", [fact()]);
    const alternative = scan.conflicts.find((c) => c.kind === "alternative_mentioned");
    expect(alternative).toBeDefined();
    expect(alternative!.severity).toBe("low");
    expect(alternative!.message).toContain("mentions");
  });

  it("never claims hallucination and always explains the method", () => {
    const scan = scanContext("The backend uses PostgreSQL.", [fact()]);
    expect(scan.conflicts[0].why).toContain("keyword-and-value comparison");
    expect(scan.conflicts[0].why.toLowerCase()).not.toContain("hallucinat");
    expect(scan.conflicts[0].why).toContain("user confirmed");
  });

  it("detects numeric differences for stored numeric facts", () => {
    const scan = scanContext("The API listens on port 3000.", [fact({ key: "api port", label: "API port", value: "8000", aliases: [] })]);
    expect(scan.conflicts).toHaveLength(1);
    expect(scan.conflicts[0].kind).toBe("numeric_differs");
    expect(scan.conflicts[0].candidate).toContain("3000");
  });

  it("does not flag equal values written differently", () => {
    expect(scanContext("We use mysql in production.", [fact()])).toHaveLength === undefined;
    expect(scanContext("We use mysql in production.", [fact()]).conflicts).toHaveLength(0);
  });

  it("lowers severity for AI-generated stored facts", () => {
    const scan = scanContext("The project uses PostgreSQL.", [fact({ provenance: "AI_GENERATED" })]);
    expect(scan.conflicts[0].severity).toBe("medium");
  });

  it("extracts quoted values as candidates", () => {
    const candidates = valueCandidates('The database is "CockroachDB" in this setup.', fact());
    expect(candidates.some((c) => c.text === "CockroachDB")).toBe(true);
  });
});
