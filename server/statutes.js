// Statute check: is each statute the motion cites in the guideline library?
//
// CourtListener only covers case law, and there is no free, nationwide statute API. So statutes
// ("Ind. Code § 31-17-2.2-1", "42 U.S.C. § 1983") are looked up in the guidelines the judge uploaded.
// A statute that isn't there is flagged yellow: not wrong, but nothing confirms it, so it shouldn't
// pass silently. Nothing leaves the machine.

// A word in a code's name: a short abbreviation ("Ind.", "Fam.", "Stat."), initials ("U.S.C.", "C.F.R."), or "Code".
// Ordinary words ("Street.") are left out so the end of the previous sentence isn't swallowed.
const CODE_WORD = String.raw`(?:[A-Z][a-z]{0,4}\.|[A-Z](?:\.[A-Z])+\.?|Code|Statutes|Laws)`;
// A code's name followed by a section sign: "Ind. Code § 31-17-2.2-1", "Cal. Fam. Code § 7501", "42 U.S.C. § 1983".
const WITH_SECTION_SIGN = new RegExp(String.raw`\b((?:\d+\s+)?(?:${CODE_WORD}\s+){0,4}${CODE_WORD})\s*§§?\s*(\d[\w.:-]*\w|\d)`, 'g');
// Indiana's own short forms, often written without a section sign: "IC 31-17-2.2-1", "I.C. 31-17-2.2-1".
const INDIANA_SHORT = /\b(Ind\.\s?Code|I\.\s?C\.|IC)\s+(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?){3})\b/g;
// Illinois, which uses no section sign: "750 ILCS 5/609.2", "750 Ill. Comp. Stat. 5/609.2". The section is "5/609.2".
const ILLINOIS = /\b(\d+\s+(?:ILCS|Ill\.\s?Comp\.\s?Stat\.(?:\s?Ann\.)?))\s+(\d+\/\d[\w.-]*\w|\d+\/\d)/g;

/** Statute citations in the motion: [{ citation, section, start, end }], in order, without overlaps. */
export function findStatutes(text) {
  const found = [];
  for (const re of [WITH_SECTION_SIGN, INDIANA_SHORT, ILLINOIS]) {
    for (const m of text.matchAll(re)) {
      // Illinois act numbers repeat across chapters (750 ILCS 5/… and 755 ILCS 5/… differ), so keep the chapter.
      const chapter = re === ILLINOIS ? m[1].match(/^\d+/)[0] : null;
      found.push({ citation: m[0], section: m[2], chapter, start: m.index, end: m.index + m[0].length });
    }
  }
  found.sort((a, b) => a.start - b.start);
  return found.filter((f, i) => !found.slice(0, i).some((g) => f.start < g.end && f.end > g.start));
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Does `text` contain section `section` as a whole number ("31-17-2.2-1", not "31-17-2.2-10")?
 * With an Illinois `chapter`, the section must follow that chapter: "750 ILCS 5/609.2".
 */
export function mentionsSection(text, section, chapter = null) {
  const sec = `${escape(section)}(?![\\w-]|\\.\\d)`;
  if (chapter) return new RegExp(`\\b${chapter}\\s+(?:ILCS|Ill\\.\\s?Comp\\.\\s?Stat\\.(?:\\s?Ann\\.)?)\\s+${sec}`).test(text);
  return new RegExp(`(?<![\\w./-])${sec}`).test(text);
}

/**
 * Check each statute against the guideline library. Never throws.
 * @param {(queries: string[]) => Promise<object[]>} searchFn  the guideline search (vectorstore.search)
 * @returns {Promise<object[]>} citation entries, shaped like the case-citation ones so the page shows both
 */
export async function checkStatutes(text, { searchFn, signal } = {}) {
  const out = [];
  for (const [i, s] of findStatutes(text).entries()) {
    if (signal?.aborted) break;
    let passages = [];
    try {
      passages = (await searchFn([s.citation, s.section])).filter((p) => mentionsSection(p.text ?? '', s.section, s.chapter));
    } catch {
      // A damaged index is reported by the claim checks; here the statute just counts as not found.
    }
    const where = passages[0];
    out.push({
      id: `stat${i + 1}`,
      kind: 'citation',
      type: 'statute',
      citation: s.citation,
      normalized: s.citation,
      span: { start: s.start, end: s.end },
      status: where ? 'in_guidelines' : 'not_in_guidelines',
      highlight: where ? 'none' : 'yellow',
      headline: where
        ? `Found in the guideline library: ${where.docName}${where.page ? `, p. ${where.page}` : ''}.`
        : `${s.citation} is not in the guideline library, so it could not be checked. Add the statute as a guideline to check claims that rely on it.`,
      cases: [],
      claimIds: [],
    });
  }
  return out;
}
