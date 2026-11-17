import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkPages } from '../server/chunk.js';

test('chunks carry page numbers and nearest heading', () => {
  const pages = [
    'RULE 7.1 MOTIONS\n\nA response is due 14 days after service.\n\nReplies are due 7 days later.',
    'RULE 7.2 PAGE LIMITS\n\nBriefs may not exceed 25 pages.',
  ];
  const chunks = chunkPages(pages, { size: 80, overlap: 0 });
  const limits = chunks.find((c) => c.text.includes('25 pages'));
  assert.equal(limits.page, 2);
  assert.equal(limits.heading, 'RULE 7.2 PAGE LIMITS');
  assert.equal(chunks.find((c) => c.text.includes('14 days')).heading, 'RULE 7.1 MOTIONS');
});

test('respects size and splits long paragraphs at sentences', () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
  const chunks = chunkPages([long], { size: 200, overlap: 50 });
  assert.ok(chunks.length > 3);
  for (const c of chunks) assert.ok(c.text.length <= 260, `chunk too long: ${c.text.length}`);
});

test('overlap repeats the tail of the previous chunk', () => {
  const pages = ['Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.\n\nDelta paragraph.'];
  const chunks = chunkPages(pages, { size: 40, overlap: 20 });
  assert.ok(chunks.length >= 2);
  const lastOfFirst = chunks[0].text.split('\n\n').at(-1);
  assert.ok(chunks[1].text.startsWith(lastOfFirst));
});

test('empty input yields no chunks', () => {
  assert.deepEqual(chunkPages(['', '  '], { size: 100, overlap: 10 }), []);
});
