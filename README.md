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

> [!IMPORTANT]
> Scores show how well the *uploaded guidelines* support a claim. They're a starting point, not a ruling, and the model can be wrong.

## Run it

```bash
npm install
cp .env.example .env
npm start   # http://localhost:3000
```

> [!TIP]
> **Try it:** review `samples/motion-to-dismiss.txt`. It has three deliberate errors. The Ashford County rules it's checked against are already in the library.

### Built-in guidelines

Every document in `guidelines/` (the two Ashford County rule files, to start with) is built into the library, marked "Sample". They ship already embedded in `seed/sample-guidelines.json`, so they load instantly, even on a host that wipes `data/` on every deploy.

To add one, put the PDF or text file in `guidelines/` and run:

```bash
npm run build-seed                           # for the default model
LOCAL_EMBEDDING_DTYPE=q8 npm run build-seed  # for the smaller model Render uses
```

Commit the new file and `seed/sample-guidelines.json`. On its next start, every server adds the new document, including ones that already have the others. A built-in document someone deleted stays deleted. Set `SAMPLE_GUIDELINES=false` to start with an empty library.

To start over, stop the server and delete the `data/` folder.

## Choosing the AI

Above the drop zone, each review runs on one of two options:

- **Included model**: the one set up in `.env` (or the host's secrets). Visitors use it for free, and can't switch it to another model.
- **Bring your own key**: a visitor pastes their own key, and the provider is recognized from it. The key is sent with that review and used only for it; the server never saves it, and the browser forgets it when the tab closes. Set `ALLOW_OWN_KEY=false` to hide this option.

| Provider | Cost | Privacy | Key |
|---|---|---|---|
| **OpenAI** | Paid | Sent to OpenAI | `OPENAI_API_KEY` (`sk-…`) |
| OpenRouter | Paid | Sent to OpenRouter and the model's vendor | `OPENROUTER_API_KEY` (`sk-or-…`) |
| Claude | Paid | Sent to Anthropic | `ANTHROPIC_API_KEY` (`sk-ant-…`) |
| Gemini | Free tier | Sent to Google, which may use it. Not for confidential filings | `GEMINI_API_KEY` (`AIza…`) |

With several keys in `.env`, `LLM_PROVIDER` picks the included model. Restart the server after editing `.env`.

> [!WARNING]
> Gemini's free tier may use what you send for training. Don't use it for confidential filings; choose one of the paid providers instead.

## How it works

```mermaid
flowchart TD
    G[Guidelines] --> GX[Extract text] --> CH[Split into passages] --> EM[Embed] --> DB[(LanceDB<br/>vector + full-text search)]

    M[Motion] --> MX[Extract text]
    MX --> CL[Model lists the claims]
    MX --> CS[Pull out citation strings<br/>e.g. 913 P.2d 473]

    CL --> SR[For each claim:<br/>search the guidelines]
    DB --> SR
    SR --> CK[Model checks the claim<br/>against the passages]
    CK --> SC[Score, verdict, evidence]

    CS --> API[CourtListener lookup]
    API --> JD[Does the case exist? Right name?<br/>Which state is it really from?]
    JD --> SC

    SC --> HL[Find the quote in the motion<br/>and highlight it]
```

The case-citation lookup doesn't need the model, so it runs at the same time as the claim checks. A claim is flagged at least as severely as the worst citation it relies on.

- Search combines meaning (embeddings) with exact matches, so citations like "Rule 4.3(c)" are found.
- Embeddings run locally by default. Set `VOYAGE_API_KEY` to use `voyage-law-2`, tuned for legal text.
- Text in the motion aimed at an AI reviewer is ignored and flagged to the judge.
- Everything is saved in `data/` (git-ignored). Scanned PDFs need OCR first.
- **Save as PDF** (above the motion) prints a report of the review: the summary, every claim with its analysis and guideline evidence, the citation results, and your decisions and notes. Choose *Save as PDF* in the print dialog; nothing is uploaded.

### Case citations

Each case the motion cites is checked against [CourtListener](https://wiki.free.law/c/courtlistener/help/api/rest/v4/citation-lookup). Add a free token as `COURTLISTENER_API_TOKEN` in `.env`.

| Highlight | When |
|---|---|
| **Red** | No case at that volume and page |
| **Red** | The volume and page belong to a different case than the one named |
| **Red** ("Wrong court") | Labeled as a home-state case, e.g. "(Ind. 1996)", but CourtListener shows it's from somewhere else |
| **Yellow** | A real case from another state's courts |

Where a case comes from is judged by CourtListener's record (its parallel citations, such as `13 Cal. 4th 25`, and the regional reporter), not by the motion's label.

Only the citation strings (like `878 N.E.2d 1252`) are sent, never the motion. A real case may still not say what the motion claims. Try `samples/motion-with-case-citations.txt`.

CourtListener doesn't cover statutes, so statutes (like `Ind. Code § 31-17-2.2-1` or `42 U.S.C. § 1983`) are looked up in the guideline library instead. One that isn't there is yellow ("Not in guidelines"); add it as a guideline to check it. This lookup stays on your computer.

> [!IMPORTANT]
> The home state defaults to Indiana. Outside Indiana, set `HOME_JURISDICTION` and `HOME_JURISDICTION_ABBR` in `.env`, or every local case will be flagged as out-of-state.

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
│   ├── citations.js      checks case citations against CourtListener
│   ├── statutes.js       checks statute citations against the guideline library
│   └── llm/
│       ├── index.js      picks the provider for a review
│       ├── prompts.js    prompts and output checks
│       ├── openai.js     OpenAI and OpenRouter
│       ├── anthropic.js  Claude
│       └── gemini.js     Gemini
├── public/               the web page (no build step)
│   ├── index.html
│   ├── app.js
│   ├── segments.js       splits the motion into highlights
│   ├── tour.js           guided walkthrough
│   ├── styles.css
│   └── favicon.jpeg
├── guidelines/           built-in guidelines, pre-embedded into seed/
├── seed/                 sample-guidelines.json (npm run build-seed)
├── scripts/              build-seed.js
├── samples/              example motions and test files
└── tests/                npm test
```

## Deploying

There are two ways to deploy, each with its own config file:

| Host | Config | How it runs |
|---|---|---|
| Render | `render.yaml` | Plain Node (`npm start`), free plan |
| Hugging Face Spaces | `Dockerfile` + the settings block at the top of this README | Docker, port 7860 |

On either host, set these as secrets in its dashboard:

- `OPENAI_API_KEY`: an OpenAI key, or an OpenRouter key (`sk-or-...`), which is detected automatically.
- `COURTLISTENER_API_TOKEN`: turns on the case-citation check.

