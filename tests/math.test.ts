import { describe, expect, it } from "vitest";
import { evaluateExpression, hasVariable, parseExpression, tokenize } from "../src/core/math/parser";
import { findCalculations, verifyMath, verifyPercentChange } from "../src/core/math/verifier";

describe("math parser", () => {
  it("evaluates arithmetic with precedence and parentheses", () => {
    expect(evaluateExpression("2 + 3 * 4")).toBe(14);
    expect(evaluateExpression("(2 + 3) * 4")).toBe(20);
    expect(evaluateExpression("10 / 4")).toBe(2.5);
    expect(evaluateExpression("2 ^ 10")).toBe(1024);
    expect(evaluateExpression("-5 + 12")).toBe(7);
  });

  it("supports functions, commas and percentages", () => {
    expect(evaluateExpression("avg(10, 20, 30)")).toBe(20);
    expect(evaluateExpression("sum(1,2,3,4)")).toBe(10);
    expect(evaluateExpression("median(1, 5, 3)")).toBe(3);
    expect(evaluateExpression("50 % of 400")).toBe(200);
    expect(evaluateExpression("round(3.14159, 2)")).toBeCloseTo(3.14);
  });

  it("ignores thousands separators and recognises variables", () => {
    const tokens = tokenize("1,234.5 + 0.5");
    expect(tokens.filter((t) => t.type === "num").length).toBe(2);
    expect(evaluateExpression("1,234.5 + 0.5")).toBe(1235);
    expect(hasVariable("x + 5")).toBe(true);
    expect(hasVariable("2 + 5")).toBe(false);
    expect(parseExpression("2 + 2")).toBeTruthy();
  });

  it("rejects malformed input instead of guessing", () => {
    expect(() => evaluateExpression("2 +")).toThrow();
    expect(() => evaluateExpression("(1 + 2")).toThrow();
    expect(() => evaluateExpression("2 @ 3")).toThrow();
  });
});

describe("math verification of AI text", () => {
  it("verifies a correct calculation and reports it as verified", () => {
    const checks = verifyMath("The total is 24 * 4 = 96. Done.");
    expect(checks).toHaveLength(1);
    expect(checks[0].status).toBe("match");
    expect(checks[0].computed).toBe(96);
  });

  it("detects an incorrect calculation", () => {
    const checks = verifyMath("12 * 31 = 400 approximately.");
    const mismatch = checks.find((c) => c.status === "mismatch");
    expect(mismatch).toBeDefined();
    expect(mismatch!.computed).toBe(372);
    expect(mismatch!.reported).toBe(400);
    expect(mismatch!.message).toContain("Calculation mismatch");
  });

  it("accepts rounding differences but rejects real errors", () => {
    const rounded = verifyMath("100 / 3 = 33.33");
    expect(rounded[0].status).not.toBe("mismatch");
    const wrong = verifyMath("100 / 3 = 33.33 + 1");
    expect(wrong.length).toBeGreaterThan(0);
  });

  it("evaluates percent-of calculations", () => {
    const checks = verifyMath("25% of 400 = 90");
    expect(checks[0].status).toBe("mismatch");
    expect(checks[0].computed).toBe(100);
  });

  it("skips algebraic statements instead of judging them", () => {
    expect(findCalculations("x + 5 = 10")).toHaveLength(0);
  });

  it("checks percent-change statements", () => {
    const good = verifyPercentChange("Sales went from 80 to 100, which is a 25% increase.");
    expect(good[0].status).toBe("match");
    const bad = verifyPercentChange("Sales went from 80 to 100, which is a 40% increase.");
    expect(bad[0].status).toBe("mismatch");
  });

  it("never reports a mismatch for text without explicit equations", () => {
    expect(verifyMath("This answer contains no arithmetic at all.")).toHaveLength(0);
  });
});
