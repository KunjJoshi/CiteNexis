// Starts the server. The app itself is in app.js.
import { config } from './config.js';
import { createApp } from './app.js';
import { embeddingSpace, warmUpEmbeddings } from './embeddings.js';
import { listModels } from './llm/index.js';
import { loadSampleGuidelines } from './samples.js';

createApp().listen(config.port, async () => {
  console.log(`Motion Review running at http://localhost:${config.port}`);
  console.log(`Embeddings: ${embeddingSpace}`);
  console.log(
    `Case-citation check: ${config.courtlistenerToken ? `CourtListener (home jurisdiction: ${config.homeJurisdiction.name})` : 'off (add COURTLISTENER_API_TOKEN to .env)'}`,
  );
  const { site, ownKey } = await listModels();
  console.log(`Site model: ${site.available ? `${site.label}: ${site.model}` : 'none (add an API key to .env)'}`);
  console.log(`Visitors' own API keys: ${ownKey.allowed ? 'allowed' : 'off'}`);
  const samples = await loadSampleGuidelines();
  if (samples) console.log(`Sample guidelines: added ${samples.added}${samples.embedded ? ` (${samples.embedded} embedded now: no ready-made vectors for this model)` : ' (ready-made, nothing embedded)'}`);
  // Load the embedding model now, in the background, so the first review after a deploy doesn't wait for it.
  // The server already answers requests meanwhile; a search that comes first simply waits for the same load.
  warmUpEmbeddings().then((ms) => ms != null && console.log(`Embedding model loaded in ${(ms / 1000).toFixed(1)}s`));
});
