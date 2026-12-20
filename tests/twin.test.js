"use strict";
/**
 * Tests for the in-browser digital-twin engine embedded in index.html.
 *
 * The engine is plain script inside the single HTML file. This harness
 * extracts the <script> block that defines `var KB`, runs it in a Node
 * `vm` context with no DOM (the UI wiring is guarded by
 * `typeof document !== "undefined"`, so it stays inert), and then
 * exercises the real KB / tokenize / expandTerms / retrieve / rerank /
 * relevancePct / confidencePct code — no re-implementation.
 *
 * Run: npm test   (or: node --test tests/)
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const htmlPath = path.join(__dirname, "..", "index.html");
const html = fs.readFileSync(htmlPath, "utf8");

function loadEngine() {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const engineScript = scripts.find((s) => s.includes("var KB = ["));
  assert.ok(engineScript, "engine <script> block containing `var KB` not found in index.html");

  const sandbox = { console, performance };
  vm.createContext(sandbox);
  vm.runInContext(
    engineScript +
      "\n;globalThis.__engine = { KB, SYNONYMS, STOP, tokenize, expandTerms," +
      " retrieve, rerank, relevancePct, confidencePct, SUGGESTIONS, DF, CHUNK_TERMS, idf };",
    sandbox,
    { filename: "index.html#twin-engine" }
  );
  return sandbox.__engine;
}

const engine = loadEngine();
const { KB, SYNONYMS, tokenize, expandTerms, retrieve, rerank, relevancePct, confidencePct } = engine;

/** Mirror of the grounding decision in ask() (index.html), for assertions. */
function decide(question) {
  const ranked = rerank(retrieve(question), question);
  const top = ranked[0];
  const second = ranked[1];
  const grounded = Boolean(top && top.rerankScore >= 1.7 && top.matched >= 1);
  const usedCount = grounded
    ? second && second.rerankScore >= 0.58 * top.rerankScore && second.rerankScore >= 1.4
      ? 2
      : 1
    : 0;
  const conf = grounded
    ? confidencePct(top.rerankScore, second ? second.rerankScore : 0)
    : top
      ? Math.min(38, confidencePct(top.rerankScore, 0))
      : 0;
  return { ranked, top, second, grounded, usedCount, conf };
}

/* ------------------------------------------------------------------ KB */

test("knowledge base has exactly 18 chunks", () => {
  assert.equal(KB.length, 18);
});

test("every chunk has the required non-empty string fields", () => {
  for (const chunk of KB) {
    for (const field of ["id", "title", "from", "keywords", "snippet", "answer"]) {
      assert.equal(typeof chunk[field], "string", `${chunk.id}: ${field} must be a string`);
      assert.ok(chunk[field].trim().length > 0, `${chunk.id}: ${field} must not be empty`);
    }
  }
});

test("chunk ids are unique and match the expected set", () => {
  const ids = Array.from(KB, (c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate chunk ids");
  assert.deepEqual(ids, [
    "overview", "self-healing", "hybrid-search", "privacy-mcp", "ai-skills",
    "greeknn", "news-risk", "market-risk", "impact", "performance",
    "leadership", "regulatory", "morgan-stanley", "credit-suisse",
    "early-career", "engineering", "entity-resolution", "contact",
  ]);
});

test("synonym map has 52 keys, each mapping to a non-empty array", () => {
  const keys = Object.keys(SYNONYMS);
  assert.equal(keys.length, 52);
  for (const k of keys) {
    assert.ok(Array.isArray(SYNONYMS[k]) && SYNONYMS[k].length > 0, `SYNONYMS.${k}`);
  }
});

/* ------------------------------------------------------------ tokenize */

test("tokenize lowercases, splits hyphens and drops stopwords/short tokens", () => {
  assert.deepEqual(Array.from(tokenize("What is the Self-Healing RAG?")), ["self", "healing", "rag"]);
  assert.deepEqual(Array.from(tokenize("Tell me about Piyush")), ["piyush"]);
  assert.deepEqual(Array.from(tokenize("a I an the of")), []);
});

test("tokenize keeps alphanumeric and plus-suffixed tokens", () => {
  assert.deepEqual(Array.from(tokenize("gpt2-medium and C++")), ["gpt2", "medium", "c++"]);
});

/* --------------------------------------------------------- expandTerms */

test("expandTerms weights originals 1 and synonym expansions 0.55", () => {
  const expanded = expandTerms(["rag"]);
  const byTerm = Object.fromEntries(expanded.map((e) => [e.term, e.weight]));
  assert.equal(byTerm.rag, 1);
  for (const syn of SYNONYMS.rag) {
    assert.equal(byTerm[syn], 0.55, `synonym ${syn} should weigh 0.55`);
  }
});

test("expandTerms never duplicates a term (first occurrence wins)", () => {
  const expanded = expandTerms(["rag", "retrieval", "rag"]);
  const terms = Array.from(expanded, (e) => e.term);
  assert.equal(new Set(terms).size, terms.length);
  // Actual engine behaviour: "retrieval" is first added as a synonym of
  // "rag" at 0.55, and the later original occurrence does not upgrade it.
  assert.equal(expanded.find((e) => e.term === "retrieval").weight, 0.55);
  assert.equal(expanded.find((e) => e.term === "rag").weight, 1);
});

/* ------------------------------------------------------------- scoring */

test("idf is positive and rarer terms score higher than common terms", () => {
  assert.ok(engine.idf("greeknn") > 0);
  assert.ok(engine.idf("greeknn") > engine.idf("risk"));
  assert.ok(engine.idf("term-that-does-not-exist") > 0);
});

test("relevancePct is a saturating percentage capped at 98", () => {
  assert.equal(relevancePct(0), 0);
  assert.ok(relevancePct(5) > relevancePct(1));
  assert.ok(relevancePct(1000) <= 98);
});

test("confidencePct stays within [0, 97] and rewards margin over runner-up", () => {
  for (const [top, second] of [[0, 0], [1.7, 1.6], [5, 1], [50, 0], [1000, 999]]) {
    const conf = confidencePct(top, second);
    assert.ok(conf >= 0 && conf <= 97, `confidencePct(${top}, ${second}) = ${conf}`);
  }
  assert.ok(confidencePct(8, 1) >= confidencePct(8, 7.9));
});

/* ------------------------------------------------------ grounded answers */

test("flagship question grounds to the self-healing chunk with high confidence", () => {
  const { top, grounded, conf } = decide("How does your self-healing RAG work?");
  assert.equal(grounded, true);
  assert.equal(top.chunk.id, "self-healing");
  assert.ok(top.rerankScore >= 1.7);
  assert.ok(conf >= 90, `expected high confidence, got ${conf}`);
  assert.ok(conf <= 97);
});

test("'What is GreekNN?' grounds to a GreekNN chunk", () => {
  const { top, grounded } = decide("What is GreekNN?");
  assert.equal(grounded, true);
  assert.ok(["greeknn", "news-risk"].includes(top.chunk.id), `top was ${top.chunk.id}`);
});

test("FinBERT question grounds to the news-risk chunk", () => {
  const { top, grounded } = decide("How does FinBERT turn news headlines into volatility shocks?");
  assert.equal(grounded, true);
  assert.equal(top.chunk.id, "news-risk");
});

test("every suggested question grounds (no dead-end chips)", () => {
  for (const q of engine.SUGGESTIONS) {
    const { grounded, top } = decide(q);
    assert.equal(grounded, true, `suggestion "${q}" should ground (top: ${top && top.chunk.id})`);
  }
});

/* -------------------------------------------------------------- refusal */

test("out-of-scope question is refused below the grounding threshold", () => {
  const { grounded, usedCount, conf } = decide("What is your favourite food?");
  assert.equal(grounded, false);
  assert.equal(usedCount, 0);
  assert.ok(conf <= 38, `refusal confidence must be capped at 38, got ${conf}`);
});

test("unrelated general-knowledge question is refused", () => {
  const { grounded, conf } = decide("What is the capital of France?");
  assert.equal(grounded, false);
  assert.ok(conf <= 38);
});

/* --------------------------------------------------------------- rerank */

test("rerank returns at most 6 results sorted by rerankScore, with retrieval ranks", () => {
  const ranked = rerank(retrieve("market risk platform performance"), "market risk platform performance");
  assert.ok(ranked.length <= 6);
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(ranked[i - 1].rerankScore >= ranked[i].rerankScore, "reranked list must be sorted desc");
  }
  for (const r of ranked) {
    assert.ok(r.retrievalRank >= 1 && r.retrievalRank <= 6);
    assert.ok(r.rerankScore >= r.score, "rerank multiplier is >= 1");
  }
});

test("rerank coverage/title boost can reorder retrieval results", () => {
  // A question whose terms appear in a chunk title should see that chunk
  // boosted by the (1 + 0.22*titleHits + 0.35*coverage) multiplier.
  const q = "hybrid search reranking";
  const retrieved = retrieve(q);
  const ranked = rerank(retrieved, q);
  const hybrid = ranked.find((r) => r.chunk.id === "hybrid-search");
  assert.ok(hybrid, "hybrid-search chunk should be in the reranked top 6");
  assert.ok(hybrid.rerankScore > hybrid.score, "title/coverage boost should raise the score");
  assert.equal(ranked[0].chunk.id, "hybrid-search");
});

test("retrieve scores every chunk and sorts descending", () => {
  const results = retrieve("privacy offline mcp");
  assert.equal(results.length, KB.length);
  for (let i = 1; i < results.length; i++) {
    assert.ok(results[i - 1].score >= results[i].score);
  }
  assert.equal(results[0].chunk.id, "privacy-mcp");
});

/* ---------------------------------------------------------- page wiring */

test("contact links are present at least twice each (hero + contact section)", () => {
  const mailto = html.match(/mailto:piyushvick@gmail\.com/g) || [];
  const wa = html.match(/https:\/\/wa\.me\/6587980844/g) || [];
  assert.ok(mailto.length >= 2, `expected >=2 mailto links, found ${mailto.length}`);
  assert.ok(wa.length >= 2, `expected >=2 wa.me links, found ${wa.length}`);
});

test("page contains no placeholder/private data beyond the intentional contact details", () => {
  // The email/WhatsApp above are intentionally public (owner-approved).
  // Guard against accidental leakage of credentials or placeholder text.
  for (const bad of ["TODO", "Lorem ipsum", "api_key", "API_KEY", "password", "secret"]) {
    assert.ok(!html.includes(bad), `index.html should not contain "${bad}"`);
  }
  const emails = [...new Set(html.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || [])];
  assert.deepEqual(emails, ["piyushvick@gmail.com"], "only the intentional public email may appear");
});

test("engineers' walkthrough and twin sections are present", () => {
  assert.ok(html.includes('id="ask"'), "twin section #ask");
  assert.ok(html.includes("code walkthrough"), "engineers' code walkthrough section");
  assert.ok(html.includes("KnowledgeStore"), "KnowledgeStore content");
  assert.ok(html.includes("GreekNN"), "GreekNN content");
});
