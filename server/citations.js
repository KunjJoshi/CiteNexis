// Case-citation check: does each case the motion cites exist, and is it from this state's courts?
//
// Uses CourtListener's Citation Lookup API (https://wiki.free.law/c/courtlistener/help/api/rest/v4/citation-lookup),
// which matches reporter citations like "878 N.E.2d 1252" against its case-law database. It does not look up
// statutes or court rules; those are checked against the guideline library instead.
//
// Privacy: family filings name children and finances, so the motion itself is never sent. Only the
// citation-shaped snippets ("878 N.E.2d 1252") go to CourtListener. The court parenthetical and the case
// name around each citation are read from the motion here, locally.
import { config } from './config.js';

const ENDPOINT = 'https://www.courtlistener.com/api/rest/v4/citation-lookup/';
const SITE = 'https://www.courtlistener.com';
const MAX_TEXT = 60000; // the API refuses text over 64,000 characters
const MAX_WAIT_MS = 65000; // longest we wait out a rate limit (the limit is 60 citations per minute)

// volume, reporter, page: "576 U.S. 644", "878 N.E.2d 1252", "1 Handy 150", "123 F. App'x 45"
const CANDIDATE = /\b\d{1,4}\s+[A-Z][A-Za-z0-9.'’& ]{0,30}?\s+\d{1,6}\b/g;

const STATUS = { 200: 'found', 300: 'ambiguous', 400: 'unknown_reporter', 404: 'not_found', 429: 'not_checked' };

export const citationCheckEnabled = () => Boolean(config.courtlistenerToken);

/** The citation-shaped snippets in the motion, joined into one short text, with where each came from. */
export function candidateText(text) {
  const parts = [];
  let joined = '';
  for (const m of text.matchAll(CANDIDATE)) {
    if (joined) joined += '; ';
    parts.push({ at: joined.length, from: m.index, length: m[0].length });
    joined += m[0];
  }
  return { joined, parts };
}

/** Map a position in the joined snippet text back to the motion. */
function toMotion(parts, pos) {
  let part = parts[0];
  for (const p of parts) if (p.at <= pos) part = p;
  return part ? part.from + Math.min(pos - part.at, part.length) : pos;
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error('aborted'));
    }, { once: true });
  });

/** POST one block of text, waiting out a rate limit once. Returns the API's array of citations. */
async function post(text, { fetchImpl, signal }) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Token ${config.courtlistenerToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ text }).toString(),
      signal,
    });
    if (res.status === 429 && attempt === 0) {
      const body = await res.json().catch(() => ({}));
      // The docs spell this key "wait_util"; accept the likely intended spelling too.
      const until = Date.parse(body.wait_util ?? body.wait_until ?? '');
      const wait = Number.isFinite(until) ? until - Date.now() : MAX_WAIT_MS;
      if (wait > MAX_WAIT_MS) throw new Error('CourtListener rate limit reached (60 citations per minute). Try again in a few minutes.');
      await sleep(Math.max(wait, 1000), signal);
      continue;
    }
    if (res.status === 401 || res.status === 403) throw new Error('CourtListener rejected the API token. Check COURTLISTENER_API_TOKEN in .env.');
    if (!res.ok) throw new Error(`CourtListener lookup failed (HTTP ${res.status}).`);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('Unexpected response from CourtListener.');
    return data;
  }
}

/** Look up every case citation in `text`. Returns raw API entries with start/end in motion coordinates. */
export async function lookupCitations(text, { fetchImpl = fetch, signal } = {}) {
  const { joined, parts } = candidateText(text);
  const found = [];
  let from = 0;
  while (from < joined.length) {
    let to = Math.min(joined.length, from + MAX_TEXT);
    if (to < joined.length) to = Math.max(from + 1, joined.lastIndexOf('; ', to));
    const block = joined.slice(from, to);
    const entries = await post(block, { fetchImpl, signal });
    // Past 250 citations per request the API returns status 429 per citation: resume from the first of those.
    const cut = entries.find((e) => e.status === 429);
    for (const e of entries) {
      if (e.status === 429) continue;
      found.push({ ...e, start: toMotion(parts, from + e.start_index), end: toMotion(parts, from + e.end_index) });
    }
    from = cut ? from + cut.start_index : to;
  }
  return found;
}

// ---- reading each citation in context (all local) ------------------------------------

const FEDERAL_REPORTER = /^(U\.\s?S\.|S\.\s?Ct\.|L\.\s?Ed\.|F\.|F\.\s?Supp\.|F\.\s?App'x|B\.R\.|Fed\.\s?Cl\.)/;
const FEDERAL_COURT = /(\bCir\.|^[A-Z]\.\s?D\.|\bD\.\s?[A-Z]|Fed\.\s?Cl\.|Bankr\.|^U\.\s?S\.)/;

/** The court in the parenthetical after a citation: "(Ind. Ct. App. 2019)" -> "Ind. Ct. App." ("" for none, e.g. "(2015)"). */
export function courtAfter(text, end) {
  const m = text.slice(end, end + 120).match(/^[^()\n]{0,40}?\(([^()]*?)\s*\d{4}\)/);
  return m ? m[1].replace(/,\s*$/, '').trim() : null;
}

function reporterOf(normalized) {
  const m = normalized?.match(/^\d+\s+(.+?)\s+\d+$/);
  return m ? m[1] : '';
}

/** "W. Va." -> "wva": compare abbreviations without caring about spacing, periods, or case. */
const squash = (s) => (s ?? '').toLowerCase().replace(/[\s.]/g, '');
/** Does `s` (a court or reporter) start with the state abbreviation `abbr`, as a whole word? */
function startsWithState(s, abbr) {
  const a = squash(abbr);
  if (!s || !a) return false;
  let got = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/[\s.]/.test(ch)) continue;
    got += ch.toLowerCase();
    if (got === a) return !/[a-z]/i.test(s[i + 1] ?? ''); // whole word: "Ind. App." yes, "Indep." no
    if (!a.startsWith(got)) return false;
  }
  return false;
}

/** home | federal | out_of_state | unknown */
export function jurisdictionOf({ court, reporter }, home = config.homeJurisdiction) {
  const startsHome = (s) => startsWithState(s, home.abbr);
  if (startsHome(court) || startsHome(reporter)) return 'home';
  if (FEDERAL_REPORTER.test(reporter) || (court && FEDERAL_COURT.test(court))) return 'federal';
  if (court) return 'out_of_state';
  return 'unknown';
}

// Regional reporters and the states whose cases they print. A state's cases never appear in another region's
// reporter, so "913 P.2d 473 (Ind. 1996)" cannot be an Indiana case.
const REGIONAL = {
  'A.': ['Conn.', 'Del.', 'D.C.', 'Me.', 'Md.', 'N.H.', 'N.J.', 'Pa.', 'R.I.', 'Vt.'],
  'N.E.': ['Ill.', 'Ind.', 'Mass.', 'N.Y.', 'Ohio'],
  'N.W.': ['Iowa', 'Mich.', 'Minn.', 'Neb.', 'N.D.', 'S.D.', 'Wis.'],
  'P.': ['Alaska', 'Ariz.', 'Cal.', 'Colo.', 'Haw.', 'Idaho', 'Kan.', 'Mont.', 'Nev.', 'N.M.', 'Okla.', 'Or.', 'Utah', 'Wash.', 'Wyo.'],
  'S.E.': ['Ga.', 'N.C.', 'S.C.', 'Va.', 'W. Va.'],
  'S.W.': ['Ark.', 'Ky.', 'Mo.', 'Tenn.', 'Tex.'],
  'So.': ['Ala.', 'Fla.', 'La.', 'Miss.'],
};
const STATES = Object.values(REGIONAL).flat();
/** "P.2d" -> "P.", "So. 3d" -> "So.", "Cal. 4th" -> null */
function regionalFamily(reporter) {
  const m = (reporter ?? '').replace(/\s+/g, ' ').match(/^(A\.|N\.\s?E\.|N\.\s?W\.|P\.|S\.\s?E\.|S\.\s?W\.|So\.)\s?(\d+(d|th|st|nd|rd))?$/);
  return m ? m[1].replace(/\s/g, '') : null;
}

/**
 * Where the case really comes from, judged by CourtListener's record rather than the motion's parenthetical.
 * Uses the case's parallel citations (e.g. Burgess is also "13 Cal. 4th 25") and the regional reporter.
 * Returns { jurisdiction, evidence } or null when the record can't tell.
 */
export function actualJurisdiction(clusters, reporter, home = config.homeJurisdiction) {
  const startsHome = (s) => startsWithState(s, home.abbr);
  const cites = (clusters?.[0]?.citations ?? [])
    .filter((c) => c?.reporter)
    .map((c) => ({ reporter: c.reporter, text: [c.volume, c.reporter, c.page].filter(Boolean).join(' ') }));
  const homeCite = cites.find((c) => startsHome(c.reporter));
  if (homeCite) return { jurisdiction: 'home', evidence: homeCite.text };
  const stateCite = cites.find((c) => STATES.some((st) => startsWithState(c.reporter, st)));
  if (stateCite) return { jurisdiction: 'out_of_state', evidence: stateCite.text };
  const fedCite = cites.find((c) => FEDERAL_REPORTER.test(c.reporter));
  if (fedCite) return { jurisdiction: 'federal', evidence: fedCite.text };
  if (FEDERAL_REPORTER.test(reporter)) return { jurisdiction: 'federal', evidence: `${reporter}, a federal reporter` };
  const family = regionalFamily(reporter);
  if (family && !(REGIONAL[family] ?? []).some((st) => squash(st) === squash(home.abbr))) {
    return { jurisdiction: 'out_of_state', evidence: `${reporter}, which does not report ${home.name} cases` };
  }
  return null;
}

const STOP = new Set(['the', 'of', 'in', 're', 'v', 'vs', 'and', 'state', 'people', 'matter', 'marriage', 'estate', 'ex', 'rel', 'inc', 'llc', 'co', 'corp', 'et', 'al', 'united', 'states', 'city', 'county']);
const words = (s) => (s.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !STOP.has(w));

/**
 * Does the motion name the case the citation actually points to? A fabricated citation often borrows a
 * real volume and page from an unrelated case. True if a distinctive word of a matching case name appears
 * shortly before the citation; null if the motion gives no case name there (e.g. a short cite).
 */
export function nameMatches(text, start, caseNames) {
  const before = text.slice(Math.max(0, start - 160), start);
  const named = before.match(/([A-Z][\w.'’&-]*(?:\s+[\w.'’&-]+){0,8}?\s+v\.?\s+[\w.'’&-]+(?:\s+[\w.'’&-]+){0,6})[,\s]*$/)
    ?? before.match(/((?:In re|Matter of|Ex parte)\s+[\w.'’&-]+(?:\s+[\w.'’&-]+){0,6})[,\s]*$/i);
  if (!named) return null;
  const inMotion = new Set(words(named[1]));
  return caseNames.some((n) => words(n).some((w) => inMotion.has(w)));
}

const SEVERITY = { none: 0, yellow: 2, red: 3 };
export const worse = (a, b) => ((SEVERITY[b] ?? 0) > (SEVERITY[a] ?? 0) ? b : a);

/** Turn one API entry into what the judge sees. */
export function describeCitation(entry, text, i, home = config.homeJurisdiction) {
  const status = STATUS[entry.status] ?? 'not_checked';
  const normalized = entry.normalized_citations?.[0] ?? entry.citation;
  const court = courtAfter(text, entry.end);
  const cases = (entry.clusters ?? []).slice(0, 5).map((c) => ({
    name: c.case_name || c.case_name_full || c.case_name_short || 'Unnamed case',
    url: c.absolute_url ? new URL(c.absolute_url, SITE).href : null,
    date: c.date_filed ?? null,
  }));
  const claimed = status === 'found' || status === 'ambiguous' || court
    ? jurisdictionOf({ court: court ?? '', reporter: reporterOf(normalized) }, home)
    : 'unknown';
  // Trust the record over the motion: a motion can label any case "(Ind.)".
  const actual = status === 'found' ? actualJurisdiction(entry.clusters, reporterOf(normalized), home) : null;
  const jurisdiction = actual?.jurisdiction ?? claimed;
  const wrongCourt = Boolean(claimed === 'home' && actual && actual.jurisdiction !== 'home');
  const nameOk = status === 'found' ? nameMatches(text, entry.start, cases.map((c) => c.name)) : null;

  let highlight = 'none';
  let headline;
  if (status === 'not_found') {
    highlight = 'red';
    headline = `No case at ${normalized} in CourtListener. The citation may not exist.`;
  } else if (status === 'unknown_reporter') {
    highlight = 'yellow';
    headline = `"${entry.citation}" is not a recognized case reporter.`;
  } else if (status === 'not_checked') {
    highlight = 'yellow';
    headline = `${normalized} could not be checked.`;
  } else if (status === 'found' && nameOk === false) {
    highlight = 'red';
    headline = `${normalized} is ${cases[0]?.name}, not the case the motion names.`;
  } else if (status === 'ambiguous') {
    headline = `${normalized} matches ${cases.length} cases; confirm which is meant.`;
  } else {
    headline = `${normalized} is ${cases[0]?.name ?? 'a real case'}.`;
  }
  if (wrongCourt) {
    highlight = 'red';
    headline += ` The motion labels it ${home.name} authority (${court}), but it is not from ${home.name}: ${actual.evidence}.`;
  } else if (jurisdiction === 'out_of_state' && highlight !== 'red') {
    highlight = 'yellow';
    headline += ` Out-of-state authority (${court || actual?.evidence}), not binding in ${home.name} courts.`;
  }
  return {
    id: `cite${i + 1}`,
    kind: 'citation',
    citation: entry.citation,
    normalized,
    span: { start: entry.start, end: entry.end },
    status,
    court,
    jurisdiction,
    wrongCourt,
    nameMatches: nameOk,
    cases,
    headline,
    highlight,
    claimIds: [],
  };
}

/**
 * Check every case citation in the motion. Never throws: on failure returns { check: { status: 'failed', message } }.
 * @returns {Promise<{ check: { status: 'complete'|'unavailable'|'failed'|'cancelled', message?: string }, citations: object[] }>}
 */
export async function checkCitations(text, { fetchImpl, signal } = {}) {
  if (!citationCheckEnabled()) {
    return {
      check: {
        status: 'unavailable',
        message: 'Case citations were not checked. Add a free CourtListener API token as COURTLISTENER_API_TOKEN in .env and restart the server.',
      },
      citations: [],
    };
  }
  try {
    const entries = await lookupCitations(text, { fetchImpl, signal });
    return { check: { status: 'complete' }, citations: entries.map((e, i) => describeCitation(e, text, i)) };
  } catch (err) {
    if (signal?.aborted) return { check: { status: 'cancelled' }, citations: [] };
    return { check: { status: 'failed', message: `Case citations were not checked: ${err.message}` }, citations: [] };
  }
}

/**
 * Link each citation to the claims it supports: those whose quoted span overlaps it, and also the claim that
 * ends just before it in the same paragraph. A citation backs the sentence before it, and models often split
 * "Rule X. Case, 1 N.E.3d 2." into a claim for the rule and a separate claim for the citation: a fake case
 * should flag the rule it was cited for, not only the bare citation.
 */
export function linkCitations(claims, citations, text) {
  const located = claims.filter((c) => c.span);
  const overlaps = (c, s) => s.start < c.span.end && s.end > c.span.start;
  for (const cite of citations) {
    const linked = located.filter((c) => overlaps(c, cite.span));
    const before = located
      .filter((c) => c.span.end <= cite.span.start && !linked.includes(c))
      .filter((c) => cite.span.start - c.span.end <= 200 && !/\n\s*\n/.test(text.slice(c.span.end, cite.span.start)))
      // In a string cite ("A, 1 N.E.2d 2; B, 3 N.E.2d 4") the claim just before B is A's citation, not the proposition.
      .filter((c) => !citations.some((other) => other !== cite && overlaps(c, other.span)))
      .sort((a, b) => b.span.end - a.span.end);
    linked.push(...before.slice(0, 1));
    for (const claim of linked) {
      cite.claimIds.push(claim.id);
      (claim.citationIds ??= []).push(cite.id);
    }
  }
}
