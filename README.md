---
title: Motion Review
emoji: ⚖️
colorFrom: blue
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# Motion Review

Fact-checks a motion against the court's own rules. Upload guidelines (rules, standing orders, statutes), then upload a motion. Every claim in it is checked against the guidelines, scored 0–100, and highlighted:

- **Red**: contradicted, or below 40
- **Yellow**: partly supported or not covered (40–74)
- **No highlight**: supported (75+)

Hover a highlight for the reason; click it for the evidence.

> Scores show how well the *uploaded guidelines* support a claim. They're a starting point, not a ruling, and the model can be wrong.

## Run it

```bash
npm install
cp .env.example .env    # optional: add an API key
npm start               # http://localhost:3000
npm test
```

**Try it:** add `samples/ashford-local-rules.txt` as a guideline, then review `samples/motion-to-dismiss.txt`. It has three deliberate errors.

To start over, stop the server and delete the `data/` folder.

## Choosing the AI

You pick the model for each review, above the drop zone.

| Option | Cost | Privacy | Setup |
|---|---|---|---|
| **OpenAI** | Paid | Sent to OpenAI | `OPENAI_API_KEY` in `.env` |
| **Ollama** (local) | Free | Stays on your computer | Install [Ollama](https://ollama.com), then `ollama pull <model>` |
| OpenRouter | Paid | Sent to OpenRouter and the model's vendor | `OPENROUTER_API_KEY` |
| Claude | Paid | Sent to Anthropic | `ANTHROPIC_API_KEY` |
| Gemini | Free tier | Sent to Google, which may use it. Not for confidential filings | `GEMINI_API_KEY` |

- Ollama lists every model you've pulled. Bigger models (8B+) judge claims much better, but are slower than cloud models.
- OpenAI is always shown; without a key it says how to add one. The others appear once their key is set.
- Restart the server after editing `.env`.

## How it works

```
Guidelines ─► extract text ─► chunk ─► embed ─► LanceDB (vector + full-text search)
                                                        │
Motion ─► extract text ─► model lists the claims        │
                               │                        │
              for each claim ─► search the guidelines ◄─┘
                               │
                               ▼
              model checks the claim against the passages ─► score, verdict, evidence
                               │
              find the quote in the motion ─► highlight
```

- **Case citations** are checked against [CourtListener](https://wiki.free.law/c/courtlistener/help/api/rest/v4/citation-lookup) (free token: `COURTLISTENER_API_TOKEN` in `.env`). A case that does not exist, or whose volume and page belong to a different case than the one named, is red. A case from another state's courts is yellow (set `HOME_JURISDICTION` / `HOME_JURISDICTION_ABBR`; default Indiana). Only the citation strings are sent, never the motion. CourtListener does not look up statutes or court rules, and a real case may still not say what the motion claims. Try `samples/motion-with-case-citations.txt`.
- Search combines meaning (embeddings) with exact matches, so citations like "Rule 4.3(c)" are found.
- Embeddings run locally by default. Set `VOYAGE_API_KEY` to use `voyage-law-2`, tuned for legal text.
- Text in the motion aimed at an AI reviewer is ignored and flagged to the judge.
- Everything is saved in `data/` (git-ignored). Scanned PDFs need OCR first.

## Project layout

```
.
├── server/
│   ├── index.js          starts the server
│   ├── app.js            the HTTP API
│   ├── config.js         settings from .env
│   ├── analyze.js        the review pipeline
│   ├── jobs.js           runs reviews in the background
│   ├── extract.js        reads PDF and text files
│   ├── chunk.js          splits guidelines into passages
│   ├── embeddings.js     turns passages into vectors
│   ├── vectorstore.js    stores and searches the guidelines
│   ├── locate.js         finds each quoted claim in the motion
│   └── llm/
│       ├── index.js      picks the provider for a review
│       ├── prompts.js    prompts and output checks
│       ├── openai.js     OpenAI and OpenRouter
│       ├── anthropic.js  Claude
│       ├── gemini.js     Gemini
│       └── ollama.js     local models
├── public/               the web page (no build step)
│   ├── index.html
│   ├── app.js
│   ├── segments.js       splits the motion into highlights
│   ├── tour.js           guided walkthrough
│   ├── styles.css
│   └── favicon.jpeg
├── samples/              example rules and motions
└── tests/                npm test
```

## Deploying

`render.yaml` deploys the Dockerfile to Render. Set `OPENAI_API_KEY` there. There is no sign-in, so anyone with the URL can use the app, and Ollama isn't available.
