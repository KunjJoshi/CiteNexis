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
  console.log('Models:');
  for (const m of await listModels()) {
    const status = m.available ? '' : ` (unavailable: ${m.reason})`;
    console.log(`  ${m.default ? '*' : ' '} ${m.label}${m.model ? `: ${m.model}` : ''}${status}`);
  }
});
