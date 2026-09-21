/**
 * Unit verifier.
 *
 * Finds conversion statements ("5 km = 3.1 mi", "100 °C in Fahrenheit") and
 * recomputes them. The sign/magnitude logic is arithmetic; the unit table is
 * explicit data, so nothing is guessed.
 */

import { parseNumbers } from "../../utils/numbers";
import { splitSentences } from "../../utils/text";
import { convert, lookupUnit, type UnitDef } from "./convert";

export type UnitCheckStatus = "match" | "rounding-match" | "mismatch" | "incompatible" | "ambiguous" | "unverifiable";

export interface UnitCheck {
  id: string;
  statement: string;
  from: { value: number; unit: string };
  to: { value: number; unit: string };
  computed: number | null;
  status: UnitCheckStatus;
  message: string;
  evidence: string;
  why: string;
  severity: "low" | "medium" | "high";
}

const CONVERSION_SEP = /\s*(?:=|≈|≃|→|->|to|in|into|is|equals?|converts? to)\s*/i;

interface UnitPair {
  value: number;
  unit: UnitDef;
  text: string;
}

function unitValuePairs(text: string): Array<UnitPair & { endIndex: number }> {
  const out: Array<UnitPair & { endIndex: number }> = [];
  const numbers = parseNumbers(text);
  for (const n of numbers) {
    // `n.raw` already swallows the trailing unit, so measure the numeric literal
    // itself before looking for the unit that follows it.
    const literal = /^[-+]?[\d.,\s]*\d/.exec(n.raw)?.[0] ?? n.raw;
    const after = text.slice(n.index + literal.length, n.index + literal.length + 24);
    const match = /^\s*(°?\s?[A-Za-z²³µμ/]{1,12}(?:\s?[A-Za-z]{1,10}){0,2})/.exec(after);
    if (!match) continue;
    let candidate = match[1].trim();
    let unit = lookupUnit(candidate);
    if (!unit) {
      const firstWord = candidate.split(/\s+/)[0];
      const second = candidate.split(/\s+/)[1];
      unit = lookupUnit(firstWord) ?? (second ? lookupUnit(`${firstWord} ${second}`) : null);
      if (unit) candidate = firstWord;
    }
    if (!unit) continue;
    out.push({ value: n.value, unit, text: candidate, endIndex: n.index + literal.length + candidate.length });
  }
  return out;
}

/**
 * Find and verify conversions. Statements with incompatible quantities ("5 kg to
 * km") are reported as incompatible, and decimal/binary data ambiguity is
 * surfaced instead of being called an error.
 */
export function verifyUnits(text: string, options: { maxChecks?: number } = {}): UnitCheck[] {
  const max = options.maxChecks ?? 20;
  const checks: UnitCheck[] = [];
  const sentences = splitSentences(text);

  for (const sentence of sentences) {
    const s = sentence.text;
    if (!/[=≈→]|\b(?:to|in|into|converts? to)\b/i.test(s)) continue;
    const pairs = unitValuePairs(s);
    if (pairs.length < 2) continue;
    if (pairs.length > 4) continue;

    for (let i = 0; i + 1 < pairs.length; i++) {
      const from = pairs[i];
      const to = pairs[i + 1];
      const between = s.slice(from.endIndex, s.indexOf(to.text, from.endIndex));
      if (!CONVERSION_SEP.test(between)) continue;
      const id = `unit_${checks.length}`;

      if (from.unit.quantity !== to.unit.quantity) {
        checks.push({
          id,
          statement: s.trim(),
          from: { value: from.value, unit: from.unit.symbol },
          to: { value: to.value, unit: to.unit.symbol },
          computed: null,
          status: "incompatible",
          message: `These units are not compatible: ${from.unit.symbol} (${from.unit.quantity}) cannot be converted to ${to.unit.symbol} (${to.unit.quantity}).`,
          evidence: s.trim(),
          why:
            "The unit table stores each unit's physical quantity. Converting between different quantities is impossible, " +
            "which usually means the response mixed up two different units.",
          severity: "high",
        });
        break;
      }

      const result = convert(from.value, from.unit, to.unit);
      if (!result.ok || result.value === undefined) {
        checks.push({
          id,
          statement: s.trim(),
          from: { value: from.value, unit: from.unit.symbol },
          to: { value: to.value, unit: to.unit.symbol },
          computed: null,
          status: "unverifiable",
          message: `Could not convert ${from.unit.symbol} → ${to.unit.symbol}.`,
          evidence: s.trim(),
          why: "One of the units was not found in the conversion table.",
          severity: "low",
        });
        break;
      }

      const computed = result.value;
      const diff = Math.abs(computed - to.value);
      const rel = diff / Math.max(Math.abs(computed), Math.abs(to.value), 1);
      const decimals = /\d\.(\d+)/.exec(String(to.value))?.[1]?.length ?? 2;
      const roundingTolerance = Math.max(0.5 * 10 ** -decimals, Math.abs(computed) * 0.005);
      const binary = from.unit.quantity === "data" && diff > 1e-9;
      const binaryValue = binary ? binaryAlt(from.unit, to.unit, from.value) : null;
      const binaryMatches =
        binaryValue !== null && Math.abs(binaryValue - to.value) <= Math.max(Math.abs(to.value) * 0.02, 1e-9);

      if (diff <= roundingTolerance) {
        checks.push({
          id,
          statement: s.trim(),
          from: { value: from.value, unit: from.unit.symbol },
          to: { value: to.value, unit: to.unit.symbol },
          computed,
          status: diff === 0 ? "match" : "rounding-match",
          message:
            diff === 0
              ? `Conversion verified: ${from.value} ${from.unit.symbol} = ${to.value} ${to.unit.symbol}.`
              : `Conversion consistent: ${from.value} ${from.unit.symbol} = ${round(computed)} ${to.unit.symbol} (written ${to.value}).`,
          evidence: s.trim(),
          why: `AI Guard converted using its own table (${from.unit.symbol} → ${to.unit.symbol}) and got ${round(computed)}; the difference is within rounding.`,
          severity: "low",
        });
      } else if (binary || binaryMatches) {
        checks.push({
          id,
          statement: s.trim(),
          from: { value: from.value, unit: from.unit.symbol },
          to: { value: to.value, unit: to.unit.symbol },
          computed,
          status: "ambiguous",
          message: `Ambiguous data-unit conversion: decimal (1000-based) gives ${round(computed)} ${to.unit.symbol}, binary (1024-based) gives a different value; the response states ${to.value}.`,
          evidence: s.trim(),
          why:
            "Storage sizes use 1000 in SI/IEC decimal notation and 1024 in the classic binary notation. AI Guard reports both rather than declaring an error.",
          severity: "medium",
        });
      } else {
        checks.push({
          id,
          statement: s.trim(),
          from: { value: from.value, unit: from.unit.symbol },
          to: { value: to.value, unit: to.unit.symbol },
          computed,
          status: "mismatch",
          message: `Incorrect conversion: AI says ${to.value} ${to.unit.symbol}, verified result ${round(computed)} ${to.unit.symbol} for ${from.value} ${from.unit.symbol}.`,
          evidence: s.trim(),
          why:
            `AI Guard converted ${from.value} ${from.unit.symbol} with its own unit table and got ${round(computed)} ${to.unit.symbol}. ` +
            `The response states ${to.value} ${to.unit.symbol} (difference ${round(diff)}).`,
          severity: "high",
        });
      }
      break;
    }
    if (checks.length >= max) break;
  }
  return checks;
}

function round(n: number): number {
  return Number(n.toFixed(6));
}

/** Decimal data prefixes that also exist in a 1024-based convention. */
const DATA_PREFIX: Record<string, number> = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4, PB: 5 };

/** Convert using the classic binary (1024) convention for data units. */
function binaryAlt(from: UnitDef, to: UnitDef, value: number): number | null {
  const f = DATA_PREFIX[from.symbol];
  const t = DATA_PREFIX[to.symbol];
  if (f === undefined || t === undefined) return null;
  return (value * 1024 ** f) / 1024 ** t;
}
