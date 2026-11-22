# Motion Review

A judge-facing tool that fact-checks a motion against the court's own reference material. Upload rules, standing orders, statutes, or other guidelines into a vector database. Then upload a motion (PDF or text). Every claim in the motion is extracted, checked against the most relevant guideline passages, scored, and highlighted:

- **Red**: contradicted by the guidelines, or scored below 40
- **Yellow**: partially supported, overstated, or not addressed by the library (score 40–74)
- **No highlight** (thin green underline): supported (75+)

Hover a highlight to see the score, verdict, the main problem in one sentence, pressure-test questions, and the source passage. Click it for the full analysis, quoted evidence, and every passage that was retrieved.

> Scores measure how well the *uploaded guidelines* support each claim. They are a starting point for review, not a ruling, and the model can be wrong. Check the cited passages before relying on them.

## Run it

```bash
npm install
cp .env.example .env      # optional: pick a model provider (see below)
npm start                 # http://localhost:3000
npm test
```

### Choosing the AI

| Provider | Cost | Privacy | Quality / speed | Setup |
|---|---|---|---|---|
| **OpenAI** | Paid, per use (default model `gpt-5-mini`) | Sent to OpenAI | Good and fast (claims checked in parallel) | `OPENAI_API_KEY` from [platform.openai.com](https://platform.openai.com/api-keys) |
| **OpenRouter** | Paid, per use (default `openai/gpt-5-mini`) | Sent to OpenRouter and the model's vendor | Good and fast; one key for many vendors' models | `OPENROUTER_API_KEY` from [openrouter.ai](https://openrouter.ai/keys). An `sk-or-` key in `OPENAI_API_KEY` is detected too |
| **Ollama** (default) | Free | Runs on your computer; nothing is sent anywhere | Depends on the model. Small models find the right rule but score unevenly. Use 8B or larger. About 1–2 minutes per claim on a laptop | Install [Ollama](https://ollama.com), then `ollama pull <model>` |
| **Gemini** | Free tier | Sent to Google, which may use free-tier data to improve its products. Not for confidential filings | Good. Paced to the free tier's per-minute limit | Free key from [AI Studio](https://aistudio.google.com/apikey) → `GEMINI_API_KEY` |
| **Claude** | Paid | Sent to Anthropic | Best, and fastest (claims checked in parallel) | `ANTHROPIC_API_KEY` |

Every provider with a key is offered, and so is Ollama, which needs no key. OpenAI is always listed: without `OPENAI_API_KEY` its card is greyed out and says how to add the key. You pick one per review on the upload page, above the drop zone. A typical setup has both OpenAI, for speed, and Ollama, for filings that must not leave the machine. The Ollama card has a dropdown of every model you've pulled (`ollama pull <name>`). Embedding-only models are left out. If Ollama isn't running or no model is pulled yet, the card says so and how to fix it. Each review records which model checked it, and the review header shows it.

The default choice is the first provider with a key (OpenRouter, then OpenAI, then Claude, then Gemini), otherwise Ollama. Set `LLM_PROVIDER` to change it. The browser remembers each viewer's last pick.

### Deploying (Render)

`render.yaml` builds the Dockerfile. Set a model key such as `OPENAI_API_KEY` in the service's environment. There is no sign-in, so anyone with the URL can use the app. Ollama is not available there, so the local model is shown as unavailable.

To try it, add `samples/ashford-local-rules.txt` to the guideline library, then review `samples/motion-to-dismiss.txt`. That motion has deliberate errors: a wrong service deadline, a misstated dismissal standard, and a meet-and-confer exemption that doesn't exist.

## How it works

```
Guidelines (PDF/TXT) ─► extract text ─► heading-aware chunks ─► embed ─► LanceDB (vectors + BM25 index)
                                                                              │
Motion (PDF/TXT) ─► extract text ─► Claude: list claims (verbatim quote,      │
                                    category, search queries)                 │
                                         │                                    │
                     for each claim ─► hybrid search (vector + full-text, RRF) ┘
                                         │
                                         ▼
                     Claude: pressure-test claim vs. passages ─► verdict, 0–100 score, evidence
                                         │
                     locate the quote in the text ─► red / yellow highlight, hover details
```

- **Hybrid retrieval.** Vector search finds passages that mean the same thing. LanceDB's full-text index catches exact citations like "Rule 4.3(c)". The two rankings are merged by reciprocal rank fusion.
- **Embeddings.** By default a small local model (`bge-small-en-v1.5`, downloaded on first use) runs on your machine. Set `VOYAGE_API_KEY` to use `voyage-law-2`, which is tuned for legal text.
- **The model** runs two kinds of calls. One reads the whole motion and lists its claims. Then one call per claim checks it against the retrieved passages, with the motion attached for context (the full motion for Gemini and Claude, the surrounding text for local models). Both calls request JSON that matches a schema. Output is validated and cleaned up before use: scores are kept consistent with the verdict, and malformed answers are retried once.
- **Prompt injection.** The motion is treated as material under review. If it contains text aimed at an AI reviewer, that text is ignored and shown to the judge in a banner. The banner only appears if the flagged text actually occurs in the motion.
- **Storage.** Everything lives under `data/` (git-ignored): the LanceDB index, the guideline catalog, and each saved review. Reviews can be reopened from the sidebar or linked as `/#review/<id>`.

| Path | Purpose |
|---|---|
| `server/index.js` | Starts the server |
| `server/app.js` | Express API: guideline upload/list/delete, available models, run a review (streams NDJSON progress), saved reviews |
| `server/extract.js` | PDF (unpdf) and text extraction, page by page |
| `server/chunk.js` | Paragraph- and heading-aware chunking with overlap |
| `server/embeddings.js` | Voyage or local embeddings |
| `server/vectorstore.js` | LanceDB table, full-text index, hybrid search |
| `server/llm/prompts.js` | Prompts, JSON schemas, and output validation for claim extraction and assessment |
| `server/llm/{openai,anthropic,gemini,ollama}.js` | One adapter per model provider |
| `server/llm/index.js` | Which providers are offered and the default; runs the two tasks on the provider a review picked |
| `server/locate.js` | Finds each quoted claim in the original text (exact, normalized, whitespace-insensitive, then fuzzy) |
| `server/analyze.js` | The pipeline and highlight thresholds |
| `public/` | The single-page UI (no build step) |
| `samples/` | A fictional set of local rules and a flawed motion |

Scanned PDFs without a text layer are rejected. Run OCR on them first.
