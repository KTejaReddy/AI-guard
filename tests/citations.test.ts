import { describe, expect, it } from "vitest";
import { extractCitations, isbnChecksumValid, validateUrlShape } from "../src/core/citations/extract";
import { claimTerms, extractPublishedYear, verifyCitation, type CitationFetcher } from "../src/core/citations/verify";

const okPage = (text: string, title = "Example"): CitationFetcher => async (url) => ({
  requestedUrl: url,
  finalUrl: url,
  status: 200,
  ok: true,
  contentType: "text/html",
  title,
  text,
  bytes: text.length,
});

describe("citation extraction", () => {
  it("finds markdown links, bare URLs, DOIs, ISBNs and numbered references", () => {
    const citations = extractCitations(
      "See [the report](https://example.com/report) and also https://example.org/study [1]. DOI: 10.1000/xyz123. ISBN 978-3-16-148410-0.",
    );
    const kinds = new Set(citations.map((c) => c.kind));
    expect(kinds.has("markdown-link")).toBe(true);
    expect(kinds.has("bare-url")).toBe(true);
    expect(kinds.has("doi")).toBe(true);
    expect(kinds.has("isbn")).toBe(true);
    expect(kinds.has("numbered-reference")).toBe(true);
  });

  it("validates URL shape offline and flags malformed URLs", () => {
    expect(validateUrlShape("https://example.com/x")).toHaveLength(0);
    expect(validateUrlShape("http://localhost:3000/api").length).toBeGreaterThan(0);
    expect(validateUrlShape("https://foo.invalid/page").join(" ")).toContain("reserved");
    expect(validateUrlShape("ftp://example.com/x").join(" ")).toContain("protocol");
  });

  it("rejects citations with an invalid ISBN checksum", () => {
    expect(isbnChecksumValid("9783161484100")).toBe(true);
    expect(isbnChecksumValid("9783161484101")).toBe(false);
    const citations = extractCitations("Book: ISBN 978-3-16-148410-1.");
    expect(citations[0].malformed.join(" ")).toContain("checksum");
  });

  it("attaches the sentence the citation belongs to", () => {
    const citations = extractCitations("The library was released in 2018 (see https://example.com/lib). It is popular.");
    expect(citations[0].claimSentence).toContain("released in 2018");
  });
});

describe("citation verification", () => {
  it("separates SOURCE_EXISTS from claim support", async () => {
    const [citation] = extractCitations("Rust was first released in 2015. Source: https://example.com/rust");
    const check = await verifyCitation(citation, okPage("Rust was first released in 2015 by Mozilla."));
    expect(check.status).toBe("SOURCE_EXISTS");
    expect(check.support).toBe("SOME_TERMS_MATCH");
    expect(check.message).toContain("✓ Source reachable");
    expect(check.message).toContain("support unclear");
    expect(check.detail).toContain("EXISTENCE: confirmed");
  });

  it("reports a reachable page that has nothing to do with the claim", async () => {
    const [citation] = extractCitations("Quantum tunnelling was proven in 1926. https://example.com/gardening");
    const check = await verifyCitation(citation, okPage("How to grow tomatoes in your garden."));
    expect(check.status).toBe("SOURCE_EXISTS");
    expect(check.support).toBe("NO_RELEVANT_TERMS");
    expect(check.message).toContain("no claim terms");
  });

  it("reports unreachable sources and HTTP errors with distinct statuses", async () => {
    const [citation] = extractCitations("See https://example.com/gone for details.");
    const failing: CitationFetcher = async () => {
      throw new Error("DNS lookup failed");
    };
    const check = await verifyCitation(citation, failing);
    expect(check.status).toBe("SOURCE_UNREACHABLE");
    expect(check.message).toContain("could not be loaded");

    const httpError: CitationFetcher = async (url) => ({
      requestedUrl: url,
      finalUrl: url,
      status: 404,
      ok: false,
      contentType: "text/html",
      title: null,
      text: "Not found",
      bytes: 9,
    });
    const check404 = await verifyCitation(citation, httpError);
    expect(check404.status).toBe("HTTP_ERROR");
    expect(check404.message).toContain("HTTP 404");
  });

  it("never fetches malformed URLs and refuses blocked addresses", async () => {
    const [citation] = extractCitations("See http://localhost:8080/admin");
    const never: CitationFetcher = async () => {
      throw new Error("should not be called");
    };
    const check = await verifyCitation(citation, never);
    expect(check.status).toBe("MALFORMED");
  });

  it("reports a blocked fetch without pretending to have checked", async () => {
    const [citation] = extractCitations("See https://example.com/page for details.");
    const blocked: CitationFetcher = async (url) => ({
      requestedUrl: url,
      finalUrl: url,
      status: 0,
      ok: false,
      contentType: "",
      title: null,
      text: "",
      bytes: 0,
      blockedReason: "AI Guard does not have host permission for this domain yet",
    });
    const check = await verifyCitation(citation, blocked);
    expect(check.status).toBe("BLOCKED");
    expect(check.message).toContain("Not checked");
  });

  it("notes redirects and extracts the publication year", async () => {
    const [citation] = extractCitations("According to the report, latency dropped by 30%. https://example.com/a");
    const redirecting: CitationFetcher = async (url) => ({
      requestedUrl: url,
      finalUrl: "https://example.com/final",
      status: 200,
      ok: true,
      contentType: "text/html",
      title: "Latency report",
      text: "latency dropped by 30% in the new release, published 2024",
      bytes: 60,
    });
    const check = await verifyCitation(citation, redirecting);
    expect(check.status).toBe("REDIRECTED");
    expect(check.redirected).toBe(true);
    expect(check.publishedYear).toBe(2024);
    expect(extractPublishedYear('<meta property="article:published_time" content="2019-05-01">')).toBe(2019);
  });

  it("derives claim terms from the sentence", () => {
    const terms = claimTerms("The Voyager 1 spacecraft left the heliosphere in 2012.");
    expect(terms).toContain("voyager");
    expect(terms).toContain("heliosphere");
  });
});
