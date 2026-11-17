import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJSON, normalizeAssessment, normalizeExtraction, motionExcerpt } from '../server/llm/prompts.js';

test('parseJSON tolerates code fences and surrounding text', () => {
  assert.deepEqual(parseJSON('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJSON('Here you go: {"a":2} thanks'), { a: 2 });
  assert.throws(() => parseJSON('no json here'));
});

test('normalizeAssessment clamps scores, fixes enums, drops unknown passages', () => {
  const r = normalizeAssessment(
    { verdict: 'bogus', score: 140, headline: '', reasoning: 'First. Second.', evidence: [{ passage_id: 'x', relation: 'weird', excerpt: 'e' }, { passage_id: 'nope' }] },
    [{ id: 'x' }],
  );
  assert.equal(r.score, 100);
  assert.equal(r.verdict, 'supported');
  assert.equal(r.headline, 'First.');
  assert.deepEqual(r.evidence, [{ passage_id: 'x', relation: 'context', excerpt: 'e' }]);
  assert.deepEqual(r.pressure_test, []);
  assert.equal(r.confidence, 'medium');
});

test('normalizeExtraction drops claims without quotes and fixes categories', () => {
  const r = normalizeExtraction({ claims: [{ quote: ' A ', category: 'x' }, { quote: '' }, null] });
  assert.deepEqual(r.claims, [{ quote: 'A', claim: 'A', category: 'factual_assertion', search_queries: [] }]);
  assert.equal(r.embedded_instructions, '');
});

test('motionExcerpt centers on the claim', () => {
  const text = 'x'.repeat(100) + 'CLAIM' + 'y'.repeat(100);
  const ex = motionExcerpt(text, { start: 100, end: 105 }, 10);
  assert.ok(ex.includes('CLAIM'));
  assert.ok(ex.startsWith('[…]') && ex.endsWith('[…]'));
});

test('score is kept inside the verdict band and markdown is stripped', () => {
  const r = normalizeAssessment({ verdict: 'contradicted', score: 65, headline: 'Rule requires **90 days**, not `60`.' }, []);
  assert.equal(r.score, 20);
  assert.equal(r.headline, 'Rule requires 90 days, not 60.');
});
