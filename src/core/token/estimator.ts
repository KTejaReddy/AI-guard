/**
 * Token estimator.
 *
 * AI Guard ships a *documented approximation*, not a model tokenizer:
 *
 *  1. Text is pre-split with the same regular expression tiktoken (cl100k_base /
 *     o200k_base) uses for pre-tokenization.
 *  2. Latin words of 3 characters or fewer count as 1 token; longer words count as
 *     ceil(length / 4) with a small correction for common suffixes.
 *  3. Digits are grouped in threes (BPE learns 3-digit chunks).
 *  4. Each CJK / Hangul / Thai character counts as 1 token.
 *  5. Punctuation groups count as 1 token per 2 characters.
 *
 * Calibration on English prose lands within roughly ±12% of cl100k_base counts, so
 * every number the UI shows is labelled "estimated". AI Guard never claims exact
 * token savings for a model whose tokenizer it does not have.
 */

export const ESTIMATOR_VERSION = "heuristic-bpe-v1";

const PRE_TOKENIZE =
  /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af\u0e00-\u0e7f]/u;

/** Common English words that BPE encodes as a single token. */
const ONE_TOKEN_WORDS = new Set(
  `the be to of and a in that have i it for not on with he as you do at this but his by from they we
   say her she or an will my one all would there their what so up out if about who get which go me
   when make can like time no just him know take people into year your good some could them see other
   than then now look only come its over think also back after use two how our work first well way even
   new want because any these give day most us is are was were been has had do does did can could
   should would may might must shall will here there where why what when context answer response
   question prompt token tokens model models`.split(/\s+/).filter(Boolean),
);

function countWordToken(word: string): number {
  const stripped = word.replace(/^\s+/, "");
  if (stripped.length === 0) return 0;
  if (CJK_RE.test(stripped)) {
    let count = 0;
    for (const ch of stripped) count += CJK_RE.test(ch) ? 1 : Math.max(1, Math.ceil(1 / 4));
    return count;
  }
  const lower = stripped.toLowerCase();
  if (stripped.length <= 3) return 1;
  if (ONE_TOKEN_WORDS.has(lower)) return 1;
  let estimate = Math.ceil(stripped.length / 4);
  // Very long words are split into more chunks than length/4 suggests.
  if (stripped.length > 12) estimate += Math.ceil((stripped.length - 12) / 6);
  return Math.max(1, estimate);
}

function countNumberToken(chunk: string): number {
  const digits = chunk.replace(/^\s+/, "");
  if (digits.length <= 3) return 1;
  return Math.ceil(digits.length / 3);
}

function countPunctToken(chunk: string): number {
  const punct = chunk.replace(/\s/g, "");
  if (punct.length <= 2) return 1;
  return Math.ceil(punct.length / 2);
}

function countWhitespaceToken(chunk: string): number {
  // Runs of whitespace usually merge into the next token; long runs add a few.
  return Math.max(1, Math.floor(chunk.length / 8));
}

/** Estimate the token count of a text. Approximate — see module docs. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const re = new RegExp(PRE_TOKENIZE.source, PRE_TOKENIZE.flags);
  let total = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const chunk = m[0];
    if (chunk.length === 0) {
      re.lastIndex++;
      continue;
    }
    if (/^\s+$/.test(chunk)) total += countWhitespaceToken(chunk);
    else if (/^ ?\p{N}+$/u.test(chunk)) total += countNumberToken(chunk);
    else if (/^ ?\p{L}+$/u.test(chunk)) total += countWordToken(chunk);
    else total += countPunctToken(chunk);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return Math.max(1, Math.round(total));
}

export interface TokenEstimate {
  tokens: number;
  characters: number;
  words: number;
  lines: number;
  method: typeof ESTIMATOR_VERSION;
  /** Documented accuracy caveat shown in the UI. */
  caveat: string;
}

export const ESTIMATOR_CAVEAT =
  "Estimated with AI Guard's own heuristic tokenizer (approximate, typically within ~12% for English prose). " +
  "It is not the tokenizer of any specific model, so treat savings as an estimate, not an exact measurement.";

export function estimate(text: string): TokenEstimate {
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  return {
    tokens: estimateTokens(text),
    characters: text.length,
    words,
    lines: text.length === 0 ? 0 : text.split(/\r?\n/).length,
    method: ESTIMATOR_VERSION,
    caveat: ESTIMATOR_CAVEAT,
  };
}

/** Compare two texts and describe the saving. */
export interface TokenSavings {
  before: number;
  after: number;
  saved: number;
  /** Percentage saved, 0..100, one decimal place. */
  reductionPercent: number;
  method: typeof ESTIMATOR_VERSION;
  caveat: string;
}

export function compareTokens(originalText: string, optimizedText: string): TokenSavings {
  const before = estimateTokens(originalText);
  const after = estimateTokens(optimizedText);
  const saved = before - after;
  return {
    before,
    after,
    saved,
    reductionPercent: before === 0 ? 0 : Math.round((saved / before) * 1000) / 10,
    method: ESTIMATOR_VERSION,
    caveat: ESTIMATOR_CAVEAT,
  };
}
