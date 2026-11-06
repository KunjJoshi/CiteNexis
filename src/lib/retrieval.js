// Lightweight retrieval (BM25) over page chunks and the built-in guide.
// Small enough to run on every question with no index to maintain.

const STOPWORDS = new Set(('a an and are as at be but by can do does for from has have how i if in into is it its ' +
  'me my of on or our so that the their then there these this to was we what when where which who why will with ' +
  'you your yours am im i\'m should would could just about were been being did').split(' '));

// Tenants rarely use court words. Map everyday words to what the page likely says.
const SYNONYMS = {
  repair: ['habitability', 'condition', 'maintenance'],
  mold: ['habitability', 'condition'],
  fix: ['repair'],
  fee: ['waiver', 'cost', 'payment'],
  pay: ['fee', 'payment'],
  afford: ['fee', 'waiver'],
  money: ['fee', 'payment'],
  respond: ['answer', 'response'],
  answer: ['response'],
  upload: ['attach', 'attachment', 'document', 'file'],
  attach: ['upload', 'attachment', 'document'],
  photo: ['exhibit', 'evidence', 'image', 'attachment'],
  picture: ['photo', 'exhibit', 'evidence'],
  proof: ['evidence', 'exhibit'],
  deadline: ['due', 'days', 'date', 'time'],
  late: ['deadline', 'default'],
  landlord: ['plaintiff', 'petitioner'],
  me: ['defendant', 'respondent'],
  tenant: ['defendant', 'respondent'],
  kick: ['evict', 'eviction'],
  evict: ['eviction', 'unlawful', 'detainer'],
  sign: ['signature'],
  reject: ['rejection', 'rejected', 'error'],
  wrong: ['error', 'invalid'],
  error: ['invalid', 'required'],
  lawyer: ['legal', 'attorney', 'aid'],
  help: ['legal', 'aid', 'self'],
  type: ['filing', 'document'],
  pdf: ['file', 'document', 'format'],
  big: ['size', 'large', 'mb'],
  size: ['mb', 'large'],
};

export function stem(word) {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .map(stem);
}

export function expandQuery(tokens) {
  const expanded = new Map();
  for (const token of tokens) {
    expanded.set(token, Math.max(expanded.get(token) || 0, 1));
    for (const synonym of SYNONYMS[token] || []) {
      const stemmed = stem(synonym);
      expanded.set(stemmed, Math.max(expanded.get(stemmed) || 0, 0.5));
    }
  }
  return expanded; // token -> weight
}

/**
 * Rank chunks for a query with BM25. Each chunk: { id, heading, text, kind, source }.
 * Returns the top `k` chunks with a `score`, best first. `minRelative` (0..1)
 * drops chunks scoring below that fraction of the best match.
 */
export function rankChunks(query, chunks, { k = 6, k1 = 1.4, b = 0.75, minRelative = 0 } = {}) {
  if (!chunks.length) return [];
  const queryWeights = expandQuery(tokenize(query));
  if (!queryWeights.size) return [];

  const docs = chunks.map((chunk) => {
    // Headings count twice: they say what a section is about.
    const tokens = [...tokenize(chunk.heading), ...tokenize(chunk.heading), ...tokenize(chunk.text)];
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { chunk, tf, length: tokens.length };
  });

  const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / docs.length || 1;
  const docFreq = new Map();
  for (const doc of docs) for (const term of doc.tf.keys()) docFreq.set(term, (docFreq.get(term) || 0) + 1);

  const scored = docs.map((doc) => {
    let score = 0;
    for (const [term, weight] of queryWeights) {
      const freq = doc.tf.get(term);
      if (!freq) continue;
      const df = docFreq.get(term);
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      score += weight * idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * doc.length) / avgLength)));
    }
    if (doc.chunk.kind === 'error' && score > 0) score *= 1.5;
    return { ...doc.chunk, score };
  });

  const ranked = scored.filter((c) => c.score > 0).sort((a, b2) => b2.score - a.score);
  // Drop weak matches that only share a common word with the question.
  const cutoff = (ranked[0]?.score || 0) * minRelative;
  return ranked.filter((c) => c.score >= cutoff).slice(0, k);
}
