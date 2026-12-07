// Guideline library: an embedded LanceDB vector database plus a small JSON catalog of documents.
// Search is hybrid: vector similarity merged with full-text (BM25) by reciprocal rank fusion,
// so exact citations like "Rule 12(b)(6)" are found even when embeddings miss them.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as lancedb from '@lancedb/lancedb';
import { config } from './config.js';
import { embed, embeddingSpace } from './embeddings.js';
import { chunkPages } from './chunk.js';

const DB_DIR = path.join(config.dataDir, 'lancedb');
const CATALOG = path.join(config.dataDir, 'guidelines.json');
const TABLE = `guidelines_${embeddingSpace.replace(/[^a-zA-Z0-9]+/g, '_')}`;

let dbPromise;
let tablePromise;
let ftsReady = false;

function db() {
  dbPromise ??= lancedb.connect(DB_DIR);
  return dbPromise;
}

async function table() {
  if (!tablePromise) {
    tablePromise = (async () => {
      const conn = await db();
      const names = await conn.tableNames();
      if (!names.includes(TABLE)) return null;
      const t = await conn.openTable(TABLE);
      ftsReady = (await t.listIndices()).some((ix) => ix.columns.includes('text'));
      return t;
    })();
  }
  return tablePromise;
}

async function rebuildTextIndex(t) {
  try {
    await t.createIndex('text', { config: lancedb.Index.fts(), replace: true });
    ftsReady = true;
  } catch (err) {
    ftsReady = false;
    console.warn('Full-text index unavailable; using vector search only.', err.message);
  }
}

// ---- catalog -------------------------------------------------------------

function readCatalog() {
  try {
    return JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  } catch {
    return [];
  }
}

function writeCatalog(docs) {
  fs.writeFileSync(CATALOG, JSON.stringify(docs, null, 2));
}

export function listGuidelines() {
  return readCatalog().filter((d) => d.embeddingSpace === embeddingSpace);
}

// ---- writes --------------------------------------------------------------

/** The text embedded for a passage: its heading along with the text, so short passages keep their context. */
export const passageText = (c) => (c.heading ? `${c.heading}\n${c.text}` : c.text);

/**
 * Add a guideline to the library. `chunks` and `vectors` may be given already made (the built-in
 * sample guidelines ship with them), so nothing has to be embedded.
 */
export async function addGuideline({ name, title, pages, chunks, vectors, sample = false, characters }) {
  const docId = crypto.randomUUID();
  chunks ??= chunkPages(pages, { size: config.chunkSize, overlap: config.chunkOverlap });
  if (!chunks.length) throw new Error(`"${name}" contains no text to index.`);
  vectors ??= await embed(chunks.map(passageText), 'document');

  const rows = chunks.map((c, i) => ({
    id: `${docId}:${i}`,
    doc_id: docId,
    doc_name: title || name,
    chunk_index: i,
    page: c.page,
    heading: c.heading,
    text: c.text,
    vector: vectors[i],
  }));

  const conn = await db();
  let t = await table();
  if (t) {
    await t.add(rows);
  } else {
    t = await conn.createTable(TABLE, rows);
    tablePromise = Promise.resolve(t);
  }
  await rebuildTextIndex(t);

  const entry = {
    id: docId,
    name,
    title: title || name,
    pages: Array.isArray(pages) ? pages.length : pages,
    chunks: rows.length,
    characters: characters ?? pages.reduce((n, p) => n + p.length, 0),
    embeddingSpace,
    ...(sample ? { sample: true } : {}),
    addedAt: new Date().toISOString(),
  };
  writeCatalog([...readCatalog(), entry]);
  return entry;
}

export async function deleteGuideline(docId) {
  const docs = readCatalog();
  if (!docs.some((d) => d.id === docId)) return false;
  const t = await table();
  if (t) {
    await t.delete(`doc_id = '${docId.replace(/'/g, "''")}'`);
    await rebuildTextIndex(t);
  }
  writeCatalog(docs.filter((d) => d.id !== docId));
  return true;
}

// ---- search --------------------------------------------------------------

const RRF_K = 60;
const COLUMNS = ['id', 'doc_id', 'doc_name', 'page', 'heading', 'text'];

/**
 * Hybrid search for several queries at once. Returns passages ranked by fused score,
 * each annotated with which queries found it.
 */
export async function search(queries, { perQuery = config.passagesPerQuery, limit = config.maxPassagesPerClaim } = {}) {
  const t = await table();
  if (!t || !queries.length) return [];
  try {
    return await hybridSearch(t, queries, perQuery, limit);
  } catch (err) {
    console.error('Guideline search failed:', err);
    throw new Error('The guideline index could not be read. It may be damaged: remove and re-add the guidelines, or delete the data/lancedb folder and upload them again.');
  }
}

async function hybridSearch(t, queries, perQuery, limit) {
  const vectors = await embed(queries, 'query');
  const fused = new Map();
  const credit = (row, rank, query) => {
    const hit = fused.get(row.id) ?? { ...pick(row), score: 0, matchedQueries: new Set() };
    hit.score += 1 / (RRF_K + rank);
    hit.matchedQueries.add(query);
    fused.set(row.id, hit);
  };

  await Promise.all(
    queries.map(async (q, qi) => {
      // _distance and _score are unused (results are fused by rank) but must be selected explicitly, or LanceDB
      // prints a deprecation warning on every search.
      const vec = await t.search(vectors[qi]).select([...COLUMNS, '_distance']).limit(perQuery).toArray();
      vec.forEach((row, rank) => credit(row, rank, q));
      if (ftsReady) {
        try {
          const fts = await t.search(q, 'fts', 'text').select([...COLUMNS, '_score']).limit(perQuery).toArray();
          fts.forEach((row, rank) => credit(row, rank, q));
        } catch {
          // Queries with unusual punctuation can fail to parse; vector results still stand.
        }
      }
    }),
  );

  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((h) => ({ ...h, matchedQueries: [...h.matchedQueries] }));
}

function pick(row) {
  return {
    id: row.id,
    docId: row.doc_id,
    docName: row.doc_name,
    page: row.page,
    heading: row.heading,
    text: row.text,
  };
}
