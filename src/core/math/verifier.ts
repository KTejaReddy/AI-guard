/**
 * Mathematical verifier.
 *
 * Finds explicit calculations in AI text, recomputes them with AI Guard's own
 * arithmetic parser, and compares the printed result with the computed result.
 * Nothing here consults another AI, and outputs are labelled "verified result"
 * only for the arithmetic AI Guard itself performed.
 */

import { parseNumbers } from "../../utils/numbers";
import { splitSentences, splitLines } from "../../utils/text";
import { evaluateExpression, hasVariable, MathParseError } from "./parser";

export type MathCheckStatus = "match" | "rounding-match" | "mismatch" | "unverifiable";

export interface MathCheck {
  id: string;
  /** The equation as written by the AI. */
  expression: string;
  /** Left-hand side (the computation). */
  computation: string;
  /** Value printed by the AI. */
  reported: number | null;
  /** Value computed by AI Guard. */
  computed: number | null;
  status: MathCheckStatus;
  /** Absolute difference when both values exist. */
  diff: number | null;
  relativeDiff: number | null;
  message: string;
  evidence: string;
  why: string;
  severity: "low" | "medium" | "high";
}

const EQ_RE = /\s*(?:=|≈|≃|==|equals|equal to|is equal to|results? in|gives?|yields?|->|→)\s*/i;

/** Preprocess informal math notation into parser-friendly text. */
export function preprocessExpression(input: string): string {
  let s = input;
  s = s.replace(/(\d)\s*[x×]\s*(\d)/gi, "$1*$2");
  s = s.replace(/\b(?:divided by)\b/gi, "/");
  s = s.replace(/\b(?:multiplied by)\b/gi, "*");
  s = s.replace(/\b(?:plus)\b/gi, "+");
  s = s.replace(/\b(?:minus)\b/gi, "-");
  s = s.replace(/\b(?:to the power of)\b/gi, "^");
  s = s.replace(/\bpercent\b/gi, "%");
  s = s.replace(/(\d)[,](?=\d)/g, "$1");
  s = s.replace(/[$,]/g, "");
  s = s.replace(/^\s*(?:so|therefore|thus|hence|then|and)\s+/i, "");
  return s.trim();
}

function stripTrailingPunctuation(s: string): string {
  return s.replace(/[\s.?!;:]+$/, "").trim();
}

/**
 * Split a side of an equation into a computation part and a scale word part,
 * e.g. "10 million" → computation "10", scale 1e6.
 */
function applyScaleWord(value: number, text: string): number {
  if (/\b(million|millions)\b/i.test(text)) return value * 1e6;
  if (/\b(billion|billions)\b/i.test(text)) return value * 1e9;
  if (/\b(trillion|trillions)\b/i.test(text)) return value * 1e12;
  if (/\b(thousand|thousands)\b/i.test(text)) return value * 1e3;
  return value;
}

function decimalsIn(text: string): number {
  const m = text.replace(/,/g, "").match(/\.(\d+)/);
  return m ? m[1].length : 0;
}

interface Candidate {
  expression: string;
  computation: string;
  reportedText: string;
}

/** Find "computation = value" pairs in the text. */
export function findCalculations(text: string): Candidate[] {
  const out: Candidate[] = [];
  const lines = [...splitLines(text), ...splitSentences(text).map((s) => s.text)];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    // Only markdown code ticks are removed: `*` is a multiplication sign here and
    // stripping it would silently delete the very operator we are verifying.
    const line = stripTrailingPunctuation(rawLine.replace(/`/g, ""));
    if (line.length < 5 || line.length > 400) continue;
    const parts = line.split(EQ_RE);
    if (parts.length < 2) continue;
    for (let i = 0; i + 1 < parts.length; i++) {
      const lhs = parts[i].trim();
      const rhsRaw = parts[i + 1].trim();
      if (!lhs || !rhsRaw) continue;
      if (/\b(?:if|then|assume|let|suppose|where)\b/i.test(lhs)) continue;
      // Prose often precedes the arithmetic (“the total is 24 * 4”): keep the
      // longest numeric/functional tail of the left-hand side that parses.
      const computation = numericTail(lhs);
      if (!computation) continue;
      const opsPresent = /[+\-*/^%]|\bavg\b|\bmean\b|\bsum\b|\bmedian\b|\bsqrt\b|\bof\b/i.test(computation);
      const rhsNumber = parseNumbers(rhsRaw.split(/[^\d.,%a-zA-Z\s]/).slice(0, 1).join(""))[0];
      const looksLikeScaleResult = /(?:million|billion|trillion|thousand)/i.test(rhsRaw);
      if (!opsPresent && !looksLikeScaleResult) continue;

      // Right-hand side must be a single number (ignoring scale words/units).
      const nums = parseNumbers(rhsRaw);
      if (nums.length === 0) continue;
      const reportedText = nums[0].raw;
      const key = `${computation}=${reportedText}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ expression: stripTrailingPunctuation(`${lhs} = ${reportedText}`), computation, reportedText });
      break;
    }
  }
  return out;
}

/**
 * Extract the longest parseable arithmetic tail from a prose-ish left-hand side.
 * Returns null when no suffix of the text is a numeric expression.
 */
export function numericTail(lhs: string): string | null {
  const candidates: string[] = [];
  for (let start = 0; start < lhs.length; start++) {
    const ch = lhs[start];
    const isLikelyStart = /[0-9(.]/.test(ch) || /[a-z]/i.test(ch);
    if (!isLikelyStart) continue;
    const tail = preprocessExpression(lhs.slice(start));
    if (tail.length === 0) continue;
    if (hasVariable(tail)) continue;
    candidates.push(tail);
    break;
  }
  for (const candidate of candidates) {
    try {
      const value = evaluateExpression(candidate);
      if (Number.isFinite(value) && /[+\-*/^%]|\b(?:avg|mean|sum|median|min|max|sqrt|abs|round|floor|ceil|log|exp)\b/i.test(candidate)) {
        return candidate;
      }
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function toleranceFor(reportedText: string): number {
  const decimals = decimalsIn(reportedText);
  return Math.max(0.5 * 10 ** -decimals, 1e-9);
}

/** Verify all calculations found in a response. */
export function verifyMath(text: string, options: { maxChecks?: number } = {}): MathCheck[] {
  const max = options.maxChecks ?? 20;
  const candidates = findCalculations(text).slice(0, max);
  const checks: MathCheck[] = [];

  for (const [index, candidate] of candidates.entries()) {
    let computed: number | null = null;
    try {
      computed = evaluateExpression(candidate.computation);
    } catch (err) {
      checks.push({
        id: `math_${index}`,
        expression: candidate.expression,
        computation: candidate.computation,
        reported: null,
        computed: null,
        status: "unverifiable",
        diff: null,
        relativeDiff: null,
        severity: "low",
        message: `Could not parse “${candidate.computation}” as arithmetic (${err instanceof MathParseError ? err.message : "unparseable"}).`,
        evidence: candidate.expression,
        why: "Only arithmetic AI Guard can parse deterministically is checked; unparseable text is skipped rather than judged.",
      });
      continue;
    }
    const reportedNumbers = parseNumbers(candidate.reportedText);
    const reported = reportedNumbers[0] ? applyScaleWord(reportedNumbers[0].value, candidate.reportedText) : null;
    if (computed === null || reported === null || !Number.isFinite(computed) || !Number.isFinite(reported)) {
      checks.push({
        id: `math_${index}`,
        expression: candidate.expression,
        computation: candidate.computation,
        reported,
        computed,
        status: "unverifiable",
        diff: null,
        relativeDiff: null,
        severity: "low",
        message: `Could not compare “${candidate.expression}”.`,
        evidence: candidate.expression,
        why: "The parser produced a non-finite value (division by zero or similar).",
      });
      continue;
    }

    const diff = Math.abs(computed - reported);
    const relativeDiff = diff / Math.max(Math.abs(computed), Math.abs(reported), 1);
    const tolerance = toleranceFor(candidate.reportedText);
    const scaleTolerance = Math.abs(computed) * 0.005;
    const withinRounding = diff <= Math.max(tolerance, 0) + 0;
    const withinRelative = relativeDiff <= 0.005;

    if (withinRounding || withinRelative) {
      const exact = diff === 0;
      checks.push({
        id: `math_${index}`,
        expression: candidate.expression,
        computation: candidate.computation,
        reported,
        computed,
        status: exact ? "match" : "rounding-match",
        diff,
        relativeDiff,
        severity: "low",
        message: exact
          ? `Verified: ${candidate.expression} (computed ${format(computed)}).`
          : `Consistent within rounding: AI says ${format(reported)}, computed ${format(computed)} (difference ${format(diff)}).`,
        evidence: candidate.expression,
        why:
          `AI Guard parsed “${candidate.computation}”, evaluated it with its own deterministic evaluator, and got ${format(computed)}. ` +
          (exact ? "The printed value matches exactly." : `The printed value differs by ${format(diff)}, which is within the rounding implied by ${decimalsIn(candidate.reportedText)} decimal place(s).`),
      });
    } else if (diff <= tolerance + scaleTolerance) {
      checks.push({
        id: `math_${index}`,
        expression: candidate.expression,
        computation: candidate.computation,
        reported,
        computed,
        status: "rounding-match",
        diff,
        relativeDiff,
        severity: "low",
        message: `Consistent within rounding: AI says ${format(reported)}, computed ${format(computed)}.`,
        evidence: candidate.expression,
        why: `The difference (${format(diff)}) is within 0.5% of the computed value, which is normal for intermediate rounding.`,
      });
    } else {
      checks.push({
        id: `math_${index}`,
        expression: candidate.expression,
        computation: candidate.computation,
        reported,
        computed,
        status: "mismatch",
        diff,
        relativeDiff,
        severity: "high",
        message: `Calculation mismatch: AI result ${format(reported)}, AI Guard's verified result ${format(computed)} (difference ${format(diff)}).`,
        evidence: candidate.expression,
        why:
          `AI Guard evaluated “${candidate.computation}” independently with its own arithmetic parser and got ${format(computed)}. ` +
          `The response states ${format(reported)}. Differences above 0.5% are reported as a mismatch — check the input numbers, ` +
          `because the AI may have used values it stated elsewhere.`,
      });
    }
  }
  return checks;
}

function format(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString("en-US");
  return String(Number(n.toFixed(4)));
}

/** Percent-change style checks: "from 80 to 100 is a 25% increase". */
export interface PercentChangeCheck {
  reported: number;
  computed: number;
  status: MathCheckStatus;
  message: string;
  why: string;
  evidence: string;
}

export function verifyPercentChange(text: string): PercentChangeCheck[] {
  const out: PercentChangeCheck[] = [];
  const re =
    /(?:from\s+)?([\d.,]+)\s*(?:to|→)\s*([\d.,]+)\b[^%\n]{0,40}?([\d.,]+)\s*%\s*(increase|decrease|change|higher|lower|more|less)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const from = Number(m[1].replace(/,/g, ""));
    const to = Number(m[2].replace(/,/g, ""));
    const reported = Number(m[3].replace(/,/g, ""));
    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(reported) || from === 0) continue;
    const computed = ((to - from) / from) * 100;
    const diff = Math.abs(Math.abs(computed) - Math.abs(reported));
    const status: MathCheckStatus = diff <= Math.max(0.5 * 10 ** -decimalsIn(m[3]), Math.abs(computed) * 0.005) ? "match" : "mismatch";
    out.push({
      reported,
      computed,
      status,
      message:
        status === "match"
          ? `Percent change verified: ${from} → ${to} is ${format(computed)}%.`
          : `Percent-change mismatch: AI says ${format(reported)}%, computed ${format(computed)}% for ${from} → ${to}.`,
      evidence: m[0].trim(),
      why:
        "AI Guard computes (to − from) ÷ from × 100 with its own arithmetic. Sign conventions differ between “change”, “increase” and “decrease”, " +
        "so compare the magnitude against your intent.",
    });
  }
  return out;
}
