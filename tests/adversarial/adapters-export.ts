/**
 * Node-side export of the production adapter packs, bundled with the project's own
 * esbuild by `tests/adversarial/real-sites.mjs`.
 *
 * The real-website probe uses it to compare each shipped selector pack against the
 * markup the sites actually serve, so the check follows the source of truth instead
 * of a hand-maintained copy of the selectors.
 */

export { genericAdapter } from "../../src/adapters/shared/factory";
export { AI_ADAPTERS } from "../../src/adapters/sites";
export type { AdapterSelectors, SiteAdapter } from "../../src/adapters/types";
