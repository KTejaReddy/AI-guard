/**
 * Deterministic unit conversion table.
 *
 * Factors are exact SI definitions where they exist. Data units are stored in
 * both decimal (SI) and binary (IEC) families, and the verifier reports the
 * ambiguous case instead of guessing.
 */

export type Quantity =
  | "length"
  | "mass"
  | "temperature"
  | "area"
  | "volume"
  | "speed"
  | "time"
  | "data"
  | "energy"
  | "pressure";

export interface UnitDef {
  /** Canonical symbol. */
  symbol: string;
  quantity: Quantity;
  /** Multiplier to the quantity's base unit (base × factor = value). */
  factor: number;
  /** Accepted spellings. */
  aliases: string[];
  /** For data units: decimal (SI) or binary (IEC) family. */
  family?: "decimal" | "binary";
}

export const UNITS: UnitDef[] = [
  // length (base: metre)
  { symbol: "mm", quantity: "length", factor: 0.001, aliases: ["millimeter", "millimeters", "millimetre", "millimetres"] },
  { symbol: "cm", quantity: "length", factor: 0.01, aliases: ["centimeter", "centimeters", "centimetre", "centimetres"] },
  { symbol: "m", quantity: "length", factor: 1, aliases: ["meter", "meters", "metre", "metres"] },
  { symbol: "km", quantity: "length", factor: 1000, aliases: ["kilometer", "kilometers", "kilometre", "kilometres"] },
  { symbol: "in", quantity: "length", factor: 0.0254, aliases: ["inch", "inches", "\""] },
  { symbol: "ft", quantity: "length", factor: 0.3048, aliases: ["foot", "feet", "'"] },
  { symbol: "yd", quantity: "length", factor: 0.9144, aliases: ["yard", "yards"] },
  { symbol: "mi", quantity: "length", factor: 1609.344, aliases: ["mile", "miles"] },
  { symbol: "nmi", quantity: "length", factor: 1852, aliases: ["nautical mile", "nautical miles"] },

  // mass (base: kilogram)
  { symbol: "mg", quantity: "mass", factor: 1e-6, aliases: ["milligram", "milligrams"] },
  { symbol: "g", quantity: "mass", factor: 0.001, aliases: ["gram", "grams"] },
  { symbol: "kg", quantity: "mass", factor: 1, aliases: ["kilogram", "kilograms", "kilo", "kilos"] },
  { symbol: "t", quantity: "mass", factor: 1000, aliases: ["tonne", "tonnes", "metric ton", "metric tons"] },
  { symbol: "lb", quantity: "mass", factor: 0.45359237, aliases: ["lbs", "pound", "pounds"] },
  { symbol: "oz", quantity: "mass", factor: 0.028349523125, aliases: ["ounce", "ounces"] },
  { symbol: "st", quantity: "mass", factor: 6.35029318, aliases: ["stone"] },

  // temperature (special handling, factor unused)
  { symbol: "°C", quantity: "temperature", factor: 1, aliases: ["c", "celsius", "centigrade", "°c", "degc"] },
  { symbol: "°F", quantity: "temperature", factor: 1, aliases: ["f", "fahrenheit", "°f", "degf"] },
  { symbol: "K", quantity: "temperature", factor: 1, aliases: ["kelvin"] },

  // area (base: square metre)
  { symbol: "mm²", quantity: "area", factor: 1e-6, aliases: ["mm2", "square millimeter", "square millimeters", "square millimetre"] },
  { symbol: "cm²", quantity: "area", factor: 1e-4, aliases: ["cm2", "square centimeter", "square centimeters"] },
  { symbol: "m²", quantity: "area", factor: 1, aliases: ["m2", "sqm", "square meter", "square meters", "square metre", "square metres"] },
  { symbol: "km²", quantity: "area", factor: 1e6, aliases: ["km2", "square kilometer", "square kilometers", "square kilometre"] },
  { symbol: "ha", quantity: "area", factor: 10000, aliases: ["hectare", "hectares"] },
  { symbol: "acre", quantity: "area", factor: 4046.8564224, aliases: ["acres"] },
  { symbol: "ft²", quantity: "area", factor: 0.09290304, aliases: ["ft2", "sqft", "square foot", "square feet"] },
  { symbol: "in²", quantity: "area", factor: 0.00064516, aliases: ["in2", "square inch", "square inches"] },
  { symbol: "mi²", quantity: "area", factor: 2589988.110336, aliases: ["mi2", "square mile", "square miles"] },

  // volume (base: litre)
  { symbol: "ml", quantity: "volume", factor: 0.001, aliases: ["milliliter", "milliliters", "millilitre", "millilitres", "cc"] },
  { symbol: "l", quantity: "volume", factor: 1, aliases: ["liter", "liters", "litre", "litres"] },
  { symbol: "m³", quantity: "volume", factor: 1000, aliases: ["m3", "cubic meter", "cubic meters", "cubic metre"] },
  { symbol: "cm³", quantity: "volume", factor: 0.001, aliases: ["cm3", "cubic centimeter", "cubic centimeters"] },
  { symbol: "gal", quantity: "volume", factor: 3.785411784, aliases: ["gallon", "gallons", "us gallon"] },
  { symbol: "gal-uk", quantity: "volume", factor: 4.54609, aliases: ["imperial gallon", "uk gallon"] },
  { symbol: "qt", quantity: "volume", factor: 0.946352946, aliases: ["quart", "quarts"] },
  { symbol: "pt", quantity: "volume", factor: 0.473176473, aliases: ["pint", "pints"] },
  { symbol: "cup", quantity: "volume", factor: 0.2365882365, aliases: ["cups"] },
  { symbol: "floz", quantity: "volume", factor: 0.0295735295625, aliases: ["fluid ounce", "fluid ounces", "fl oz"] },
  { symbol: "tbsp", quantity: "volume", factor: 0.01478676478125, aliases: ["tablespoon", "tablespoons"] },
  { symbol: "tsp", quantity: "volume", factor: 0.00492892159375, aliases: ["teaspoon", "teaspoons"] },

  // speed (base: metre per second)
  { symbol: "m/s", quantity: "speed", factor: 1, aliases: ["meters per second", "metres per second", "mps"] },
  { symbol: "km/h", quantity: "speed", factor: 1 / 3.6, aliases: ["kph", "kmph", "kilometers per hour", "kilometres per hour", "kmh"] },
  { symbol: "mph", quantity: "speed", factor: 0.44704, aliases: ["miles per hour", "mi/h"] },
  { symbol: "knot", quantity: "speed", factor: 0.514444444444, aliases: ["knots", "kn", "kt"] },
  { symbol: "ft/s", quantity: "speed", factor: 0.3048, aliases: ["feet per second", "fps"] },

  // time (base: second)
  { symbol: "ms", quantity: "time", factor: 0.001, aliases: ["millisecond", "milliseconds"] },
  { symbol: "s", quantity: "time", factor: 1, aliases: ["sec", "secs", "second", "seconds"] },
  { symbol: "min", quantity: "time", factor: 60, aliases: ["mins", "minute", "minutes"] },
  { symbol: "h", quantity: "time", factor: 3600, aliases: ["hr", "hrs", "hour", "hours"] },
  { symbol: "day", quantity: "time", factor: 86400, aliases: ["days"] },
  { symbol: "week", quantity: "time", factor: 604800, aliases: ["weeks"] },
  { symbol: "month", quantity: "time", factor: 2629800, aliases: ["months"] },
  { symbol: "year", quantity: "time", factor: 31557600, aliases: ["years", "yr", "yrs"] },

  // data (base: byte)
  { symbol: "bit", quantity: "data", factor: 0.125, aliases: ["bits"], family: "decimal" },
  { symbol: "B", quantity: "data", factor: 1, aliases: ["byte", "bytes"], family: "decimal" },
  { symbol: "KB", quantity: "data", factor: 1e3, aliases: ["kilobyte", "kilobytes", "kB"], family: "decimal" },
  { symbol: "MB", quantity: "data", factor: 1e6, aliases: ["megabyte", "megabytes"], family: "decimal" },
  { symbol: "GB", quantity: "data", factor: 1e9, aliases: ["gigabyte", "gigabytes"], family: "decimal" },
  { symbol: "TB", quantity: "data", factor: 1e12, aliases: ["terabyte", "terabytes"], family: "decimal" },
  { symbol: "PB", quantity: "data", factor: 1e15, aliases: ["petabyte", "petabytes"], family: "decimal" },
  { symbol: "KiB", quantity: "data", factor: 1024, aliases: ["kibibyte", "kibibytes"], family: "binary" },
  { symbol: "MiB", quantity: "data", factor: 1024 ** 2, aliases: ["mebibyte", "mebibytes"], family: "binary" },
  { symbol: "GiB", quantity: "data", factor: 1024 ** 3, aliases: ["gibibyte", "gibibytes"], family: "binary" },
  { symbol: "TiB", quantity: "data", factor: 1024 ** 4, aliases: ["tebibyte", "tebibytes"], family: "binary" },

  // energy (base: joule)
  { symbol: "J", quantity: "energy", factor: 1, aliases: ["joule", "joules"] },
  { symbol: "kJ", quantity: "energy", factor: 1000, aliases: ["kilojoule", "kilojoules"] },
  { symbol: "cal", quantity: "energy", factor: 4.184, aliases: ["calorie", "calories"] },
  { symbol: "kcal", quantity: "energy", factor: 4184, aliases: ["kilocalorie", "kilocalories"] },
  { symbol: "Wh", quantity: "energy", factor: 3600, aliases: ["watt hour", "watt-hour"] },
  { symbol: "kWh", quantity: "energy", factor: 3.6e6, aliases: ["kilowatt hour", "kilowatt-hour", "kilowatt hours"] },
  { symbol: "eV", quantity: "energy", factor: 1.602176634e-19, aliases: ["electronvolt", "electron volts"] },

  // pressure (base: pascal)
  { symbol: "Pa", quantity: "pressure", factor: 1, aliases: ["pascal", "pascals"] },
  { symbol: "kPa", quantity: "pressure", factor: 1000, aliases: ["kilopascal", "kilopascals"] },
  { symbol: "bar", quantity: "pressure", factor: 100000, aliases: ["bars"] },
  { symbol: "atm", quantity: "pressure", factor: 101325, aliases: ["atmosphere", "atmospheres"] },
  { symbol: "psi", quantity: "pressure", factor: 6894.757293168, aliases: [] },
];

/** Alias lookup: lowercase alias/symbol → unit definition. */
export const UNIT_INDEX: Map<string, UnitDef> = (() => {
  const map = new Map<string, UnitDef>();
  for (const u of UNITS) {
    map.set(u.symbol.toLowerCase(), u);
    for (const a of u.aliases) if (!map.has(a.toLowerCase())) map.set(a.toLowerCase(), u);
  }
  return map;
})();

export function lookupUnit(text: string): UnitDef | null {
  const key = text.trim().toLowerCase().replace(/°\s*/g, "°");
  return UNIT_INDEX.get(key) ?? null;
}

export interface ConversionResult {
  ok: boolean;
  value?: number;
  /** Reason when ok === false. */
  reason?: "unknown-unit" | "incompatible-quantity" | "out-of-range";
  from?: UnitDef;
  to?: UnitDef;
  /** Ambiguity note for data units. */
  ambiguity?: string;
}

const KELVIN_OFFSET = 273.15;

function toBase(value: number, unit: UnitDef): number {
  if (unit.quantity !== "temperature") return value * unit.factor;
  switch (unit.symbol) {
    case "°C":
      return value + KELVIN_OFFSET;
    case "°F":
      return (value - 32) / 1.8 + KELVIN_OFFSET;
    default:
      return value;
  }
}

function fromBase(base: number, unit: UnitDef): number {
  if (unit.quantity !== "temperature") return base / unit.factor;
  switch (unit.symbol) {
    case "°C":
      return base - KELVIN_OFFSET;
    case "°F":
      return (base - KELVIN_OFFSET) * 1.8 + 32;
    default:
      return base;
  }
}

/** Convert a value between two units. */
export function convert(value: number, from: string | UnitDef, to: string | UnitDef): ConversionResult {
  const uFrom = typeof from === "string" ? lookupUnit(from) : from;
  const uTo = typeof to === "string" ? lookupUnit(to) : to;
  if (!uFrom) return { ok: false, reason: "unknown-unit" };
  if (!uTo) return { ok: false, reason: "unknown-unit" };
  if (uFrom.quantity !== uTo.quantity) return { ok: false, reason: "incompatible-quantity", from: uFrom, to: uTo };
  if (!Number.isFinite(value)) return { ok: false, reason: "out-of-range", from: uFrom, to: uTo };
  const base = toBase(value, uFrom);
  const out = fromBase(base, uTo);
  const result: ConversionResult = { ok: true, value: out, from: uFrom, to: uTo };
  if (uFrom.quantity === "data" && uFrom.family === "decimal" && uTo.family === "binary") {
    result.ambiguity = "Some tools use binary multiples (1024) for MB/GB; this conversion uses decimal (1000).";
  }
  return result;
}

export function quantities(): Quantity[] {
  return Array.from(new Set(UNITS.map((u) => u.quantity)));
}
