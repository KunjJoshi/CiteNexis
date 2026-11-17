import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSegments } from '../public/segments.js';

const text = 'aaaa bbbb cccc dddd';

test('splits overlapping claims and picks the most severe highlight', () => {
  const claims = [
    { id: 'c1', span: { start: 0, end: 9 }, highlight: 'yellow' },
    { id: 'c2', span: { start: 5, end: 14 }, highlight: 'red' },
  ];
  const segs = buildSegments(text, claims, [0]);
  assert.deepEqual(
    segs.map((s) => [text.slice(s.start, s.end), s.highlight, s.claimIds.join(',')]),
    [
      ['aaaa ', 'yellow', 'c1'],
      ['bbbb', 'red', 'c1,c2'],
      [' cccc', 'red', 'c2'],
      [' dddd', null, ''],
    ],
  );
});

test('unassessed claims are pending; unlocated claims are skipped', () => {
  const segs = buildSegments(text, [
    { id: 'c1', span: { start: 0, end: 4 }, highlight: null },
    { id: 'c2', span: null, highlight: 'red' },
  ]);
  assert.equal(segs[0].highlight, 'pending');
  assert.equal(segs.length, 2);
});

test('marks page starts', () => {
  const segs = buildSegments('page one\n\npage two', [], [0, 10]);
  assert.deepEqual(segs.map((s) => s.pageStart), [1, 2]);
});
