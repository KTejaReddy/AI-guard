import { describe, expect, it } from "vitest";
import { convert, lookupUnit, UNITS } from "../src/core/units/convert";
import { verifyUnits } from "../src/core/units/verifier";

describe("unit table", () => {
  it("converts length, mass, speed, time and temperature", () => {
    expect(convert(1, "km", "mi").value).toBeCloseTo(0.621371, 5);
    expect(convert(100, "kilometers", "miles").value).toBeCloseTo(62.1371, 3);
    expect(convert(1, "kg", "lb").value).toBeCloseTo(2.20462, 4);
    expect(convert(100, "km/h", "mph").value).toBeCloseTo(62.1371, 3);
    expect(convert(2, "hours", "minutes").value).toBe(120);
    expect(convert(0, "°C", "°F").value).toBe(32);
    expect(convert(100, "°C", "°F").value).toBe(212);
    expect(convert(68, "°F", "°C").value).toBeCloseTo(20, 6);
    expect(convert(0, "°C", "K").value).toBeCloseTo(273.15, 6);
  });

  it("refuses incompatible quantities", () => {
    const result = convert(5, "kg", "km");
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("incompatible-quantity");
  });

  it("reports unknown units instead of guessing", () => {
    expect(convert(1, "florbs", "m").ok).toBe(false);
    expect(lookupUnit("miles per hour")?.symbol).toBe("mph");
    expect(UNITS.length).toBeGreaterThan(50);
  });
});

describe("unit verification of AI text", () => {
  it("verifies correct conversions", () => {
    const checks = verifyUnits("The distance is 10 km = 6.21 mi.");
    expect(checks[0].status).not.toBe("mismatch");
  });

  it("detects incorrect conversions", () => {
    const checks = verifyUnits("5 km = 5 miles");
    expect(checks[0].status).toBe("mismatch");
    expect(checks[0].message).toContain("Incorrect conversion");
  });

  it("flags conversions between incompatible units", () => {
    const checks = verifyUnits("The box weighs 5 kg = 12 km.");
    expect(checks[0].status).toBe("incompatible");
  });

  it("surfaces decimal/binary data ambiguity instead of calling it an error", () => {
    const checks = verifyUnits("The file is 1 GB = 1024 MB.");
    expect(checks[0].status).toBe("ambiguous");
    expect(checks[0].why).toContain("1000");
  });

  it("returns nothing when there is no conversion statement", () => {
    expect(verifyUnits("The speed is high.")).toHaveLength(0);
  });
});
