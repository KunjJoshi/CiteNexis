import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findStatutes, mentionsSection, checkStatutes } from '../server/statutes.js';

const MOTION = `Petitioner moved to 12 Elm Street. Ind. Code § 31-17-2.2-1 requires notice of relocation.
Parenting time is governed by IC 31-17-4-1. Civil rights claims arise under 42 U.S.C. § 1983.
California differs. Cal. Fam. Code § 7501. Smith v. Jones, 878 N.E.2d 1252 (Ind. 2008). Rule 4.3(c) applies.`;

test('findStatutes finds section-sign and Indiana short-form cites, not cases, rules, or addresses', () => {
  const found = findStatutes(MOTION);
  assert.deepEqual(found.map((f) => f.section), ['31-17-2.2-1', '31-17-4-1', '1983', '7501']);
  for (const f of found) assert.equal(MOTION.slice(f.start, f.end), f.citation);
  assert.ok(found[0].citation.startsWith('Ind. Code'));
  assert.ok(found[2].citation.startsWith('42 U.S.C.'));
});

test('mentionsSection matches whole section numbers only', () => {
  assert.ok(mentionsSection('See IC 31-17-2.2-1(a).', '31-17-2.2-1'));
  assert.ok(!mentionsSection('See IC 31-17-2.2-10.', '31-17-2.2-1'));
  assert.ok(!mentionsSection('See IC 31-17-2.2-1.5.', '31-17-2.2-1'));
  assert.ok(!mentionsSection('See IC 131-17-2.2-1.', '31-17-2.2-1'));
});

test('checkStatutes: in the library is clear, missing is yellow, a failed search is just missing', async () => {
  const library = [{ docName: 'indiana-relocation.txt', page: 2, text: 'IC 31-17-2.2-1. A relocating individual must file a notice.' }];
  const searchFn = async () => library;
  const [relocation, parenting] = await checkStatutes(MOTION, { searchFn });
  assert.equal(relocation.status, 'in_guidelines');
  assert.equal(relocation.highlight, 'none');
  assert.match(relocation.headline, /indiana-relocation\.txt, p\. 2/);
  assert.equal(parenting.status, 'not_in_guidelines');
  assert.equal(parenting.highlight, 'yellow');
  assert.equal(relocation.kind, 'citation');
  assert.equal(relocation.type, 'statute');

  const broken = await checkStatutes('IC 31-17-2.2-1 applies.', { searchFn: async () => { throw new Error('bad index'); } });
  assert.equal(broken[0].status, 'not_in_guidelines');
});

test('Illinois ILCS citations are found and matched by chapter', async () => {
  const text = 'Illinois law differs. 750 ILCS 5/609.2. Also 750 Ill. Comp. Stat. 5/602.7 and 755 ILCS 5/11-5.';
  const found = findStatutes(text);
  assert.deepEqual(found.map((f) => [f.chapter, f.section]), [['750', '5/609.2'], ['750', '5/602.7'], ['755', '5/11-5']]);
  for (const f of found) assert.equal(text.slice(f.start, f.end), f.citation);

  assert.ok(mentionsSection('Under 750 ILCS 5/609.2(b), a parent…', '5/609.2', '750'));
  assert.ok(mentionsSection('750 Ill. Comp. Stat. 5/609.2', '5/609.2', '750'));
  assert.ok(!mentionsSection('755 ILCS 5/609.2', '5/609.2', '750')); // same act number, different chapter
  assert.ok(!mentionsSection('750 ILCS 5/609.25', '5/609.2', '750'));
});
