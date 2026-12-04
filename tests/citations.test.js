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
  actualJurisdiction,
  nameMatches,
  yearAfter,
  wrongYear,
  unrecognizedCitations,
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

test('a case labeled with the home court but reported elsewhere is red', () => {
  const text = 'In re Marriage of Burgess, 913 P.2d 473 (Ind. 1996).';
  const start = text.indexOf('913');
  const base = { citation: '913 P.2d 473', normalized_citations: ['913 P.2d 473'], status: 200, start, end: start + 12 };
  // Parallel citation to California's official reporter.
  const withParallel = describeCitation({ ...base, clusters: [{ case_name: 'In re Marriage of Burgess',
    citations: [{ volume: 13, reporter: 'Cal. 4th', page: '25' }, { volume: 913, reporter: 'P.2d', page: '473' }] }] }, text, 0, HOME);
  assert.equal(withParallel.jurisdiction, 'out_of_state');
  assert.equal(withParallel.wrongCourt, true);
  assert.equal(withParallel.highlight, 'red');
  assert.match(withParallel.headline, /13 Cal\. 4th 25/);
  // No parallel citations: the Pacific Reporter alone rules out Indiana.
  const regionalOnly = describeCitation({ ...base, clusters: [{ case_name: 'In re Marriage of Burgess' }] }, text, 0, HOME);
  assert.equal(regionalOnly.wrongCourt, true);
  assert.equal(regionalOnly.highlight, 'red');
});

test('an Indiana case in N.E. with no parallel citation keeps its home label', () => {
  const text = 'Baxendale v. Raich, 878 N.E.2d 1252 (Ind. 2008).';
  const start = text.indexOf('878');
  const c = describeCitation({ citation: '878 N.E.2d 1252', normalized_citations: ['878 N.E.2d 1252'], status: 200, start, end: start + 15,
    clusters: [{ case_name: 'Baxendale v. Raich', citations: [{ volume: 878, reporter: 'N.E.2d', page: '1252' }] }] }, text, 0, HOME);
  assert.equal(c.jurisdiction, 'home');
  assert.equal(c.highlight, 'none');
});

test('actualJurisdiction ignores non-state reporters, catches federal reporters, and tolerates abbr spelling', () => {
  // An Indiana case with only N.E.3d and a Westlaw cite is not out of state.
  assert.equal(actualJurisdiction([{ citations: [{ volume: 1, reporter: 'N.E.3d', page: '2' }, { volume: 2020, reporter: 'WL', page: '123' }] }], 'N.E.3d', HOME), null);
  assert.equal(actualJurisdiction([{ citations: [{ volume: 5, reporter: 'A.L.R.', page: '9' }] }], 'N.E.2d', HOME), null);
  // A federal reporter with no parallel cites.
  assert.equal(actualJurisdiction([{}], 'F.3d', HOME)?.jurisdiction, 'federal');
  // "Ind" without a period still matches Indiana's reporters and region.
  const loose = { name: 'Indiana', abbr: 'Ind' };
  assert.equal(actualJurisdiction([{ citations: [{ volume: 3, reporter: 'Ind. App.', page: '4' }] }], 'N.E.2d', loose)?.jurisdiction, 'home');
  assert.equal(actualJurisdiction([{}], 'N.E.2d', loose), null);
  assert.equal(jurisdictionOf({ court: 'Indep. Tribunal', reporter: '' }, HOME), 'out_of_state');
});

test('federal reporter labeled as a home-state court is red, and wrongCourt is always boolean', () => {
  const text = 'Doe v. Roe, 123 F.3d 456 (Ind. 2010).';
  const start = text.indexOf('123');
  const c = describeCitation({ citation: '123 F.3d 456', normalized_citations: ['123 F.3d 456'], status: 200, start, end: start + 12,
    clusters: [{ case_name: 'Doe v. Roe' }] }, text, 0, HOME);
  assert.equal(c.wrongCourt, true);
  assert.equal(c.highlight, 'red');
  assert.doesNotMatch(c.headline, /a Indiana/);
  const ok = describeCitation({ citation: '878 N.E.2d 1252', normalized_citations: ['878 N.E.2d 1252'], status: 200, start: 0, end: 15,
    clusters: [{ case_name: 'X' }] }, '878 N.E.2d 1252 (Ind. 2008).', 0, HOME);
  assert.equal(ok.wrongCourt, false);
});

test('a citation in a reporter CourtListener does not know is flagged, not skipped', async () => {
  const saved = config.courtlistenerToken;
  config.courtlistenerToken = 'test';
  const text = 'Custody is automatic. Doe v. Roe, 123 Fake Rptr. 456 (Ind. 2020). Also Kirk, 878 N.E.2d 1252 (Ind. 2008).';
  try {
    const r = await checkCitations(text, { fetchImpl: fakeFetch() });
    const fake = r.citations.find((c) => c.citation === '123 Fake Rptr. 456');
    assert.ok(fake, 'the invented reporter is reported');
    assert.equal(fake.status, 'unknown_reporter');
    assert.equal(fake.highlight, 'yellow');
    assert.match(fake.headline, /may be invented/);
    assert.equal(text.slice(fake.span.start, fake.span.end), '123 Fake Rptr. 456');
    // Ids follow the order in the motion.
    assert.deepEqual(r.citations.map((c) => c.id), ['cite1', 'cite2']);
    assert.equal(r.citations[0], fake);
  } finally {
    config.courtlistenerToken = saved;
  }
});

test('addresses, amounts and dates are not mistaken for unrecognized citations', () => {
  const text = [
    'Petitioner lives at 12 Elm Street 46802 and earned 4500 dollars in 2024 across 3 jobs.',
    'In 2024 Petitioner moved 3 times (see Exhibit A, June 2024).',
    'Respondent paid 300 Dollars 12 times (2023).',
  ].join('\n');
  assert.deepEqual(unrecognizedCitations(text, []), []);
});

test('an unrecognized citation counts with only a case name, or only a court parenthetical', () => {
  const named = 'Doe v. Roe, 12 Made Up. 34.';
  assert.equal(unrecognizedCitations(named, []).length, 1);
  const pinned = 'See 12 Made Up. 34, 36 (Ind. Ct. App. 2019).';
  assert.equal(unrecognizedCitations(pinned, []).length, 1);
  const bare = 'See 12 Made Up. 34.';
  assert.equal(unrecognizedCitations(bare, []).length, 0);
});

test('a wrong-court flag says in plain words what the case is', () => {
  const entry = (cite, citations, text) => ({
    citation: cite, normalized_citations: [cite], status: 200,
    start: text.indexOf(cite), end: text.indexOf(cite) + cite.length,
    clusters: [{ case_name: 'Doe v. Roe', citations }],
  });
  const cal = 'Doe v. Roe, 913 P.2d 473 (Ind. 1996).';
  const a = describeCitation(entry('913 P.2d 473', [{ volume: 13, reporter: 'Cal. 4th', page: '25' }], cal), cal, 0, HOME);
  assert.equal(a.highlight, 'red');
  assert.match(a.headline, /labels it an Indiana case \(Ind\.\), but it is a California case \(also reported at 13 Cal\. 4th 25\)\./);

  const us = 'Doe v. Roe, 576 U.S. 644 (Ind. 2015).';
  const b = describeCitation(entry('576 U.S. 644', [{ volume: 135, reporter: 'S. Ct.', page: '2584' }], us), us, 0, HOME);
  assert.match(b.headline, /but it is a U\.S\. Supreme Court case\./);

  const bare = 'Doe v. Roe, 1 So. 3d 2 (Ind. 2010).';
  const c = describeCitation(entry('1 So. 3d 2', [], bare), bare, 0, HOME);
  assert.match(c.headline, /but it is from another state: the Southern Reporter \(So\. 3d\) does not publish Indiana cases\./);
});

test('a citation broken across lines is sent on one line, and positions still map back', async () => {
  const text = 'Deference applies. Baxendale v. Raich, 878 N.E.2d\n1252 (Ind. 2008).';
  const seen = [];
  const found = await lookupCitations(text, { fetchImpl: fakeFetch({ seen }) });
  assert.ok(seen[0].text.includes('878 N.E.2d 1252'));
  assert.equal(found.length, 1);
  assert.equal(text.slice(found[0].start, found[0].end), '878 N.E.2d\n1252');
});

test('wrong year: yellow when off by more than one year, allowed within one', () => {
  const entry = (text) => {
    const start = text.indexOf('770');
    return { citation: '770 N.E.2d 304', normalized_citations: ['770 N.E.2d 304'], status: 200, start, end: start + 14,
      clusters: [{ case_name: 'Kirk v. Kirk', date_filed: '2002-06-20', citations: [{ volume: 2002, reporter: 'Ind. LEXIS', page: '518' }] }] };
  };
  const off = 'Kirk v. Kirk, 770 N.E.2d 304 (Ind. 1985).';
  const c = describeCitation(entry(off), off, 0, HOME);
  assert.equal(c.highlight, 'yellow');
  assert.deepEqual(c.wrongYear, { cited: 1985, decided: 2002 });
  assert.match(c.headline, /year as 1985, but the case was decided in 2002/);

  const near = 'Kirk v. Kirk, 770 N.E.2d 304 (Ind. 2003).';
  assert.equal(describeCitation(entry(near), near, 0, HOME).highlight, 'none');
  const right = 'Kirk v. Kirk, 770 N.E.2d 304, 306 (Ind. 2002).';
  assert.equal(describeCitation(entry(right), right, 0, HOME).wrongYear, null);
});

test('wrong year: skipped for approximate dates, missing years, and misnamed cases', () => {
  assert.equal(wrongYear('X, 1 N.E.2d 2 (Ind. 1950).', 13, { date_filed: '2002-01-01', date_filed_is_approximate: true }), null);
  assert.equal(wrongYear('X, 1 N.E.2d 2.', 13, { date_filed: '2002-01-01' }), null);
  assert.equal(yearAfter('X, 1 N.E.2d 2, 5 (Ind. Ct. App. 2019).', 13), 2019);
  const text = 'Smith v. Jones, 770 N.E.2d 304 (Ind. 1985).';
  const start = text.indexOf('770');
  const c = describeCitation({ citation: '770 N.E.2d 304', normalized_citations: ['770 N.E.2d 304'], status: 200, start, end: start + 14,
    clusters: [{ case_name: 'Kirk v. Kirk', date_filed: '2002-06-20' }] }, text, 0, HOME);
  assert.equal(c.highlight, 'red'); // wrong case name is the bigger problem
  assert.equal(c.wrongYear, null);
});
