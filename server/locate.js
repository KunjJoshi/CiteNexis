// Finds where a quoted claim sits in the motion text, tolerating the small differences
// a model introduces when copying (curly quotes, dashes, line breaks, case).

const FOLD = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'",
  '“': '"', '”': '"', '„': '"', '‟': '"',
  '–': '-', '—': '-', '−': '-', ' ': ' ', '­': '',
};

/** Normalize text and keep a map from each normalized char back to the original index. */
export function normalizeWithMap(text, { dropSpaces = false } = {}) {
  let out = '';
  const map = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    let ch = FOLD[text[i]] ?? text[i];
    if (ch === '') continue;
    if (/\s/.test(ch)) {
      if (lastSpace || dropSpaces) continue;
      ch = ' ';
      lastSpace = true;
    } else {
      lastSpace = false;
      ch = ch.toLowerCase();
    }
    out += ch;
    map.push(i);
  }
  if (out.endsWith(' ')) {
    out = out.slice(0, -1);
    map.pop();
  }
  return { text: out, map };
}

function normalize(s) {
  return normalizeWithMap(s).text;
}

function spanFromNormalized(norm, start, length, original) {
  const from = norm.map[start];
  const to = norm.map[start + length - 1] + 1;
  return { start: from, end: to, text: original.slice(from, to) };
}

const WORD = /[a-z0-9§]+(?:['.][a-z0-9]+)*/g;

function words(s) {
  const out = [];
  for (const m of s.matchAll(WORD)) out.push({ w: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/**
 * Best window of the document's words whose bag-of-words overlaps the quote most.
 * Linear-time sliding window over word counts.
 */
function fuzzyWindow(norm, quoteNorm, minOverlap) {
  const q = words(quoteNorm).map((x) => x.w);
  if (q.length < 4) return null;
  const doc = words(norm.text);
  const n = q.length;
  if (doc.length < n) return null;

  const need = new Map();
  for (const w of q) need.set(w, (need.get(w) ?? 0) + 1);
  const have = new Map();
  let matched = 0;
  const add = (w) => {
    const h = (have.get(w) ?? 0) + 1;
    have.set(w, h);
    if (h <= (need.get(w) ?? 0)) matched++;
  };
  const remove = (w) => {
    const h = have.get(w);
    if (h <= (need.get(w) ?? 0)) matched--;
    have.set(w, h - 1);
  };

  let best = { score: 0, at: -1 };
  for (let i = 0; i < doc.length; i++) {
    add(doc[i].w);
    if (i >= n) remove(doc[i - n].w);
    if (i >= n - 1) {
      const score = matched / n;
      if (score > best.score) best = { score, at: i - n + 1 };
    }
  }
  if (best.score < minOverlap) return null;

  // Trim window edges that are not in the quote.
  let a = best.at;
  let b = best.at + n - 1;
  while (a < b && !need.has(doc[a].w)) a++;
  while (b > a && !need.has(doc[b].w)) b--;
  return { start: doc[a].start, length: doc[b].end - doc[a].start, score: best.score };
}

/**
 * @param {string} text  the full motion text
 * @param {string} quote the model's verbatim quote
 * @param {number} from  preferred search start (claims arrive in document order)
 * @returns {{ start: number, end: number, text: string, match: 'exact'|'normalized'|'fuzzy' } | null}
 */
export function locateQuote(text, quote, from = 0, norm = normalizeWithMap(text)) {
  const trimmed = quote.trim().replace(/^["'“‘]+|["'”’]+$/g, '').trim();
  if (!trimmed) return null;

  const exact = text.indexOf(trimmed, from);
  const exactAny = exact === -1 ? text.indexOf(trimmed) : exact;
  if (exactAny !== -1) {
    return { start: exactAny, end: exactAny + trimmed.length, text: trimmed, match: 'exact' };
  }

  const qn = normalize(trimmed);
  const normFrom = Math.max(0, norm.map.findIndex((i) => i >= from));
  let at = norm.text.indexOf(qn, normFrom);
  if (at === -1) at = norm.text.indexOf(qn);
  if (at !== -1) return { ...spanFromNormalized(norm, at, qn.length, text), match: 'normalized' };

  // Model may have dropped an ellipsis or a pin cite: match on the longest leading part.
  for (const piece of trimmed.split(/\s*(?:\.\.\.|…|\[[^\]]*\])\s*/).filter((p) => p.length >= 25)) {
    const pn = normalize(piece);
    const pAt = norm.text.indexOf(pn);
    if (pAt !== -1) return { ...spanFromNormalized(norm, pAt, pn.length, text), match: 'normalized' };
  }

  // PDFs sometimes break words across lines ("prejudic\ne"): compare with all whitespace removed.
  const tight = normalizeWithMap(text, { dropSpaces: true });
  const qt = normalizeWithMap(trimmed, { dropSpaces: true }).text;
  const tAt = qt.length >= 12 ? tight.text.indexOf(qt) : -1;
  if (tAt !== -1) return { ...spanFromNormalized(tight, tAt, qt.length, text), match: 'normalized' };

  const fuzzy = fuzzyWindow(norm, qn, 0.75);
  if (fuzzy) return { ...spanFromNormalized(norm, fuzzy.start, fuzzy.length, text), match: 'fuzzy' };
  return null;
}
