/**
 * Dashboard statistics.
 *
 * Every number is computed from data the extension actually stored locally during
 * real audits. Nothing is simulated and no network call is involved.
 */

import type { AuditResult } from "../core/types";
import type { ActivityEvent } from "./telemetry";

export interface DashboardStats {
  generatedAt: number;
  windowStart: number;
  audits: number;
  potentialConflicts: number;
  claimsChecked: number;
  sensitiveWarnings: number;
  requirementChecks: number;
  requirementViolations: number;
  mathChecked: number;
  mathFailed: number;
  citationChecks: number;
  unverifiedActions: number;
  injectionWarnings: number;
  dangerousWarnings: number;
  tokenBefore: number;
  tokenAfter: number;
  /** Estimated token reduction over the window (0..100). */
  tokenSavingsPercent: number;
  /** Verdict distribution for the window. */
  verdicts: Record<AuditResult["verdict"], number>;
  /** Audits per day for the last 7 days (oldest first). */
  daily: Array<{ date: string; audits: number; conflicts: number }>;
  /** Per-site audit counts. */
  bySite: Array<{ site: string; audits: number }>;
}

export interface OptimizationEventSplit {
  before: number;
  after: number;
}

/** Build stats from audit history + the optimization event ledger. */
export function buildStats(
  audits: AuditResult[],
  events: ActivityEvent[],
  options: { sinceMs?: number; now?: number; days?: number } = {},
): DashboardStats {
  const now = options.now ?? Date.now();
  const days = options.days ?? 7;
  const windowStart = options.sinceMs ?? now - 86_400_000; // "today" by default

  const inWindow = audits.filter((a) => a.createdAt >= windowStart);
  const eventsInWindow = events.filter((e) => e.at >= windowStart);

  const tokenEvents = eventsInWindow.filter((e) => e.type === "context-optimized" && typeof e.value === "number");
  const tokenBefore = tokenEvents.reduce((sum, e) => sum + (typeof e.value === "number" ? e.value : 0), 0);
  const tokenAfter = tokenEvents.reduce((sum, e) => sum + (typeof e.value2 === "number" ? e.value2 : 0), 0);

  const verdicts: DashboardStats["verdicts"] = { OK: 0, REVIEW_RECOMMENDED: 0, ATTENTION_REQUIRED: 0 };
  for (const audit of inWindow) verdicts[audit.verdict]++;

  const daily: DashboardStats["daily"] = [];
  const dayMs = 86_400_000;
  for (let i = days - 1; i >= 0; i--) {
    const start = new Date(now - i * dayMs);
    start.setHours(0, 0, 0, 0);
    const end = start.getTime() + dayMs;
    const dayAudits = audits.filter((a) => a.createdAt >= start.getTime() && a.createdAt < end);
    daily.push({
      date: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`,
      audits: dayAudits.length,
      conflicts: dayAudits.reduce((sum, a) => sum + a.counts.conflicts, 0),
    });
  }

  const siteMap = new Map<string, number>();
  for (const audit of audits) siteMap.set(audit.site, (siteMap.get(audit.site) ?? 0) + 1);

  return {
    generatedAt: now,
    windowStart,
    audits: inWindow.length,
    potentialConflicts: inWindow.reduce((sum, a) => sum + a.counts.conflicts, 0),
    claimsChecked: inWindow.reduce((sum, a) => sum + a.counts.claims, 0),
    sensitiveWarnings: eventsInWindow.filter((e) => e.type === "privacy-warning").reduce((sum, e) => sum + (e.value ?? 1), 0),
    requirementChecks: inWindow.reduce((sum, a) => sum + a.counts.requirementChecked, 0),
    requirementViolations: inWindow.reduce((sum, a) => sum + a.counts.requirementFailed, 0),
    mathChecked: inWindow.reduce((sum, a) => sum + a.counts.mathChecked, 0),
    mathFailed: inWindow.reduce((sum, a) => sum + a.counts.mathFailed, 0),
    citationChecks: inWindow.reduce((sum, a) => sum + a.counts.citationsChecked, 0),
    unverifiedActions: inWindow.reduce((sum, a) => sum + a.counts.unverifiedActions, 0),
    injectionWarnings: eventsInWindow.filter((e) => e.type === "injection-warning").reduce((sum, e) => sum + (e.value ?? 1), 0),
    dangerousWarnings: eventsInWindow.filter((e) => e.type === "dangerous-warning").reduce((sum, e) => sum + (e.value ?? 1), 0),
    tokenBefore,
    tokenAfter,
    tokenSavingsPercent: tokenBefore === 0 ? 0 : Math.round(((tokenBefore - tokenAfter) / tokenBefore) * 1000) / 10,
    verdicts,
    daily,
    bySite: Array.from(siteMap.entries())
      .map(([site, count]) => ({ site, audits: count }))
      .sort((a, b) => b.audits - a.audits),
  };
}

export function emptyStats(now = Date.now()): DashboardStats {
  return buildStats([], [], { now, sinceMs: now - 86_400_000 });
}
