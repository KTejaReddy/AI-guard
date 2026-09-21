/**
 * Deterministic arithmetic parser/evaluator.
 *
 * Supports + - * / ^ % ( ) , unary minus, percentages, the word "of" as
 * multiplication, and a fixed set of functions (avg, sum, min, max, sqrt, abs,
 * round, floor, ceil, log, exp, median). No eval, no Function constructor.
 */

export type Token =
  | { type: "num"; value: number; raw: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" }
  | { type: "ident"; value: string };

export class MathParseError extends Error {
  constructor(message: string, public readonly position = -1) {
    super(message);
    this.name = "MathParseError";
  }
}

const OPERATORS = new Set(["+", "-", "*", "/", "^", "%", "×", "÷", "−", "·"]);

function normalizeOp(op: string): string {
  switch (op) {
    case "×":
    case "·":
      return "*";
    case "÷":
      return "/";
    case "−":
      return "-";
    default:
      return op;
  }
}

export function tokenize(rawInput: string): Token[] {
  const input = normalizePercentOf(rawInput);
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let digits = "";
      const readDigits = () => {
        while (j < input.length && /[0-9_]/.test(input[j])) {
          if (input[j] !== "_") digits += input[j];
          j++;
        }
      };
      readDigits();
      // A comma is a thousands separator only when it groups exactly three digits;
      // otherwise it is an argument separator (avg(10, 20, 30)) and must be tokenized.
      while (input[j] === ",") {
        const ahead = input.slice(j + 1, j + 4);
        if (!/^\d{3}$/.test(ahead) || /\d/.test(input[j + 4] ?? "")) break;
        j++;
        readDigits();
      }
      if (input[j] === ".") {
        digits += ".";
        j++;
        readDigits();
      }
      const value = Number(digits);
      if (!Number.isFinite(value)) throw new MathParseError(`Invalid number “${digits}”`, i);
      tokens.push({ type: "num", value, raw: input.slice(i, j) });
      i = j;
      continue;
    }
    if (OPERATORS.has(ch)) {
      tokens.push({ type: "op", value: normalizeOp(ch) });
      i++;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      let word = "";
      while (j < input.length && /[A-Za-z_]/.test(input[j])) {
        word += input[j];
        j++;
      }
      const lower = word.toLowerCase();
      if (lower === "of" || lower === "times") {
        tokens.push({ type: "op", value: "*" });
      } else {
        tokens.push({ type: "ident", value: lower });
      }
      i = j;
      continue;
    }
    throw new MathParseError(`Unexpected character “${ch}”`, i);
  }
  return tokens;
}

/** Rewrite “50% of 400” into “50/100*400” so it parses without ambiguity. */
export function normalizePercentOf(input: string): string {
  return input.replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*/gi, "$1/100*");
}

export type Ast =
  | { type: "num"; value: number; raw: string }
  | { type: "bin"; op: string; left: Ast; right: Ast }
  | { type: "unary"; op: string; operand: Ast }
  | { type: "percent"; operand: Ast }
  | { type: "call"; name: string; args: Ast[] };

interface Parser {
  tokens: Token[];
  pos: number;
}

function peek(p: Parser): Token | null {
  return p.tokens[p.pos] ?? null;
}

function next(p: Parser): Token | null {
  const t = p.tokens[p.pos] ?? null;
  p.pos++;
  return t;
}

export function parseExpression(input: string): Ast {
  const tokens = tokenize(input);
  if (tokens.length === 0) throw new MathParseError("Empty expression");
  const p: Parser = { tokens, pos: 0 };
  const ast = parseAdditive(p);
  if (p.pos < tokens.length) throw new MathParseError("Unexpected trailing tokens");
  return ast;
}

function parseAdditive(p: Parser): Ast {
  let left = parseMultiplicative(p);
  for (;;) {
    const t = peek(p);
    if (t && t.type === "op" && (t.value === "+" || t.value === "-")) {
      next(p);
      const right = parseMultiplicative(p);
      left = { type: "bin", op: t.value, left, right };
    } else break;
  }
  return left;
}

function parseMultiplicative(p: Parser): Ast {
  let left = parseUnary(p);
  for (;;) {
    const t = peek(p);
    if (t && t.type === "op" && (t.value === "*" || t.value === "/" || t.value === "%")) {
      next(p);
      const right = parseUnary(p);
      left = { type: "bin", op: t.value, left, right };
    } else break;
  }
  return left;
}

function parseUnary(p: Parser): Ast {
  const t = peek(p);
  if (t && t.type === "op" && (t.value === "-" || t.value === "+")) {
    next(p);
    return { type: "unary", op: t.value, operand: parseUnary(p) };
  }
  return parsePower(p);
}

function parsePower(p: Parser): Ast {
  const base = parsePostfix(p);
  const t = peek(p);
  if (t && t.type === "op" && t.value === "^") {
    next(p);
    const exponent = parseUnary(p);
    return { type: "bin", op: "^", left: base, right: exponent };
  }
  return base;
}

function parsePostfix(p: Parser): Ast {
  let node = parsePrimary(p);
  for (;;) {
    const t = peek(p);
    if (t && t.type === "ident" && t.value === "percent") {
      next(p);
      node = { type: "percent", operand: node };
    } else break;
  }
  return node;
}

function parsePrimary(p: Parser): Ast {
  const t = next(p);
  if (!t) throw new MathParseError("Unexpected end of expression");
  if (t.type === "num") return { type: "num", value: t.value, raw: t.raw };
  if (t.type === "lparen") {
    const inner = parseAdditive(p);
    const close = next(p);
    if (!close || close.type !== "rparen") throw new MathParseError("Missing closing parenthesis");
    return inner;
  }
  if (t.type === "ident") {
    const nxt = peek(p);
    if (nxt && nxt.type === "lparen") {
      next(p);
      const args: Ast[] = [];
      if (peek(p) && peek(p)!.type !== "rparen") {
        args.push(parseAdditive(p));
        while (peek(p) && peek(p)!.type === "comma") {
          next(p);
          args.push(parseAdditive(p));
        }
      }
      const close = next(p);
      if (!close || close.type !== "rparen") throw new MathParseError(`Missing “)” for function ${t.value}`);
      return { type: "call", name: t.value, args };
    }
    if (t.value === "pi") return { type: "num", value: Math.PI, raw: "pi" };
    if (t.value === "e") return { type: "num", value: Math.E, raw: "e" };
    throw new MathParseError(`Unknown identifier “${t.value}”`);
  }
  throw new MathParseError("Unexpected token");
}

const FUNCTIONS: Record<string, (args: number[]) => number> = {
  avg: (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN),
  mean: (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN),
  average: (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN),
  sum: (a) => a.reduce((x, y) => x + y, 0),
  total: (a) => a.reduce((x, y) => x + y, 0),
  min: (a) => Math.min(...a),
  max: (a) => Math.max(...a),
  sqrt: (a) => Math.sqrt(a[0] ?? NaN),
  abs: (a) => Math.abs(a[0] ?? NaN),
  round: (a) => (a.length > 1 ? Number(a[0].toFixed(a[1])) : Math.round(a[0] ?? NaN)),
  floor: (a) => Math.floor(a[0] ?? NaN),
  ceil: (a) => Math.ceil(a[0] ?? NaN),
  log: (a) => Math.log(a[0] ?? NaN),
  log10: (a) => Math.log10(a[0] ?? NaN),
  exp: (a) => Math.exp(a[0] ?? NaN),
  median: (a) => {
    if (a.length === 0) return NaN;
    const s = [...a].sort((x, y) => x - y);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  },
  percent_of: (a) => ((a[0] ?? NaN) / 100) * (a[1] ?? NaN),
};

/** Evaluate an AST produced by parseExpression. */
export function evaluate(ast: Ast): number {
  switch (ast.type) {
    case "num":
      return ast.value;
    case "unary":
      return ast.op === "-" ? -evaluate(ast.operand) : evaluate(ast.operand);
    case "percent":
      return evaluate(ast.operand) / 100;
    case "bin": {
      const l = evaluate(ast.left);
      const r = evaluate(ast.right);
      switch (ast.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          return r === 0 ? NaN : l / r;
        case "%":
          return l % r;
        case "^":
          return l ** r;
        default:
          throw new MathParseError(`Unsupported operator “${ast.op}”`);
      }
    }
    case "call": {
      const fn = FUNCTIONS[ast.name];
      if (!fn) throw new MathParseError(`Unknown function “${ast.name}”`);
      return fn(ast.args.map(evaluate));
    }
    default:
      throw new MathParseError("Unsupported node");
  }
}

export function evaluateExpression(input: string): number {
  return evaluate(parseExpression(input));
}

/** True when the expression contains no unknown identifiers (i.e. is numeric). */
export function isNumericExpression(input: string): boolean {
  try {
    parseExpression(input);
    return true;
  } catch {
    return false;
  }
}

export function hasVariable(input: string): boolean {
  try {
    const tokens = tokenize(input);
    return tokens.some((t) => t.type === "ident" && t.value !== "pi" && t.value !== "e" && !(t.value in FUNCTIONS) && t.value !== "percent");
  } catch {
    return true;
  }
}

export const SUPPORTED_FUNCTIONS = Object.keys(FUNCTIONS);
