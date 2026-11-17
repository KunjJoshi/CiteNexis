import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractDocument, normalizeText, pageAt } from '../server/extract.js';

test('normalizes whitespace and re-joins hyphenated words', () => {
  assert.equal(normalizeText('juris-\ndiction   applies\r\n\n\n\nNext'), 'jurisdiction applies\n\nNext');
});

test('extracts text files as one page', async () => {
  const doc = await extractDocument(Buffer.from('Hello\n\nWorld'), 'm.txt', 'text/plain');
  assert.deepEqual(doc.pages, ['Hello\n\nWorld']);
  assert.deepEqual(doc.pageOffsets, [0]);
});

test('rejects unsupported files', async () => {
  await assert.rejects(extractDocument(Buffer.from('x'), 'm.docx', 'application/octet-stream'), /not a PDF or text/);
});

test('pageAt maps offsets to 1-based pages', () => {
  assert.equal(pageAt([0, 100, 200], 150), 2);
  assert.equal(pageAt([0, 100, 200], 0), 1);
  assert.equal(pageAt([0, 100, 200], 999), 3);
});
