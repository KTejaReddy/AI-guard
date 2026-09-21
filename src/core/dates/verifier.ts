/**
 * Date / time verifier and outdated-information detector.
 *
 * Uses the user's local timezone for "today" style reasoning and never declares
 * old information false — only "possibly outdated".
 */

import { splitSentences } from "../../utils/text";
import {
  daysInMonth,
  monthName,
  parseDates,
  parseDurations,
  parseRelativeDates,
  weekdayIndex,
  weekdayNameFor,
  parseDates as parseAllDates,
  type ParsedDate,
} from "./parser";

export type DateCheckStatus = "ok" | "invalid-date" | "weekday-mismatch" | "duration-mismatch" | "timeline-order" | "info";

export interface DateCheck {
  id: string;
  status: DateCheckStatus;
  raw: string;
  message: string;
  evidence: string;
  computed: string | null;
  reported: string | null;
  severity: "low" | "medium" | "high";
  why: string;
}

/** Validate calendar dates and weekday/date combinations. */
export function verifyDates(text: string, reference = new Date()): DateCheck[] {
  const checks: DateCheck[] = [];
  const dates = parseDates(text, { formats: ["iso", "dmy-text", "mdy-text", "numeric-ambiguous"] });

  for (const [index, d] of dates.entries()) {
    if (d.invalid) {
      checks.push({
        id: `date_invalid_${index}`,
        status: "invalid-date",
        raw: d.raw,
        message: `Impossible date: “${d.raw}” — ${d.invalid}.`,
        evidence: d.raw,
        computed: null,
        reported: d.raw,
        severity: "high",
        why:
          "AI Guard validates the calendar with real month lengths and leap-year rules. " +
          "Dates that do not exist cannot be correct.",
      });
      continue;
    }
    if (d.ambiguous) {
      checks.push({
        id: `date_ambiguous_${index}`,
        status: "info",
        raw: d.raw,
        message: `Ambiguous date format: “${d.raw}” could mean ${(d.alternatives ?? []).join(" or ")} — needs verification.`,
        evidence: d.raw,
        computed: (d.alternatives ?? []).join(" | "),
        reported: d.raw,
        severity: "low",
        why:
          "Both day-first (D/M/Y) and month-first (M/D/Y) readings are valid for this string. AI Guard refuses to guess; check the surrounding context.",
      });
      continue;
    }
    if (d.iso) {
      // Weekday check: "Monday, 20 September 2026"
      const sentence = splitSentences(text).find((s) => s.offset <= d.index && s.offset + s.text.length >= d.index);
      const weekdayMatch = sentence
        ? /\b(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue|Tues|Wed|Thu|Thurs|Fri|Sat)\b/i.exec(sentence.text)
        : null;
      if (weekdayMatch) {
        const expected = weekdayIndex(weekdayMatch[1]);
        const actualName = weekdayNameFor(d.iso);
        const actual = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].indexOf(actualName);
        if (expected !== null && expected !== actual) {
          checks.push({
            id: `date_weekday_${index}`,
            status: "weekday-mismatch",
            raw: `${weekdayMatch[1]} ${d.raw}`,
            message: `Weekday mismatch: ${d.raw} is a ${actualName}, not a ${weekdayMatch[1]}.`,
            evidence: sentence ? sentence.text.trim() : d.raw,
            computed: actualName,
            reported: weekdayMatch[1],
            severity: "medium",
            why: "AI Guard computes the weekday from the calendar date using UTC arithmetic, then compares it with the weekday written in the same sentence.",
          });
          continue;
        }
        checks.push({
          id: `date_weekday_ok_${index}`,
          status: "ok",
          raw: d.raw,
          message: `Weekday verified: ${d.raw} is a ${actualName}.`,
          evidence: sentence ? sentence.text.trim() : d.raw,
          computed: actualName,
          reported: weekdayMatch[1],
          severity: "low",
          why: "The weekday written matches the calendar computation.",
        });
      }
    }
  }

  // Duration arithmetic ("from 1 Jan 2026 to 1 Mar 2026 is 40 days").
  const durationChecks = verifyDurations(text);
  checks.push(...durationChecks);

  // Obvious chronology problems: "before X" where X is later than the other date.
  const ordered = parseAllDates(text, { formats: ["iso", "dmy-text", "mdy-text"] }).filter((d) => d.iso);
  for (const sentence of splitSentences(text)) {
    const inSentence = ordered.filter((d) => d.index >= sentence.offset && d.index < sentence.offset + sentence.text.length);
    if (inSentence.length < 2) continue;
    const beforeIdx = sentence.text.search(/\bbefore\b/i);
    const afterIdx = sentence.text.search(/\bafter\b/i);
    if (beforeIdx < 0 && afterIdx < 0) continue;
    const markerIdx = beforeIdx >= 0 ? beforeIdx : afterIdx;
    const keyword = beforeIdx >= 0 ? "before" : "after";
    const localMarker = markerIdx;
    const left = inSentence.filter((d) => d.index - sentence.offset < localMarker);
    const right = inSentence.filter((d) => d.index - sentence.offset > localMarker);
    if (left.length === 0 || right.length === 0) continue;
    const l = left[left.length - 1].iso!;
    const r = right[0].iso!;
    const broken = keyword === "before" ? l > r : l < r;
    if (broken) {
      checks.push({
        id: `timeline_${checks.length}`,
        status: "timeline-order",
        raw: sentence.text.trim(),
        message: `Possible timeline inconsistency: “${keyword}” is used, but ${l} is ${keyword === "before" ? "later than" : "earlier than"} ${r}.`,
        evidence: sentence.text.trim(),
        computed: `${l} ${keyword === "before" ? ">" : "<"} ${r}`,
        reported: keyword,
        severity: "medium",
        why:
          "AI Guard compares the ISO values of the two dates in the sentence with the ordering word used. " +
          "Check whether the sentence means something else (for example a project phase rather than a date).",
      });
    }
  }

  return checks;
}

/** Verify "X to Y is N days/weeks/months" style duration statements. */
export function verifyDurations(text: string): DateCheck[] {
  const out: DateCheck[] = [];
  const dates = parseDates(text, { formats: ["iso", "dmy-text", "mdy-text"] }).filter((d) => d.iso);
  const durations = parseDurations(text);
  if (dates.length < 2 || durations.length === 0) return out;

  for (const sentence of splitSentences(text)) {
    const inSentence = dates.filter((d) => d.index >= sentence.offset && d.index < sentence.offset + sentence.text.length);
    const durInSentence = durations.filter((d) => d.index >= sentence.offset && d.index < sentence.offset + sentence.text.length);
    if (inSentence.length < 2 || durInSentence.length === 0) continue;
    const start = inSentence[0].iso!;
    const end = inSentence[1].iso!;
    const actualMs = Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`);
    const reported = durInSentence[0];
    const diff = Math.abs(actualMs - reported.ms);
    const tolerant = Math.max(Math.abs(reported.ms) * 0.06, 3 * 86_400_000);
    if (diff > tolerant) {
      const actualDays = Math.round(actualMs / 86_400_000);
      out.push({
        id: `duration_${out.length}`,
        status: "duration-mismatch",
        raw: reported.raw,
        message: `Possible duration mismatch: ${start} → ${end} is ${actualDays} days, but the response states ${reported.value} ${reported.unit}.`,
        evidence: sentence.text.trim(),
        computed: `${actualDays} days`,
        reported: reported.raw,
        severity: "medium",
        why:
          "AI Guard subtracts the two dates (UTC midnight) and compares the result with the stated duration, allowing 6% slack for month-length conventions.",
      });
    } else {
      out.push({
        id: `duration_ok_${out.length}`,
        status: "ok",
        raw: reported.raw,
        message: `Duration consistent: ${start} → ${end} matches ${reported.raw}.`,
        evidence: sentence.text.trim(),
        computed: `${Math.round(actualMs / 86_400_000)} days`,
        reported: reported.raw,
        severity: "low",
        why: "The stated duration matches the calendar difference within the 6% allowance.",
      });
    }
  }
  return out;
}

export interface OutdatedFinding {
  id: string;
  year: number;
  age: number;
  severity: "low" | "medium";
  message: string;
  evidence: string;
  why: string;
}

export interface StalenessOptions {
  /** Current year reference (defaults to the local clock). */
  now?: Date;
  /** Years this old or older are flagged (default 4). */
  thresholdYears?: number;
  /** What the answer is about, to word the warning. */
  subject?: string;
}

/**
 * Flag possibly stale information. Deliberately conservative: only explicit
 * publication/date markers are used, and nothing is labelled "false".
 */
export function detectOutdated(text: string, options: StalenessOptions = {}): OutdatedFinding[] {
  const now = options.now ?? new Date();
  const currentYear = now.getFullYear();
  const threshold = options.thresholdYears ?? 4;
  const out: OutdatedFinding[] = [];

  const publicationRes = [
    /\b(?:published|posted|updated|released|last modified|as of|dated|retrieved)\s*(?:in|on|:)?\s*((?:19|20)\d{2})\b/gi,
    /\b©\s*((?:19|20)\d{2})\b/g,
    /\b(?:19|20)\d{2}\s*(?:edition|version)\b/gi,
  ];
  const seen = new Set<number>();
  for (const re of publicationRes) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const year = Number(/((?:19|20)\d{2})/.exec(m[0])?.[1] ?? NaN);
      if (!Number.isFinite(year) || seen.has(year)) continue;
      seen.add(year);
      const age = currentYear - year;
      if (age < threshold) continue;
      out.push({
        id: `outdated_${year}`,
        year,
        age,
        severity: age >= 8 ? "medium" : "low",
        message: `Possibly outdated: this answer references material dated ${year} (${age} years old)${options.subject ? ` for ${options.subject}` : ""}.`,
        evidence: m[0].trim(),
        why:
          "AI Guard looks for explicit publication/date markers and compares them with the current year. " +
          "Old information is not automatically wrong — it may be a historical reference — so this is only a prompt to check for a newer version.",
      });
    }
  }

  // Relative-date sanity: "next month" statements older than a year in stored text.
  const relatives = parseRelativeDates(text, now);
  for (const r of relatives) {
    if (r.iso < `${currentYear - 1}-01-01`) {
      out.push({
        id: `outdated_relative_${r.index}`,
        year: Number(r.iso.slice(0, 4)),
        age: currentYear - Number(r.iso.slice(0, 4)),
        severity: "low",
        message: `Relative date “${r.raw}” resolves to ${r.iso} (${r.label}) — check whether it is still current.`,
        evidence: r.raw,
        why: "Relative expressions are resolved against today's local date; copied text older than a year is usually stale.",
      });
    }
  }
  return out;
}

/** Calendar days between two ISO dates (UTC). */
export function daysBetween(a: string, b: string): number | null {
  const da = Date.parse(`${a}T00:00:00Z`);
  const db = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return null;
  return Math.round((db - da) / 86_400_000);
}

/** Human summary of a parsed date, used in the UI. */
export function describeParsedDate(d: ParsedDate): string {
  if (d.invalid) return `${d.raw} (invalid: ${d.invalid})`;
  if (d.ambiguous) return `${d.raw} (ambiguous)`;
  if (d.iso) return `${d.iso} (${weekdayNameFor(d.iso)})`;
  if (d.year && d.month) return `${monthName(d.month)} ${d.year}`;
  return d.raw;
}

export { daysInMonth };
