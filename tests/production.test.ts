import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, withDefaults } from "../src/database/settings";
import { PROVENANCE_LABEL, PROVENANCE_WEIGHT } from "../src/core/types";
import { computeVerdict } from "../src/core/audit";
import { ALL_ADAPTERS, adapterForUrl } from "../src/adapters/registry";
import type { CheckSection, Settings } from "../src/core/types";

describe("settings: audit mode migration", () => {
  it("defaults to smart mode", () => {
    const settings = withDefaults(undefined);
    expect(settings.auditMode).toBe("smart");
    expect(settings.disabledSections).toEqual([]);
  });

  it("keeps legacy autoAudit:false as OFF — never silently re-enables auditing", () => {
    // A record written by the pre-auditMode version has no auditMode field at all.
    const stored = { autoAudit: false, theme: "dark", onboarded: true } as Partial<Settings>;
    const settings = withDefaults(stored);
    expect(settings.auditMode).toBe("off");
  });

  it("maps legacy autoAudit:true to smart", () => {
    const stored = { autoAudit: true } as Partial<Settings>;
    const settings = withDefaults(stored);
    expect(settings.auditMode).toBe("smart");
  });

  it("respects an explicitly stored auditMode over the legacy boolean", () => {
    const stored = { autoAudit: false, auditMode: "strict" } as Partial<Settings>;
    const settings = withDefaults(stored);
    expect(settings.auditMode).toBe("strict");
  });

  it("repairs an out-of-range auditMode using the legacy boolean", () => {
    const stored = { autoAudit: false, auditMode: "sometimes" as unknown as Settings["auditMode"] } as Partial<Settings>;
    const settings = withDefaults(stored);
    expect(settings.auditMode).toBe("off");
  });

  it("always returns an array for disabledSections", () => {
    const settings = withDefaults({ disabledSections: undefined as unknown as string[] });
    expect(Array.isArray(settings.disabledSections)).toBe(true);
  });
});

describe("settings: trust hierarchy", () => {
  it("orders the eight provenance tiers deterministically", () => {
    expect(PROVENANCE_WEIGHT.USER_CONFIRMED).toBeGreaterThan(PROVENANCE_WEIGHT.USER_UPDATED);
    expect(PROVENANCE_WEIGHT.USER_UPDATED).toBeGreaterThan(PROVENANCE_WEIGHT.VERIFIED_SOURCE);
    expect(PROVENANCE_WEIGHT.VERIFIED_SOURCE).toBeGreaterThan(PROVENANCE_WEIGHT.DOCUMENT);
    expect(PROVENANCE_WEIGHT.DOCUMENT).toBeGreaterThan(PROVENANCE_WEIGHT.MANUAL_ENTRY);
    expect(PROVENANCE_WEIGHT.MANUAL_ENTRY).toBeGreaterThan(PROVENANCE_WEIGHT.WEB_SOURCE);
    expect(PROVENANCE_WEIGHT.WEB_SOURCE).toBeGreaterThan(PROVENANCE_WEIGHT.AI_GENERATED);
    expect(PROVENANCE_WEIGHT.AI_GENERATED).toBeGreaterThan(PROVENANCE_WEIGHT.UNVERIFIED);
    for (const key of Object.keys(PROVENANCE_WEIGHT)) {
      expect(PROVENANCE_LABEL[key as keyof typeof PROVENANCE_LABEL], `label for ${key}`).toBeTruthy();
    }
  });
});

describe("audit: disabled sections", () => {
  const failingMath: CheckSection = {
    id: "math",
    title: "Math verification",
    status: "fail",
    items: [{ id: "m1", kind: "CALC", status: "fail", message: "250 * 3 = 700 is wrong", why: "Arithmetic check" }],
  };
  const mathCounts = {
    mathFailed: 1,
    conflicts: 0,
    numericalInconsistencies: 0,
    citationsUnsupported: 0,
    unverifiedActions: 0,
    complianceFailed: 0,
    completenessMissing: 0,
    sensitiveHits: 0,
    dateFailed: 0,
    codeIssues: 0,
    unitFailed: 0,
    requirementFailed: 0,
  } as unknown as Parameters<typeof computeVerdict>[0];

  it("a failing enabled section forces ATTENTION_REQUIRED", () => {
    const verdict = computeVerdict(mathCounts, [failingMath], "standard", []);
    expect(verdict).toBe("ATTENTION_REQUIRED");
  });

  it("a disabled section cannot influence the verdict", () => {
    const verdict = computeVerdict(mathCounts, [failingMath], "standard", ["math"]);
    expect(verdict).toBe("OK");
  });
});

describe("adapters: pack metadata", () => {
  it("every adapter declares a pack version and verification month", () => {
    for (const adapter of ALL_ADAPTERS) {
      expect(adapter.packVersion, `${adapter.id}.packVersion`).toBeGreaterThan(0);
      expect(adapter.domVerified, `${adapter.id}.domVerified`).toMatch(/^\d{4}-\d{2}$/);
    }
  });

  it("resolves chatgpt.com to the ChatGPT adapter with metadata intact", () => {
    const adapter = adapterForUrl("https://chatgpt.com/c/abc");
    expect(adapter?.id).toBe("chatgpt");
    expect(adapter?.packVersion).toBeGreaterThan(0);
  });
});
