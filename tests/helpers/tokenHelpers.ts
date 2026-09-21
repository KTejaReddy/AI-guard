/** Test helpers for the token estimator (kept in tests so the shipped code stays minimal). */

import { estimateTokens } from "../../src/core/token/estimator";

export { compareTokens, estimate, estimateTokens, ESTIMATOR_CAVEAT } from "../../src/core/token/estimator";

/** True when the estimate grows monotonically as the same seed text is appended. */
export function estimatorMonotonic(seed: string, rounds = 6): boolean {
  let previous = 0;
  let text = "";
  for (let i = 0; i < rounds; i++) {
    text += seed;
    const tokens = estimateTokens(text);
    if (tokens < previous) return false;
    previous = tokens;
  }
  return true;
}
