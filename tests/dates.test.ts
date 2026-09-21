import { describe, expect, it } from "vitest";
import { parseDates, parseDurations, parseRelativeDates, weekdayNameFor } from "../src/core/dates/parser";
import { daysBetween, detectOutdated, verifyDates } from "../src/core/dates/verifier";

describe("date parsing", () => {
  it("parses ISO, day-first and month-first forms", () => {
    const dates = parseDates("Between 2026-09-20 and 20 September 2026 and September 21, 2026.");
    expect(dates.map((d) => d.iso).filter(Boolean)).toEqual(["2026-09-20", "2026-09-20", "2026-09-21"]);
  });

  it("marks ambiguous numeric dates instead of assuming a locale", () => {
    const [date] = parseDates("Deadline: 03/04/2026");
    expect(date.ambiguous).toBe(true);
    expect(date.alternatives).toEqual(["2026-04-03", "2026-03-04"]);
  });

  it("detects impossible calendar dates and leap years", () => {
    const [invalid] = parseDates("The meeting is on 2026-02-30.");
    expect(invalid.invalid).toContain("February");
    const [leap] = parseDates("Scheduled 2025-02-29");
    expect(leap.invalid).toContain("not a leap year");
    const [validLeap] = parseDates("Scheduled 2028-02-29");
    expect(validLeap.invalid).toBeNull();
  });

  it("resolves relative expressions against a reference date", () => {
    const relatives = parseRelativeDates("Deliver it in 3 days and check back next week.", new Date("2026-09-15T10:00:00Z"));
    expect(relatives[0].iso).toBe("2026-09-18");
    expect(relatives[1].iso).toBe("2026-09-22");
  });

  it("computes weekdays and durations", () => {
    expect(weekdayNameFor("2026-09-20")).toBe("Sunday");
    expect(daysBetween("2026-01-01", "2026-03-01")).toBe(59);
    expect(parseDurations("in 2 hours and 30 minutes")[1].ms).toBe(30 * 60_000);
  });
});

describe("date verification", () => {
  it("flags weekday mismatches", () => {
    const checks = verifyDates("The deadline is Monday, 20 September 2026.");
    const mismatch = checks.find((c) => c.status === "weekday-mismatch");
    expect(mismatch).toBeDefined();
    expect(mismatch!.message).toContain("Sunday");
  });

  it("accepts correct weekday/date pairs", () => {
    const checks = verifyDates("The deadline is Sunday, 20 September 2026.");
    expect(checks.some((c) => c.status === "weekday-mismatch")).toBe(false);
    expect(checks.some((c) => c.status === "ok")).toBe(true);
  });

  it("detects impossible durations", () => {
    const checks = verifyDates("The project runs from 2026-01-01 to 2026-03-01, a total of 5 days.");
    const mismatch = checks.find((c) => c.status === "duration-mismatch");
    expect(mismatch).toBeDefined();
    expect(mismatch!.computed).toContain("59 days");
  });

  it("detects broken timeline ordering", () => {
    const checks = verifyDates("Phase one ends 2026-05-01 before phase two starts 2026-01-01.");
    expect(checks.some((c) => c.status === "timeline-order")).toBe(true);
  });
});

describe("outdated information detection", () => {
  it("flags old publication years relative to the current year", () => {
    const findings = detectOutdated("According to the report published in 2016, the API is stable.", { now: new Date("2026-09-15T00:00:00Z") });
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0].message).toContain("Possibly outdated");
    expect(findings[0].age).toBe(10);
  });

  it("does not flag recent years", () => {
    expect(detectOutdated("Updated in 2026 with new data.", { now: new Date("2026-09-15T00:00:00Z") })).toHaveLength(0);
  });
});
