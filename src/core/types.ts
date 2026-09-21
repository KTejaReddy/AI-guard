/**
 * Shared domain types for AI Guard.
 *
 * AI Guard contains no AI model, calls no AI API, and performs every check with
 * deterministic code (parsers, rules, pattern matching, arithmetic, HTTP probes).
 */

/* ----------------------------- Provenance ---------------------------------- */

/**
 * Where a stored fact came from, as a trust hierarchy (highest first):
 *
 *   USER_CONFIRMED → USER_UPDATED → VERIFIED_SOURCE → DOCUMENT →
 *   MANUAL_ENTRY → WEB_SOURCE → AI_GENERATED → UNVERIFIED
 *
 * Lower-trust information must never silently overwrite higher-trust information
 * (enforced deterministically in `decideFactWrite` via `PROVENANCE_WEIGHT`).
 */
export type Provenance =
  | "USER_CONFIRMED"
  | "USER_UPDATED"
  | "VERIFIED_SOURCE"
  | "DOCUMENT"
  | "MANUAL_ENTRY"
  | "WEB_SOURCE"
  | "AI_GENERATED"
  | "UNVERIFIED";

export const PROVENANCE_LABEL: Record<Provenance, string> = {
  USER_CONFIRMED: "User confirmed",
  USER_UPDATED: "User updated",
  VERIFIED_SOURCE: "Verified source",
  AI_GENERATED: "AI generated",
  WEB_SOURCE: "Web source",
  DOCUMENT: "Document",
  MANUAL_ENTRY: "Manual entry",
  UNVERIFIED: "Unverified",
};

/** Deterministic priority for provenance. Higher wins when values disagree. */
export const PROVENANCE_WEIGHT: Record<Provenance, number> = {
  USER_CONFIRMED: 8,
  USER_UPDATED: 7,
  VERIFIED_SOURCE: 6,
  DOCUMENT: 5,
  MANUAL_ENTRY: 4,
  WEB_SOURCE: 3,
  AI_GENERATED: 2,
  UNVERIFIED: 1,
};

/* -------------------------------- Memory ----------------------------------- */

export type FactStatus = "active" | "unverified" | "archived";

export type FactCategory =
  | "personal"
  | "project"
  | "requirements"
  | "preferences"
  | "decisions"
  | "constraints"
  | "important";

export const FACT_CATEGORIES: FactCategory[] = [
  "personal",
  "project",
  "requirements",
  "preferences",
  "decisions",
  "constraints",
  "important",
];

/** A single stored fact (subject + value) with provenance and lifecycle data. */
export interface Fact {
  id: string;
  /** Normalized subject key, e.g. "database". */
  key: string;
  /** Subject as typed by the user, e.g. "Database". */
  label: string;
  /** Value as typed by the user, e.g. "MySQL". */
  value: string;
  /** Extra subject terms that should also match this fact. */
  aliases: string[];
  category: FactCategory;
  provenance: Provenance;
  /** Free-form source: url, document name, "user", "chatgpt: <url>". */
  source: string;
  projectId: string | null;
  status: FactStatus;
  createdAt: number;
  updatedAt: number;
  lastConfirmedAt: number;
  expiresAt: number | null;
  /** Monotonic version number of the value. */
  version: number;
  /** Number of audits in which this fact was matched. */
  matchCount: number;
  /** True when `value` is stored as AES-GCM ciphertext. */
  encrypted: boolean;
}

/** Immutable snapshot of a previous fact value (change ledger). */
export interface FactVersion {
  id: string;
  factId: string;
  version: number;
  key: string;
  label: string;
  value: string;
  provenance: Provenance;
  source: string;
  changedAt: number;
  /** Why the value changed (user edit, conflict resolution, restore). */
  reason: string;
  /** True when `value` is stored as AES-GCM ciphertext. */
  encoded?: boolean;
}

/* --------------------------- Projects & goals ------------------------------ */

export interface Project {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
}

export interface Goal {
  id: string;
  projectId: string | null;
  text: string;
  /** Keywords that should be present in a response to be "on goal". */
  keywords: string[];
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export type RequirementKind = "require" | "forbid";

/**
 * A hard, explicit requirement. Detection is keyword/regex based only: AI Guard
 * never claims to understand arbitrary meaning.
 */
export interface Requirement {
  id: string;
  projectId: string | null;
  label: string;
  kind: RequirementKind;
  /** Literal terms (case-insensitive, word-boundary matched). */
  terms: string[];
  /** Optional validated regex source used in addition to `terms`. */
  pattern: string | null;
  rationale: string;
  active: boolean;
  createdAt: number;
  updatedAt: number;
  violations: number;
  checks: number;
}

/* --------------------------------- Sources -------------------------------- */

export interface SourceRecord {
  id: string;
  url: string;
  domain: string;
  firstSeenAt: number;
  lastCheckedAt: number;
  lastStatus: "ok" | "unreachable" | "http_error" | "blocked" | "unknown";
  lastHttpStatus: number | null;
  title: string | null;
  publishedYear: number | null;
  /** User marked the domain as trusted. */
  trusted: boolean;
  checkCount: number;
}

/* --------------------------------- Audits --------------------------------- */

export type CheckStatus = "ok" | "warn" | "fail" | "info" | "unavailable";

export type AuditVerdict = "OK" | "REVIEW_RECOMMENDED" | "ATTENTION_REQUIRED";

export type CheckSectionId =
  | "claims"
  | "context"
  | "requirements"
  | "math"
  | "units"
  | "dates"
  | "numbers"
  | "citations"
  | "outdated"
  | "privacy"
  | "injection"
  | "dangerous"
  | "actions"
  | "code"
  | "compliance"
  | "completeness";

export interface CheckItem {
  id: string;
  /** Short machine label, e.g. "CLAIM", "NUMBER", "URL", "CITATION". */
  kind: string;
  /** Neutral, evidence-based message. */
  message: string;
  status: CheckStatus;
  /** Deterministic evidence: the exact snippet / computed value. */
  evidence?: string;
  /** Suggested comparison value (e.g. stored fact value). */
  comparison?: string;
  /** Explanation of how the check works ("Why?" button). */
  why: string;
  data?: Record<string, unknown>;
}

export interface CheckSection {
  id: CheckSectionId;
  title: string;
  status: CheckStatus;
  items: CheckItem[];
  /** Present when a section could not run (e.g. no network permission). */
  note?: string;
}

export interface AuditResult {
  id: string;
  createdAt: number;
  site: string;
  url: string;
  /** Text that was audited. */
  text: string;
  verdict: AuditVerdict;
  sections: CheckSection[];
  counts: {
    claims: number;
    conflicts: number;
    mathChecked: number;
    mathFailed: number;
    unitChecked: number;
    unitFailed: number;
    dateChecked: number;
    dateFailed: number;
    numericalInconsistencies: number;
    citationsChecked: number;
    citationsUnsupported: number;
    sensitiveHits: number;
    injections: number;
    dangerousActions: number;
    unverifiedActions: number;
    requirementChecked: number;
    requirementFailed: number;
    complianceFailed: number;
    completenessMissing: number;
    codeBlocks: number;
    codeIssues: number;
  };
  suggestions: string[];
}

/* ------------------------------ Side panel -------------------------------- */

export type Severity = "low" | "medium" | "high";

export interface GuardNotice {
  id: string;
  source: "privacy" | "injection" | "dangerous" | "context" | "requirement" | "info";
  severity: Severity;
  title: string;
  detail: string;
  why: string;
  /** Opaque data injected back into the notice after a user choice. */
  data?: Record<string, unknown>;
}

/* -------------------------------- Settings -------------------------------- */

export type ThemeMode = "system" | "light" | "dark";
export type SecurityLevel = "off" | "standard" | "strict";
export type GuardPolicy = "block" | "warn" | "allow";
/**
 * Automatic-audit mode (Phase 19):
 *  - off:    manual audits only;
 *  - smart:  audit significant responses (length floor + settle delay);
 *  - strict: audit every supported response, regardless of length.
 */
export type AuditMode = "off" | "smart" | "strict";

export interface Settings {
  version: number;
  theme: ThemeMode;
  enabledSites: string[];
  autoAudit: boolean;
  /** Automatic-audit mode. `autoAudit === false` is legacy for `"off"`. */
  auditMode: AuditMode;
  /** Audit sections the user turned off; they are skipped entirely. */
  disabledSections: string[];
  autoAuditDelayMs: number;
  securityLevel: SecurityLevel;
  privacyGuard: GuardPolicy;
  injectionShield: GuardPolicy;
  dangerousActionGuard: GuardPolicy;
  tokenOptimizerEnabled: boolean;
  tokenOptimizerAggressiveness: "light" | "balanced" | "aggressive";
  citationChecking: boolean;
  citationTimeoutMs: number;
  maxCitationChecks: number;
  comparisonWindowMs: number;
  factExpiryWarnings: boolean;
  vaultEncryption: boolean;
  vaultSaltB64: string | null;
  notifications: boolean;
  reduceMotion: boolean;
  compactMode: boolean;
  onboarded: boolean;
  createdAt: number;
}
