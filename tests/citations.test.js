import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../server/config.js';
import {
  candidateText,
  lookupCitations,
  describeCitation,
  checkCitations,
  linkCitations,
  courtAfter,
  jurisdictionOf,
  nameMatches,
} from '../server/citations.js';

const HOME = { name: 'Indiana', abbr: 'Ind.' };

// A fake CourtListener: finds known citations in the submitted text and answers like the real API.
const DB = {
  '576 U.S. 644': { status: 200, clusters: [{ case_name: 'Obergefell v. Hodges', absolute_url: '/opinion/1/obergefell/', date_filed: '2015-06-26' }] },
  '878 N.E.2d 1252': { status: 200, clusters: [{ case_name: 'Baxendale v. Raich', absolute_url: '/opinion/2/baxendale/' }] },
  '999 N.E.3d 1234': { status: 404, clusters: [] },
  '850 N.E.2d 1': { status: 200, clusters: [{ case_name: 'People v. Unrelated' }] },
};

function fakeFetch({ seen = [], responses = [] } = {}) {
  return async (url, init) => {
    const text = new URLSearchParams(init.body).get('text');
    seen.push({ url, text, auth: init.headers.Authorization });
    const queued = responses.shift();
    if (queued) return queued;
    const out = [];
    for (const [cite, r] of Object.entries(DB)) {
      const at = text.indexOf(cite);
      if (at !== -1) out.push({ citation: cite, normalized_citations: [cite], start_index: at, end_index: at + cite.length, error_message: '', ...r });
    }
    out.sort((a, b) => a.start_index - b.start_index);
    return new Response(JSON.stringify(out), { status: 200 });
  };
}

const MOTION = `Child M.R., age 11, lives at 12 Elm Street with Petitioner.
Same-sex marriage is protected. Obergefell v. Hodges, 576 U.S. 644 (2015).
Relocation requires notice. Smith v. Jones, 999 N.E.3d 1234 (Ind. 2024).
Custody follows the child's wishes. Baxendale v. Raich, 878 N.E.2d 1252 (Ind. 2008).
A parent's income is imputed. Miller v. Miller, 850 N.E.2d 1 (Ill. App. Ct. 2006).`;

test('only citation-shaped snippets are sent, never the motion text', async () => {
  const seen = [];
  await lookupCitations(MOTION, { fetchImpl: fakeFetch({ seen }) });
  assert.equal(seen.length, 1);
  assert.ok(!seen[0].text.includes('Elm Street'));
  assert.ok(!seen[0].text.includes('M.R.'));
  assert.ok(!seen[0].text.includes('Obergefell'));
  assert.ok(seen[0].text.includes('576 U.S. 644'));
});

test('positions map back to the motion', async () => {
  const found = await lookupCitations(MOTION, { fetchImpl: fakeFetch() });
  assert.equal(found.length, 4);
  for (const f of found) assert.equal(MOTION.slice(f.start, f.end), f.citation);
});

test('describeCitation flags nonexistent, misnamed, and out-of-state cases', async () => {
  const found = await lookupCitations(MOTION, { fetchImpl: fakeFetch() });
  const [obergefell, smith, baxendale, miller] = found.map((e, i) => describeCitation(e, MOTION, i, HOME));

  assert.equal(obergefell.status, 'found');
  assert.equal(obergefell.jurisdiction, 'federal');
  assert.equal(obergefell.highlight, 'none');
  assert.equal(obergefell.cases[0].url, 'https://www.courtlistener.com/opinion/1/obergefell/');

  assert.equal(smith.status, 'not_found');
  assert.equal(smith.highlight, 'red');

  assert.equal(baxendale.jurisdiction, 'home');
  assert.equal(baxendale.nameMatches, true);
  assert.equal(baxendale.highlight, 'none');

  // Real volume and page, but a different case than the motion names, and from Illinois.
  assert.equal(miller.nameMatches, false);
  assert.equal(miller.highlight, 'red');
  assert.equal(miller.jurisdiction, 'out_of_state');
});

test('out-of-state case that exists is yellow, not red', () => {
  const text = 'Doe v. Roe, 878 N.E.2d 1252 (Ill. 2008).';
  const entry = { citation: '878 N.E.2d 1252', normalized_citations: ['878 N.E.2d 1252'], status: 200, start: 12, end: 27, clusters: [{ case_name: 'Doe v. Roe' }] };
  const c = describeCitation(entry, text, 0, HOME);
  assert.equal(c.jurisdiction, 'out_of_state');
  assert.equal(c.highlight, 'yellow');
  assert.match(c.headline, /not binding in Indiana/);
});

test('courtAfter reads the parenthetical, including after a pin cite', () => {
  const t = 'X, 1 N.E.3d 2, 5 (Ind. Ct. App. 2019). Y, 576 U.S. 644 (2015).';
  assert.equal(courtAfter(t, t.indexOf(', 5')), 'Ind. Ct. App.');
  assert.equal(courtAfter(t, t.indexOf(' (2015)')), '');
  assert.equal(courtAfter('Z, 1 N.E.3d 2.', 13), null);
});

test('jurisdictionOf', () => {
  assert.equal(jurisdictionOf({ court: 'Ind. Ct. App.', reporter: 'N.E.3d' }, HOME), 'home');
  assert.equal(jurisdictionOf({ court: '', reporter: 'Ind. App.' }, HOME), 'home');
  assert.equal(jurisdictionOf({ court: '7th Cir.', reporter: 'F.4th' }, HOME), 'federal');
  assert.equal(jurisdictionOf({ court: 'Cal.', reporter: 'P.3d' }, HOME), 'out_of_state');
  assert.equal(jurisdictionOf({ court: '', reporter: 'N.E.2d' }, HOME), 'unknown');
});

test('nameMatches is null when the motion names no case', () => {
  assert.equal(nameMatches('As held at 878 N.E.2d 1252', 11, ['Baxendale v. Raich']), null);
  assert.equal(nameMatches('In re Marriage of Baxendale, 878 N.E.2d 1252', 29, ['Baxendale v. Raich']), true);
});

test('waits out an HTTP 429 once, then retries', async () => {
  const responses = [new Response(JSON.stringify({ wait_util: new Date(Date.now() + 10).toISOString() }), { status: 429 })];
  const seen = [];
  const found = await lookupCitations('See 576 U.S. 644.', { fetchImpl: fakeFetch({ seen, responses }) });
  assert.equal(seen.length, 2);
  assert.equal(found.length, 1);
});

test('resumes after the 250-citation cap (per-citation 429)', async () => {
  let call = 0;
  const fetchImpl = async (_url, init) => {
    const text = new URLSearchParams(init.body).get('text');
    call++;
    const first = { citation: '576 U.S. 644', normalized_citations: ['576 U.S. 644'], status: 200, clusters: [], start_index: 0, end_index: 12 };
    if (call === 1) {
      const at = text.indexOf('878');
      return new Response(JSON.stringify([first, { citation: '878 N.E.2d 1252', status: 429, start_index: at, end_index: at + 15, clusters: [] }]));
    }
    return new Response(JSON.stringify([{ citation: '878 N.E.2d 1252', normalized_citations: ['878 N.E.2d 1252'], status: 200, clusters: [], start_index: 0, end_index: 15 }]));
  };
  const text = 'A, 576 U.S. 644. B, 878 N.E.2d 1252.';
  const found = await lookupCitations(text, { fetchImpl });
  assert.equal(call, 2);
  assert.deepEqual(found.map((f) => text.slice(f.start, f.end)), ['576 U.S. 644', '878 N.E.2d 1252']);
});

test('checkCitations without a token says so instead of passing silently', async () => {
  const saved = config.courtlistenerToken;
  config.courtlistenerToken = undefined;
  try {
    const r = await checkCitations(MOTION, { fetchImpl: fakeFetch() });
    assert.equal(r.check.status, 'unavailable');
    assert.match(r.check.message, /COURTLISTENER_API_TOKEN/);
  } finally {
    config.courtlistenerToken = saved;
  }
});

test('checkCitations reports a rejected token as failed', async () => {
  const saved = config.courtlistenerToken;
  config.courtlistenerToken = 'bad';
  try {
    const r = await checkCitations(MOTION, { fetchImpl: async () => new Response('{}', { status: 401 }) });
    assert.equal(r.check.status, 'failed');
    assert.match(r.check.message, /token/);
  } finally {
    config.courtlistenerToken = saved;
  }
});

test('linkCitations attaches a citation to the overlapping claim, or the one just before it', () => {
  const text = 'Rule says X. Smith v. Jones, 999 N.E.3d 1234 (Ind. 2024).\n\nOther claim.';
  const at = text.indexOf('999');
  const claims = [
    { id: 'c1', span: { start: 0, end: 12 } },
    { id: 'c2', span: { start: text.indexOf('Other'), end: text.length } },
  ];
  const cites = [{ id: 'cite1', span: { start: at, end: at + 15 }, claimIds: [] }];
  linkCitations(claims, cites, text);
  assert.deepEqual(cites[0].claimIds, ['c1']);
  assert.deepEqual(claims[0].citationIds, ['cite1']);
  assert.equal(claims[1].citationIds, undefined);
});

test('linkCitations flags the proposition even when the citation is its own claim', () => {
  const text = 'Weekends are automatic. Hartwell v. Hartwell, 212 N.E.3d 845 (Ind. 2023).';
  const at = text.indexOf('212');
  const claims = [
    { id: 'rule', span: { start: 0, end: 23 } },
    { id: 'cite', span: { start: 24, end: text.length } },
  ];
  const cites = [{ id: 'cite1', span: { start: at, end: at + 14 }, claimIds: [] }];
  linkCitations(claims, cites, text);
  assert.deepEqual(cites[0].claimIds.sort(), ['cite', 'rule']);
});

test('linkCitations does not hand a string cite to the previous citation', () => {
  const text = 'Rule. A v. B, 1 N.E.2d 2; C v. D, 3 N.E.2d 4.';
  const a = text.indexOf('1 N.E.2d 2');
  const c = text.indexOf('3 N.E.2d 4');
  const claims = [
    { id: 'rule', span: { start: 0, end: 5 } },
    { id: 'citeA', span: { start: 6, end: a + 10 } },
  ];
  const cites = [
    { id: 'cite1', span: { start: a, end: a + 10 }, claimIds: [] },
    { id: 'cite2', span: { start: c, end: c + 10 }, claimIds: [] },
  ];
  linkCitations(claims, cites, text);
  assert.deepEqual(cites[0].claimIds.sort(), ['citeA', 'rule']);
  assert.deepEqual(cites[1].claimIds, ['rule']);
});
