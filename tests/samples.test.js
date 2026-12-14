// The built-in sample guidelines load ready-made into an empty library, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SPACE = 'local_Xenova/bge-small-en-v1.5_q8';
const load = (dataDir, extraEnv = {}, before = '') =>
  JSON.parse(
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `
        ${before}
        const { loadSampleGuidelines } = await import('./server/samples.js');
        const { listGuidelines } = await import('./server/vectorstore.js');
        const result = await loadSampleGuidelines();
        console.log(JSON.stringify({ result, names: listGuidelines().map((g) => g.name), samples: listGuidelines().filter((g) => g.sample).length }));`],
      { env: { ...process.env, DATA_DIR: dataDir, LOCAL_EMBEDDING_DTYPE: 'q8', EMBEDDING_PROVIDER: 'local', ...extraEnv }, encoding: 'utf8' },
    ).trim().split('\n').pop(),
  );

test('a fresh library gets the sample guidelines without embedding anything, and only once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-review-samples-'));
  try {
    const first = load(dir);
    assert.deepEqual(first.result, { added: 2, embedded: 0 });
    assert.deepEqual(first.names.sort(), ['ashford-family-court-rules.txt', 'ashford-local-rules.txt']);
    assert.equal(first.samples, 2);
    const again = load(dir);
    assert.equal(again.result, null);
    assert.equal(again.names.length, 2, 'not added twice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a built-in guideline someone deleted stays deleted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-review-samples-'));
  try {
    load(dir);
    const out = load(dir, {}, `
      const vs = await import('./server/vectorstore.js');
      const doomed = vs.listGuidelines().find((g) => g.name === 'ashford-local-rules.txt');
      await vs.deleteGuideline(doomed.id);`);
    assert.equal(out.result, null);
    assert.deepEqual(out.names, ['ashford-family-court-rules.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a guideline newly added to guidelines/ reaches a library that loaded the others before', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-review-samples-'));
  try {
    // As if this library loaded the samples when only the family rules were built in.
    fs.writeFileSync(path.join(dir, 'samples-loaded.json'), JSON.stringify({ [SPACE]: ['ashford-family-court-rules.txt'] }));
    const out = load(dir);
    assert.deepEqual(out.result, { added: 1, embedded: 0 });
    assert.deepEqual(out.names, ['ashford-local-rules.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SAMPLE_GUIDELINES=false leaves the library empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-review-samples-'));
  try {
    const out = load(dir, { SAMPLE_GUIDELINES: 'false' });
    assert.equal(out.result, null);
    assert.equal(out.names.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
