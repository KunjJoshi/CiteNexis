import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locateQuote } from '../server/locate.js';

const doc = `MOTION TO DISMISS

Plaintiff’s complaint was filed on March 3, 2025. Under Local Rule 7.1(b), a response
is due within 14 days of service. Defendant was served on March 10, 2025.

The Court should dismiss the complaint because it fails to state a claim.`;

test('exact match', () => {
  const r = locateQuote(doc, 'Defendant was served on March 10, 2025.');
  assert.equal(r.match, 'exact');
  assert.equal(r.text, 'Defendant was served on March 10, 2025.');
});

test('normalizes curly quotes, line breaks and case', () => {
  const r = locateQuote(doc, "plaintiff's complaint was filed on March 3, 2025. Under Local Rule 7.1(b), a response is due");
  assert.equal(r.match, 'normalized');
  assert.ok(doc.slice(r.start, r.end).startsWith('Plaintiff’s complaint'));
  assert.ok(doc.slice(r.start, r.end).endsWith('response\nis due'));
});

test('fuzzy match tolerates a dropped word', () => {
  const r = locateQuote(doc, 'The Court should dismiss the complaint because it fails to state any claim.');
  assert.equal(r.match, 'fuzzy');
  assert.ok(doc.slice(r.start, r.end).startsWith('The Court should dismiss'));
});

test('returns null when the quote is not in the document', () => {
  assert.equal(locateQuote(doc, 'The statute of limitations expired in 2019 and bars every claim here.'), null);
});

test('prefers the occurrence after the cursor', () => {
  const text = 'Rule 5 applies. Something else. Rule 5 applies.';
  const r = locateQuote(text, 'Rule 5 applies.', 20);
  assert.equal(r.start, text.lastIndexOf('Rule 5 applies.'));
});

test('matches words broken across PDF lines', () => {
  const text = 'The court must dismiss the action with prejudic\ne for failure to serve.';
  const r = locateQuote(text, 'must dismiss the action with prejudice for failure to serve.');
  assert.equal(r.match, 'normalized');
  assert.equal(r.start, text.indexOf('must'));
  assert.equal(r.end, text.length);
});
