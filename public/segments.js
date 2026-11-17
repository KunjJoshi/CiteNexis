// Splits the motion text into runs so that each run is covered by a fixed set of claims.
// Overlapping claims are allowed; a run takes the most severe highlight among them.

export const SEVERITY = { red: 3, yellow: 2, pending: 1, none: 0 };

export function highlightOf(claim) {
  return claim.highlight ?? 'pending';
}

/**
 * @param {string} text
 * @param {{ id: string, span: {start:number,end:number}|null, highlight: string|null }[]} claims
 * @param {number[]} pageOffsets
 * @returns {{ start: number, end: number, claimIds: string[], highlight: string|null, pageStart: number|null }[]}
 */
export function buildSegments(text, claims, pageOffsets = [0]) {
  const located = claims.filter((c) => c.span && c.span.end > c.span.start);
  const cuts = new Set([0, text.length]);
  for (const c of located) {
    cuts.add(Math.max(0, c.span.start));
    cuts.add(Math.min(text.length, c.span.end));
  }
  const pageIndex = new Map();
  if (pageOffsets.length > 1) {
    pageOffsets.forEach((off, i) => {
      cuts.add(off);
      pageIndex.set(off, i + 1);
    });
  }
  const points = [...cuts].sort((a, b) => a - b);

  const segments = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    if (end <= start) continue;
    const covering = located.filter((c) => c.span.start <= start && c.span.end >= end);
    let highlight = null;
    for (const c of covering) {
      const h = highlightOf(c);
      if (highlight === null || SEVERITY[h] > SEVERITY[highlight]) highlight = h;
    }
    segments.push({
      start,
      end,
      claimIds: covering.map((c) => c.id),
      highlight,
      pageStart: pageIndex.get(start) ?? null,
    });
  }
  return segments;
}
