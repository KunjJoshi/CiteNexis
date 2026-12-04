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

const listIn = async (env, extra = '') => {
  const { execFileSync } = await import('node:child_process');
  const script = `
    const { listModels, resolveProvider } = await import('./server/llm/index.js');
    console.log(JSON.stringify({ models: await listModels(), ${extra} }));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, ...env }, encoding: 'utf8' }));
};

test("the picker offers this site's model and the visitor's own key", async () => {
  const { site, ownKey } = await (await get('/api/models')).json();
  assert.deepEqual(site, { available: true, provider: 'openai', label: 'OpenAI', model: 'gpt-5-mini', about: 'Sent to OpenAI.' });
  assert.equal(ownKey.allowed, true);
  assert.deepEqual(ownKey.providers.map((p) => p.prefix), ['sk-or-', 'sk-ant-', 'AIza', 'sk-']);
});

const startReview = (fields) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('text', 'The motion was filed on time.');
  return fetch(`${base}/api/analyses`, { method: 'POST', body: form });
};

test("a visitor can't run a different model on the site's key", async () => {
  const res = await startReview({ model: 'gpt-5' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not the included model/);
});

test('an own key that matches no provider, or a strange model name, is refused before the review starts', async () => {
  const unknown = await startReview({ apiKey: 'hello-world' });
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json()).error, /doesn't look like/);
  const odd = await startReview({ apiKey: 'sk-test', model: 'gpt 5; rm' });
  assert.equal(odd.status, 400);
});

test("an own key picks its provider from its prefix, and the review is labeled as on the visitor's key", async () => {
  const { resolveProvider, modelInfo } = await import('../server/llm/index.js');
  const or = `sk-or-v1-${'a'.repeat(64)}`;
  const cases = [[or, 'openrouter'], [`sk-ant-api03-${'x'.repeat(95)}`, 'anthropic'], [`AIza${'x'.repeat(35)}`, 'gemini'], [`sk-proj-${'x'.repeat(40)}`, 'openai']];
  for (const [apiKey, name] of cases) {
    const r = await resolveProvider({ apiKey });
    assert.equal(r.provider.name, name, apiKey);
    assert.equal(r.ownKey, true);
  }
  const short = await resolveProvider({ apiKey: or.slice(0, -1) });
  assert.match(short.error, /looks incomplete/);
  const r = await resolveProvider({ apiKey: or, model: 'anthropic/claude-sonnet-4' });
  assert.equal(r.model, 'anthropic/claude-sonnet-4');
  const info = modelInfo(r.provider, r.model, true);
  assert.equal(info.label, 'OpenRouter (own key)');
  assert.ok(!JSON.stringify(info).includes(or), 'the key is never part of the saved review');
});

test('checking an own key refuses a malformed one without contacting the provider', async () => {
  const res = await fetch(`${base}/api/check-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ apiKey: 'sk-or-v1-short' }),
  });
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /looks incomplete/);
});

test("with no site key, the site's model is unavailable and reviews need the visitor's key", async () => {
  const out = await listIn({ OPENAI_API_KEY: '' }, 'start: await resolveProvider()');
  assert.equal(out.models.site.available, false);
  assert.match(out.start.error, /own API key/);
});

test('ALLOW_OWN_KEY=false turns off own keys', async () => {
  const out = await listIn({ ALLOW_OWN_KEY: 'false' }, "start: await resolveProvider({ apiKey: 'sk-x' })");
  assert.equal(out.models.ownKey.allowed, false);
  assert.match(out.start.error, /doesn't accept/);
});

test('the app and its favicon are served', async () => {
  assert.equal((await get('/')).status, 200);
  assert.equal((await get('/favicon.jpeg')).headers.get('content-type'), 'image/jpeg');
});

test('an OpenRouter key in OPENAI_API_KEY makes OpenRouter the site model', async () => {
  const { models } = await listIn({ OPENAI_API_KEY: 'sk-or-test-not-a-real-key', OPENROUTER_MODEL: 'openai/gpt-5-mini' });
  assert.equal(models.site.provider, 'openrouter');
  assert.match(models.site.about, /Runs OpenAI's gpt-5-mini through OpenRouter/);
});

test('openrouterAbout names the model vendor', async () => {
  const { openrouterAbout } = await import('../server/llm/openai.js');
  assert.match(openrouterAbout('anthropic/claude-sonnet-4'), /Anthropic's claude-sonnet-4/);
  assert.equal(openrouterAbout('no-vendor'), "Sent to OpenRouter and the model's vendor.");
});
