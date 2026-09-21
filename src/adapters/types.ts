/**
 * Adapter contract.
 *
 * Adapters are declarative selector packs plus optional heuristics. Every method
 * must fail soft: returning null/[] is always acceptable, and the content script
 * degrades to the generic toolset instead of throwing.
 */

import type { ToolEvidence } from "../core/verification/actions";

export interface AdapterCapabilities {
  /** A composer/input was found and AI Guard can insert text into it. */
  composer: boolean;
  /** AI response containers were found. */
  responses: boolean;
  /** The user's prompt for a response could be located. */
  prompt: boolean;
  /** The site exposes tool/status output in its DOM. */
  toolEvidence: boolean;
}

/**
 * The raw selector pack behind an adapter. Exposed (read-only) so diagnostics can say
 * *which* selector matched or missed — both in the dashboard and in the real-website
 * probe that checks the packs against the markup the sites actually serve.
 */
export interface AdapterSelectors {
  composer: string[];
  sendButton?: string[];
  responses: string[];
  userMessages?: string[];
  toolEvidence?: string[];
  badgeAnchor?: string[];
  stripInside?: string[];
}

export interface SiteAdapter {
  id: string;
  name: string;
  /** Hostnames (without protocol) this adapter serves. */
  hosts: string[];
  /** Selector pack in use, for diagnostics only. Never mutated at runtime. */
  selectors?: AdapterSelectors;
  /** Human note shown in the dashboard about reliability. */
  note: string;
  /** True when this is the fallback adapter. */
  generic: boolean;
  /** Selector-pack revision; bumped when the site's DOM changes. */
  packVersion: number;
  /** Month (YYYY-MM) the pack was last verified against a fixture DOM. */
  domVerified: string;
  /** Does this adapter apply to the current URL? */
  matches(url: string): boolean;
  findComposer(doc?: Document): HTMLElement | null;
  findSendButton(doc?: Document): HTMLElement | null;
  findResponses(doc?: Document): HTMLElement[];
  /** Plain text of one response container. */
  responseText(element: HTMLElement): string;
  /** The user's prompt that produced this response, when recoverable. */
  findPromptFor(response: HTMLElement, doc?: Document): string;
  /** Tool/status text rendered by the site itself. */
  findToolEvidence(doc?: Document): ToolEvidence[];
  /** Where the audit badge should be anchored for a response. */
  badgeAnchor(response: HTMLElement): HTMLElement;
  capabilities(doc?: Document): AdapterCapabilities;
  /** Optional per-site cleaning before inserting text into the composer. */
  prepareInsert(text: string): string;
}

export interface AdapterDescriptor {
  id: string;
  name: string;
  hosts: string[];
  urlPattern: RegExp;
  note: string;
  packVersion: number;
  domVerified: string;
}
