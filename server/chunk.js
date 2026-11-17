// Splits guideline text into overlapping, paragraph-aligned chunks for embedding.
// Each chunk remembers the nearest heading above it so retrieved passages carry context.

const HEADING = /^(?:#{1,6}\s+.+|(?:rule|section|§|article|part|chapter)\s*[\dIVXLC]+[.:)]?.*|[A-Z][A-Z0-9 ,.'’()&-]{3,80})$/i;

function isHeading(line) {
  const t = line.trim();
  if (!t || t.length > 100) return false;
  if (/^#{1,6}\s/.test(t)) return true;
  if (/^(rule|section|§|article|part|chapter)\s*[\dIVXLC]/i.test(t)) return true;
  // Short ALL-CAPS line
  return t === t.toUpperCase() && /[A-Z]/.test(t) && HEADING.test(t) && !/[.;]$/.test(t);
}

/**
 * @param {string[]} pages
 * @param {{ size: number, overlap: number }} opts
 * @returns {{ text: string, heading: string, page: number }[]}
 */
export function chunkPages(pages, { size, overlap }) {
  // Flatten into paragraphs tagged with page and heading.
  const paras = [];
  let heading = '';
  pages.forEach((pageText, pi) => {
    for (const block of pageText.split(/\n\s*\n/)) {
      const text = block.replace(/\s*\n\s*/g, ' ').trim();
      if (!text) continue;
      const startsSection = isHeading(text);
      if (startsSection) heading = text.replace(/^#+\s*/, '');
      paras.push({ text, page: pi + 1, heading, startsSection });
    }
  });

  // Break any oversized paragraph at sentence boundaries.
  const pieces = [];
  for (const p of paras) {
    if (p.text.length <= size) {
      pieces.push(p);
      continue;
    }
    const sentences = p.text.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) ?? [p.text];
    let buf = '';
    for (const s of sentences) {
      if (buf && buf.length + s.length > size) {
        pieces.push({ ...p, text: buf.trim() });
        buf = '';
      }
      // A single sentence longer than size gets hard-split.
      if (s.length > size) {
        for (let i = 0; i < s.length; i += size) pieces.push({ ...p, text: s.slice(i, i + size).trim() });
      } else buf += s;
    }
    if (buf.trim()) pieces.push({ ...p, text: buf.trim() });
  }

  // Pack pieces into chunks, carrying a tail of the previous chunk as overlap.
  const chunks = [];
  let current = [];
  let length = 0;
  const flush = ({ keepOverlap = true } = {}) => {
    if (!current.length) return;
    chunks.push({
      text: current.map((c) => c.text).join('\n\n'),
      heading: current[0].heading,
      page: current[0].page,
    });
    const tail = [];
    let tailLen = 0;
    for (let i = current.length - 1; keepOverlap && i >= 0 && tailLen + current[i].text.length <= overlap; i--) {
      tail.unshift(current[i]);
      tailLen += current[i].text.length;
    }
    current = tail;
    length = tailLen;
  };

  for (const piece of pieces) {
    // A new section starts a fresh chunk, with no overlap from the previous section.
    if (piece.startsSection && length) flush({ keepOverlap: false });
    else if (length && length + piece.text.length > size) flush();
    current.push(piece);
    length += piece.text.length;
  }
  // Avoid emitting a final chunk that is only overlap from the previous one.
  const onlyOverlap = chunks.length && current.every((c) => chunks.at(-1).text.includes(c.text));
  if (!onlyOverlap) flush();

  return chunks;
}
