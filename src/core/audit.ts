/**
 * Audit orchestrator.
 *
 * Runs every applicable deterministic check against an AI response and produces a
 * structured report. There is deliberately no single "accuracy percentage": the
 * verdict is derived from explicit, separately reported indicators.
 */

import type {
  AuditResult,
  AuditVerdict,
  CheckItem,
  CheckSection,
  CheckSectionId,
  CheckStatus,
  Fact,
  Goal,
  Requirement,
  Settings,
  Severity,
} from "./types";
import { checkGoal, checkRequirements } from "./requirements/engine";
import { checkCompliance, extractConstraints } from "./requirements/compliance";
import { buildChecklist, checkCompleteness } from "./requirements/completeness";
import { detectClaims } from "./verification/claims";
import { findNumericInconsistencies } from "./verification/numbers";
import { detectActionClaims, type ToolEvidence } from "./verification/actions";
import { scanContext, expiredFacts } from "./memory/matching";
import { verifyMath, verifyPercentChange } from "./math/verifier";
import { verifyUnits } from "./units/verifier";
import { detectOutdated, verifyDates } from "./dates/verifier";
import { extractCitations } from "./citations/extract";
import { scanForSecrets } from "./privacy/secrets";
import { scanForInjection } from "./security/injection";
import { scanForDangerousActions } from "./security/dangerous";
import { extractCodeBlocks } from "./code/detect";
import { checkAllCodeBlocks } from "./code/staticCheck";

export interface AuditInput {
  /** The AI response text. */
  text: string;
  /** The user's prompt, when known (enables compliance/completeness checks). */
  prompt?: string;
  site: string;
  url: string;
  facts: Fact[];
  requirements: Requirement[];
  goals: Goal[];
  settings: Pick<
    Settings,
    | "securityLevel"
    | "factExpiryWarnings"
    | "citationChecking"
    | "tokenOptimizerEnabled"
    | "disabledSections"
  >;
  /** Evidence text from the site's own tool/status area, when the adapter found any. */
  toolEvidence?: ToolEvidence[];
  /** Pre-computed citation checks (network work happens in the background). */
  citationSection?: CheckSection;
  now?: number;
}

function statusOf(count: number, failThreshold: number): CheckStatus {
  if (count === 0) return "ok";
  return count >= failThreshold ? "fail" : "warn";
}

/** Canonical display titles for audit sections (used for skip records too). */
const SECTION_TITLES: Record<CheckSectionId, string> = {
  claims: "Claims detected",
  context: "Context conflicts",
  requirements: "Requirements & goal lock",
  math: "Math verification",
  units: "Unit verification",
  dates: "Date & timeline checks",
  numbers: "Numerical consistency",
  citations: "Source & citation verification",
  outdated: "Outdated information",
  privacy: "Sensitive data",
  injection: "Prompt-injection shield",
  dangerous: "Dangerous action guard",
  actions: "Action claims",
  code: "Code reliability",
  compliance: "Instruction compliance",
  completeness: "Response completeness",
};

function sectionTitle(id: CheckSectionId): string {
  return SECTION_TITLES[id] ?? id;
}

const SECTIONS: CheckSectionId[] = [
  "claims", "context", "requirements", "math", "units", "dates", "numbers", "citations",
  "outdated", "privacy", "injection", "dangerous", "actions", "code", "compliance", "completeness",
];

function section(id: CheckSectionId, title: string, items: CheckItem[]): CheckSection {
  const order: CheckStatus[] = ["fail", "warn", "unavailable", "info", "ok"];
  let status: CheckStatus = "ok";
  for (const candidate of order) {
    if (items.some((i) => i.status === candidate)) {
      status = candidate;
      break;
    }
  }
  return { id, title, status, items };
}

function sev(status: CheckStatus): Severity {
  return status === "fail" ? "high" : status === "warn" ? "medium" : "low";
}

/**
 * One visible record for a check group the user turned off, so a report always
 * explains why a section is missing instead of looking like a silent failure.
 */
function skippedRecord(): CheckItem[] {
  return [
    {
      id: "disabled",
      kind: "INFO",
      status: "info",
      message: "This check group is turned off in Settings → Audit checks.",
      why: "You disabled this section, so it was not run for this audit.",
    },
  ];
}

/** Run every check that needs no network access. */
export function runLocalAudit(input: AuditInput): AuditResult {
  const now = input.now ?? Date.now();
  const text = input.text ?? "";
  const prompt = input.prompt ?? "";
  const sections: CheckSection[] = [];
  /** Sections the user disabled: skipped entirely, with one visible record. */
  const disabled = new Set(input.settings.disabledSections ?? []);
  const skip = (id: CheckSectionId): boolean => disabled.has(id);

  /* ------------------------------- claims ------------------------------- */
  const claims = detectClaims(text);
  sections.push(
    section(
      "claims",
      "Claims detected",
      claims.length === 0
        ? [
            {
              id: "claims:none",
              kind: "CLAIM",
              status: "info",
              message: "No statements with checkable signals (numbers, dates, URLs, citations) were found.",
              why:
                "AI Guard only marks a statement as a likely claim when it carries a concrete, checkable signal. " +
                "Short or purely conversational answers produce no claim entries.",
            },
          ]
        : claims.slice(0, 40).map((claim) => ({
            id: claim.id,
            kind: claim.kind,
            status: "info" as CheckStatus,
            message: claim.sentence,
            evidence: claim.label,
            why:
              "Signals found in this sentence: " +
              claim.kinds.join(", ") +
              `. Deterministic score ${claim.score}/3 (numbers, dates, URLs, citations, named entities, assertive verbs; hedging words subtract, attribution adds). ` +
              "This is a signal count, not an assessment of truth.",
            data: {
              numbers: claim.numbers,
              dates: claim.dates,
              urls: claim.urls,
              hedged: claim.hedged,
              attributed: claim.attributed,
              score: claim.score,
              kinds: claim.kinds,
            },
          })),
    ),
  );

  /* --------------------------- context conflicts ------------------------- */
  const constraintFacts = input.facts.filter((f) => f.category === "constraints" && f.status !== "archived");
  const scan = scanContext(text, input.facts, { now });
  const goalReport = checkGoal(text, input.goals, constraintFacts.map((f) => `${f.label}: ${f.value}`));
  const expiry = input.settings.factExpiryWarnings ? expiredFacts(input.facts, now) : [];
  const contextItems: CheckItem[] = [];
  for (const conflict of scan.conflicts) {
    contextItems.push({
      id: conflict.id,
      kind: conflict.kind === "numeric_differs" ? "NUMERIC-CONFLICT" : "CONTEXT-CONFLICT",
      status: conflict.severity === "high" ? "fail" : conflict.severity === "medium" ? "warn" : "info",
      message: conflict.message,
      evidence: conflict.sentence,
      // The panel renders "AI says <candidate> / your stored information <comparison>",
      // so the comparison is the stored value itself.
      comparison: conflict.factValue,
      why: conflict.why,
      data: {
        factId: conflict.factId,
        factValue: conflict.factValue,
        candidate: conflict.candidate,
        provenance: conflict.factProvenance,
        kind: conflict.kind,
      },
    });
  }
  for (const stale of scan.staleFacts) {
    contextItems.push({
      id: `expired:${stale.fact.id}`,
      kind: "EXPIRING-FACT",
      status: "warn",
      message: `🟡 Stored fact “${stale.fact.label}” may be outdated (expired ${stale.ageDays} day(s) ago).`,
      evidence: `${stale.fact.label} = ${stale.fact.value}`,
      comparison: new Date(stale.fact.expiresAt ?? now).toISOString().slice(0, 10),
      why: "The fact carries an expiration date that has passed. AI Guard never deletes expired facts automatically.",
    });
  }
  if (contextItems.length === 0) {
    contextItems.push({
      id: "context:clean",
      kind: "CONTEXT",
      status: scan.scannedFacts === 0 ? "unavailable" : "ok",
      message:
        scan.scannedFacts === 0
          ? "No stored facts to compare against yet."
          : `No conflicts found against ${scan.scannedFacts} active stored fact(s).`,
      why: "AI Guard matched your stored fact subjects in the response and compared the values it could extract.",
    });
  }
  sections.push(section("context", "Context conflicts", contextItems));

  /* ---------------------------- requirements ---------------------------- */
  const requirementReport = checkRequirements(text, input.requirements);
  const requirementItems: CheckItem[] = requirementReport.results.map((result) => ({
    id: `req:${result.requirement.id}`,
    kind: result.requirement.kind === "forbid" ? "FORBIDDEN-TERM" : "REQUIRED-TERM",
    status: result.status === "violation" ? "fail" : result.status === "missing" ? "warn" : result.status === "satisfied" ? "ok" : "unavailable",
    message: result.message,
    evidence: result.evidence,
    comparison: result.requirement.terms.slice(0, 6).join(", "),
    why: result.why,
    data: { requirementId: result.requirement.id, matched: result.matched, kind: result.requirement.kind },
  }));
  for (const conflict of goalReport.conflicts) {
    requirementItems.push({
      id: `goal:${conflict.id}`,
      kind: "GOAL-CONFLICT",
      status: "fail",
      message: conflict.message,
      evidence: conflict.evidence,
      comparison: `Goal side: ${conflict.goalSide}`,
      why: conflict.why,
      data: { ruleId: conflict.ruleId, responseSide: conflict.responseSide },
    });
  }
  if (requirementItems.length === 0) {
    requirementItems.push({
      id: "req:none",
      kind: "REQUIREMENT",
      status: "unavailable",
      message: "No active requirements or goal defined, so nothing was checked.",
      why: "Add requirements in the dashboard to have AI Guard check them deterministically.",
    });
  }
  if (input.goals.some((g) => g.active)) {
    requirementItems.push({
      id: "goal:coverage",
      kind: "GOAL-COVERAGE",
      status: goalReport.keywordCoverage >= 0.4 ? "ok" : "warn",
      message:
        goalReport.keywordCoverage >= 0.4
          ? `Goal keyword coverage: ${Math.round(goalReport.keywordCoverage * 100)}%.`
          : `Only ${Math.round(goalReport.keywordCoverage * 100)}% of your goal's keywords appear in this response — it may drift from the objective.`,
      evidence: goalReport.missingKeywords.slice(0, 8).join(", "),
      why: "Coverage is the share of your goal's significant words that appear in the response. It is a relevance hint, not a judgement.",
    });
  }
  sections.push(section("requirements", "Requirements & goal lock", requirementItems));

  /* --------------------------------- math ------------------------------- */
  const mathChecks = verifyMath(text);
  const percentChecks = verifyPercentChange(text);
  const mathItems: CheckItem[] = mathChecks.map((check) => ({
    id: check.id,
    kind: "MATH",
    status: check.status === "mismatch" ? "fail" : check.status === "unverifiable" ? "info" : "ok",
    message: check.message,
    evidence: check.evidence,
    comparison: check.computed === null ? undefined : String(check.computed),
    why: check.why,
    data: { reported: check.reported, computed: check.computed, diff: check.diff },
  }));
  for (const check of percentChecks) {
    mathItems.push({
      id: `pct:${mathItems.length}`,
      kind: "PERCENT",
      status: check.status === "mismatch" ? "fail" : "ok",
      message: check.message,
      evidence: check.evidence,
      why: check.why,
    });
  }
  const mErrors = mathChecks.filter((c) => c.status === "mismatch").length + percentChecks.filter((c) => c.status === "mismatch").length;
  mathItems.push({
    id: "math:summary",
    kind: "MATH-SUMMARY",
    status: mathItems.length === 1 ? "unavailable" : statusOf(mErrors, 1),
    message:
      mathItems.length === 1
        ? "No explicit calculations found in this response."
        : `${mathChecks.length + percentChecks.length} calculation(s) recomputed independently; ${mErrors} mismatch(es).`,
    why:
      "AI Guard evaluates arithmetic with its own parser (no AI involved). Values it cannot parse are skipped rather than guessed at, " +
      "and differences under 0.5% are treated as rounding.",
  });
  sections.push(section("math", "Math verification", mathItems));

  /* --------------------------------- units ------------------------------ */
  const unitChecks = verifyUnits(text);
  const unitItems: CheckItem[] = unitChecks.map((check) => ({
    id: check.id,
    kind: "UNIT",
    status:
      check.status === "mismatch" || check.status === "incompatible"
        ? "fail"
        : check.status === "ambiguous"
          ? "warn"
          : check.status === "unverifiable"
            ? "info"
            : "ok",
    message: check.message,
    evidence: check.evidence,
    comparison: check.computed === null ? undefined : `${check.computed}`,
    why: check.why,
  }));
  if (unitItems.length === 0) {
    unitItems.push({
      id: "units:none",
      kind: "UNIT",
      status: "unavailable",
      message: "No unit conversions found in this response.",
      why: "AI Guard only checks explicit conversion statements it can parse.",
    });
  }
  sections.push(section("units", "Unit verification", unitItems));

  /* --------------------------------- dates ------------------------------ */
  const dateChecks = verifyDates(text, new Date(now));
  const dateItems: CheckItem[] = dateChecks.map((check) => ({
    id: check.id,
    kind: "DATE",
    status:
      check.status === "invalid-date" || check.status === "duration-mismatch" || check.status === "timeline-order"
        ? "warn"
        : check.status === "weekday-mismatch"
          ? "warn"
          : check.status === "info"
            ? "info"
            : "ok",
    message: check.message,
    evidence: check.evidence,
    comparison: check.computed ?? undefined,
    why: check.why,
  }));
  if (dateItems.length === 0) {
    dateItems.push({
      id: "dates:none",
      kind: "DATE",
      status: "unavailable",
      message: "No explicit dates found in this response.",
      why: "Date checks only run on explicit date expressions.",
    });
  }
  sections.push(section("dates", "Date & timeline checks", dateItems));

  /* ------------------------------- numbers ------------------------------ */
  const numericIssues = findNumericInconsistencies(text);
  const numericItems: CheckItem[] = numericIssues.map((issue) => ({
    id: issue.id,
    kind: "NUMERICAL-INCONSISTENCY",
    status: issue.severity === "high" ? "fail" : "warn",
    message: issue.message,
    evidence: issue.evidence,
    comparison: issue.values.map((v) => v.raw).join(" vs "),
    why: issue.why,
    data: { subject: issue.subject, values: issue.values, kind: issue.kind },
  }));
  if (numericItems.length === 0) {
    numericItems.push({
      id: "numbers:clean",
      kind: "NUMERIC",
      status: "ok",
      message: "No contradictory numbers found for the same subject.",
      why: "Numbers were grouped by the noun phrase in front of them; no group disagreed by more than 2%.",
    });
  }
  sections.push(section("numbers", "Numerical consistency", numericItems));

  /* ------------------------------ citations ----------------------------- */
  const citations = extractCitations(text);
  const citationItems: CheckItem[] = [];
  if (input.citationSection) {
    citationItems.push(...input.citationSection.items);
  } else {
    for (const citation of citations.slice(0, 30)) {
      citationItems.push({
        id: citation.id,
        kind: citation.kind === "bare-url" ? "URL" : "CITATION",
        // A structurally invalid URL can never be a working citation — same
        // severity the networked path assigns to MALFORMED.
        status: citation.malformed.length > 0 ? "fail" : "info",
        message:
          citation.malformed.length > 0
            ? `Malformed citation: ${citation.malformed.join("; ")}.`
            : citation.url
              ? `Citation found (${citation.domain ?? "unknown domain"}) — not checked against the network.`
              : `Citation without a link (${citation.kind}) — cannot be verified structurally.`,
        evidence: citation.raw.slice(0, 300),
        why:
          "Structural validation runs offline. Network reachability checks run in the background when the audit requests them " +
          "(they need host permission and are rate limited).",
      });
    }
    if (citationItems.length > 0) {
      citationItems.push({
        id: "citations:unchecked",
        kind: "SOURCE-STATUS",
        status: "unavailable",
        message: `${citations.length} citation(s)/URL(s) found but not tested against the network.`,
        why: "Source existence and claim support are separate facts; AI Guard only reports existence after an actual HTTP request.",
      });
    }
  }
  if (citationItems.length === 0) {
    citationItems.push({
      id: "citations:none",
      kind: "CITATION",
      status: "unavailable",
      message: "No URLs, citations or references were found in this response.",
      why: "The response text contained no link, author-year or numbered reference, so there is nothing for the source checker to verify.",
    });
  }
  sections.push(section("citations", "Source & citation verification", citationItems));

  /* ------------------------------ outdated ------------------------------ */
  const outdated = detectOutdated(text, { now: new Date(now) });
  const outdatedItems: CheckItem[] = outdated.map((finding) => ({
    id: finding.id,
    kind: "OUTDATED",
    status: finding.severity === "medium" ? "warn" : "info",
    message: finding.message,
    evidence: finding.evidence,
    comparison: `${finding.year} (${finding.age} years old)`,
    why: finding.why,
  }));
  if (outdatedItems.length === 0) {
    outdatedItems.push({
      id: "outdated:none",
      kind: "OUTDATED",
      status: "ok",
      message: "No publication dates old enough to flag were found.",
      why: "AI Guard flags explicit date markers (published/updated/as of/©) older than the configured threshold.",
    });
  }
  sections.push(section("outdated", "Outdated information", outdatedItems));

  /* ------------------------------- privacy ------------------------------ */
  const secrets = scanForSecrets(text, { includeLowConfidence: true });
  const privacyItems: CheckItem[] = secrets.map((hit) => ({
    id: hit.id,
    kind: hit.kind.toUpperCase(),
    status: hit.confidence === "high" ? "fail" : "warn",
    message: `🔐 Possible sensitive data: ${hit.label} (${hit.confidence} confidence).`,
    evidence: hit.context,
    why: hit.why,
    data: { ruleId: hit.ruleId, redacted: hit.redacted, kind: hit.kind },
  }));
  if (privacyItems.length === 0) {
    privacyItems.push({
      id: "privacy:clean",
      kind: "PRIVACY",
      status: "ok",
      message: "No sensitive-data patterns detected in this response.",
      why: "Rule-based scanning for keys, tokens, private keys, cards (Luhn-validated), emails, phones and identifiers.",
    });
  }
  sections.push(section("privacy", "Sensitive data", privacyItems));

  /* ------------------------------ injection ----------------------------- */
  const injection = scanForInjection(text);
  const injectionItems: CheckItem[] = injection.signals.map((signal, index) => ({
    id: `inj:${signal.ruleId}:${index}`,
    kind: signal.category.toUpperCase(),
    status: signal.weight >= 3 ? "fail" : "warn",
    message: `🛡️ ${signal.label} — ${signal.matches.length} match(es).`,
    evidence: signal.matches.join(" ⏐ ").slice(0, 400),
    why: signal.why,
    data: { ruleId: signal.ruleId, weight: signal.weight, category: signal.category },
  }));
  for (const blob of injection.decoded.filter((b) => b.suspicious)) {
    injectionItems.push({
      id: `inj:decoded:${blob.encoding}`,
      kind: "ENCODED-PAYLOAD",
      status: "fail",
      message: `Encoded payload decoded to instruction-like text (${blob.encoding}).`,
      evidence: blob.preview.slice(0, 300),
      why: blob.reason,
    });
  }
  if (injectionItems.length === 0) {
    injectionItems.push({
      id: "inj:clean",
      kind: "INJECTION",
      status: "ok",
      message: "No prompt-injection signals detected.",
      why:
        "AI Guard scored " + String(injection.signals.length) + " signals. Detection is heuristic: a clean result reduces risk but does not prove safety.",
    });
  } else {
    injectionItems.push({
      id: "inj:score",
      kind: "INJECTION-SCORE",
      status: injection.level === "strong" ? "fail" : "warn",
      message: injection.message,
      why: injection.why,
    });
  }
  sections.push(section("injection", "Prompt-injection shield", injectionItems));

  /* --------------------------- dangerous actions ------------------------ */
  const danger = scanForDangerousActions(text);
  const dangerItems: CheckItem[] = danger.findings.map((finding) => ({
    id: finding.id,
    kind: finding.level === "high" ? "RISK-HIGH" : finding.level === "review" ? "RISK-REVIEW" : "RISK-LOW",
    status: finding.level === "high" ? "fail" : finding.level === "review" ? "warn" : "info",
    message: `${finding.label}: “${finding.matched}”`,
    evidence: finding.matched,
    comparison: finding.safer,
    why: finding.why,
    data: { ruleId: finding.ruleId, level: finding.level, category: finding.category },
  }));
  if (dangerItems.length === 0) {
    dangerItems.push({
      id: "danger:none",
      kind: "DANGER",
      status: "ok",
      message: "No dangerous commands or destructive operations detected.",
      why: "Rule table over shell, SQL, cloud, container, version-control and credential-access patterns.",
    });
  }
  sections.push(section("dangerous", "Dangerous action guard", dangerItems));

  /* --------------------------- action verification ---------------------- */
  const actionClaims = detectActionClaims(text, input.toolEvidence ?? []);
  const actionItems: CheckItem[] = actionClaims.map((claim) => ({
    id: claim.id,
    kind: "ACTION-CLAIM",
    status: claim.status === "site-reported" ? "warn" : "warn",
    message: claim.message,
    evidence: claim.siteEvidence ?? claim.sentence,
    comparison: claim.artifacts.join(", "),
    why: claim.why,
    data: { artifacts: claim.artifacts, siteEvidence: claim.siteEvidence, verb: claim.verb },
  }));
  if (actionItems.length === 0) {
    actionItems.push({
      id: "actions:none",
      kind: "ACTION",
      status: "ok",
      message: "No completed-action claims found in this response.",
      why: "AI Guard looks for phrases like “file created”, “I deployed”, “tests passed”.",
    });
  }
  sections.push(section("actions", "Action verification", actionItems));

  /* --------------------------------- code ------------------------------- */
  const codeBlocks = extractCodeBlocks(text);
  const codeChecks = checkAllCodeBlocks(codeBlocks);
  const codeItems: CheckItem[] = [];
  for (const check of codeChecks) {
    codeItems.push({
      id: `code:${check.blockId}`,
      kind: "CODE",
      status: check.issues.some((i) => i.level === "error" || i.level === "danger")
        ? "warn"
        : check.issues.some((i) => i.level === "warning")
          ? "warn"
          : "ok",
      message: check.summary,
      evidence: check.note ?? undefined,
      comparison: check.language,
      why:
        `${check.fullySupported && check.parsedOk !== null ? "This language was checked with a real parser." : "Structure was checked by character scanning."} ` +
        "AI Guard never runs generated code on your machine automatically.",
      data: {
        issues: check.issues,
        language: check.language,
        heuristicOnly: check.heuristicOnly,
        code: codeBlocks.find((b) => b.id === check.blockId)?.code ?? "",
      },
    });
  }
  if (codeItems.length === 0) {
    codeItems.push({
      id: "code:none",
      kind: "CODE",
      status: "unavailable",
      message: "No fenced code blocks found in this response.",
      why: "Code checks run on triple-backtick blocks.",
    });
  }
  sections.push(section("code", "Code reliability", codeItems));

  /* ------------------------------ compliance ---------------------------- */
  const constraints = extractConstraints(prompt);
  const compliance = checkCompliance(text, constraints);
  const complianceItems: CheckItem[] = compliance.map((result) => ({
    id: `compliance:${result.constraint.id}`,
    kind: "INSTRUCTION",
    status: result.status === "violated" ? "warn" : result.status === "passed" ? "ok" : "info",
    message: result.message,
    evidence: result.observed,
    comparison: result.constraint.source,
    why: result.why,
    data: { kind: result.constraint.kind, constraint: result.constraint },
  }));
  if (complianceItems.length === 0) {
    complianceItems.push({
      id: "compliance:none",
      kind: "INSTRUCTION",
      status: prompt.length === 0 ? "unavailable" : "info",
      message:
        prompt.length === 0
          ? "No prompt captured for this page, so explicit instructions could not be checked."
          : "No explicit machine-checkable instructions (counts, tables, word limits, language, JSON) were found in your prompt.",
      why: "Only explicit constraints are checked: counts, formats, word limits, requested language and enumerated sections.",
    });
  }
  sections.push(section("compliance", "Instruction compliance", complianceItems));

  /* ----------------------------- completeness --------------------------- */
  const checklist = checkCompleteness(text, buildChecklist(prompt));
  const completenessItems: CheckItem[] = checklist.map((entry) => ({
    id: `check:${entry.id}`,
    kind: entry.status === "found" ? "COVERED" : "NOT-DETECTED",
    status: entry.status === "found" ? "ok" : "warn",
    message: entry.message,
    evidence: entry.evidence,
    comparison: `${Math.round(entry.coverage * 100)}% keyword coverage`,
    why: entry.why,
    data: { request: entry.request, coverage: entry.coverage },
  }));
  if (completenessItems.length === 0) {
    completenessItems.push({
      id: "checklist:none",
      kind: "CHECKLIST",
      status: "unavailable",
      message: "No explicit request clauses found in the prompt to build a checklist from.",
      why: "Checklists come from imperative clauses in your own prompt (explain …, give …, include …).",
    });
  }
  sections.push(section("completeness", "Response completeness", completenessItems));

  const finalSections: CheckSection[] =
    disabled.size > 0
      ? sections.map((s) => (disabled.has(s.id) ? section(s.id, sectionTitle(s.id), skippedRecord()) : s))
      : sections;

  return finalize(input, finalSections, {
    claims: claims.length,
    conflicts: scan.conflicts.length,
    mathChecked: mathChecks.length + percentChecks.length,
    mathFailed: mErrors,
    unitChecked: unitChecks.length,
    unitFailed: unitChecks.filter((c) => c.status === "mismatch" || c.status === "incompatible").length,
    dateChecked: dateChecks.length,
    dateFailed: dateChecks.filter((c) => c.status !== "ok" && c.status !== "info").length,
    numericalInconsistencies: numericIssues.length,
    citationsChecked: input.citationSection ? input.citationSection.items.filter((i) => i.data?.httpStatus !== undefined).length : 0,
    citationsUnsupported: input.citationSection ? input.citationSection.items.filter((i) => i.data?.support && i.data.support !== "SOME_TERMS_MATCH").length : 0,
    sensitiveHits: secrets.length,
    injections: injectionItems.filter((i) => i.kind !== "INJECTION").length,
    dangerousActions: danger.findings.length,
    unverifiedActions: actionClaims.filter((c) => c.status === "claimed-unverified").length,
    requirementChecked: requirementReport.checked,
    requirementFailed: requirementReport.violations.length,
    complianceFailed: compliance.filter((c) => c.status === "violated").length,
    completenessMissing: checklist.filter((c) => c.status === "not-detected").length,
    codeBlocks: codeBlocks.length,
    codeIssues: codeChecks.reduce((sum, c) => sum + c.issues.filter((i) => i.level !== "info").length, 0),
  }, now);
}

function finalize(input: AuditInput, sections: CheckSection[], counts: AuditResult["counts"], now: number): AuditResult {
  const verdict = computeVerdict(counts, sections, input.settings.securityLevel, input.settings.disabledSections);
  const suggestions = buildSuggestions(counts, verdict);
  return {
    id: `audit_${now}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now,
    site: input.site,
    url: input.url,
    text: input.text,
    verdict,
    sections,
    counts,
    suggestions,
  };
}

/**
 * Verdict from explicit indicators only (documented in the dashboard).
 * Sections the user disabled are neutralized: their counts are zeroed and their
 * section records carry no findings, so a turned-off check can never influence
 * the verdict (and the report says it was skipped instead).
 */
export function computeVerdict(
  counts: AuditResult["counts"],
  sections: CheckSection[],
  securityLevel: Settings["securityLevel"],
  disabledSections?: ReadonlyArray<string>,
): AuditVerdict {
  const off = new Set(disabledSections ?? []);
  const enabled = (id: CheckSectionId): boolean => !off.has(id);
  const sectionItems = (id: CheckSectionId): CheckItem[] => (enabled(id) ? sections.find((s) => s.id === id)?.items ?? [] : []);

  const mathFailed = enabled("math") ? counts.mathFailed : 0;
  const unitFailed = enabled("units") ? counts.unitFailed : 0;
  const requirementFailed = enabled("requirements") ? counts.requirementFailed : 0;
  const conflicts = enabled("context") ? counts.conflicts : 0;
  const numerical = enabled("numbers") ? counts.numericalInconsistencies : 0;
  const citationsUnsupported = enabled("citations") ? counts.citationsUnsupported : 0;
  const unverifiedActions = enabled("actions") ? counts.unverifiedActions : 0;
  const complianceFailed = enabled("compliance") ? counts.complianceFailed : 0;
  const completenessMissing = enabled("completeness") ? counts.completenessMissing : 0;
  const sensitiveHits = enabled("privacy") ? counts.sensitiveHits : 0;
  const dateFailed = enabled("dates") ? counts.dateFailed : 0;
  const codeIssues = enabled("code") ? counts.codeIssues : 0;

  const blocking: string[] = [];
  if (mathFailed > 0) blocking.push(`${mathFailed} calculation mismatch(es)`);
  if (unitFailed > 0) blocking.push(`${unitFailed} unit conversion error(s)`);
  if (requirementFailed > 0) blocking.push(`${requirementFailed} requirement conflict(s)`);
  if (sectionItems("requirements").some((i) => i.kind === "GOAL-CONFLICT")) blocking.push("goal conflict");
  const highRiskDanger = sectionItems("dangerous").filter((i) => i.kind === "RISK-HIGH").length;
  if (highRiskDanger > 0) blocking.push(`${highRiskDanger} high-risk operation(s)`);
  const strongInjection = sectionItems("injection").some((i) => i.status === "fail");
  if (strongInjection && securityLevel !== "off") blocking.push("prompt-injection signals");
  if (sensitiveHits > 0 && securityLevel === "strict") blocking.push("sensitive data present");

  if (blocking.length > 0) return "ATTENTION_REQUIRED";

  const warnings: string[] = [];
  if (conflicts > 0) warnings.push(`${conflicts} possible context conflict(s)`);
  if (numerical > 0) warnings.push(`${numerical} numerical inconsistency(ies)`);
  if (citationsUnsupported > 0) warnings.push(`${citationsUnsupported} citation(s) without matching terms`);
  if (unverifiedActions > 0) warnings.push(`${unverifiedActions} unverified action claim(s)`);
  if (complianceFailed > 0) warnings.push(`${complianceFailed} instruction mismatch(es)`);
  if (completenessMissing > 0) warnings.push(`${completenessMissing} unchecked request(s)`);
  if (sensitiveHits > 0) warnings.push(`${sensitiveHits} sensitive-data pattern(s)`);
  if (dateFailed > 0) warnings.push(`${dateFailed} date issue(s)`);
  if (codeIssues > 0) warnings.push(`${codeIssues} code issue(s)`);
  const mediumDanger = sectionItems("dangerous").filter((i) => i.kind === "RISK-REVIEW").length;
  if (mediumDanger > 0) warnings.push(`${mediumDanger} operation(s) to review`);
  const weakInjection = sectionItems("injection").some((i) => i.kind !== "INJECTION" && i.status === "warn");
  if (weakInjection) warnings.push("weak prompt-injection signals");

  if (warnings.length > 0) return "REVIEW_RECOMMENDED";
  return "OK";
}

function buildSuggestions(counts: AuditResult["counts"], verdict: AuditVerdict): string[] {
  const out: string[] = [];
  if (counts.mathFailed > 0) out.push("Recompute the highlighted arithmetic yourself — the numbers in the prompt may differ from what the AI assumed.");
  if (counts.unitFailed > 0) out.push("Re-check the unit conversions; a wrong factor can break a whole answer.");
  if (counts.requirementFailed > 0) out.push("A stored requirement was matched by a forbidden term. Review the sentence before accepting the answer.");
  if (counts.conflicts > 0) out.push("Confirm which stored value is current before updating your vault.");
  if (counts.numericalInconsistencies > 0) out.push("Ask the AI which of the conflicting numbers is correct, or state the source.");
  if (counts.sensitiveHits > 0) out.push("Do not paste the flagged content into another service before redacting it.");
  if (counts.unverifiedActions > 0) out.push("Verify claimed file/command results yourself; AI text alone is not evidence.");
  if (counts.citationsUnsupported > 0) out.push("Open the sources and check whether they actually support the sentence they are attached to.");
  if (counts.completenessMissing > 0) out.push("Parts of your request may be unanswered — check the completeness list.");
  if (counts.complianceFailed > 0) out.push("Re-ask with the explicit constraint repeated if the format matters.");
  if (out.length === 0 && verdict === "OK") out.push("No deterministic issues found. This does not guarantee correctness — AI Guard checks structure, arithmetic and rules, not facts.");
  return out;
}
