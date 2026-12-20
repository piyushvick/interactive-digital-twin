# Architecture — Interactive AI Portfolio & Digital Twin

This document describes the system exactly as implemented in [`index.html`](../index.html). Every constant and formula below was verified against the source. It also records the design decisions, trade-offs, limits, and the Phase 2 target architecture.

## 1. System context

The portfolio is a **single static HTML file** with no server, database, build step, framework, or API keys. A visitor's browser downloads `index.html`, renders the page, and runs the digital-twin engine locally. Questions typed into the twin never leave the device; the only external request the page makes is Google Fonts.

```mermaid
flowchart LR
    Visitor([Visitor / recruiter]) -->|opens link| Page[index.html<br/>static page + twin engine]
    Page -->|renders| Sections[Hero · Twin demo · How it's built<br/>Code walkthrough · Experience<br/>Projects · Skills · Contact]
    Visitor -->|asks a question| Twin[In-browser RAG miniature]
    Twin -->|grounded answer + citations<br/>or refusal| Visitor
    Visitor -->|Email / WhatsApp buttons| Owner([Piyush Jain])
    Page -.->|links out| KS[KnowledgeStore repo<br/>production RAG]
    Page -.->|links out| GNN[GreekNN repo<br/>production NN risk]
```

**Actors:** visitors (recruiters, collaborators, engineers evaluating the work) and the owner, who receives contact via the Email/WhatsApp buttons. There is no admin surface; content changes are code edits.

## 2. Component map (single file)

`index.html` (~136 KB) is organised as:

| Region | Contents |
|---|---|
| `<head>` | Meta, Google Fonts (Archivo / Public Sans / JetBrains Mono), main inline `<style>` (design tokens, nav, hero, demo/trace panels, sections) |
| `<body>` sections | Sticky nav → Hero (impact stats + Email/WhatsApp CTAs) → `#ask` twin demo (chat panel, pipeline-trace panel, sources, confidence bar) → "How this twin is built" → Engineers' code walkthrough (with probe buttons) → Experience timeline → Projects (KnowledgeStore, GreekNN, market-risk platform, ML entity resolution) → Skills → Contact (Email/WhatsApp/LinkedIn/GitHub) + footer |
| `<script>` 1 | **Twin engine + UI wiring**: `KB`, `SYNONYMS`, `STOP`, `tokenize()`, `expandTerms()`, index build (`DF`, `CHUNK_TERMS`, `idf()`), `retrieve()`, `rerank()`, `relevancePct()`, `confidencePct()`, `SUGGESTIONS`, then DOM-guarded UI code (`ask()`, trace rendering, source cards, chips) |
| `<script>` 2 | Code-walkthrough probe buttons: scroll to `#ask` and submit a canned question through the real form |
| `<script>` 3 | Contact-button support: native `target="_blank"` navigation (never `preventDefault`), highlight of the copyable email/number fallback, Copy buttons, Gmail-compose fallback link |

The engine portion of script 1 has **no DOM dependency** — UI wiring is guarded by `typeof document !== "undefined" && document.getElementById("chatLog")`. That is what lets the test suite load the engine in Node (see §9).

## 3. Knowledge base

`KB` is an array of **18 hand-curated chunks**. Schema per chunk:

```js
{
  id:       string,  // stable slug, unique
  title:    string,  // shown on the source card; title terms get a rerank boost
  from:     string,  // provenance tag, e.g. "CV · LinkedIn", "GitHub"
  keywords: string,  // space-separated retrieval terms (highest field weight)
  snippet:  string,  // short text shown on the source card
  answer:   string   // pre-written answer prose (may contain <strong> HTML)
}
```

Chunk ids, in order:

```
overview, self-healing, hybrid-search, privacy-mcp, ai-skills, greeknn,
news-risk, market-risk, impact, performance, leadership, regulatory,
morgan-stanley, credit-suisse, early-career, engineering,
entity-resolution, contact
```

Content is distilled from the owner's CV, LinkedIn profile, and the KnowledgeStore/GreekNN repositories. Answers are **pre-written per chunk** — there is no generative model (see §7, honest boundary). The only personal contact details in the KB/page are the owner's intentionally public email and WhatsApp number in the contact paths.

## 4. Pipeline

```mermaid
flowchart TD
    Q[Visitor question] --> T[tokenize<br/>lowercase · split hyphens · regex tokens<br/>drop stopwords & 1-char tokens]
    T --> E[expandTerms<br/>originals weight 1<br/>synonym expansions weight 0.55]
    E --> R[retrieve — score all 18 chunks<br/>Σ weight × idf × tf/(tf+2.2)<br/>+ phrase bonuses]
    R --> RR[rerank top 6<br/>score × (1 + 0.22·titleHits + 0.35·coverage)]
    RR --> G{Grounding gate<br/>top ≥ 1.7 and matched ≥ 1?}
    G -->|yes| A[Assemble answer verbatim<br/>top chunk [1], second [2] if<br/>≥ 58% of top and ≥ 1.4]
    G -->|no| F[Refuse with fixed message<br/>confidence capped at 38%]
    A --> C[Confidence = saturation curve<br/>+ margin bonus, capped 97%]
    F --> C
    C --> UI[Render answer, source cards,<br/>trace, confidence bar]
```

### 4.1 Tokenization — `tokenize(text)`

- Lowercase; hyphens replaced with spaces (`self-healing` → `self`, `healing`).
- Tokens matched by `/[a-z0-9][a-z0-9+]*/g` (keeps e.g. `gpt2`, `c++`).
- Filter: length > 1 and not in the `STOP` stopword set (~90 words: articles, pronouns, question words, auxiliaries, etc.).

### 4.2 Query expansion — `expandTerms(terms)`

- `SYNONYMS` is a **52-key** concept map (e.g. `rag → [retrieval, augmented, generation, knowledgestore]`, `greeks → [delta, gamma, vega, theta, rho, greeknn]`). This synonym/concept matching is the "semantic-style" half of the hybrid retrieval; there are no embeddings.
- Original query terms get weight **1**; each synonym expansion gets weight **0.55**.
- Terms are deduplicated **first-occurrence-wins**: if a term is first added as a synonym (0.55) and later appears as an original query term, it keeps 0.55 (verified behaviour; covered by a test).

### 4.3 Index — built once at load

For each chunk, `CHUNK_TERMS[i]` accumulates field-weighted term frequencies:

| Field | Weight |
|---|---|
| `keywords` | ×3 |
| `title` | ×2.5 |
| `snippet` | ×1.2 |
| `answer` (HTML stripped) | ×0.7 |

`DF[term]` counts in how many chunks a term appears. Inverse document frequency is smoothed:

```
idf(term) = ln(1 + (N − df + 0.5) / (df + 0.5)) + 0.35        N = 18
```

### 4.4 Retrieval — `retrieve(question)`

Exhaustive scoring of all 18 chunks (at this size an inverted index would be needless complexity; measured retrieval is single-digit milliseconds):

```
score(chunk) = Σ over expanded terms e present in chunk:
                   e.weight × idf(e.term) × tf / (tf + 2.2)
               + phrase bonuses
```

- `tf` is the field-weighted term frequency from §4.3; `tf/(tf+2.2)` is BM25-style saturation (no document-length normalisation — chunks are uniformly short).
- `matched` counts only **original** (weight-1) query terms found in the chunk; it later gates grounding and coverage.
- **Phrase bonuses** (hardcoded intent boosts added to specific chunks when the lowercased question contains the phrase):

| Phrase | Chunk | Bonus |
|---|---|---|
| `self-healing` / `self healing` | self-healing | +2.4 |
| `greeknn` | greeknn | +3.0 |
| `greeknn` | news-risk | +1.4 |
| `finbert` | news-risk | +3.0 |
| `news-driven` / `news driven` | news-risk | +2.6 |
| `privacy` | privacy-mcp | +2.6 |
| `neural network` / `pytorch` | greeknn | +2.4 |
| `vol shock` | news-risk | +2.4 |
| `entity resolution` | entity-resolution | +2.2 |
| `hybrid search` | hybrid-search | +2.2 |
| `piyush` | overview | +1.9 |
| `greeks` | greeknn | +1.8 |
| `market risk` | market-risk | +1.6 |
| `knowledgestore` | self-healing | +1.6 |

Results are sorted by score descending. The UI counts "candidates" as chunks with `score > 0.4`.

### 4.5 Reranking — `rerank(results, question)`

Only the **top 6** retrieval results are reranked:

```
coverage    = matched / qTerms            (qTerms = original query term count)
titleHits   = # original query terms present in tokenize(chunk.title)
rerankScore = score × (1 + 0.22·titleHits + 0.35·coverage)
```

Re-sorted by `rerankScore`; each result keeps its `retrievalRank` so the UI can show "retrieval rank #n → reranked #m".

### 4.6 Grounding gate, answer assembly, confidence — `ask(question)`

- **Grounded** iff `top.rerankScore ≥ 1.7` **and** `top.matched ≥ 1`.
- If grounded, the answer is the top chunk's pre-written `answer` HTML cited as `[1]`, plus the second chunk as `[2]` **only if** `second.rerankScore ≥ 0.58 × top.rerankScore` **and** `second.rerankScore ≥ 1.4`.
- If not grounded, a fixed refusal message is shown ("That isn't in Piyush's profile knowledge base, so I won't invent an answer…") with suggested topics.
- **Relevance** (source cards): `relevancePct(score) = min(98, round(100 × (1 − exp(−score/5.2))))`.
- **Confidence**: 
  ```
  base       = 1 − exp(−top/5.2)
  margin     = second > 0 ? min(0.12, (top−second)/max(top,1) × 0.15) : 0.10
  confidence = min(97, round(100 × min(1, base + margin)))
  ```
  On the refusal path confidence is `min(38, confidencePct(top, 0))` — never presented as trustworthy.

### 4.7 UI trace timings

The four trace steps animate with staged delays so a human can follow the pipeline — retrieve **520 ms**, rerank **520 ms**, generate **640 ms**, check **560 ms** (each clamped to ≤40 ms under `prefers-reduced-motion`). The retrieval time displayed in the trace is **real**, measured with `performance.now()` around `retrieve()`. On load, a welcome message posts and the flagship question ("How does your self-healing RAG work?") auto-runs after 700 ms (60 ms reduced-motion). Seven suggestion chips are offered; the input is capped at 240 characters; user text is HTML-escaped before rendering.

### 4.8 Observed behaviour (verified against the shipped code)

| Question | Top chunk | Reranked score | Grounded | Confidence |
|---|---|---|---|---|
| How does your self-healing RAG work? | self-healing | 19.13 | yes | 97% |
| What is GreekNN? | greeknn | 6.55 | yes | 81% |
| What AI skills do you have? | ai-skills | 15.02 | yes | 97% |
| Tell me about your market risk platform | market-risk | 12.90 | yes | 97% |
| What impact have you delivered? | impact | 4.91 | yes | 72% |
| How do you lead teams? | leadership | 9.14 | yes | 94% |
| Why privacy-first AI? | privacy-mcp | 12.37 | yes | 94% |
| What is your favourite food? | — (score 0) | 0.00 | **refused** | 10% |
| What is the capital of France? | — (score 0) | 0.00 | **refused** | 10% |

## 5. Design decisions & trade-offs

| Decision | Why | Trade-off |
|---|---|---|
| Single static file, no backend | Zero hosting cost/security surface; shareable as one public link; works offline once downloaded | No persistence, analytics, or form capture; content edits are code edits |
| Curated chunks + verbatim answers | Every claim is owner-approved; impossible to hallucinate facts | Coverage scales by hand-editing `KB`/`SYNONYMS`; phrasing is fixed |
| Synonym expansion instead of embeddings | No model download, instant, explainable ("semantic-style" matching) | Weaker paraphrase handling than real embeddings; map needs manual upkeep |
| Exhaustive scoring over 18 chunks | Simpler than an inverted index; still ~ms | Would not scale to thousands of chunks (Phase 2 solves this server-side) |
| Hard grounding threshold + refusal | Demonstrates the owner's core thesis: refuse rather than invent | Some legitimate but weakly-worded questions get refused |
| Confidence capped at 97% / refusal at 38% | Honest uncertainty signalling; never theatrical 100% | Confidence is a heuristic score, not a calibrated probability |
| Staged trace animation, real timing readout | Makes the pipeline legible to non-engineers without faking measurements | Adds ~2.2 s perceived latency per answer (mitigated by reduced-motion) |
| Native `target="_blank"` contact links + copy fallback | Sandboxed in-app webviews swallow `mailto:` frame navigation; native handoff + visible copyable details always work | Email/number are public by design (owner-approved) |

## 6. Security & privacy

- **No data collection.** Questions are processed in-memory in the visitor's browser; nothing is transmitted or stored. No cookies, analytics, or tracking. Only external request: Google Fonts.
- **XSS hygiene.** Visitor input is HTML-escaped (`esc()`) before insertion; chunk `answer` HTML is owner-authored static content. Contact links use `rel="noopener"`.
- **Intentionally public contact details.** The owner's email and WhatsApp number appear in `mailto:`/`wa.me` links (hero + contact) and as visible copyable text — an explicit owner decision for lead capture. No other personal data (no CV phone/email beyond these, no credentials) is in the file; a test guards the email allow-list.
- **No secrets.** There are no API keys or tokens anywhere in the repository.

## 7. Honest boundary vs production systems

The twin is a **miniature of the pattern**, not the production stack. Specifically, none of the following run in this page: LLM generation, HuggingFace embeddings, FAISS, LangGraph regeneration loops, Flask, MCP, FinBERT, ONNX/PyTorch. Those belong to the owner's separate repositories, which the page describes and links:

- **KnowledgeStore** — https://github.com/piyush-personalProject/faq-rag-assistant — LangGraph quality gate (regenerate up to 3 attempts), hybrid BM25 + FAISS over HuggingFace embeddings, reranking, Flask API, MCP integration, local gpt2-medium, fully offline.
- **GreekNN** — https://github.com/piyush-personalProject/greek-nn — NewsAPI/RSS → FinBERT event vectors → vol-shock model → vol surface → NN Greeks engine (ONNX/PyTorch/Black-Scholes), FastAPI + WebSockets, multi-tier Redis caching, Docker, Prometheus.

The page states this boundary explicitly ("How this twin is built" comparison table and the walkthrough's closing section), so a technical reader is never misled about what is running.

## 8. Scaling limits

- **Content:** answer quality/coverage grows by editing `KB`, `SYNONYMS`, and phrase bonuses. Fine for a portfolio (tens of chunks); not a general chatbot.
- **Retrieval:** exhaustive scoring is O(chunks × query terms). Comfortable to hundreds of chunks in-browser; beyond that, an inverted index or server-side vector search is needed.
- **Language:** English-only tokenization/stopwords/synonyms; no stemming (synonyms partially compensate).
- **Freshness:** content is as current as the last edit; there is no ingestion pipeline.

## 9. Testing

`tests/twin.test.js` (Node's built-in test runner, zero dependencies) extracts the engine `<script>` from `index.html`, executes it in a `vm` context with no DOM, and asserts against the **real** code:

- KB: 18 chunks, required fields, unique/expected ids; 52 synonym keys.
- `tokenize` stopword/short-token/hyphen behaviour; `expandTerms` weights (1 / 0.55) and first-wins dedup.
- Grounding: flagship → `self-healing` (high confidence), GreekNN, FinBERT → `news-risk`, all 7 suggestion chips ground.
- Refusal: favourite-food and capital-of-France questions refused, confidence ≤ 38%.
- Rerank: top-6 cap, sorted output, multiplier ≥ 1, title/coverage boost reordering.
- Confidence/relevance bounds ([0,97] / ≤98).
- Page wiring: ≥2 `mailto:` and ≥2 `wa.me` links, email allow-list, no placeholders/secrets, key sections present.

Run with `npm test` (see README). CI (`.github/workflows/test.yml`) runs the suite on push and pull requests with Node LTS.

## 10. Phase 2 — target architecture

Goal: the demo becomes the real system. Deploy the KnowledgeStore backend and point the twin UI at it, keeping the same trace/sources/confidence presentation.

```mermaid
flowchart LR
    Visitor([Visitor]) --> Page[index.html<br/>same UI + trace]
    Page -->|POST /ask| API[KnowledgeStore API<br/>Flask, e.g. Hugging Face Spaces]
    API --> LG[LangGraph pipeline<br/>retrieve → rerank → generate → quality gate<br/>regenerate ≤ 3 attempts]
    LG --> BM25[BM25 index]
    LG --> FAISS[FAISS + HuggingFace embeddings]
    LG --> LLM[Local LLM]
    API -->|answer + sources + scores| Page
    OtherTools[Other AI tools] -->|MCP| API
```

Migration notes: the UI already renders candidates, rerank movement, citations, and confidence, so the API only needs to return those fields; the in-browser engine can remain as an offline fallback. New concerns Phase 2 must add: rate limiting/abuse control on a public endpoint, CORS, latency budgeting for the trace animation, and keeping the refusal behaviour when the quality gate exhausts regeneration attempts.
