import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePdfBytes, checkFile, checkPacket, matchFileToDocument } from '../src/lib/document-checker.js';
import { getProfile } from '../src/data/court-profiles.js';

const profile = getProfile('generic');
const bytes = (text) => new TextEncoder().encode(text);

test('detects real, locked, and damaged PDFs', () => {
  assert.deepEqual(analyzePdfBytes(bytes('%PDF-1.7\n...trailer\n%%EOF')), { isPdf: true, encrypted: false, truncated: false });
  assert.equal(analyzePdfBytes(bytes('%PDF-1.7\ntrailer << /Encrypt 5 0 R >>\n%%EOF')).encrypted, true);
  assert.equal(analyzePdfBytes(bytes('%PDF-1.7\nhalf a file')).truncated, true);
  assert.equal(analyzePdfBytes(bytes('PK\u0003\u0004 a zip file')).isPdf, false);
});

test('file checks: empty, too big, photo, renamed, locked, bad name', () => {
  const pdf = { isPdf: true, encrypted: false, truncated: false };
  const msgs = (file) => checkFile({ type: 'application/pdf', pdf, ...file }, profile).map((i) => i.message);

  assert.match(msgs({ name: 'a.pdf', size: 0 })[0], /empty/);
  assert.match(msgs({ name: 'a.pdf', size: 30 * 1024 * 1024 })[0], /25 MB/);
  assert.match(msgs({ name: 'mold.jpg', size: 1000, type: 'image/jpeg', pdf: undefined })[0], /photo/);
  assert.match(msgs({ name: 'a.pdf', size: 1000, pdf: { isPdf: false } })[0], /not really a PDF/);
  assert.match(msgs({ name: 'a.pdf', size: 1000, pdf: { isPdf: true, encrypted: true } })[0], /password/);
  assert.match(msgs({ name: 'Answer #2 & final.pdf', size: 1000 })[0], /special characters/);
  assert.deepEqual(msgs({ name: 'Answer-Lopez.pdf', size: 1000 }), []);
});

test('the page accept attribute overrides the profile', () => {
  const issues = checkFile({ name: 'photo.png', size: 1000, type: 'image/png', accept: 'image/*,.pdf' }, profile);
  assert.deepEqual(issues, []);
});

test('matches file names to required documents', () => {
  const ids = ['answer', 'feeWaiver', 'conditionPhotos'];
  assert.equal(matchFileToDocument('UD-105 Answer.pdf', '', ids), 'answer');
  assert.equal(matchFileToDocument('fee_waiver_FW-001.pdf', '', ids), 'feeWaiver');
  assert.equal(matchFileToDocument('scan0001.pdf', 'Lead document', ids), null);
});

test('packet: required uploads, duplicates, and readiness', () => {
  const answers = { papers: 'summons', feeHelp: 'yes', issues: ['repairs'] };
  const pdf = { isPdf: true, encrypted: false, truncated: false };
  const files = [
    { name: 'Answer.pdf', size: 2000, type: 'application/pdf', pdf },
    { name: 'Answer.pdf', size: 2000, type: 'application/pdf', pdf },
  ];
  const packet = checkPacket({ answers, files, profile });
  assert.ok(packet.duplicates.includes('Answer.pdf'));
  assert.equal(packet.readyToSubmit, false); // fee waiver not attached
  assert.ok(packet.blocking.some((t) => /fee waiver/i.test(t)));
  assert.ok(packet.documents.some((d) => d.id === 'conditionPhotos'));

  const ready = checkPacket({ answers, profile, files: [files[0], { name: 'Fee-Waiver.pdf', size: 900, type: 'application/pdf', pdf }] });
  assert.equal(ready.readyToSubmit, true);
});
