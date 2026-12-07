// Built-in sample guidelines (the Ashford County rules from samples/), so a fresh server, such as one on
// Render's free plan where data/ is wiped on every deploy, has a library ready without anyone uploading
// anything. They ship already split into passages and embedded (seed/sample-guidelines.json, made by
// `npm run build-seed`), so loading them takes a moment instead of a model run. If the server uses an
// embedding model the file has no vectors for, the passages are embedded once at startup instead.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { embed, embeddingSpace } from './embeddings.js';
import { addGuideline, listGuidelines, passageText } from './vectorstore.js';

export const SEED_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'sample-guidelines.json');
// Records which embedding spaces the samples were added in, so a sample someone deleted doesn't come back.
const MARKER = path.join(config.dataDir, 'samples-loaded.json');

const readJSON = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

/**
 * Add the sample guidelines if this library has never had them. Never throws.
 * @returns {Promise<{ added: number, embedded: boolean } | null>} null if there was nothing to do
 */
export async function loadSampleGuidelines() {
  if (!config.sampleGuidelines) return null;
  const loaded = readJSON(MARKER, []);
  if (loaded.includes(embeddingSpace)) return null;
  const seed = readJSON(SEED_FILE, null);
  if (!seed?.docs?.length) return null;
  // Someone may have uploaded the same files already (before this feature): don't add them twice.
  const have = new Set(listGuidelines().map((g) => g.name));
  const wanted = seed.docs.map((d, i) => ({ d, i })).filter(({ d }) => !have.has(d.name));
  try {
    if (!wanted.length) {
      fs.writeFileSync(MARKER, JSON.stringify([...loaded, embeddingSpace]));
      return null;
    }
    let vectors = seed.vectors?.[embeddingSpace];
    const embedded = !vectors;
    // No ready-made vectors for this model: embed the passages now, once.
    vectors ??= await Promise.all(seed.docs.map((d) => embed(d.chunks.map(passageText), 'document')));
    for (const { d, i } of wanted) {
      await addGuideline({ name: d.name, pages: d.pages, characters: d.characters, chunks: d.chunks, vectors: vectors[i], sample: true });
    }
    fs.writeFileSync(MARKER, JSON.stringify([...loaded, embeddingSpace]));
    return { added: wanted.length, embedded };
  } catch (err) {
    console.warn('Could not load the sample guidelines:', err.message);
    return null;
  }
}
