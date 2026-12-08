// Built-in guidelines: every document in guidelines/ (the Ashford County rules to start with), so a fresh
// server, such as one on Render's free plan where data/ is wiped on every deploy, has a library ready
// without anyone uploading anything. They ship already split into passages and embedded
// (seed/sample-guidelines.json, made by `npm run build-seed`), so loading them takes a moment instead of a
// model run. A document with no vectors for this server's embedding model is embedded once at startup.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { embed, embeddingSpace } from './embeddings.js';
import { addGuideline, listGuidelines, passageText } from './vectorstore.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GUIDELINES_DIR = path.join(ROOT, 'guidelines');
export const SEED_FILE = path.join(ROOT, 'seed', 'sample-guidelines.json');
// Which built-in documents each embedding space has had, by name: a new one is added to an existing
// library, and one someone deleted doesn't come back.
const MARKER = path.join(config.dataDir, 'samples-loaded.json');

const readJSON = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

/**
 * Add any built-in guideline this library hasn't had yet. Never throws.
 * @returns {Promise<{ added: number, embedded: number } | null>} null if there was nothing to add.
 *   `embedded`: how many had no ready-made vectors for this model and were embedded now.
 */
export async function loadSampleGuidelines() {
  if (!config.sampleGuidelines) return null;
  const seed = readJSON(SEED_FILE, null);
  if (!seed?.docs?.length) return null;
  const marker = readJSON(MARKER, {});
  const loaded = new Set(Array.isArray(marker[embeddingSpace]) ? marker[embeddingSpace] : []);
  // Skip ones this library had before, and files someone uploaded under the same name.
  const have = new Set(listGuidelines().map((g) => g.name));
  const remember = (names) => {
    for (const n of names) loaded.add(n);
    try {
      fs.writeFileSync(MARKER, JSON.stringify({ ...(typeof marker === 'object' && !Array.isArray(marker) ? marker : {}), [embeddingSpace]: [...loaded] }));
    } catch (err) {
      console.warn('Could not record the loaded sample guidelines:', err.message);
    }
  };

  const wanted = seed.docs.filter((d) => !loaded.has(d.name));
  const toAdd = wanted.filter((d) => !have.has(d.name));
  let added = 0;
  let embedded = 0;
  for (const d of toAdd) {
    try {
      let vectors = d.vectors?.[embeddingSpace];
      if (!vectors) {
        vectors = await embed(d.chunks.map(passageText), 'document');
        embedded++;
      }
      await addGuideline({ name: d.name, pages: d.pages, characters: d.characters, chunks: d.chunks, vectors, sample: true });
      added++;
    } catch (err) {
      console.warn(`Could not load the sample guideline ${d.name}:`, err.message);
      // Not remembered, so it's tried again on the next start.
      wanted.splice(wanted.indexOf(d), 1);
    }
  }
  if (wanted.length) remember(wanted.map((d) => d.name));
  return added ? { added, embedded } : null;
}
