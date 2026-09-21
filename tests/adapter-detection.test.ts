/**
 * Adapter tests (jsdom). Each adapter is exercised against a synthetic DOM fixture
 * shaped like the real site, plus an empty/"site changed" DOM to verify graceful
 * degradation instead of exceptions.
 */

import { describe, expect, it } from "vitest";
import { adapterForUrl, adapterForUrlOrGeneric, ALL_ADAPTERS, hostNames } from "../src/adapters/registry";
import { genericAdapter } from "../src/adapters/shared/factory";

function mount(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

const CHATGPT_DOM = `
<div id="thread">
  <article data-testid="conversation-turn-1"><div data-message-author-role="user"><div>How do I configure MySQL?</div></div></article>
  <article data-testid="conversation-turn-2">
    <div data-message-author-role="assistant">
      <div class="markdown">Your application uses MongoDB for persistence, so configure the URI accordingly.</div>
      <button data-testid="copy-turn-action-button">Copy</button>
    </div>
  </article>
</div>
<form><div id="prompt-textarea" contenteditable="true" role="textbox"></div><button data-testid="send-button">Send</button></form>
`;

const CLAUDE_DOM = `
<div>
  <div class="font-user-message">Explain the deployment plan.</div>
  <div data-is-streaming="false" class="font-claude-message"><div class="prose">Deploy with the CLI: the release takes about 5 minutes.</div></div>
  <fieldset><div class="ProseMirror" contenteditable="true"></div></fieldset>
</div>
`;

const GEMINI_DOM = `
<div>
  <user-query>Tell me about latency.</user-query>
  <model-response><div class="markdown">The average latency is 120 ms.</div></model-response>
  <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
</div>
`;

const PERPLEXITY_DOM = `
<div>
  <div class="query">What changed in 2026?</div>
  <div class="prose">The release notes say the API changed in 2026.</div>
  <div class="sources">Source: https://example.com/notes</div>
  <textarea placeholder="Ask anything"></textarea>
</div>
`;

const EMPTY_DOM = `<div><span>Sign in to continue</span></div>`;

describe("adapter registry", () => {
  it("resolves the right adapter for each supported host", () => {
    expect(adapterForUrl("https://chatgpt.com/c/123")?.id).toBe("chatgpt");
    expect(adapterForUrl("https://chat.openai.com/")?.id).toBe("chatgpt");
    expect(adapterForUrl("https://gemini.google.com/app")?.id).toBe("gemini");
    expect(adapterForUrl("https://claude.ai/chat/1")?.id).toBe("claude");
    expect(adapterForUrl("https://grok.com/chat")?.id).toBe("grok");
    expect(adapterForUrl("https://chat.deepseek.com/")?.id).toBe("deepseek");
    expect(adapterForUrl("https://www.perplexity.ai/search/x")?.id).toBe("perplexity");
    expect(adapterForUrl("https://copilot.microsoft.com/chats")?.id).toBe("copilot");
    expect(adapterForUrl("https://chat.mistral.ai/chat")?.id).toBe("mistral");
    expect(adapterForUrl("https://example.com")).toBeNull();
    expect(adapterForUrlOrGeneric("https://example.com").generic).toBe(true);
  });

  it("exposes the host list used by the manifest", () => {
    const hosts = hostNames();
    expect(hosts).toContain("chatgpt.com");
    expect(hosts).toContain("claude.ai");
    expect(hosts.length).toBeGreaterThanOrEqual(8);
    expect(ALL_ADAPTERS.some((a) => a.generic)).toBe(true);
  });

  it("does not throw on unparseable URLs", () => {
    expect(adapterForUrl("not a url")).toBeNull();
    expect(() => adapterForUrl("")).not.toThrow();
  });
});

describe("ChatGPT adapter", () => {
  const adapter = adapterForUrlOrGeneric("https://chatgpt.com/c/1")!;

  it("finds the composer, responses, prompt and capabilities", () => {
    const doc = mount(CHATGPT_DOM);
    expect(adapter.findComposer(doc)).not.toBeNull();
    const responses = adapter.findResponses(doc);
    expect(responses).toHaveLength(1);
    const text = adapter.responseText(responses[0]);
    expect(text).toContain("MongoDB");
    expect(text).not.toContain("Copy"); // toolbars are stripped
    expect(adapter.findPromptFor(responses[0], doc)).toContain("How do I configure MySQL?");
    expect(adapter.capabilities(doc)).toEqual({ composer: true, responses: true, prompt: true, toolEvidence: false });
    expect(adapter.findSendButton(doc)).not.toBeNull();
  });

  it("degrades gracefully when the DOM changes", () => {
    const doc = mount(EMPTY_DOM);
    expect(adapter.findComposer(doc)).toBeNull();
    expect(adapter.findResponses(doc)).toEqual([]);
    const capabilities = adapter.capabilities(doc);
    expect(capabilities.responses).toBe(false);
    expect(capabilities.prompt).toBe(false);
  });
});

describe("Claude adapter", () => {
  const adapter = adapterForUrlOrGeneric("https://claude.ai/chat/1")!;

  it("extracts the response text and prompt", () => {
    const doc = mount(CLAUDE_DOM);
    const responses = adapter.findResponses(doc);
    expect(responses).toHaveLength(1);
    expect(adapter.responseText(responses[0])).toContain("Deploy with the CLI");
    expect(adapter.findPromptFor(responses[0], doc)).toContain("Explain the deployment plan");
    expect(adapter.findComposer(doc)).not.toBeNull();
  });

  it("does not crash on an empty page", () => {
    const doc = mount(EMPTY_DOM);
    expect(() => adapter.findResponses(doc)).not.toThrow();
    expect(adapter.findResponses(doc)).toEqual([]);
  });
});

describe("Gemini adapter", () => {
  const adapter = adapterForUrlOrGeneric("https://gemini.google.com/app")!;

  it("finds model responses, the user query and the Quill composer", () => {
    const doc = mount(GEMINI_DOM);
    const responses = adapter.findResponses(doc);
    expect(responses.length).toBeGreaterThanOrEqual(1);
    expect(adapter.responseText(responses[0])).toContain("120 ms");
    expect(adapter.findPromptFor(responses[0], doc)).toContain("Tell me about latency");
    expect(adapter.findComposer(doc)).not.toBeNull();
  });
});

describe("Perplexity adapter", () => {
  const adapter = adapterForUrlOrGeneric("https://perplexity.ai/search/x")!;

  it("collects the site's own sources list as tool evidence", () => {
    const doc = mount(PERPLEXITY_DOM);
    const evidence = adapter.findToolEvidence(doc);
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence[0].origin).toContain("perplexity");
    expect(evidence[0].text).toContain("example.com");
  });
});

describe("generic adapter", () => {
  it("works on an unknown AI page through heuristics", () => {
    const doc = mount(`
      <main>
        <div class="user-message">Explain the plan.</div>
        <article class="markdown">Here is a longer answer about the plan that exceeds the minimum length used by the detection heuristics.</article>
      </main>
      <textarea placeholder="Type your message"></textarea>
    `);
    expect(genericAdapter.findComposer(doc)).not.toBeNull();
    const responses = genericAdapter.findResponses(doc);
    expect(responses.length).toBeGreaterThan(0);
    expect(genericAdapter.responseText(responses[0])).toContain("longer answer");
  });

  it("reports no capabilities on a page without a chat UI", () => {
    const doc = mount(`<div>Just a blog post with some paragraphs of text.</div>`);
    const capabilities = genericAdapter.capabilities(doc);
    expect(capabilities.composer).toBe(false);
    expect(capabilities.responses).toBe(false);
  });
});
