// Text embeddings. Voyage's legal model when a key is configured, otherwise a local model.
import { config } from './config.js';

const BATCH = 64;

async function voyageEmbed(texts, inputType) {
  const out = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const res = await fetch('https://api.voyageai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.voyageApiKey}`,
      },
      body: JSON.stringify({
        input: texts.slice(i, i + BATCH),
        model: config.voyageModel,
        input_type: inputType,
      }),
    });
    if (!res.ok) throw new Error(`Voyage embeddings failed (${res.status}): ${await res.text()}`);
    const body = await res.json();
    for (const item of body.data.sort((a, b) => a.index - b.index)) out.push(item.embedding);
  }
  return out;
}

let localPipeline;
async function localEmbed(texts, inputType) {
  if (!localPipeline) {
    const { pipeline } = await import('@huggingface/transformers');
    localPipeline = pipeline('feature-extraction', config.localModel, { dtype: config.localDtype });
    // A failed download shouldn't stick: let the next call try again.
    localPipeline.catch(() => {
      localPipeline = undefined;
    });
  }
  const extractor = await localPipeline;
  // BGE models expect this instruction prefix on queries (not on documents).
  const prefix = inputType === 'query' && /bge/i.test(config.localModel)
    ? 'Represent this sentence for searching relevant passages: '
    : '';
  const out = [];
  // Small batches: memory for attention grows with batch size x tokens^2, so a batch of 64 long
  // chunks needs hundreds of MB and gets the server killed on a 512 MB host.
  const size = config.localEmbedBatch;
  for (let i = 0; i < texts.length; i += size) {
    const batch = texts.slice(i, i + size).map((t) => prefix + t);
    const tensor = await extractor(batch, { pooling: 'mean', normalize: true });
    out.push(...tensor.tolist());
  }
  return out;
}

/** Identifies the vector space, so switching providers never mixes incompatible vectors. */
export const embeddingSpace =
  config.embeddingProvider === 'voyage'
    ? `voyage_${config.voyageModel}`
    : `local_${config.localModel}${config.localDtype === 'fp32' ? '' : `_${config.localDtype}`}`;

/** @param {'document'|'query'} inputType */
export function embed(texts, inputType) {
  if (!texts.length) return Promise.resolve([]);
  return config.embeddingProvider === 'voyage'
    ? voyageEmbed(texts, inputType)
    : localEmbed(texts, inputType);
}

/**
 * Download (if needed) and load the local model now, so the first review doesn't wait for it.
 * Nothing to do with Voyage, which is an API. Never throws.
 * @returns {Promise<number | null>} how long it took in ms, or null if skipped or failed
 */
export async function warmUpEmbeddings() {
  if (config.embeddingProvider === 'voyage') return null;
  const started = Date.now();
  try {
    await localEmbed(['warm up'], 'query');
    return Date.now() - started;
  } catch (err) {
    console.warn('Could not load the embedding model yet; the first search will try again.', err.message);
    return null;
  }
}
