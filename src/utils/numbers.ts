/** Numeric parsing helpers (deterministic, locale-tolerant). */

export interface ParsedNumber {
  value: number;
  /** Raw text as written. */
  raw: string;
  /** Index in the source string. */
  index: number;
  /** Scale word applied, e.g. "million". */
  scale?: string;
  /** Unit written directly after the number, e.g. "km". */
  unit?: string;
  percent: boolean;
}

const SCALES: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  thousands: 1e3,
  m: 1e6,
  mn: 1e6,
  million: 1e6,
  millions: 1e6,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
  billions: 1e9,
  t: 1e12,
  trillion: 1e12,
  trillions: 1e12,
  lakh: 1e5,
  lakhs: 1e5,
  crore: 1e7,
  crores: 1e7,
};

const NUMBER_RE =
  /(?<![\w.])(-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?|\d*\.\d+)(?:\s*(k|thousand|thousands|m|mn|million|millions|b|bn|billion|billions|t|trillion|trillions|lakh|lakhs|crore|crores)\b)?\s*(%|percent|per cent|°c|°f|c\b|f\b|km|m|cm|mm|mi|miles|mile|ft|feet|inch|inches|in|yd|kg|g|mg|lb|lbs|pounds|oz|ton|tonnes?|l|liter|litre|ml|gal|gallon|km\/h|mph|m\/s|knots?|s|sec|seconds?|min|minutes?|h|hr|hours?|ms|day|days?|week|weeks?|month|months?|year|years?|b|kb|mb|gb|tb|pb|bytes?|bit|bits?|m2|m²|sqm|sqft|km2|km²|hectares?|acres?|ha)?/gi;

/** Parse every number in a string with its unit/scale context. */
export function parseNumbers(text: string): ParsedNumber[] {
  const out: ParsedNumber[] = [];
  const re = new RegExp(NUMBER_RE.source, NUMBER_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = m[1];
    if (raw === undefined) continue;
    const cleaned = raw.replace(/[,\s]/g, "");
    const base = Number(cleaned);
    if (!Number.isFinite(base)) continue;
    const scaleWord = m[2]?.toLowerCase();
    const unitWord = m[3]?.toLowerCase();
    const scale = scaleWord ? SCALES[scaleWord] : undefined;
    const percent = unitWord === "%" || unitWord === "percent" || unitWord === "per cent";
    out.push({
      value: base * (scale ?? 1),
      raw: m[0].trim(),
      index: m.index,
      ...(scaleWord ? { scale: scaleWord } : {}),
      ...(unitWord && !percent ? { unit: unitWord } : {}),
      percent,
    });
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

/** Parse a single numeric literal ("1,234.5", "12%", "3k" → 3000). */
export function parseNumber(text: string): number | null {
  const nums = parseNumbers(text);
  if (nums.length === 0) return null;
  // Prefer a number that spans the whole (trimmed) string.
  const trimmed = text.trim();
  const exact = nums.find((n) => n.raw === trimmed);
  return (exact ?? nums[0]).value;
}

/** Relative comparison used by the math verifier. */
export interface CompareOptions {
  /** Absolute tolerance (default 1e-9). */
  absTolerance?: number;
  /** Relative tolerance as a fraction (default 0.005 = 0.5%). */
  relTolerance?: number;
  /** Rounding granularity the AI used: |a-b| <= rounding => "consistent (rounded)". */
  rounding?: number;
}

export interface CompareResult {
  equal: boolean;
  /** True when the difference is explained by rounding of the expected value. */
  roundedTo: boolean;
  diff: number;
  relDiff: number;
}

export function compareNumbers(a: number, b: number, options: CompareOptions = {}): CompareResult {
  const absTol = options.absTolerance ?? 1e-9;
  const relTol = options.relTolerance ?? 0.005;
  const diff = Math.abs(a - b);
  const denominator = Math.max(Math.abs(a), Math.abs(b), 1);
  const relDiff = diff / denominator;
  if (diff <= absTol || relDiff <= relTol) return { equal: true, roundedTo: false, diff, relDiff };
  if (options.rounding && diff <= options.rounding) {
    return { equal: true, roundedTo: true, diff, relDiff };
  }
  return { equal: false, roundedTo: false, diff, relDiff };
}

/** Detect how many decimals a printed number has (for rounding tolerance). */
export function decimalsOf(raw: string): number {
  const m = raw.replace(/[,\s]/g, "").match(/\.(\d+)/);
  return m ? m[1].length : 0;
}

export function formatNumber(n: number, digits = 4): string {
  if (!Number.isFinite(n)) return String(n);
  if (Number.isInteger(n)) return n.toLocaleString("en-US");
  return Number(n.toFixed(digits)).toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** Convert thousands separators / human scale words into plain text. */
export function expandScaleWords(text: string): string {
  return text.replace(
    /\b(\d[\d,\.]*)\s*(million|millions|billion|billions|trillion|trillions|thousand|thousands|lakh|lakhs|crore|crores)\b/gi,
    (_all, num: string, word: string) => {
      const scale = SCALES[word.toLowerCase()];
      const value = Number(num.replace(/[,\s]/g, "")) * (scale ?? 1);
      return String(value);
    },
  );
}

export { SCALES };
