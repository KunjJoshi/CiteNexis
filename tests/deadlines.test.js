import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDateInput, addFilingDays, computeAnswerDeadline, toISODate } from '../src/lib/deadlines.js';

test('parses ISO and US dates, rejects impossible ones', () => {
  assert.equal(toISODate(parseDateInput('2026-03-15')), '2026-03-15');
  assert.equal(toISODate(parseDateInput('3/15/2026')), '2026-03-15');
  assert.equal(toISODate(parseDateInput('03-15-26')), '2026-03-15');
  assert.equal(parseDateInput('02/31/2026'), null);
  assert.equal(parseDateInput('next tuesday'), null);
});

test('court days skip weekends and holidays', () => {
  // Served Friday 2026-10-30. 10 court days: Nov 2-6 (5), Nov 9,10,12,13 (Nov 11 holiday), Nov 16.
  const deadline = addFilingDays(parseDateInput('2026-10-30'), { days: 10, countType: 'court', holidays: ['2026-11-11'] });
  assert.equal(toISODate(deadline), '2026-11-16');
});

test('calendar-day deadlines roll forward off a weekend', () => {
  // Served Monday 2026-10-26 + 5 calendar days = Saturday Oct 31 -> Monday Nov 2.
  const deadline = addFilingDays(parseDateInput('2026-10-26'), { days: 5, countType: 'calendar' });
  assert.equal(toISODate(deadline), '2026-11-02');
});

test('status reflects urgency', () => {
  const now = new Date(2026, 9, 30); // Oct 30, 2026 local
  const rule = { days: 5, countType: 'court' };
  assert.equal(computeAnswerDeadline('2026-10-29', rule, now).status, 'ok');
  assert.equal(computeAnswerDeadline('2026-10-26', rule, now).status, 'soon');
  assert.equal(computeAnswerDeadline('2026-10-01', rule, now).status, 'passed');
  assert.equal(computeAnswerDeadline('', rule, now).status, 'unknown');
  assert.equal(computeAnswerDeadline('2026-10-01', null, now).status, 'unknown');
});
