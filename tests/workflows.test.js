import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, visibleQuestions, documentIdsFor } from '../src/data/workflows.js';
import { getProfile } from '../src/data/court-profiles.js';

test('intake only asks questions that apply', () => {
  assert.deepEqual(visibleQuestions({ papers: 'notice' }).map((q) => q.id), ['papers']);
  assert.deepEqual(visibleQuestions({ papers: 'summons' }).map((q) => q.id), ['papers', 'servedDate', 'issues', 'feeHelp', 'caseDetails']);
});

test('summons plan includes fee waiver and the right defenses', () => {
  const plan = buildPlan({ papers: 'summons', feeHelp: 'yes', issues: ['repairs', 'retaliation'] }, getProfile('california'));
  const ids = plan.steps.map((s) => s.id);
  assert.deepEqual(ids, ['deadline', 'feeWaiver', 'answer', 'evidence', 'portal', 'check', 'after']);
  const answer = plan.steps.find((s) => s.id === 'answer');
  assert.match(answer.title, /UD-105/);
  assert.ok(answer.actions.some((a) => /habitability/.test(a)));
  assert.ok(answer.actions.some((a) => /Retaliation/.test(a)));
});

test('no fee waiver step when they can pay', () => {
  const plan = buildPlan({ papers: 'summons', feeHelp: 'no', issues: [] }, getProfile('generic'));
  assert.ok(!plan.steps.some((s) => s.id === 'feeWaiver'));
});

test('documents follow the reported issues', () => {
  const ids = documentIdsFor({ papers: 'summons', issues: ['rentPaid'] });
  assert.ok(ids.includes('rentProof'));
  assert.ok(!ids.includes('conditionPhotos'));
});

test('urgent plans for judgments', () => {
  const plan = buildPlan({ papers: 'judgment' }, getProfile('generic'));
  assert.equal(plan.steps[0].urgent, true);
});
