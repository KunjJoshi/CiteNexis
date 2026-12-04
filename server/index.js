// Starts the server. The app itself is in app.js.
import { config } from './config.js';
import { createApp } from './app.js';
import { embeddingSpace } from './embeddings.js';
import { listModels } from './llm/index.js';

createApp().listen(config.port, async () => {
  console.log(`Motion Review running at http://localhost:${config.port}`);
  console.log(`Embeddings: ${embeddingSpace}`);
  console.log(
    `Case-citation check: ${config.courtlistenerToken ? `CourtListener (home jurisdiction: ${config.homeJurisdiction.name})` : 'off (add COURTLISTENER_API_TOKEN to .env)'}`,
  );
  const { site, ownKey } = await listModels();
  console.log(`Site model: ${site.available ? `${site.label}: ${site.model}` : 'none (add an API key to .env)'}`);
  console.log(`Visitors' own API keys: ${ownKey.allowed ? 'allowed' : 'off'}`);
});
