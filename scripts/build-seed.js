// Builds seed/sample-guidelines.json: the sample guidelines split into passages and embedded, so a fresh
// server can load them without running the embedding model (see server/samples.js).
//
//   npm run build-seed                               vectors for the default local model (fp32)
//   LOCAL_EMBEDDING_DTYPE=q8 npm run build-seed       adds vectors for the quantized model Render uses
//
// Each run keeps the vectors already in the file for other models. Run it again after editing a sample.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { chunkPages } from '../server/chunk.js';
import { embed, embeddingSpace } from '../server/embeddings.js';
import { extractDocument } from '../server/extract.js';
import { passageText } from '../server/vectorstore.js';
import { SEED_FILE } from '../server/samples.js';

const FILES = ['ashford-local-rules.txt', 'ashford-family-court-rules.txt'];
const round = (v) => v.map((x) => Math.round(x * 1e6) / 1e6); // plenty for search, and a much smaller file

const docs = [];
for (const name of FILES) {
  const buffer = fs.readFileSync(path.join('samples', name));
  const { pages } = await extractDocument(buffer, name, 'text/plain');
  const chunks = chunkPages(pages, { size: config.chunkSize, overlap: config.chunkOverlap });
  docs.push({ name, pages: pages.length, characters: pages.reduce((n, p) => n + p.length, 0), chunks });
}

const old = fs.existsSync(SEED_FILE) ? JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')) : null;
// If the passages changed (a sample was edited), vectors made from the old ones no longer fit.
const samePassages = old && JSON.stringify(old.docs) === JSON.stringify(docs);
const vectors = samePassages ? { ...old.vectors } : {};
vectors[embeddingSpace] = [];
for (const d of docs) vectors[embeddingSpace].push((await embed(d.chunks.map(passageText), 'document')).map(round));

fs.mkdirSync(path.dirname(SEED_FILE), { recursive: true });
fs.writeFileSync(SEED_FILE, JSON.stringify({ generatedBy: 'npm run build-seed', docs, vectors }) + '\n');
console.log(`Wrote ${SEED_FILE}: ${docs.length} guidelines, vectors for ${Object.keys(vectors).join(', ')}`);
