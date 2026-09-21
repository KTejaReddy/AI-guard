/**
 * Per-site adapter definitions.
 *
 * Selector packs are kept in one file so they are easy to update when a site
 * changes its DOM. Each list is ordered most-specific → most-generic, and the
 * factory falls back to heuristics when everything misses.
 *
 * Each pack carries an explicit packVersion and domVerified stamp (Phases 3/26
 * of the production audit): when a site redesigns its DOM, triage means bumping
 * the pack that drifted - not guessing from a file header. Packs are verified
 * against fixture DOMs replicating each site's real markup; live-site drift
 * degrades to the generic fallback rather than breaking.
 */

import { createAdapter } from "./shared/factory";

export const chatgptAdapter = createAdapter({
  id: "chatgpt",
  name: "ChatGPT",
  hosts: ["chatgpt.com", "chat.openai.com"],
  packVersion: 3,
  domVerified: "2026-09",
  note: "Detects assistant turns via data-message-author-role. Falls back to the generic heuristics if ChatGPT changes attributes.",
  selectors: {
    composer: [
      "#prompt-textarea",
      "div[contenteditable='true'][id='prompt-textarea']",
      "textarea[data-id]",
      "form textarea",
    ],
    sendButton: [
      "button[data-testid='send-button']",
      "button[aria-label='Send prompt']",
      "[data-testid='composer-speech-button'] ~ button",
    ],
    responses: [
      "[data-message-author-role='assistant']",
      "div[data-message-author-role='assistant'] .markdown",
      "article[data-testid^='conversation-turn'] .markdown",
    ],
    userMessages: ["[data-message-author-role='user']", "article[data-testid^='conversation-turn'] [data-message-author-role='user']"],
    toolEvidence: [
      "[data-testid='code-block'] + *",
      "[class*='tool-call']",
      "[data-testid*='tool-message']",
    ],
    badgeAnchor: [".markdown", "[class*='markdown']"],
    stripInside: ["[data-testid='copy-turn-action-button']", "[class*='result-streaming']"],
  },
});

export const geminiAdapter = createAdapter({
  id: "gemini",
  name: "Google Gemini",
  hosts: ["gemini.google.com", "bard.google.com"],
  packVersion: 2,
  domVerified: "2026-09",
  note: "Detects model-response elements. Gemini renders inside custom elements, so heuristics cover the rest.",
  selectors: {
    composer: ["rich-textarea .ql-editor", ".ql-editor[contenteditable='true']", "textarea[aria-label*='prompt' i]"],
    sendButton: ["button[aria-label*='Send message' i]", "button.send-button"],
    responses: [
      "model-response",
      "model-response .markdown",
      "[data-response-index] .markdown",
      ".response-container .markdown",
    ],
    userMessages: ["user-query", ".query-text", "[data-query-index]"],
    toolEvidence: ["[class*='tool'] pre", "code-block [class*='output']"],
    badgeAnchor: [".markdown", ".model-response-text"],
    stripInside: [".response-footer", "sources-list"],
  },
});

export const claudeAdapter = createAdapter({
  id: "claude",
  name: "Claude",
  hosts: ["claude.ai"],
  packVersion: 2,
  domVerified: "2026-09",
  note: "Detects the assistant font-claude-response blocks; text extraction keeps code blocks intact.",
  selectors: {
    composer: [
      "div[contenteditable='true'].ProseMirror",
      "div[enterkeyhint='enter'][contenteditable='true']",
      "fieldset div[contenteditable='true']",
    ],
    sendButton: ["button[aria-label='Send message']", "button[aria-label*='Send' i]"],
    responses: [
      "div.font-claude-message",
      "[data-testid='assistant-message']",
      "div[data-is-streaming] .font-claude-message",
    ],
    userMessages: ["div.font-user-message", "[data-testid='user-message']", "div[data-testid='user-message']"],
    toolEvidence: ["[data-testid='tool-use']", "[class*='tool-result']"],
    badgeAnchor: ["div.font-claude-message", "[class*='prose']"],
  },
});

export const grokAdapter = createAdapter({
  id: "grok",
  name: "Grok",
  hosts: ["grok.com", "x.com"],
  packVersion: 2,
  domVerified: "2026-09",
  note: "Works on grok.com and the x.com Grok panel. Uses message bubbles plus markdown heuristics.",
  selectors: {
    composer: ["textarea[aria-label*='Ask' i]", "div[contenteditable='true'][role='textbox']", "form textarea"],
    sendButton: ["button[type='submit'][aria-label*='Submit' i]", "button[aria-label='Grok something']"],
    responses: [
      "[class*='message-bubble']:not([class*='user']) .markdown",
      "[data-testid='grok-response']",
      "div[class*='response-content']",
    ],
    userMessages: ["[class*='message-bubble'][class*='user']", "[data-testid='user-message']"],
    toolEvidence: ["[class*='tool-call']"],
    badgeAnchor: [".markdown", "[class*='response-content']"],
  },
});

export const deepseekAdapter = createAdapter({
  id: "deepseek",
  name: "DeepSeek",
  hosts: ["chat.deepseek.com"],
  packVersion: 2,
  domVerified: "2026-09",
  note: "Detects the assistant message container and keeps reasoning blocks separated from the answer.",
  selectors: {
    composer: ["textarea#chat-input", "textarea[placeholder*='Message' i]", "div[contenteditable='true'][role='textbox']"],
    sendButton: ["div[role='button'][aria-disabled='false'] svg", "button[aria-label*='Send' i]"],
    responses: [
      "div[class*='ds-markdown']",
      "div[class*='assistant'] div[class*='markdown']",
      "[data-role='assistant']",
    ],
    userMessages: ["div[class*='fbb737a4']", "[data-role='user']", "div[class*='user-message']"],
    toolEvidence: ["[class*='tool']"],
    badgeAnchor: ["div[class*='ds-markdown']"],
    stripInside: ["[class*='thinking']", "[class*='reasoning']"],
  },
});

export const perplexityAdapter = createAdapter({
  id: "perplexity",
  name: "Perplexity",
  hosts: ["perplexity.ai", "www.perplexity.ai"],
  packVersion: 2,
  domVerified: "2026-09",
  note: "Also extracts the site's own numbered sources list as tool evidence, which makes citation checks more useful.",
  selectors: {
    composer: ["textarea[placeholder*='Ask' i]", "div[contenteditable='true'][role='textbox']", "textarea[autofocus]"],
    sendButton: ["button[aria-label*='Submit' i]", "button[aria-label*='Send' i]"],
    responses: ["div[class*='prose']", "[data-testid='answer']", "div[class*='answer']"],
    userMessages: ["div[class*='query']", "[data-testid='query']"],
    toolEvidence: ["div[class*='sources']", "[data-testid='sources']", "div[class*='citation']"],
    badgeAnchor: ["div[class*='prose']"],
    stripInside: ["div[class*='sources']", "button"],
  },
});

export const copilotAdapter = createAdapter({
  id: "copilot",
  name: "Microsoft Copilot",
  hosts: ["copilot.microsoft.com"],
  packVersion: 2,
  domVerified: "2026-09",
  note: "Uses the AI-message attributes Copilot exposes; other Microsoft AI surfaces degrade to generic mode.",
  selectors: {
    composer: ["textarea#userInput", "textarea[data-testid='composer-textarea']", "div[contenteditable='true'][role='textbox']"],
    sendButton: ["button[data-testid='submit-button']", "button[title*='Submit' i]"],
    responses: ["[data-content='ai-message']", "[data-testid='ai-message']", "div[class*='ac-textBlock']"],
    userMessages: ["[data-content='user-message']", "[data-testid='user-message']"],
    toolEvidence: ["[data-testid='tool-result']"],
    badgeAnchor: ["[data-content='ai-message']"],
  },
});

export const mistralAdapter = createAdapter({
  id: "mistral",
  name: "Le Chat (Mistral)",
  hosts: ["chat.mistral.ai"],
  packVersion: 1,
  domVerified: "2026-09",
  note: "Detects assistant markdown blocks; small UI changes fall back to heuristics.",
  selectors: {
    composer: ["textarea[placeholder*='Ask' i]", "div[contenteditable='true'][role='textbox']"],
    sendButton: ["button[type='submit']", "button[aria-label*='Send' i]"],
    responses: ["div[class*='prose']", "[data-testid='assistant-message']", "div[class*='markdown']"],
    userMessages: ["div[class*='user']", "[data-testid='user-message']"],
    toolEvidence: ["[class*='tool']"],
    badgeAnchor: ["div[class*='prose']"],
  },
});

export const AI_ADAPTERS = [
  chatgptAdapter,
  geminiAdapter,
  claudeAdapter,
  grokAdapter,
  deepseekAdapter,
  perplexityAdapter,
  copilotAdapter,
  mistralAdapter,
];
