/**
 * Config-driven adapter factory.
 *
 * Each AI site is described with selector lists ordered from most-specific to most
 * generic. The factory adds heuristics, capability reporting and safe fallbacks so
 * a DOM change degrades to "generic tools still work" instead of breaking.
 */

import type { ToolEvidence } from "../../core/verification/actions";
import type { AdapterCapabilities, AdapterSelectors, SiteAdapter } from "../types";
import {
  allMatches,
  cleanText,
  firstMatch,
  heuristicComposer,
  heuristicResponses,
  isVisible,
  lastBefore,
  pickEditable,
  textOf,
} from "./dom";

export interface AdapterConfig {
  id: string;
  name: string;
  hosts: string[];
  note: string;
  generic?: boolean;
  /** Selector-pack revision; bumped when the site's DOM changes. */
  packVersion: number;
  /** Month (YYYY-MM) the pack was last verified against a fixture DOM. */
  domVerified: string;
  /** Ordered selector lists (most specific first). */
  selectors: AdapterSelectors;
  /** Optional custom text normalisation before insertion into the composer. */
  prepareInsert?: (text: string) => string;
}

const DEFAULT_STRIP = [
  "button",
  "svg",
  "[role='toolbar']",
  "[aria-hidden='true']",
  "[class*='toolbar']",
  "[class*='feedback']",
];

function extractText(element: HTMLElement, stripInside: string[]): string {
  const clone = element.cloneNode(true) as HTMLElement;
  for (const selector of [...DEFAULT_STRIP, ...stripInside]) {
    try {
      for (const node of Array.from(clone.querySelectorAll(selector))) node.remove();
    } catch {
      /* invalid selector on this engine */
    }
  }
  for (const node of Array.from(clone.querySelectorAll("[hidden]"))) node.remove();
  return cleanText(clone.innerText ?? clone.textContent ?? "");
}

export function createAdapter(config: AdapterConfig): SiteAdapter {
  const strip = config.selectors.stripInside ?? [];

  const adapter: SiteAdapter = {
    id: config.id,
    name: config.name,
    hosts: config.hosts,
    note: config.note,
    generic: config.generic ?? false,
    packVersion: config.packVersion,
    domVerified: config.domVerified,
    // Read-only diagnostic copy of the pack actually in use.
    selectors: config.selectors,

    matches(url: string): boolean {
      try {
        const host = new URL(url).hostname.replace(/^www\./, "");
        return config.hosts.some((h) => host === h || host.endsWith(`.${h}`));
      } catch {
        return false;
      }
    },

    findComposer(doc: Document = document): HTMLElement | null {
      const direct = pickEditable(allMatches<HTMLElement>(config.selectors.composer, doc));
      if (direct) return direct;
      const loose = firstMatch<HTMLElement>(config.selectors.composer, doc);
      if (loose) return loose;
      return heuristicComposer(doc);
    },

    findSendButton(doc: Document = document): HTMLElement | null {
      const selectors = config.selectors.sendButton ?? [];
      return firstMatch<HTMLElement>(
        [
          ...selectors,
          "button[data-testid*='send']",
          "button[aria-label*='Send' i]",
          "button[type='submit']",
        ],
        doc,
      );
    },

    findResponses(doc: Document = document): HTMLElement[] {
      const direct = allMatches<HTMLElement>(config.selectors.responses, doc).filter(
        (el) => isVisible(el) || textOf(el).length > 80,
      );
      // Selector lists often match both a turn container and its inner markdown
      // node; keeping both would audit the same answer twice.
      const outermost = direct.filter((el) => !direct.some((other) => other !== el && el.contains(other)));
      if (outermost.length > 0) return outermost;
      return heuristicResponses(doc);
    },

    responseText(element: HTMLElement): string {
      const inner = firstMatch<HTMLElement>(config.selectors.badgeAnchor ?? [], element.ownerDocument);
      const target = inner && element.contains(inner) ? inner : element;
      return extractText(target, strip);
    },

    findPromptFor(response: HTMLElement, doc: Document = document): string {
      const selectors = config.selectors.userMessages ?? [
        "[data-message-author-role='user']",
        "[data-testid*='user-message']",
        ".user-message",
      ];
      const candidate = lastBefore<HTMLElement>(selectors, response, doc);
      return candidate ? extractText(candidate, strip) : "";
    },

    findToolEvidence(doc: Document = document): ToolEvidence[] {
      const selectors = config.selectors.toolEvidence ?? [];
      if (selectors.length === 0) return [];
      return allMatches<HTMLElement>(selectors, doc)
        .slice(-8)
        .map((el) => ({ text: extractText(el, strip), origin: `${config.id}:tool-result` }))
        .filter((evidence) => evidence.text.length > 0);
    },

    badgeAnchor(response: HTMLElement): HTMLElement {
      for (const selector of config.selectors.badgeAnchor ?? []) {
        try {
          const inner = response.querySelector<HTMLElement>(selector);
          if (inner) return inner;
        } catch {
          /* invalid selector — try the next candidate */
        }
      }
      return response;
    },

    capabilities(doc: Document = document): AdapterCapabilities {
      const composer = adapter.findComposer(doc);
      const responses = adapter.findResponses(doc);
      const promptSelectors = config.selectors.userMessages ?? [
        "[data-message-author-role='user']",
        "[data-testid*='user-message']",
      ];
      return {
        composer: composer !== null,
        responses: responses.length > 0,
        prompt: responses.length > 0 && lastBefore(promptSelectors, responses[responses.length - 1], doc) !== null,
        // Reported from what is actually present on this page, like the other
        // capabilities, rather than from what the adapter knows how to look for.
        toolEvidence: adapter.findToolEvidence(doc).length > 0,
      };
    },

    prepareInsert(text: string): string {
      return config.prepareInsert ? config.prepareInsert(text) : text;
    },
  };

  return adapter;
}

/** Adapter used for any AI site the user explicitly enables. */
export const genericAdapter: SiteAdapter = createAdapter({
  id: "generic",
  name: "Generic AI page",
  hosts: [],
  generic: true,
  packVersion: 1,
  domVerified: "2026-09",
  note:
    "Uses DOM heuristics only. AI Guard can audit text it can find, but prompt recovery and composer insertion may not work on unusual layouts.",
  selectors: {
    composer: ["textarea", "[contenteditable='true'][role='textbox']", "[role='textbox']"],
    sendButton: ["button[type='submit']"],
    responses: [
      "[data-message-author-role='assistant']",
      "[data-author='assistant']",
      "[class*='assistant']",
      "[class*='response']",
      "article",
      "main .markdown",
      "main .prose",
    ],
    userMessages: [
      "[data-message-author-role='user']",
      "[data-author='user']",
      "[class*='user-message']",
      "[class*='user']",
    ],
    toolEvidence: [
      "[class*='tool-result']",
      "[class*='toolcall']",
      "[data-testid*='tool']",
      "[class*='terminal']",
    ],
    badgeAnchor: [".markdown", ".prose", "[class*='content']"],
  },
});
