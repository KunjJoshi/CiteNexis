// The built-in sample guidelines load ready-made into an empty library, once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const load = (dataDir, extraEnv = {}) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `
        const { loadSampleGuidelines } = await import('./server/samples.js');
        const { listGuidelines } = await import('./server/vectorstore.js');
        const result = await loadSampleGuidelines();
        console.log(JSON.stringify({ result, names: listGuidelines().map((g) => g.name), samples: listGuidelines().filter((g) => g.sample).length }));`],
      { env: { ...process.env, DATA_DIR: dataDir, LOCAL_EMBEDDING_DTYPE: 'q8', EMBEDDING_PROVIDER: 'local', ...extraEnv }, encoding: 'utf8' },
    ).trim().split('\n').pop(),
  );

test('a fresh library gets the sample guidelines without embedding anything, and only once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citenexis-samples-'));
  try {
    const first = load(dir);
    assert.deepEqual(first.result, { added: 2, embedded: false });
    assert.deepEqual(first.names.sort(), ['ashford-family-court-rules.txt', 'ashford-local-rules.txt']);
    assert.equal(first.samples, 2);
    const again = load(dir);
    assert.equal(again.result, null);
    assert.equal(again.names.length, 2, 'not added twice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SAMPLE_GUIDELINES=false leaves the library empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citenexis-samples-'));
  try {
    const out = load(dir, { SAMPLE_GUIDELINES: 'false' });
    assert.equal(out.result, null);
    assert.equal(out.names.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
