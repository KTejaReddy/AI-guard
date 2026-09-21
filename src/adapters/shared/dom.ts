/**
 * DOM helpers shared by every adapter.
 *
 * All functions are defensive: websites change constantly, so a missing selector
 * must never throw. Everything returns null/[] and the caller degrades.
 */

export function firstMatch<T extends Element = HTMLElement>(selectors: string[], doc: Document = document): T | null {
  for (const selector of selectors) {
    try {
      const el = doc.querySelector<T>(selector);
      if (el) return el;
    } catch {
      /* invalid selector for this browser — try the next one */
    }
  }
  return null;
}

export function allMatches<T extends Element = HTMLElement>(selectors: string[], doc: Document = document): T[] {
  const out: T[] = [];
  const seen = new Set<Element>();
  for (const selector of selectors) {
    try {
      for (const el of Array.from(doc.querySelectorAll<T>(selector))) {
        if (seen.has(el)) continue;
        seen.add(el);
        out.push(el);
      }
    } catch {
      /* ignore invalid selectors */
    }
  }
  return out;
}

/**
 * True when the document actually performs layout.
 *
 * jsdom (used by the test suite) has no layout engine and reports every element
 * as 0×0, so the size check is only applied where sizes are meaningful.
 */
function hasLayout(doc: Document): boolean {
  const body = doc.body;
  if (!body || typeof body.getBoundingClientRect !== "function") return false;
  const rect = body.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

export function isVisible(el: Element | null): boolean {
  if (!el) return false;
  const element = el as HTMLElement;
  if (!element.isConnected) return false;
  // Explicit hiding is checked first so it works without a layout engine too.
  if (element.hasAttribute("hidden")) return false;
  if (element.getAttribute("aria-hidden") === "true") return false;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (style && (style.visibility === "hidden" || style.display === "none")) return false;
  if (!hasLayout(element.ownerDocument)) return true;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

export function textOf(el: Element | null): string {
  if (!el) return "";
  const inner = (el as HTMLElement).innerText ?? el.textContent ?? "";
  return cleanText(inner);
}

export function cleanText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Find the last element matching `selectors` that appears before `node`. */
export function lastBefore<T extends Element = HTMLElement>(
  selectors: string[],
  node: Element,
  doc: Document = document,
): T | null {
  const candidates = allMatches<T>(selectors, doc).filter((candidate) => {
    if (candidate === node) return false;
    const relation = node.compareDocumentPosition(candidate);
    return (relation & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  });
  return candidates.length > 0 ? candidates[candidates.length - 1] : null;
}

/** Find the closest ancestor that carries a conversation-turn role. */
export function closestTurn(node: Element): HTMLElement | null {
  let current: Element | null = node;
  let depth = 0;
  while (current && depth < 8) {
    const role = current.getAttribute?.("data-message-author-role") ?? current.getAttribute?.("data-author");
    if (role) return current as HTMLElement;
    current = current.parentElement;
    depth++;
  }
  return null;
}

/** Detects an editable composer among candidates using visibility + size. */
export function pickEditable(candidates: HTMLElement[]): HTMLElement | null {
  const visible = candidates.filter((c) => isVisible(c));
  const scored = visible
    .map((el) => {
      const rect = el.getBoundingClientRect();
      const isTextarea = el.tagName === "TEXTAREA";
      const isEditable = el.isContentEditable || el.getAttribute("role") === "textbox";
      let score = 0;
      if (isTextarea || isEditable) score += 10;
      if (rect.width > 120 && rect.height > 16) score += 5;
      if (rect.top > (el.ownerDocument.defaultView?.innerHeight ?? 0) / 2) score += 5;
      if (el.hasAttribute("aria-label") || el.getAttribute("placeholder")) score += 2;
      return { el, score };
    })
    .sort((a, b) => b.score - a.score);
  return scored.length > 0 && scored[0].score >= 10 ? scored[0].el : null;
}

/** Heuristic composer discovery when selectors fail. */
export function heuristicComposer(doc: Document): HTMLElement | null {
  const candidates = [
    ...Array.from(doc.querySelectorAll<HTMLElement>("textarea")),
    ...Array.from(doc.querySelectorAll<HTMLElement>('[contenteditable="true"]')),
    ...Array.from(doc.querySelectorAll<HTMLElement>('[role="textbox"]')),
    ...Array.from(doc.querySelectorAll<HTMLElement>("[contenteditable]" )).filter((el) => el.isContentEditable),
  ];
  return pickEditable(candidates);
}

/** Heuristic response discovery: markdown-ish or role-tagged blocks. */
export function heuristicResponses(doc: Document): HTMLElement[] {
  const explicit = allMatches<HTMLElement>(
    [
      "[data-message-author-role='assistant']",
      "[data-author='assistant']",
      "[data-testid*='assistant']",
      "article[data-turn='assistant']",
      "[class*='assistant-message']",
      "[class*='model-response']",
    ],
    doc,
  );
  if (explicit.length > 0) return explicit;

  const markdown = allMatches<HTMLElement>(
    [".markdown", ".prose", "[class*='markdown-body']", "[class*='message-content']", "[class*='response-content']"],
    doc,
  );
  return markdown.filter((el) => isVisible(el) && textOf(el).length > 40);
}

/** True when the document looks like a chat/answer page worth auditing. */
export function looksLikeChatPage(doc: Document): boolean {
  if (heuristicComposer(doc)) return true;
  return heuristicResponses(doc).length > 0;
}

export function safeQueryCount(selector: string, doc: Document = document): number {
  try {
    return doc.querySelectorAll(selector).length;
  } catch {
    return 0;
  }
}
