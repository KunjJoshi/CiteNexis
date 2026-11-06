import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkBlocks, describeFields } from '../src/lib/context-parser.js';
import { rankChunks, tokenize } from '../src/lib/retrieval.js';
import { buildQuestionContext } from '../src/lib/rag.js';
import { redactSensitive } from '../src/lib/redact.js';

const blocks = [
  { kind: 'heading', text: 'File size and format', headingPath: ['Filing help', 'File size and format'] },
  { kind: 'text', text: 'Documents must be PDF files no larger than 25 MB. Password-protected PDFs will be rejected.', headingPath: ['Filing help', 'File size and format'] },
  { kind: 'heading', text: 'Filing fees', headingPath: ['Filing help', 'Filing fees'] },
  { kind: 'text', text: 'If you check the fee waiver box, attach the Request to Waive Court Fees.', headingPath: ['Filing help', 'Filing fees'] },
  { kind: 'error', text: 'Error: Case number is required.', headingPath: ['File a document'] },
];

test('chunks keep headings and isolate on-screen errors', () => {
  const chunks = chunkBlocks(blocks);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].heading, 'Filing help › File size and format');
  assert.equal(chunks[2].kind, 'error');
});

test('long text is split under the limit', () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} about the filing rules.`).join(' ');
  const chunks = chunkBlocks([{ kind: 'text', text: long, headingPath: [] }], { maxChars: 300 });
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.text.length <= 300));
});

test('everyday words find court wording', () => {
  const chunks = chunkBlocks(blocks);
  assert.equal(rankChunks("I can't afford to pay", chunks)[0].heading, 'Filing help › Filing fees');
  assert.equal(rankChunks('how big can my upload be', chunks)[0].heading, 'Filing help › File size and format');
  assert.deepEqual(tokenize('The photos were uploaded'), ['photo', 'upload']);
});

test('form description never includes typed values', () => {
  const text = describeFields([
    { label: 'Email', type: 'email', tag: 'input', value: 'maria@example.com', required: true },
    { label: 'Party role', type: 'radio-group', tag: 'input', selectedText: 'Defendant', options: ['Plaintiff', 'Defendant'] },
  ]);
  assert.ok(!text.includes('maria@example.com'));
  assert.match(text, /Email \[email, required\] filled in/);
  assert.match(text, /selected: "Defendant"/);
});

test('question context includes page, guide, and redacts sensitive numbers', () => {
  const snapshot = {
    url: 'https://efile.example.gov',
    title: 'eFile',
    blocks: [...blocks, { kind: 'text', text: 'Your SSN 123-45-6789 is on file.', headingPath: [] }],
    fields: [{ label: 'Case number', type: 'text', tag: 'input', value: '26UD01234', required: true }],
  };
  const { prompt, sources } = buildQuestionContext({ question: 'What does this error mean?', snapshot, situation: 'Served a summons.' });
  assert.match(prompt, /\[ERROR MESSAGE ON SCREEN\] Error: Case number is required/);
  assert.match(prompt, /<form_boxes_on_page>/);
  assert.ok(!prompt.includes('123-45-6789'));
  assert.ok(!prompt.includes('26UD01234'));
  assert.ok(sources.some((s) => s.source === 'page'));
});

test('redaction leaves case numbers and short numbers alone', () => {
  assert.equal(redactSensitive('Case 26UD01234, fee $435'), 'Case 26UD01234, fee $435');
  assert.equal(redactSensitive('Acct 123456789012'), 'Acct [NUMBER REMOVED]');
  assert.equal(redactSensitive('Card 4111 1111 1111 1111 on file'), 'Card [CARD REMOVED] on file');
});
