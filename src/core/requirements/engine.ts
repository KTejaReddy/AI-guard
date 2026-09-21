/**
 * Requirement lock + goal lock.
 *
 * Requirements are explicit, user-authored rules. Detection is literal keyword /
 * regex matching plus a small rule table (e.g. "free" vs "paid"). AI Guard never
 * claims to understand arbitrary meaning.
 */

import type { Goal, Requirement } from "../types";
import { contentWords, normalize, termRegex, uniqueContentWords } from "../../utils/text";

export type RequirementStatus = "satisfied" | "violation" | "missing" | "inactive";

export interface RequirementResult {
  requirement: Requirement;
  status: RequirementStatus;
  /** Terms that matched (for forbid violations / require evidence). */
  matched: string[];
  /** Sentence-like evidence excerpt. */
  evidence: string;
  message: string;
  severity: "low" | "medium" | "high";
  why: string;
}

export interface RequirementReport {
  results: RequirementResult[];
  violations: RequirementResult[];
  missing: RequirementResult[];
  satisfied: number;
  checked: number;
}

function firstEvidence(text: string, term: string): string {
  const re = termRegex(term, "gi");
  const m = re.exec(text);
  if (!m) return "";
  const start = Math.max(0, m.index - 60);
  const end = Math.min(text.length, m.index + m[0].length + 60);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

function matchesPattern(text: string, pattern: string | null): string[] {
  if (!pattern) return [];
  try {
    const re = new RegExp(pattern, "gi");
    const out: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      out.push(m[0]);
      if (m.index === re.lastIndex) re.lastIndex++;
      if (out.length > 12) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Check what the response does with the requirements.
 *
 * `applicable` lets the caller limit checks to requirements of the active
 * project; requirements of kind "require" whose terms are simply absent are
 * reported as "not detected" (warn), never as proof of absence.
 */
export function checkRequirements(
  text: string,
  requirements: Requirement[],
  options: { minLengthForMissing?: number; onlyIds?: string[] } = {},
): RequirementReport {
  const minLength = options.minLengthForMissing ?? 120;
  const results: RequirementResult[] = [];
  const prosaic = text.length >= minLength;

  for (const requirement of requirements) {
    if (options.onlyIds && !options.onlyIds.includes(requirement.id)) continue;
    if (!requirement.active) {
      results.push({
        requirement,
        status: "inactive",
        matched: [],
        evidence: "",
        message: `Requirement “${requirement.label}” is inactive and was not checked.`,
        severity: "low",
        why: "Inactive requirements are skipped by the requirement lock.",
      });
      continue;
    }
    const matched: string[] = [];
    for (const term of requirement.terms) {
      if (term && termRegex(term, "i").test(text)) matched.push(term);
    }
    const patternHits = matchesPattern(text, requirement.pattern);
    matched.push(...patternHits);

    if (requirement.kind === "forbid") {
      if (matched.length > 0) {
        const term = matched[0];
        const evidence = firstEvidence(text, term);
        results.push({
          requirement,
          status: "violation",
          matched,
          evidence,
          message: `Possible requirement conflict: the response contains “${term}”, which your requirement “${requirement.label}” forbids.`,
          severity: "high",
          why:
            `AI Guard matched the forbidden term(s) ${matched.map((m) => `“${m}”`).join(", ")} in the response text. ` +
            `This is literal keyword matching — the term may appear in a context you consider acceptable, so review the highlighted sentence before acting.`,
        });
      } else {
        results.push({
          requirement,
          status: "satisfied",
          matched: [],
          evidence: "",
          message: `No forbidden term found for “${requirement.label}”.`,
          severity: "low",
          why: "None of the forbidden terms or the optional regex appeared in the response.",
        });
      }
      continue;
    }

    // kind === "require"
    if (matched.length > 0) {
      results.push({
        requirement,
        status: "satisfied",
        matched,
        evidence: firstEvidence(text, matched[0]),
        message: `Requirement “${requirement.label}” is satisfied (found “${matched[0]}”).`,
        severity: "low",
        why: "A required term or regex appeared in the response text.",
      });
    } else if (prosaic) {
      results.push({
        requirement,
        status: "missing",
        matched: [],
        evidence: "",
        message: `Required element not detected for “${requirement.label}” — needs verification (terms: ${requirement.terms.slice(0, 4).join(", ") || "none"}).`,
        severity: "medium",
        why:
          "None of the required terms or the regex appeared. The response could still satisfy the requirement in different words, " +
          "which is why this is reported as “not detected” rather than “violated”.",
      });
    } else {
      results.push({
        requirement,
        status: "inactive",
        matched: [],
        evidence: "",
        message: `Response is too short to judge “${requirement.label}”.`,
        severity: "low",
        why: "Requirement checks need at least " + String(minLength) + " characters of response text.",
      });
    }
  }

  return {
    results,
    violations: results.filter((r) => r.status === "violation"),
    missing: results.filter((r) => r.status === "missing"),
    satisfied: results.filter((r) => r.status === "satisfied").length,
    checked: results.filter((r) => r.status !== "inactive").length,
  };
}

/* --------------------------- Goal lock (rule table) ------------------------- */

interface GoalRule {
  id: string;
  intent: string[];
  opposing: string[];
  note: string;
}

/**
 * Explicit contradiction pairs. Only used when the *user's own* goal/constraint
 * text contains one side AND the response contains the other side.
 */
export const GOAL_RULES: GoalRule[] = [
  {
    id: "free",
    intent: ["free", "no cost", "zero cost", "no paid", "budget of 0", "without paying", "gratis"],
    opposing: ["paid", "paid plan", "paid api", "subscription", "subscribe", "pricing plan", "paid tier", "enterprise plan", "credit card required", "billing"],
    note: "The goal or a stored constraint asks for a free/no-cost solution.",
  },
  {
    id: "no-key",
    intent: ["no api key", "without an api key", "no key", "no signup", "no account", "without registration"],
    opposing: ["api key", "api_key", "register for a key", "generate an api key", "sign up for an account", "create an account", "oauth client secret"],
    note: "The goal or a stored constraint forbids API keys or accounts.",
  },
  {
    id: "offline",
    intent: ["offline", "local only", "local-only", "no internet", "works without internet"],
    opposing: ["cloud service", "hosted service", "call the api over the internet", "third-party service", "server-side"],
    note: "The goal or a stored constraint requires offline / local operation.",
  },
  {
    id: "privacy",
    intent: ["no upload", "never upload", "no telemetry", "no analytics", "privacy first", "local storage only"],
    opposing: ["upload the data", "send the data to", "analytics", "telemetry", "collect user data", "third-party analytics", "store it on our server", "our server"],
    note: "The goal or a stored constraint requires data to stay local.",
  },
  {
    id: "open-source",
    intent: ["open source", "open-source", "free software", "no proprietary", "permissively licensed"],
    opposing: ["proprietary", "closed source", "closed-source", "commercial license", "requires a license purchase"],
    note: "The goal or a stored constraint asks for open source / non-proprietary.",
  },
  {
    id: "no-ai",
    intent: ["no ai", "without ai", "no llm", "no machine learning", "deterministic only"],
    opposing: ["use an llm", "call gpt", "openai api", "fine-tune a model", "use machine learning", "embedding model", "vector database trained"],
    note: "The goal or a stored constraint forbids AI/LLM dependencies.",
  },
  {
    id: "windows",
    intent: ["windows", "cross-platform", "windows compatible"],
    opposing: ["macos only", "linux only", "not supported on windows", "windows is unsupported"],
    note: "The goal or a stored constraint requires Windows compatibility.",
  },
];

/**
 * Recommendation markers. The goal lock only reports conflicts for responses that
 * actually recommend something, so a passing mention never becomes a warning.
 */
const RECOMMENDATION_RE =
  /\b(?:should|recommend(?:s|ed|ing)?|suggest(?:s|ed|ing)?|advis(?:e|es|ed)|you (?:can|could|may|might)|consider|prefer|better to|i'?d (?:use|pick|choose)|go with|switch to|move to)\b/i;

/** "...don't use the paid plan..." is not a recommendation to use it. */
const NEGATED_PHRASE_RE =
  /\b(?:not|never|avoid|instead of|rather than|don'?t|do not|unless|without|free instead)\b[^.!?]{0,24}\b(?:paid|subscription|pricing|enterprise plan|api key)\b/i;

export interface GoalConflict {
  id: string;
  ruleId: string;
  message: string;
  goalSide: string;
  responseSide: string;
  evidence: string;
  why: string;
  severity: "low" | "medium" | "high";
}

export interface GoalReport {
  conflicts: GoalConflict[];
  /** Share of the goal's content words that appear in the response (0..1). */
  keywordCoverage: number;
  missingKeywords: string[];
  activeGoalId: string | null;
}

function evidenceFor(text: string, term: string): string {
  const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const m = re.exec(text);
  if (!m) return "";
  const start = Math.max(0, m.index - 55);
  const end = Math.min(text.length, m.index + m[0].length + 55);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/**
 * Goal lock: flags responses that clearly work against the user's stated goal or
 * stored constraint facts (category "constraints").
 */
export function checkGoal(text: string, goals: Goal[], constraintFacts: string[] = []): GoalReport {
  const active = goals.find((g) => g.active) ?? goals[0] ?? null;
  const goalText = active ? active.text : "";
  const constraintText = constraintFacts.join(" \n ");
  const intentSource = normalize(`${goalText}\n${constraintText}`);
  const normalizedResponse = normalize(text);

  const conflicts: GoalConflict[] = [];
  for (const rule of GOAL_RULES) {
    const intentSide = rule.intent.find((t) => intentSource.includes(t));
    if (!intentSide) continue;
    // Only a phrase the response *recommends* counts: merely mentioning a paid
    // tier is not a recommendation to use it. This keeps the goal lock from
    // firing on any sentence that happens to contain an opposing word.
    if (!RECOMMENDATION_RE.test(text)) continue;
    const opposingHits = rule.opposing.filter((o) => normalizedResponse.includes(o) && !NEGATED_PHRASE_RE.test(text));
    const opposing = opposingHits.sort((a, b) => b.length - a.length)[0];
    if (opposing) {
      conflicts.push({
        id: `${rule.id}:${opposing}`,
        ruleId: rule.id,
        message: `The response recommends or endorses “${opposing}”, which conflicts with your stated goal/constraint “${intentSide}”.`,
        goalSide: intentSide,
        responseSide: opposing,
        evidence: evidenceFor(text, opposing),
        severity: "high",
        why:
          `${rule.note} AI Guard found the explicit opposing phrase “${opposing}” in the response text and the response contains a recommendation marker. ` +
          `This is a literal phrase comparison against your own goal wording, not an interpretation of intent. ` +
          `Read the sentence to decide whether it really breaks the goal.`,
      });
    }
  }

  const keywords = active && active.keywords.length > 0 ? active.keywords : uniqueContentWords(goalText);
  const responseWords = new Set(contentWords(text));
  const missingKeywords = keywords.filter((k) => !responseWords.has(normalize(k)));
  const coverage = keywords.length === 0 ? 1 : (keywords.length - missingKeywords.length) / keywords.length;

  return {
    conflicts,
    keywordCoverage: coverage,
    missingKeywords,
    activeGoalId: active ? active.id : null,
  };
}

/* ---------------------- Deterministic term suggestions --------------------- */

interface SuggestionRule {
  id: string;
  test: RegExp;
  kind: Requirement["kind"];
  terms: string[];
  rationale: string;
}

/**
 * Rule table that turns a requirement sentence into machine-checkable terms.
 * Everything here is a fixed mapping — no language model is involved.
 */
export const SUGGESTION_RULES: SuggestionRule[] = [
  {
    id: "free",
    test: /\b(no|not|without|avoid|never)\b[^.]{0,30}\b(paid|pay|payment|cost|money|subscription|billing)\b|\bfree\b|\bno cost\b|\bzero cost\b/i,
    kind: "forbid",
    terms: ["paid", "paid plan", "paid api", "subscription", "subscribes", "billing", "pricing plan", "pricing tier", "credit card", "enterprise plan", "per month", "monthly fee"],
    rationale: "Detects commercial/pricing language that would break a free/no-cost requirement.",
  },
  {
    id: "no-api-key",
    test: /\b(no|without)\b[^.]{0,24}\bapi[\s-]?key\b|\bno keys?\b|\bno signup\b|\bno account\b/i,
    kind: "forbid",
    terms: ["api key", "api_key", "apikey", "secret key", "access token", "bearer token", "sign up for an api key", "create an account", "oauth client id"],
    rationale: "Detects credential/account requirements.",
  },
  {
    id: "local-only",
    test: /\b(offline|local[\s-]only|on[\s-]?device|no upload|never upload|without internet)\b/i,
    kind: "forbid",
    terms: ["upload your data", "send your data", "send it to our server", "our servers", "third-party api", "cloud service", "telemetry", "analytics"],
    rationale: "Detects remote-processing language.",
  },
  {
    id: "no-telemetry",
    test: /\b(no|without)\b[^.]{0,20}\b(tracking|telemetry|analytics|data collection)\b/i,
    kind: "forbid",
    terms: ["analytics", "telemetry", "tracks users", "usage tracking", "data collection", "google analytics"],
    rationale: "Detects tracking/telemetry mentions.",
  },
  {
    id: "open-source",
    test: /\b(open[\s-]?source|free software|no proprietary)\b/i,
    kind: "forbid",
    terms: ["proprietary", "closed source", "commercial license", "requires a paid license", "license purchase"],
    rationale: "Detects closed/proprietary licensing.",
  },
  {
    id: "no-ai",
    test: /\b(no|lack of|without)\b[^.]{0,20}\b(ai|llm|machine learning|model|neural)\b/i,
    kind: "forbid",
    terms: ["openai api", "gpt-4", "gpt-3", "claude api", "gemini api", "ollama", "llama", "hugging face inference", "embedding model", "fine-tune"],
    rationale: "Detects LLM/ML dependencies.",
  },
  {
    id: "windows",
    test: /\bwindows\b/i,
    kind: "forbid",
    terms: ["macos only", "linux only", "not supported on windows", "unsupported on windows", "requires macos"],
    rationale: "Detects platform incompatibility statements.",
  },
  {
    id: "must-react",
    test: /\breact\b/i,
    kind: "require",
    terms: ["react", "react.js", "jsx", "tsx"],
    rationale: "Confirms React usage is present.",
  },
  {
    id: "must-python",
    test: /\bpython\b/i,
    kind: "require",
    terms: ["python", "def ", "import ", ".py"],
    rationale: "Confirms Python usage is present.",
  },
  {
    id: "must-tests",
    test: /\b(tests?|testing|unit tests?|test coverage)\b/i,
    kind: "require",
    terms: ["test", "tests", "unit test", "assert", "pytest", "jest", "vitest", "coverage"],
    rationale: "Confirms that tests are mentioned.",
  },
  {
    id: "must-docs",
    test: /\b(documentation|docs|readme)\b/i,
    kind: "require",
    terms: ["readme", "documentation", "docs", "jsdoc", "docstring"],
    rationale: "Confirms documentation is mentioned.",
  },
];

export interface RequirementSuggestion {
  label: string;
  kind: Requirement["kind"];
  terms: string[];
  rationale: string;
}

/** Deterministically derive checkable terms from a requirement sentence. */
export function suggestRequirement(label: string): RequirementSuggestion {
  const hits = SUGGESTION_RULES.filter((r) => r.test.test(label));
  if (hits.length === 0) {
    const words = uniqueContentWords(label).filter((w) => w.length > 3).slice(0, 6);
    return {
      label: label.trim(),
      kind: /\b(no|not|never|without|avoid|forbid)\b/i.test(label) ? "forbid" : "require",
      terms: words,
      rationale:
        "No rule matched this sentence, so AI Guard suggested the requirement's own significant words. Add explicit terms yourself for a precise check.",
    };
  }
  const terms = Array.from(new Set(hits.flatMap((h) => h.terms)));
  const kind: Requirement["kind"] = hits.every((h) => h.kind === "forbid") ? "forbid" : hits[0].kind;
  return {
    label: label.trim(),
    kind,
    terms,
    rationale: hits.map((h) => `${h.id}: ${h.rationale}`).join(" "),
  };
}
