// The fact-check pipeline: extract claims -> retrieve guidelines per claim -> assess each claim.
// Progress is reported through `emit` so the browser can render results as they arrive.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { pageAt } from './extract.js';
import { locateQuote, normalizeWithMap } from './locate.js';
import { reviewerFor, modelInfo } from './llm/index.js';
import { search, listGuidelines } from './vectorstore.js';
import { checkCitations, linkCitations, worse } from './citations.js';
import { checkStatutes } from './statutes.js';

const ANALYSES_DIR = path.join(config.dataDir, 'analyses');
// The judge's approve / reject / edit decisions live apart from the analysis record, so a review
// that is still running cannot overwrite them when it saves.
const DECISIONS_DIR = path.join(config.dataDir, 'decisions');
fs.mkdirSync(ANALYSES_DIR, { recursive: true });
fs.mkdirSync(DECISIONS_DIR, { recursive: true });

// used / ignored / edited act on the model's suggestion; approved / rejected come from older reviews.
const DECISIONS = ['used', 'ignored', 'edited', 'approved', 'rejected'];

function readDecisions(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DECISIONS_DIR, `${id}.json`), 'utf8'));
  } catch {
    return {};
  }
}

/** Record the judge's decision on one claim. decision: approved | rejected | edited | null (clear). */
export function setDecision(id, claimId, { decision, suggestion, note }) {
  if (!getAnalysis(id)) return null;
  if (decision != null && !DECISIONS.includes(decision)) throw new Error('Unknown decision.');
  const all = readDecisions(id);
  if (decision == null) delete all[claimId];
  else {
    all[claimId] = {
      decision,
      suggestion: typeof suggestion === 'string' ? suggestion.slice(0, 5000) : all[claimId]?.suggestion,
      note: typeof note === 'string' ? note.slice(0, 5000) : all[claimId]?.note,
      decidedAt: new Date().toISOString(),
    };
  }
  fs.writeFileSync(path.join(DECISIONS_DIR, `${id}.json`), JSON.stringify(all));
  return all[claimId] ?? null;
}

// A review still marked "running" at startup was cut off when the server last stopped.
for (const f of fs.readdirSync(ANALYSES_DIR).filter((n) => n.endsWith('.json'))) {
  const file = path.join(ANALYSES_DIR, f);
  try {
    const a = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (a.status === 'running') {
      a.status = 'interrupted';
      fs.writeFileSync(file, JSON.stringify(a));
    }
  } catch {
    // Ignore unreadable files.
  }
}

/** Red / yellow / none, from score and verdict. */
export function highlightFor({ score, verdict }) {
  if (verdict === 'contradicted' || score < config.redBelow) return 'red';
  if (score < config.yellowBelow) return 'yellow';
  return 'none';
}

/** A claim is at least as flagged as the worst case citation it relies on (a nonexistent case is red). */
function withCitations(highlight, claim, citations) {
  return (claim.citationIds ?? [])
    .map((id) => citations.find((c) => c.id === id)?.highlight)
    .reduce((h, c) => worse(h, c ?? 'none'), highlight);
}

async function pool(items, size, worker) {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
}

/**
 * @param {{ name: string, pages: string[], text: string, pageOffsets: number[] }} motion
 * @param {(event: object) => void} emit
 * @param {{ provider: object, model?: string, signal?: AbortSignal, id?: string }} options  provider and model: from resolveProvider()
 */
export async function analyzeMotion(motion, emit, { provider, model, ownKey = false, signal, id = crypto.randomUUID() }) {
  const reviewer = reviewerFor(provider, model);
  const record = {
    id,
    name: motion.name,
    createdAt: new Date().toISOString(),
    model: modelInfo(provider, model, ownKey),
    text: motion.text,
    pageOffsets: motion.pageOffsets,
    guidelines: listGuidelines().map((g) => ({ id: g.id, title: g.title })),
    summary: null,
    claims: [],
    citations: [],
    citationCheck: null,
    status: 'running',
    stage: 'extract',
  };
  const send = (event) => emit({ analysisId: id, ...event });
  const save = () => fs.writeFileSync(path.join(ANALYSES_DIR, `${id}.json`), JSON.stringify(record));
  // The case-citation lookup needs no model, so it runs while the model reads the motion.
  const citationsDone = checkCitations(motion.text, { signal });
  // Statutes aren't in CourtListener; they're looked up in the guideline library instead.
  const statutesDone = checkStatutes(motion.text, { searchFn: search, signal });
  const recordCitations = async () => {
    if (record.citationCheck) return;
    const [{ check, citations: cases }, statutes] = await Promise.all([citationsDone, statutesDone]);
    const citations = [...cases, ...statutes].sort((a, b) => a.span.start - b.span.start);
    linkCitations(record.claims, citations, motion.text);
    record.citations = citations;
    record.citationCheck = check;
    send({ type: 'citations', check, citations });
  };

  // Save right away so the review is listed (and reopenable) before the model has answered.
  save();
  send({
    type: 'document',
    name: motion.name,
    text: motion.text,
    pageOffsets: motion.pageOffsets,
    createdAt: record.createdAt,
    model: record.model,
  });

  if (!record.guidelines.length) {
    send({ type: 'warning', message: 'The guideline library is empty, so every claim will come back unverified. Add guidelines first for a meaningful check.' });
  }

  try {
    send({ type: 'status', stage: 'extract', message: 'Reading the motion and identifying claims…' });
    const extracted = await reviewer.extractClaims(motion.text, { signal });

    const norm = normalizeWithMap(motion.text);
    let cursor = 0;
    record.summary = {
      title: extracted.motion_title,
      movingParty: extracted.moving_party,
      reliefSought: extracted.relief_sought,
      overview: extracted.overview,
      keyArguments: extracted.key_arguments,
      // Only report embedded instructions that really appear in the motion; models sometimes
      // echo their own instructions here.
      embeddedInstructions:
        extracted.embedded_instructions && locateQuote(motion.text, extracted.embedded_instructions, 0, norm)
          ? extracted.embedded_instructions
          : '',
    };
    record.claims = extracted.claims.map((c, i) => {
      const span = locateQuote(motion.text, c.quote, cursor, norm);
      if (span) cursor = span.end;
      return {
        id: `c${i + 1}`,
        quote: c.quote,
        claim: c.claim,
        category: c.category,
        searchQueries: c.search_queries,
        span: span && { start: span.start, end: span.end, match: span.match },
        page: span ? pageAt(motion.pageOffsets, span.start) : null,
        assessment: null,
        passages: [],
        highlight: null,
      };
    });
    record.stage = 'assess';
    await recordCitations();
    save();
    send({ type: 'claims', summary: record.summary, claims: record.claims });

    send({ type: 'status', stage: 'assess', message: `Checking ${record.claims.length} claims against the guideline library…` });

    await pool(record.claims, reviewer.concurrency, async (claim) => {
      if (signal?.aborted) return;
      try {
        const queries = [...new Set([claim.claim, ...claim.searchQueries])];
        claim.passages = await search(queries);
        claim.assessment = await reviewer.assessClaim({
          motionText: motion.text,
          claim,
          passages: claim.passages,
          signal,
        });
        claim.highlight = withCitations(highlightFor(claim.assessment), claim, record.citations);
      } catch (err) {
        if (signal?.aborted) return;
        claim.error = reviewer.describeError(err);
        claim.highlight = withCitations('yellow', claim, record.citations);
      }
      save();
      send({
        type: 'assessment',
        claimId: claim.id,
        assessment: claim.assessment,
        passages: claim.passages,
        highlight: claim.highlight,
        error: claim.error,
      });
    });

    record.status = signal?.aborted ? 'cancelled' : 'complete';
    record.stage = 'done';
    save();
    send({ type: 'done', stats: stats(record.claims) });
  } catch (err) {
    record.status = signal?.aborted ? 'cancelled' : 'failed';
    record.stage = 'done';
    record.error = signal?.aborted ? null : reviewer.describeError(err);
    // Citation results stand on their own even when the model failed.
    await recordCitations();
    save();
    send(record.error ? { type: 'error', message: record.error } : { type: 'done', stats: stats(record.claims), cancelled: true });
  }
  return id;
}

export function stats(claims) {
  const assessed = claims.filter((c) => c.assessment);
  return {
    total: claims.length,
    red: claims.filter((c) => c.highlight === 'red').length,
    yellow: claims.filter((c) => c.highlight === 'yellow').length,
    clear: claims.filter((c) => c.highlight === 'none').length,
    averageScore: assessed.length
      ? Math.round(assessed.reduce((n, c) => n + c.assessment.score, 0) / assessed.length)
      : null,
  };
}

export function listAnalyses() {
  return fs
    .readdirSync(ANALYSES_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      try {
        const a = JSON.parse(fs.readFileSync(path.join(ANALYSES_DIR, f), 'utf8'));
        return {
          id: a.id,
          name: a.name,
          createdAt: a.createdAt,
          status: a.status,
          stage: a.stage,
          title: a.summary?.title,
          stats: stats(a.claims),
          checked: a.claims.filter((c) => c.highlight).length,
          decided: Object.keys(readDecisions(a.id)).length,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getAnalysis(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const file = path.join(ANALYSES_DIR, `${id}.json`);
  if (!fs.existsSync(file)) return null;
  const a = JSON.parse(fs.readFileSync(file, 'utf8'));
  const decisions = readDecisions(id);
  for (const c of a.claims) c.review = decisions[c.id] ?? null;
  return a;
}

export function deleteAnalysis(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return false;
  const file = path.join(ANALYSES_DIR, `${id}.json`);
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  fs.rmSync(path.join(DECISIONS_DIR, `${id}.json`), { force: true });
  return true;
}
