// Builds seed/sample-guidelines.json from every document in guidelines/: each one split into passages and
// embedded, so a fresh server loads them without running the embedding model (see server/samples.js).
//
//   npm run build-seed                               vectors for the default local model (fp32)
//   LOCAL_EMBEDDING_DTYPE=q8 npm run build-seed       adds vectors for the quantized model Render uses
//
// To add a guideline: put the PDF or text file in guidelines/, run both commands, and commit the result.
// Vectors made earlier for another model are kept for every document whose text hasn't changed.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config.js';
import { chunkPages } from '../server/chunk.js';
import { embed, embeddingSpace } from '../server/embeddings.js';
import { extractDocument } from '../server/extract.js';
import { passageText } from '../server/vectorstore.js';
import { SEED_FILE, GUIDELINES_DIR } from '../server/samples.js';

const round = (v) => v.map((x) => Math.round(x * 1e6) / 1e6); // plenty for search, and a much smaller file
const files = fs
  .readdirSync(GUIDELINES_DIR)
  .filter((f) => /\.(pdf|txt|md)$/i.test(f))
  .sort();
if (!files.length) {
  console.error(`No PDF or text files in ${GUIDELINES_DIR}.`);
  process.exit(1);
}

const old = fs.existsSync(SEED_FILE) ? JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')) : { docs: [] };
const oldByName = new Map((old.docs ?? []).map((d) => [d.name, d]));

const docs = [];
for (const name of files) {
  const { pages } = await extractDocument(fs.readFileSync(path.join(GUIDELINES_DIR, name)), name);
  const chunks = chunkPages(pages, { size: config.chunkSize, overlap: config.chunkOverlap });
  // Vectors for other models still fit if the passages are the same as last time.
  const prev = oldByName.get(name);
  const kept = prev && JSON.stringify(prev.chunks) === JSON.stringify(chunks) ? { ...prev.vectors } : {};
  const vectors = { ...kept, [embeddingSpace]: (await embed(chunks.map(passageText), 'document')).map(round) };
  docs.push({ name, pages: pages.length, characters: pages.reduce((n, p) => n + p.length, 0), chunks, vectors });
  console.log(`  ${name}: ${chunks.length} passages, vectors for ${Object.keys(vectors).length} model(s)`);
}

fs.mkdirSync(path.dirname(SEED_FILE), { recursive: true });
fs.writeFileSync(SEED_FILE, JSON.stringify({ generatedBy: 'npm run build-seed', docs }) + '\n');
console.log(`Wrote ${SEED_FILE}: ${docs.length} guidelines (vectors for ${embeddingSpace} just made)`);
