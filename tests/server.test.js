// Runs the real app over HTTP with an OpenAI key configured, and a stand-in Ollama that
// lists installed models but runs none. No request here reaches a model: reviews are only started
// where they are expected to be refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const fakeOllama = http.createServer((req, res) => {
  if (req.url !== '/api/tags') return res.writeHead(404).end();
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({
    models: [
      { name: 'qwen3:8b', details: { family: 'qwen3' } },
      { name: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } },
      { name: 'llama3.2:3b', details: { family: 'llama' } },
    ],
  }));
});
await new Promise((resolve) => fakeOllama.listen(0, '127.0.0.1', resolve));

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-review-test-'));
Object.assign(process.env, {
  DATA_DIR: dataDir,
  OPENAI_API_KEY: 'sk-test-not-a-real-key',
  OLLAMA_URL: `http://127.0.0.1:${fakeOllama.address().port}`,
});
for (const key of ['LLM_PROVIDER', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY']) delete process.env[key];

const { createApp } = await import('../server/app.js');

let server;
let base;

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fakeOllama.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const get = (p, headers = {}) => fetch(base + p, { headers, redirect: 'manual' });

test('OpenAI and the installed Ollama chat models are offered', async () => {
  const models = await (await get('/api/models')).json();
  assert.deepEqual(models.map((m) => m.id), ['openai', 'ollama']);
  const [openai, ollama] = models;
  assert.equal(openai.default, true);
  assert.equal(openai.model, 'gpt-5-mini');
  assert.equal(openai.choices, undefined);
  assert.equal(ollama.local, true);
  assert.equal(ollama.available, true);
  assert.deepEqual(ollama.choices, ['llama3.2:3b', 'qwen3:8b'], 'sorted, without the embedding model');
  assert.equal(ollama.model, 'llama3.2:3b', 'the first installed model is selected by default');
});

test('a review on an unknown provider or model is refused before it starts', async () => {
  const start = (provider, model) => {
    const form = new FormData();
    form.append('provider', provider);
    if (model) form.append('model', model);
    form.append('text', 'The motion was filed on time.');
    return fetch(`${base}/api/analyses`, { method: 'POST', body: form });
  };
  for (const model of ['nomic-embed-text:latest', 'not-pulled:1b']) {
    const res = await start('ollama', model);
    assert.equal(res.status, 400, model);
    assert.match((await res.json()).error, /not available for Local/);
  }
  const wrongForOpenAI = await start('openai', 'qwen3:8b');
  assert.equal(wrongForOpenAI.status, 400);

  const unknown = await start('gpt-9000');
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json()).error, /not one of the models/);
});

test('without a key, OpenAI is still listed, as unavailable with setup steps', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = `
    const { listModels, resolveProvider } = await import('./server/llm/index.js');
    const openai = (await listModels()).find((m) => m.id === 'openai');
    console.log(JSON.stringify({ openai, start: await resolveProvider('openai') }));`;
  const env = { ...process.env, OPENAI_API_KEY: '' };
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' }));
  assert.equal(out.openai.available, false);
  assert.equal(out.openai.default, false);
  assert.match(out.openai.reason, /OPENAI_API_KEY/);
  assert.match(out.start.error, /OPENAI_API_KEY/);
});

test('the app and its favicon are served', async () => {
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/favicon.jpeg')).headers.get('content-type'), 'image/jpeg');
});
