import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyField, validateField, validateForm } from '../src/lib/validators.js';

const now = new Date(2026, 9, 30);
const ctx = {
  papers: 'summons',
  fullName: 'Maria G. Lopez',
  caseNumber: '26UD01234',
  landlordName: 'Sunrise Property Management LLC',
  deadlineRule: { days: 5, countType: 'court' },
};
const field = (props) => ({ key: 'k', tag: 'input', type: 'text', value: '', ...props });
const severities = (issues) => issues.map((i) => i.severity);

test('classifies fields by label using whole words', () => {
  assert.equal(classifyField(field({ label: 'Case number *' })), 'caseNumber');
  assert.equal(classifyField(field({ label: 'Current address' })), 'address');
  assert.equal(classifyField(field({ label: 'Plaintiff name' })), 'plaintiffName');
  assert.equal(classifyField(field({ label: 'Defendant name (as shown on the complaint)' })), 'defendantName');
  assert.equal(classifyField(field({ name: 'caseNumber', label: '' })), 'caseNumber');
  assert.equal(classifyField(field({ label: 'Date you were served', type: 'date' })), 'dateServed');
  assert.equal(classifyField(field({ label: 'Last update' })), 'other');
});

test('flags empty required boxes and unchecked attestations', () => {
  assert.deepEqual(severities(validateField(field({ label: 'Email', required: true }), ctx, now)), ['error']);
  assert.deepEqual(severities(validateField(field({ type: 'checkbox', label: 'I declare…', required: true, checked: false }), ctx, now)), ['error']);
  assert.deepEqual(validateField(field({ label: 'Phone' }), ctx, now), []);
});

test('case number: mismatch and O/0 lookalikes', () => {
  const wrong = validateField(field({ label: 'Case number', value: '26UD09999' }), ctx, now);
  assert.match(wrong[0].message, /does not match/);
  const lookalike = validateField(field({ label: 'Case number', value: '26UDO1234' }), ctx, now);
  assert.match(lookalike[0].message, /O and 0/);
  assert.deepEqual(validateField(field({ label: 'Case number', value: '26-UD-01234' }), ctx, now), []);
});

test('catches tenant in the Plaintiff box and landlord in the Defendant box', () => {
  const plaintiff = validateField(field({ label: 'Plaintiff name', value: 'Maria Lopez' }), ctx, now);
  assert.equal(plaintiff[0].severity, 'error');
  const defendant = validateField(field({ label: 'Defendant name', value: 'Sunrise Property Management LLC' }), ctx, now);
  assert.equal(defendant[0].severity, 'error');
  assert.deepEqual(validateField(field({ label: 'Defendant name', value: 'Maria G Lopez' }), ctx, now), []);
});

test('party role, filing mode, and filing type choices', () => {
  const role = validateField(field({ type: 'radio-group', label: 'Party role', value: 'plaintiff', selectedText: 'Plaintiff / Petitioner' }), ctx, now);
  assert.equal(role[0].severity, 'error');
  const mode = validateField(field({ tag: 'select', type: 'select-one', label: 'Are you filing into a new or existing case?', value: 'new', selectedText: 'Start a new case' }), ctx, now);
  assert.equal(mode[0].severity, 'error');
  const docType = validateField(field({ tag: 'select', type: 'select-one', label: 'Filing type', value: 'x', selectedText: 'Complaint — Unlawful Detainer' }), ctx, now);
  assert.equal(docType[0].severity, 'warning');
  assert.deepEqual(validateField(field({ tag: 'select', type: 'select-one', label: 'Filing type', value: 'x', selectedText: 'Answer — Unlawful Detainer' }), ctx, now), []);
});

test('email typos, phone, ZIP, and dates', () => {
  assert.match(validateField(field({ label: 'Email', value: 'maria@gmial.com' }), ctx, now)[0].message, /gmail\.com/);
  assert.equal(validateField(field({ label: 'Phone', value: '555-1234' }), ctx, now)[0].severity, 'error');
  assert.equal(validateField(field({ label: 'ZIP code', value: '9021' }), ctx, now)[0].severity, 'error');
  assert.match(validateField(field({ label: 'Date served', value: '2026-11-05' }), ctx, now)[0].message, /future/);
  assert.match(validateField(field({ label: 'Date served', value: '2026-09-01' }), ctx, now)[0].message, /deadline/);
});

test('signature should match the name on the papers', () => {
  assert.deepEqual(validateField(field({ label: 'Electronic signature', value: '/s/ Maria G. Lopez' }), ctx, now), []);
  assert.equal(validateField(field({ label: 'Electronic signature', value: '/s/ Mario Lopes' }), ctx, now)[0].severity, 'warning');
});

test('validateForm sorts errors first and counts them', () => {
  const result = validateForm([
    field({ key: 'a', label: 'Phone', value: '12' }),
    field({ key: 'b', label: 'Email', value: 'a@gmial.com' }),
    field({ key: 'c', label: 'Case number', required: true }),
  ], ctx, now);
  assert.deepEqual(result.counts, { error: 2, warning: 1, info: 0 });
  assert.equal(result.issues.at(-1).severity, 'warning');
});
