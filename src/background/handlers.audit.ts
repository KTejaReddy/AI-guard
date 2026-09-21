/**
 * Background handlers for auditing, citations, statistics, comparison, the token
 * optimizer, hand-off packages, permissions and data management.
 */

import { runLocalAudit } from "../core/audit";
import type { AuditResult, CheckItem, CheckSection } from "../core/types";
import { extractCitations } from "../core/citations/extract";
import { verifyCitation, type CitationCheck } from "../core/citations/verify";
import { compareResponses } from "../core/context/compare";
import { optimizeContext, type ContextBlock } from "../core/token/optimizer";
import { estimateTokens } from "../core/token/estimator";
import { buildStats } from "../database/stats";
import { blockedReasonFor, createFetcher } from "./fetcher";
import { state } from "./state";
import type { ApiMap } from "../utils/messaging";
import type { Handler } from "./handlers.memory";
import { log } from "../utils/log";

const bg = () => state();

function windowStartFor(window: "today" | "7d" | "30d" | "all", now = Date.now()): number {
  switch (window) {
    case "today": {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    case "7d":
      return now - 7 * 86_400_000;
    case "30d":
      return now - 30 * 86_400_000;
    default:
      return 0;
  }
}

function citationSectionFrom(checks: CitationCheck[], total: number): CheckSection {
  const items: CheckItem[] = checks.map((check) => {
    const status: CheckItem["status"] =
      check.status === "SOURCE_UNREACHABLE" || check.status === "HTTP_ERROR"
        ? "fail"
        : check.status === "MALFORMED"
          ? "fail"
          : check.status === "BLOCKED" || check.status === "NOT_CHECKED"
            ? "unavailable"
            : check.support === "NO_RELEVANT_TERMS"
              ? "warn"
              : "ok";
    return {
      id: check.id,
      kind: check.status === "MALFORMED" ? "MALFORMED" : "SOURCE",
      status,
      message: check.message,
      evidence: check.detail,
      comparison: check.finalUrl ?? check.url,
      why: check.why,
      data: {
        httpStatus: check.httpStatus,
        support: check.support,
        termOverlap: check.termOverlap,
        matchedTerms: check.matchedTerms,
        publishedYear: check.publishedYear,
        redirected: check.redirected,
        url: check.url,
      },
    };
  });
  if (total > checks.length) {
    items.push({
      id: "citations:limited",
      kind: "SOURCE-STATUS",
      status: "info",
      message: `${total - checks.length} further link(s) were not checked (limit ${checks.length} per audit).`,
      why: "Citation requests are capped per audit to avoid hammering third-party servers. Change the limit in Settings.",
    });
  }
  const order: CheckItem["status"][] = ["fail", "warn", "unavailable", "info", "ok"];
  let status: CheckSection["status"] = "ok";
  for (const candidate of order) {
    if (items.some((i) => i.status === candidate)) {
      status = candidate;
      break;
    }
  }
  return { id: "citations", title: "Source & citation verification", status, items };
}

export const auditHandlers = {
  "audit.run": (async (payload) => {
    await bg().init();
    const [settings, facts, requirements, goals] = await Promise.all([
      bg().settings.get(),
      bg().facts.list(),
      bg().requirements.active(),
      bg().goals.list(),
    ]);

    const baseInput = {
      text: payload.text,
      prompt: payload.prompt,
      site: payload.site,
      url: payload.url,
      facts,
      requirements,
      goals,
      settings: {
        securityLevel: settings.securityLevel,
        factExpiryWarnings: settings.factExpiryWarnings,
        citationChecking: settings.citationChecking,
        tokenOptimizerEnabled: settings.tokenOptimizerEnabled,
        disabledSections: settings.disabledSections,
      },
      toolEvidence: payload.toolEvidence ?? [],
    };

    let citationSection: CheckSection | undefined;
    const wantCitations = payload.checkCitations ?? settings.citationChecking;
    if (wantCitations && payload.text.length > 0) {
      const citations = extractCitations(payload.text).filter((c) => c.url !== null);
      const checkable = citations.filter((c) => c.malformed.length === 0 && blockedReasonFor(c.url!) === null);
      const limited = checkable.slice(0, Math.max(0, settings.maxCitationChecks));
      if (limited.length > 0) {
        const fetcher = createFetcher({ hasPermission: hasHostPermission });
        const checks: CitationCheck[] = [];
        for (const citation of limited) {
          try {
            checks.push(await verifyCitation(citation, fetcher, { timeoutMs: settings.citationTimeoutMs }));
          } catch (err) {
            log.warn("citation check failed", err);
          }
        }
        for (const check of checks) {
          await bg().sources.record({
            url: check.url,
            domain: check.domain ?? "unknown",
            lastCheckedAt: Date.now(),
            lastStatus:
              check.status === "SOURCE_EXISTS" || check.status === "REDIRECTED"
                ? "ok"
                : check.status === "SOURCE_UNREACHABLE"
                  ? "unreachable"
                  : check.status === "HTTP_ERROR"
                    ? "http_error"
                    : check.status === "BLOCKED"
                      ? "blocked"
                      : "unknown",
            lastHttpStatus: check.httpStatus,
            title: check.title,
            publishedYear: check.publishedYear,
          });
        }
        citationSection = citationSectionFrom(checks, citations.length);
        for (const check of checks) {
          if (check.support === "NO_RELEVANT_TERMS" || check.status === "SOURCE_UNREACHABLE" || check.status === "HTTP_ERROR") {
            await bg().events.record({ type: "audit", site: payload.site, value: 1, detail: `citation ${check.status}` });
          }
        }
      }
    }

    const result = runLocalAudit({ ...baseInput, ...(citationSection ? { citationSection } : {}) });
    await bg().audits.save(result);
    await bg().facts.recordMatch(
      result.sections
        .find((s) => s.id === "context")
        ?.items.map((i) => i.data?.factId)
        .filter((id): id is string => typeof id === "string") ?? [],
    );
    const requirementResults =
      result.sections
        .find((s) => s.id === "requirements")
        ?.items.filter((i) => typeof i.data?.requirementId === "string")
        .map((i) => ({ id: i.data!.requirementId as string, violation: i.status === "fail" })) ?? [];
    await bg().requirements.recordChecks(requirementResults);

    await bg().events.record({
      type: "audit",
      site: payload.site,
      value: result.counts.claims,
      detail: `${result.verdict} · ${result.counts.conflicts} conflicts · ${result.counts.mathChecked} math`,
    });
    if (result.counts.sensitiveHits > 0) {
      await bg().events.record({ type: "privacy-warning", site: payload.site, value: result.counts.sensitiveHits });
    }
    if (result.counts.injections > 0) {
      await bg().events.record({ type: "injection-warning", site: payload.site, value: result.counts.injections });
    }
    if (result.counts.dangerousActions > 0) {
      await bg().events.record({ type: "dangerous-warning", site: payload.site, value: result.counts.dangerousActions });
    }
    if (result.counts.conflicts > 0) {
      await bg().events.record({ type: "conflict", site: payload.site, value: result.counts.conflicts });
    }
    if (requirementResults.some((r) => r.violation)) {
      await bg().events.record({
        type: "requirement-protected",
        site: payload.site,
        value: requirementResults.filter((r) => r.violation).length,
      });
    }
    return result;
  }) as Handler<"audit.run">,

  "audit.history": (async (payload) => {
    await bg().init();
    return bg().audits.list(payload.limit ?? 50);
  }) as Handler<"audit.history">,

  "audit.clear": (async () => {
    await bg().init();
    await bg().audits.clear();
    return { cleared: true } as const;
  }) as Handler<"audit.clear">,

  "stats.get": (async (payload) => {
    await bg().init();
    const sinceMs = windowStartFor(payload.window);
    const [audits, events] = await Promise.all([bg().audits.list(400), bg().events.list(4000)]);
    return buildStats(audits, events, { sinceMs });
  }) as Handler<"stats.get">,

  "responses.register": (async (payload) => {
    await bg().init();
    const record = await bg().responses.upsert({
      site: payload.site,
      url: payload.url,
      tabId: payload.tabId,
      text: payload.text,
      prompt: payload.prompt,
    });
    return { id: record.id };
  }) as Handler<"responses.register">,

  "responses.list": (async () => {
    await bg().init();
    return bg().responses.list();
  }) as Handler<"responses.list">,

  "responses.clear": (async () => {
    await bg().init();
    await bg().responses.clear();
    return { cleared: true } as const;
  }) as Handler<"responses.clear">,

  "compare.run": (async (payload) => {
    await bg().init();
    const settings = await bg().settings.get();
    const windowMs = (payload.windowMinutes ?? settings.comparisonWindowMs / 60000) * 60000;
    const all = await bg().responses.list();
    const within = all.filter((r) => Date.now() - r.at <= windowMs);
    const result = compareResponses(
      within.map((r) => ({ site: r.site, url: r.url, at: r.at, text: r.text })),
    );
    await bg().events.record({ type: "comparison", value: result.entries.length });
    return {
      windowStart: windowMs,
      entries: within.map((r) => ({ site: r.site, url: r.url, at: r.at, text: r.text })),
      sharedNumbers: result.sharedNumbers,
      divergentNumbers: result.divergentNumbers,
      agreements: result.agreements,
      conflicts: result.conflicts,
      note: result.note,
    };
  }) as Handler<"compare.run">,

  "citations.verify": (async (payload) => {
    await bg().init();
    const settings = await bg().settings.get();
    const fetcher = createFetcher({ hasPermission: hasHostPermission });
    const out: CitationCheck[] = [];
    for (const request of payload.citations.slice(0, settings.maxCitationChecks)) {
      const checks = await verifyCitation(
        {
          id: request.url,
          kind: "bare-url",
          raw: request.url,
          url: request.url,
          domain: new URL(request.url).hostname,
          claimSentence: request.claimSentence,
          malformed: [],
          label: request.label ?? null,
          index: 0,
        },
        fetcher,
        { timeoutMs: settings.citationTimeoutMs },
      );
      out.push(checks);
      await bg().sources.record({
        url: checks.url,
        domain: checks.domain ?? "unknown",
        lastCheckedAt: Date.now(),
        lastStatus: checks.status === "SOURCE_EXISTS" || checks.status === "REDIRECTED" ? "ok" : "unknown",
        lastHttpStatus: checks.httpStatus,
        title: checks.title,
        publishedYear: checks.publishedYear,
      });
    }
    return out;
  }) as Handler<"citations.verify">,

  "optimizer.run": (async (payload) => {
    await bg().init();
    const result = optimizeContext(payload.blocks, {
      query: payload.query,
      ...(payload.aggressiveness ? { aggressiveness: payload.aggressiveness } : {}),
    });
    await bg().events.record({
      type: "context-optimized",
      value: result.stats.before,
      value2: result.stats.after,
      detail: `${result.stats.reductionPercent}% estimated reduction`,
    });
    return result;
  }) as Handler<"optimizer.run">,

  "handoff.build": (async (payload) => {
    await bg().init();
    const [settings, facts, requirements, goals, audits] = await Promise.all([
      bg().settings.get(),
      bg().facts.list(),
      bg().requirements.active(),
      bg().goals.list(),
      bg().audits.list(5),
    ]);
    const activeGoal = goals.find((g) => g.active) ?? goals[0] ?? null;
    const confirmed = facts.filter((f) => f.status !== "archived" && f.provenance === "USER_CONFIRMED");
    const others = facts.filter((f) => f.status !== "archived" && f.provenance !== "USER_CONFIRMED").slice(0, 25);

    const blocks: ContextBlock[] = [];
    if (activeGoal) blocks.push({ id: "goal", kind: "goal", text: activeGoal.text, pinned: true });
    for (const requirement of requirements) {
      blocks.push({
        id: requirement.id,
        kind: "requirement",
        text: `${requirement.kind === "forbid" ? "MUST NOT" : "MUST"}: ${requirement.label}`,
        pinned: true,
        priority: 10,
      });
    }
    for (const fact of confirmed) {
      blocks.push({
        id: fact.id,
        kind: "fact",
        text: `${fact.label} = ${fact.value}`,
        provenance: "USER_CONFIRMED",
        pinned: true,
        priority: 5,
      });
    }
    for (const fact of others) {
      blocks.push({
        id: fact.id,
        kind: "fact",
        text: `${fact.label} = ${fact.value}`,
        provenance: fact.provenance,
        priority: 2,
      });
    }
    const lastAudit = audits[0];
    if (lastAudit) {
      blocks.push({
        id: "audit-summary",
        kind: "note",
        text:
          `Last audit on ${lastAudit.site}: verdict ${lastAudit.verdict}, ` +
          `${lastAudit.counts.conflicts} conflicts, ${lastAudit.counts.mathFailed} math mismatches, ` +
          `${lastAudit.counts.sensitiveHits} sensitive patterns.`,
        priority: 1,
      });
    }
    if (payload.extraNotes) blocks.push({ id: "extra", kind: "note", text: payload.extraNotes, pinned: true });

    const optimized = optimizeContext(blocks, {
      query: activeGoal ? activeGoal.text : requirements.map((r) => r.label).join(" "),
      aggressiveness: settings.tokenOptimizerAggressiveness,
    });
    const header =
      `# AI Guard context package\n` +
      `Generated locally by AI Guard (no AI model was used).\n` +
      `From: ${payload.fromSite || "unknown"} → To: ${payload.toSite || "unknown"}\n` +
      `Goal: ${activeGoal ? activeGoal.text : "(none set)"}\n\n`;
    const text = header + optimized.text;
    await bg().handoffs.save({
      fromSite: payload.fromSite,
      toSite: payload.toSite,
      goal: activeGoal ? activeGoal.text : "",
      text,
      tokensBefore: optimized.stats.before,
      tokensAfter: optimized.stats.after,
    });
    await bg().events.record({
      type: "context-optimized",
      value: optimized.stats.before,
      detail: `handoff ${optimized.stats.reductionPercent}% estimated reduction`,
    });
    await bg().events.record({ type: "handoff", detail: `${payload.fromSite}→${payload.toSite}`.slice(0, 60) });
    return {
      text,
      tokensBefore: optimized.stats.before,
      tokensAfter: optimized.stats.after,
      stats: optimized.stats,
      goal: activeGoal ? activeGoal.text : "",
      factCount: facts.length,
      requirementCount: requirements.length,
    };
  }) as Handler<"handoff.build">,

  "sites.enable": (async (payload) => {
    const chromeApi = globalThis.chrome;
    const pattern = payload.origin.endsWith("/*") ? payload.origin : `${payload.origin.replace(/\/$/, "")}/*`;
    if (!chromeApi?.permissions) return { ok: false, message: "Permission API unavailable" };
    try {
      const granted = await chromeApi.permissions.request({ origins: [pattern] });
      if (!granted) return { ok: false, message: "Permission was not granted." };
      await bg().init();
      const settings = await bg().settings.get();
      if (!settings.enabledSites.includes(pattern)) {
        await bg().settings.update({ enabledSites: [...settings.enabledSites, pattern] });
      }
      await registerDynamicContentScripts([pattern]);
      return { ok: true, message: `AI Guard is now enabled on ${pattern}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Could not request permission" };
    }
  }) as Handler<"sites.enable">,

  "data.export": (async () => {
    await bg().init();
    const [settings, facts, versions, projects, requirements, goals, sources] = await Promise.all([
      bg().settings.get(),
      bg().facts.list(),
      bg().facts.allVersions(),
      bg().projects.list(),
      bg().requirements.list(),
      bg().goals.list(),
      bg().sources.list(),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      settings,
      facts,
      versions,
      projects,
      requirements,
      goals,
      sources,
      auditCount: await bg().store.count("audit_results"),
      eventCount: await bg().store.count("events"),
    };
  }) as Handler<"data.export">,

  "data.import": (async (payload) => {
    await bg().init();
    const snapshot = payload.snapshot;
    const imported = { facts: 0, requirements: 0, goals: 0, projects: 0 };
    for (const project of snapshot.projects ?? []) {
      if (!(await bg().store.get("projects", project.id))) {
        await bg().store.put("projects", project);
        imported.projects++;
      }
    }
    for (const fact of snapshot.facts ?? []) {
      const result = await bg().facts.add({
        label: fact.label,
        value: fact.value,
        category: fact.category,
        provenance: fact.provenance,
        source: `import (${fact.source})`,
        aliases: fact.aliases,
        expiresAt: fact.expiresAt,
      });
      if (result.action === "created") imported.facts++;
    }
    for (const requirement of snapshot.requirements ?? []) {
      if (!(await bg().store.get("requirements", requirement.id))) {
        await bg().store.put("requirements", requirement);
        imported.requirements++;
      }
    }
    for (const goal of snapshot.goals ?? []) {
      if (!(await bg().store.get("goals", goal.id))) {
        await bg().store.put("goals", goal);
        imported.goals++;
      }
    }
    if (snapshot.settings) await bg().settings.update(snapshot.settings);
    return { imported };
  }) as Handler<"data.import">,

  "data.wipe": (async (payload) => {
    await bg().init();
    const cleared: string[] = [];
    for (const store of ["facts", "fact_versions", "projects", "requirements", "goals", "audit_results", "sources", "events", "dismissals", "handoffs", "responses"] as const) {
      await bg().store.clear(store);
      cleared.push(store);
    }
    if (!payload.keepSettings) {
      await bg().settings.reset();
      cleared.push("settings");
      bg().lock();
    }
    return { cleared };
  }) as Handler<"data.wipe">,

  "ui.open": (async (payload) => {
    const chromeApi = globalThis.chrome;
    const page = payload.page === "dashboard" ? "dashboard/index.html" : payload.page === "settings" ? "settings/index.html" : payload.page === "privacy" ? "privacy/index.html" : "welcome/index.html";
    if (chromeApi?.tabs?.create) await chromeApi.tabs.create({ url: chromeApi.runtime.getURL(page) });
    return { ok: true } as const;
  }) as Handler<"ui.open">,
};

/* ------------------------------ permissions -------------------------------- */

async function hasHostPermission(url: string): Promise<boolean> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.permissions) return false;
  try {
    const origin = `${new URL(url).origin}/*`;
    const granted = await chromeApi.permissions.contains({ origins: [origin] });
    if (granted) return true;
    const broad = await chromeApi.permissions.contains({ origins: ["https://*/*"] });
    return Boolean(broad);
  } catch {
    return false;
  }
}

/** Register the content script on an extra origin the user enabled. */
export async function registerDynamicContentScripts(origins: string[]): Promise<void> {
  const chromeApi = globalThis.chrome;
  if (!chromeApi?.scripting?.registerContentScripts) return;
  const id = "ai-guard-dynamic";
  try {
    const existing = await chromeApi.scripting.getRegisteredContentScripts({ ids: [id] });
    if (existing.length > 0) await chromeApi.scripting.unregisterContentScripts({ ids: [id] });
    await chromeApi.scripting.registerContentScripts([
      {
        id,
        matches: origins,
        js: ["content/content.js"],
        css: ["content/content.css"],
        runAt: "document_idle",
        allFrames: false,
      },
    ]);
  } catch (err) {
    log.warn("dynamic content script registration failed", err);
  }
}

export function estimateFor(text: string): number {
  return estimateTokens(text);
}

export type { AuditResult };
