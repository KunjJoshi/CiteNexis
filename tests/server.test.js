// Runs the real app over HTTP with an OpenAI key configured. No request here reaches a model:
// reviews are only started where they are expected to be refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-review-test-'));
Object.assign(process.env, {
  DATA_DIR: dataDir,
  OPENAI_API_KEY: 'sk-test-not-a-real-key',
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
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const get = (p, headers = {}) => fetch(base + p, { headers, redirect: 'manual' });

test('only providers with an API key are offered, and no local models', async () => {
  const models = await (await get('/api/models')).json();
  assert.deepEqual(models.map((m) => m.id), ['openai']);
  const [openai] = models;
  assert.equal(openai.default, true);
  assert.equal(openai.available, true);
  assert.equal(openai.model, 'gpt-5-mini');
});

test('a review on an unknown provider or model is refused before it starts', async () => {
  const start = (provider, model) => {
    const form = new FormData();
    form.append('provider', provider);
    if (model) form.append('model', model);
    form.append('text', 'The motion was filed on time.');
    return fetch(`${base}/api/analyses`, { method: 'POST', body: form });
  };
  const wrongForOpenAI = await start('openai', 'qwen3:8b');
  assert.equal(wrongForOpenAI.status, 400);
  assert.match((await wrongForOpenAI.json()).error, /not available for OpenAI/);

  for (const provider of ['gpt-9000', 'ollama']) {
    const unknown = await start(provider);
    assert.equal(unknown.status, 400, provider);
    assert.match((await unknown.json()).error, /not one of the models/);
  }
});

test('with no key at all, OpenAI is still listed (the default), as unavailable with setup steps', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = `
    const { listModels, resolveProvider } = await import('./server/llm/index.js');
    const openai = (await listModels()).find((m) => m.id === 'openai');
    console.log(JSON.stringify({ openai, start: await resolveProvider('openai') }));`;
  const env = { ...process.env, OPENAI_API_KEY: '' };
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' }));
  assert.equal(out.openai.available, false);
  assert.equal(out.openai.default, true);
  assert.match(out.openai.reason, /OPENAI_API_KEY/);
  assert.match(out.start.error, /OPENAI_API_KEY/);
});

test('the app and its favicon are served', async () => {
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/favicon.jpeg')).headers.get('content-type'), 'image/jpeg');
});

test('an OpenRouter key in OPENAI_API_KEY is used for OpenRouter, and the OpenAI option says why it is unavailable', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = `
    const { listModels } = await import('./server/llm/index.js');
    console.log(JSON.stringify(await listModels()));`;
  const env = { ...process.env, OPENAI_API_KEY: 'sk-or-test-not-a-real-key', OPENROUTER_MODEL: 'openai/gpt-5-mini' };
  const models = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' }));
  const [openrouter, openai] = models;
  assert.equal(openrouter.id, 'openrouter');
  assert.equal(openrouter.available, true);
  assert.match(openrouter.about, /Runs OpenAI's gpt-5-mini through OpenRouter/);
  assert.equal(openai.available, false);
  assert.match(openai.reason, /OpenRouter key/);
});

test('openrouterAbout names the model vendor', async () => {
  const { openrouterAbout } = await import('../server/llm/openai.js');
  assert.match(openrouterAbout('anthropic/claude-sonnet-4'), /Anthropic's claude-sonnet-4/);
  assert.equal(openrouterAbout('no-vendor'), "Sent to OpenRouter and the model's vendor.");
});
