/**
 * Deterministic date parsing.
 *
 * Ambiguous formats (e.g. 03/04/2026) are marked ambiguous instead of being
 * resolved by a guess, and impossible calendar dates are reported as invalid.
 */

export interface ParsedDate {
  /** ISO yyyy-mm-dd, or null when the date cannot be resolved. */
  iso: string | null;
  year: number | null;
  month: number | null;
  day: number | null;
  /** Raw matched text. */
  raw: string;
  index: number;
  /** Which pattern matched. */
  format:
    | "iso"
    | "dmy-text"
    | "mdy-text"
    | "numeric-ambiguous"
    | "numeric-dmy"
    | "numeric-mdy"
    | "year-only"
    | "quarter"
    | "relative"
    | "month-year";
  /** True when the format cannot be resolved without locale assumptions. */
  ambiguous: boolean;
  /** Calendar problem (e.g. "February 30 does not exist"). */
  invalid: string | null;
  /** For numeric-ambiguous: the two candidate ISO dates. */
  alternatives?: string[];
  weekdayName?: string;
}

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};

export const MONTH_NAMES = Object.keys(MONTHS);
export const WEEKDAY_NAMES = Object.keys(WEEKDAYS);

export function weekdayNameFor(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getUTCDay()] ?? "";
}

function iso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function validate(year: number | null, month: number | null, day: number | null): string | null {
  if (month !== null && (month < 1 || month > 12)) return `Month ${month} does not exist`;
  if (day !== null && (day < 1 || day > 31)) return `Day ${day} does not exist`;
  if (year !== null && month !== null && day !== null) {
    const max = daysInMonth(year, month);
    if (day > max) {
      if (month === 2 && day === 29) return `February 29 does not exist in ${year} (not a leap year)`;
      return `${monthName(month)} ${year} has only ${max} days, so day ${day} does not exist`;
    }
  }
  return null;
}

export function monthName(month: number): string {
  return (
    ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][month - 1] ??
    String(month)
  );
}

interface Pattern {
  format: ParsedDate["format"];
  re: RegExp;
  build: (m: RegExpExecArray) => Omit<ParsedDate, "raw" | "index" | "format">;
}

const PATTERNS: Pattern[] = [
  {
    format: "iso",
    re: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    build: (m) => {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      return {
        year,
        month,
        day,
        iso: validate(year, month, day) ? null : iso(year, month, day),
        ambiguous: false,
        invalid: validate(year, month, day),
      };
    },
  },
  {
    format: "dmy-text",
    re: new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_NAMES.join("|")})\.?,?\s+(\d{4})\b`, "gi"),
    build: (m) => {
      const day = Number(m[1]);
      const month = MONTHS[m[2].toLowerCase().replace(/\./g, "")];
      const year = Number(m[3]);
      return {
        year,
        month,
        day,
        iso: validate(year, month, day) ? null : iso(year, month, day),
        ambiguous: false,
        invalid: validate(year, month, day),
      };
    },
  },
  {
    format: "mdy-text",
    re: new RegExp(String.raw`\b(${MONTH_NAMES.join("|")})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, "gi"),
    build: (m) => {
      const month = MONTHS[m[1].toLowerCase().replace(/\./g, "")];
      const day = Number(m[2]);
      const year = Number(m[3]);
      return {
        year,
        month,
        day,
        iso: validate(year, month, day) ? null : iso(year, month, day),
        ambiguous: false,
        invalid: validate(year, month, day),
      };
    },
  },
  {
    format: "month-year",
    re: new RegExp(String.raw`\b(${MONTH_NAMES.join("|")})\.?\s+(\d{4})\b`, "gi"),
    build: (m) => {
      const month = MONTHS[m[1].toLowerCase().replace(/\./g, "")];
      const year = Number(m[2]);
      return { year, month, day: null, iso: null, ambiguous: false, invalid: null };
    },
  },
  {
    format: "quarter",
    re: /\bQ([1-4])\s+(\d{4})\b/gi,
    build: (m) => {
      const quarter = Number(m[1]);
      const year = Number(m[2]);
      return { year, month: (quarter - 1) * 3 + 1, day: null, iso: null, ambiguous: false, invalid: null };
    },
  },
  {
    format: "numeric-ambiguous",
    re: /\b(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})\b/g,
    build: (m) => {
      const a = Number(m[1]);
      const b = Number(m[2]);
      let year = Number(m[3]);
      if (year < 100) year += year < 70 ? 2000 : 1900;
      if (a > 12 && b <= 12) {
        const invalid = validate(year, b, a);
        return { year, month: b, day: a, iso: invalid ? null : iso(year, b, a), ambiguous: false, invalid };
      }
      if (b > 12 && a <= 12) {
        const invalid = validate(year, a, b);
        return { year, month: a, day: b, iso: invalid ? null : iso(year, a, b), ambiguous: false, invalid };
      }
      const dmyInvalid = validate(year, b, a);
      const mdyInvalid = validate(year, a, b);
      return {
        year,
        month: null,
        day: null,
        iso: null,
        ambiguous: true,
        invalid: dmyInvalid && mdyInvalid ? dmyInvalid : null,
        alternatives: [
          ...(dmyInvalid ? [] : [iso(year, b, a)]),
          ...(mdyInvalid ? [] : [iso(year, a, b)]),
        ],
      };
    },
  },
  {
    format: "year-only",
    re: /\b(1[89]\d{2}|20\d{2}|21\d{2})\b/g,
    build: (m) => ({ year: Number(m[1]), month: null, day: null, iso: null, ambiguous: false, invalid: null }),
  },
];

export interface ParseOptions {
  /** Restrict to specific formats (used to avoid double reporting). */
  formats?: ParsedDate["format"][];
}

/** Extract every date-like expression from the text. */
export function parseDates(text: string, options: ParseOptions = {}): ParsedDate[] {
  const out: ParsedDate[] = [];
  const claimed = new Set<number>();
  for (const pattern of PATTERNS) {
    if (options.formats && !options.formats.includes(pattern.format)) continue;
    const re = new RegExp(pattern.re.source, pattern.re.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      const end = m.index + m[0].length;
      // Skip matches fully inside an already claimed (longer, more specific) match.
      const overlaps = Array.from(claimed).some((idx) => idx >= start && idx < end);
      if (!overlaps) {
        const built = pattern.build(m);
        out.push({ ...built, raw: m[0], index: start, format: pattern.format });
        for (let i = start; i < end; i++) claimed.add(i);
      }
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Parse relative expressions such as "next Monday", "in 3 days", "yesterday". */
export interface RelativeDate {
  raw: string;
  index: number;
  iso: string;
  label: string;
}

export function parseRelativeDates(text: string, reference = new Date()): RelativeDate[] {
  const out: RelativeDate[] = [];
  const base = new Date(Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth(), reference.getUTCDate()));
  const push = (raw: string, index: number, date: Date, label: string) => {
    out.push({ raw, index, iso: date.toISOString().slice(0, 10), label });
  };

  const addDays = (d: number) => new Date(base.getTime() + d * 86_400_000);

  const patterns: Array<[RegExp, (m: RegExpExecArray) => [string, Date, string] | null]> = [
    [/\b(today|yesterday|tomorrow)\b/gi, (m) => {
      const map: Record<string, number> = { today: 0, yesterday: -1, tomorrow: 1 };
      const word = m[1].toLowerCase();
      return [m[0], addDays(map[word]), `${word} relative to ${base.toISOString().slice(0, 10)}`];
    }],
    [/\bin\s+(\d{1,3})\s+(day|days|week|weeks|month|months|year|years)\b/gi, (m) => {
      const n = Number(m[1]);
      const unit = m[2].toLowerCase();
      const multiplier = unit.startsWith("day") ? 1 : unit.startsWith("week") ? 7 : unit.startsWith("month") ? 30 : 365;
      return [m[0], addDays(n * multiplier), `+${n} ${unit}`];
    }],
    [/\b(\d{1,3})\s+(day|days|week|weeks|month|months|year|years)\s+ago\b/gi, (m) => {
      const n = Number(m[1]);
      const unit = m[2].toLowerCase();
      const multiplier = unit.startsWith("day") ? 1 : unit.startsWith("week") ? 7 : unit.startsWith("month") ? 30 : 365;
      return [m[0], addDays(-n * multiplier), `-${n} ${unit}`];
    }],
    [/\bnext\s+(week|month|year)\b/gi, (m) => {
      const unit = m[1].toLowerCase();
      const multiplier = unit === "week" ? 7 : unit === "month" ? 30 : 365;
      return [m[0], addDays(multiplier), `+1 ${unit}`];
    }],
    [/\b(?:by|before|until|due)\s+(?:the\s+)?(?:end of\s+)?(?:this\s+)?(week|month|year)\b/gi, (m) => {
      const unit = m[1].toLowerCase();
      const multiplier = unit === "week" ? 7 : unit === "month" ? 30 : 365;
      return [m[0], addDays(multiplier), `end of ${unit}`];
    }],
  ];

  for (const [re, build] of patterns) {
    const regex = new RegExp(re.source, re.flags);
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const built = build(m);
      if (built) push(built[0], m.index, built[1], built[2]);
      if (m.index === regex.lastIndex) regex.lastIndex++;
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

export function weekdayIndex(name: string): number | null {
  const key = name.toLowerCase().replace(/\./g, "");
  return WEEKDAYS[key] ?? null;
}

/** Parse an explicit duration phrase into milliseconds. */
export interface Duration {
  raw: string;
  index: number;
  ms: number;
  unit: string;
  value: number;
}

const DURATION_UNITS: Record<string, number> = {
  second: 1000, seconds: 1000, sec: 1000, secs: 1000, s: 1000,
  minute: 60_000, minutes: 60_000, min: 60_000, mins: 60_000,
  hour: 3_600_000, hours: 3_600_000, hr: 3_600_000, hrs: 3_600_000, h: 3_600_000,
  day: 86_400_000, days: 86_400_000,
  week: 604_800_000, weeks: 604_800_000,
  month: 2_629_800_000, months: 2_629_800_000,
  year: 31_557_600_000, years: 31_557_600_000,
};

export function parseDurations(text: string): Duration[] {
  const out: Duration[] = [];
  const re = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|weeks?|months?|years?)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const value = Number(m[1]);
    const unit = m[2].toLowerCase();
    const ms = DURATION_UNITS[unit];
    if (ms === undefined) continue;
    out.push({ raw: m[0], index: m.index, ms: value * ms, unit, value });
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}
