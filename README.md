# Tenant Filing Helper (prototype)

A Chrome extension that sits beside a court e-filing website and helps a self-represented tenant respond to an eviction. It is built for someone facing eviction after asking for repairs: stressed, short on time, and new to courts.

- **My plan**: five short questions, then a step-by-step plan for their situation, with an estimated deadline, the right forms, defenses to consider (habitability, retaliation, and others), and the papers to gather.
- **Check**: reads the form on screen and flags likely mistakes before they press Submit. It can also mark the problems directly on the court page.
- **Ask**: a chatbot in the side panel that answers using the text of the court page they are on (lightweight RAG), plus a small built-in guide.

> General legal information only, not legal advice. Court rules vary; the court profiles are prototype data.

## Run it

```bash
npm install
npm run build          # bundles into dist/
npm run demo           # optional: mock e-filing page at http://localhost:8080
npm test               # unit tests for the core logic
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose this folder.
2. Open the extension's **Settings**. Pick a court profile and, if you want AI answers, paste an Anthropic API key.
3. Go to a court e-filing page (or the demo page), click the toolbar icon, then **Open the helper**.

Without an API key, **Ask** still works in offline mode: it shows the best-matching passages from the page and the guide.

## How it fits together

```
 court page ──(content script)──► snapshot: text blocks + headings, form fields, attached files
                                        │
             ┌──────────────────────────┼──────────────────────────────┐
             ▼                          ▼                              ▼
     Check tab (side panel)      Ask tab ──port──► service worker   popup
     validators.js               rag.js: chunk → BM25 rank → redact → Claude (streamed)
     document-checker.js
```

| Path | What it does |
|---|---|
| `manifest.json` | MV3 manifest: side panel, popup, content script, service worker |
| `src/content/page-snapshot.js` | Reads visible text (with heading paths), on-screen errors, form fields (labels, required, options, values), and attached files. Looks inside PDFs for passwords or damage. |
| `src/content/content.js` | Answers snapshot requests and highlights or focuses fields. Never edits a field and never submits. |
| `src/background/service-worker.js` | Gets snapshots (injects the content script if needed) and streams chat answers over a port |
| `src/background/claude.js` | Claude client and the system prompt for tone and safety rules |
| `src/lib/context-parser.js` | Splits page text into heading-aware chunks and describes the form *without its values* |
| `src/lib/retrieval.js` | BM25 ranking with everyday-word synonyms ("afford" → fee waiver, "landlord" → plaintiff) |
| `src/lib/rag.js` | Builds each question's context: on-screen errors first, then the best page chunks, the form outline, guide entries, and the person's situation |
| `src/lib/redact.js` | Removes SSNs, card numbers, and long account-like numbers before anything leaves the browser |
| `src/lib/validators.js` | Field classification and input checks |
| `src/lib/document-checker.js` | Required-documents logic, file checks, and packet readiness |
| `src/lib/deadlines.js` | Court-day and calendar-day deadline math (UTC, holiday-aware) |
| `src/data/workflows.js` | Intake questions, documents, and plan generation |
| `src/data/court-profiles.js` | Court-specific rules (deadline, form names and numbers, upload limits, holidays) |
| `src/data/knowledge-base.js` | Plain-language guide entries used for retrieval |
| `src/ui/` | Side panel, popup, and settings pages |
| `demo/mock-portal.html` | A fake e-filing page for trying the extension |

## What the checker catches

**Form inputs**
- Required boxes left empty, and attestation checkboxes left unchecked
- A case number that doesn't match the summons, including O/0 and I/1 mix-ups
- The tenant's name in the Plaintiff box, or the landlord's name in the Defendant box
- "Plaintiff" chosen as their role
- "Start a new case" chosen instead of filing into the existing case
- A landlord-side filing type (Complaint, Request for Default) chosen instead of an Answer
- A name or signature that doesn't match the name on the papers
- Email domain typos (`gmial.com`), and phone numbers or ZIP codes that are too short
- Impossible dates, a served date in the future, or a served date past the deadline

**Files**
- Empty files, files over the size limit, and photos where a PDF is required
- Files named `.pdf` that aren't really PDFs, and password-protected or damaged PDFs
- Risky characters in file names, duplicate uploads, and an Answer that is missing from the attachments

All checks run locally. Field values are never sent to the AI.

## Privacy

- Answers, progress, and settings live in `chrome.storage.local` on that computer only. Settings has a "delete everything" button.
- The chatbot sends the redacted page text and a description of the form's boxes (labels, and filled or empty) to the Claude API. It does not send what the person typed. Dropdown and radio *choices* are included, so the bot can help them pick.
- The content script matches all HTTPS pages but does nothing until the side panel asks. For a pilot, narrow `content_scripts.matches` to the court portals you support.

## Model and API notes

- Model: `claude-opus-5-5`, with adaptive thinking at `medium` effort, streamed.
- `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) is on. If a safety classifier declines a benign question, the API retries on Anthropic's recommended fallback model instead of failing. A refusal still shows a gentle pointer to legal aid. You can remove this in `src/background/claude.js`.
- The system prompt is cached (`cache_control`). Chat history is kept append-only and sent back exactly as received.

## Known limitations and next steps

- **The API key lives in the browser.** That is acceptable for a demo but not for real users. Route requests through a small backend owned by the legal aid program, which also handles rate limits and logging.
- Court profiles are examples. The California deadline (10 court days) and form numbers (UD-105, FW-001) should be checked with a court self-help center, and the holiday list is incomplete. Add a profile for each portal you pilot.
- The checks use heuristics on field labels. Each real portal (Tyler Odyssey eFile, File & ServeXpress, and others) deserves a small per-portal map of fields.
- English only. Spanish is the obvious next language; the strings live in `workflows.js`, `validators.js`, and the UI files.
- The PDF check reads raw bytes, so it can miss some locked or damaged files. It does not count pages or check signatures.
