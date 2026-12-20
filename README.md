# Interactive AI Portfolio — Piyush Jain

A single-file, interactive portfolio for **Piyush Jain** (Tech Lead, Singapore — market risk platforms and privacy-first GenAI), featuring a working in-browser **"Ask my AI twin"** demo: a miniature retrieval-augmented generation (RAG) pipeline that answers questions about his work from a curated knowledge base, shows its retrieval/reranking trace, cites sources, reports confidence — and refuses to answer when a question is outside the profile instead of hallucinating.

**Live demo:** https://muse.ai/s/interactive-ai-portfolio-wxd7gxvkpbxcxuxg/5_uji7mbcKAUz9rMViP78ahaq31z3_tf8FDBjUb3NBI

No build step, no server, no API keys, no dependencies. The entire site — markup, styles, content, and the twin engine — is one `index.html`.

## Features

- **AI twin demo** — hybrid retrieval (BM25-style keyword scoring + synonym/concept expansion), reranking, grounded answer assembly with `[1]`/`[2]` citations, a confidence score, and a grounding threshold that refuses out-of-profile questions.
- **Live pipeline trace** — visitors watch the four stages (retrieve → rerank → generate → self-check), the retrieved source cards with relevance bars, and retrieval-rank → reranked-rank movement.
- **"How this twin is built"** — a conceptual architecture section for all readers.
- **Engineers' code walkthrough** — the same pipeline mapped to the real functions, formulas, and constants in the source, with "run it live" probe questions.
- **Experience, projects, skills** — Standard Chartered / Morgan Stanley / Credit Suisse / Goldman Sachs / Accenture; KnowledgeStore and GreekNN deep-dives; a skills map.
- **Contact buttons** — Email and WhatsApp (top hero and bottom contact section), plus LinkedIn/GitHub. See *Privacy notes* below.
- **Privacy-first by construction** — everything runs in the visitor's browser; questions never leave the page.

## Quick start

Open the file directly:

```bash
open index.html        # macOS
xdg-open index.html    # Linux
start index.html       # Windows
```

Or serve it locally (recommended, so relative behaviour matches production):

```bash
python3 -m http.server 8000
# then visit http://localhost:8000
```

Any static host works (GitHub Pages, Netlify, Cloudflare Pages, S3, …) — deploy `index.html` as-is.

## Project structure

```
.
├── index.html                  # the entire site + twin engine (single file)
├── README.md                   # this file
├── docs/
│   └── ARCHITECTURE.md         # detailed architecture & design decisions
├── tests/
│   └── twin.test.js            # Node test suite for the twin engine
├── package.json                # test script only; zero dependencies
└── .github/workflows/test.yml  # CI: run tests on push / pull request
```

Inside `index.html`: inline CSS in `<head>`, the page sections in `<body>` (Hero → Ask my AI twin → How this twin is built → Engineers' code walkthrough → Experience → Projects → Skills → Contact), and three `<script>` blocks at the end of `<body>` — the twin engine + UI wiring, the walkthrough probe buttons, and the contact-button/copy fallback.

## How the digital twin works (summary)

1. **Knowledge base** — 18 hand-curated chunks (`KB` array), each `{ id, title, from, keywords, snippet, answer }`, distilled from the owner's CV, LinkedIn, and GitHub projects.
2. **Tokenize + expand** — the question is lowercased, hyphen-split, stopword-filtered, then expanded with a 52-key synonym/concept map (original terms weigh `1`, expansions `0.55`).
3. **Hybrid retrieval** — every chunk is scored BM25-style: `weight × idf × tf/(tf+2.2)` over a field-weighted index (keywords ×3, title ×2.5, snippet ×1.2, answer ×0.7), plus small phrase bonuses for known intents.
4. **Reranking** — the top 6 are rescored by `score × (1 + 0.22·titleHits + 0.35·coverage)`.
5. **Grounded generation + self-check** — if the top chunk clears the grounding threshold (reranked score ≥ `1.7` and ≥1 original term matched), the answer is assembled verbatim from the top one or two chunks with citations. Below threshold, the twin refuses. Confidence is a saturation curve capped at 97%; refusals are capped at 38%.

Full details, formulas, and trade-offs: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Testing

Requires Node.js (LTS; no npm dependencies to install):

```bash
npm test
# equivalent to:
node --test tests/*.test.js
```

The suite extracts the twin engine from `index.html`, runs it in a Node `vm` context without a DOM, and tests the real code: KB shape/ids, tokenization, synonym weights, grounding behaviour for the flagship/GreekNN/FinBERT questions, refusal of out-of-scope questions, rerank ordering, confidence bounds, and the presence of the contact links. 23 tests, all passing.

## Privacy notes

- The email address and WhatsApp number on the page are **intentionally public** — the owner explicitly chose Email/WhatsApp contact buttons (hero and contact section) so recruiters and collaborators can reach him. They are the only personal contact details in the file.
- Visitor questions are processed entirely in the browser. There is no analytics, tracking, form submission, or network call in the twin (the only external request on the page is Google Fonts).

## Honest boundary: demo miniature vs production systems

This page is a **deliberate in-browser miniature** of the owner's RAG pattern. No LLM, embeddings, FAISS, LangGraph, Flask, MCP, FinBERT, or ONNX code runs in `index.html`; answers are pre-written per chunk and assembled verbatim. The production systems it describes live in their own repositories:

- **KnowledgeStore** — self-healing RAG FAQ assistant: LangGraph quality gates with regeneration, hybrid BM25 + FAISS search over HuggingFace embeddings, reranking, Flask, MCP, fully offline. https://github.com/piyush-personalProject/faq-rag-assistant
- **GreekNN** — real-time neural-network portfolio risk: FinBERT news pipeline → volatility shock model → Greeks (Delta/Gamma/Vega/Theta/Rho) via ONNX/PyTorch/Black-Scholes, FastAPI + WebSockets, Redis, Docker, Prometheus. https://github.com/piyush-personalProject/greek-nn

## Roadmap

- **Phase 2** — deploy the real KnowledgeStore backend (e.g. Hugging Face Spaces) and point the twin at it, so the demo stops being a miniature of the system and becomes the system, live: real embeddings, FAISS retrieval, LLM generation, and LangGraph regeneration behind the same UI trace.
- Optional: headshot, more suggestion questions, analytics-free visitor feedback.

## License

© Piyush Jain. All rights reserved. This is a personal portfolio; the code and content are published for viewing and evaluation, not for reuse or redistribution without permission.
