/**
 * Composer insertion.
 *
 * AI sites use React/Vue-controlled inputs, so assigning `.value` directly is
 * ignored. AI Guard uses the native value setter plus real input events, and falls
 * back to execCommand for ProseMirror/Quill contenteditable editors. Insertion is
 * always explicit: the user presses a button, text is never sent automatically.
 */

export interface InsertResult {
  ok: boolean;
  method: string;
  reason?: string;
}

function isTextLike(el: HTMLElement): el is HTMLTextAreaElement | HTMLInputElement {
  return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
}

/** Replace the composer's content with `text` and notify the framework. */
export function insertIntoComposer(composer: HTMLElement | null, text: string): InsertResult {
  if (!composer) return { ok: false, method: "none", reason: "No composer found on this page." };
  try {
    if (isTextLike(composer)) {
      const proto = composer instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(composer, text);
      else composer.value = text;
      composer.dispatchEvent(new Event("input", { bubbles: true }));
      composer.dispatchEvent(new Event("change", { bubbles: true }));
      composer.focus();
      return { ok: true, method: "native-value-setter" };
    }

    composer.focus();
    const selection = composer.ownerDocument.getSelection();
    const range = composer.ownerDocument.createRange();
    range.selectNodeContents(composer);
    selection?.removeAllRanges();
    selection?.addRange(range);

    const doc = composer.ownerDocument as Document & { execCommand?: (command: string, showUi?: boolean, value?: string) => boolean };
    if (typeof doc.execCommand === "function") {
      const ok = doc.execCommand("insertText", false, text);
      if (ok) {
        composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
        return { ok: true, method: "execCommand-insertText" };
      }
    }

    // Last resort: write the text node directly and fire input events.
    composer.textContent = text;
    composer.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return { ok: true, method: "textContent-fallback" };
  } catch (err) {
    return { ok: false, method: "error", reason: err instanceof Error ? err.message : "Insertion failed" };
  }
}

/** Read the composer's current text (works for textarea and contenteditable). */
export function readComposer(composer: HTMLElement | null): string {
  if (!composer) return "";
  if (isTextLike(composer)) return composer.value;
  return composer.innerText ?? composer.textContent ?? "";
}

/** Click the site's send button (only when the user explicitly asks). */
export function clickSend(button: HTMLElement | null): boolean {
  if (!button) return false;
  try {
    button.click();
    return true;
  } catch {
    return false;
  }
}
