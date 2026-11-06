// Turns the page's text blocks (gathered by the content script) into small
// chunks for retrieval, and describes the form in words without its values.
// Pure functions: no DOM access here, so they run in tests and the service worker.

const DEFAULT_MAX_CHARS = 900;

/**
 * blocks: [{ text, kind: 'heading' | 'text' | 'error' | 'label', headingPath: string[] }]
 * Returns chunks: [{ id, source: 'page', heading, text, kind }]
 */
export function chunkBlocks(blocks, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const chunks = [];
  let current = null;

  const flush = () => {
    if (current && current.text.trim()) chunks.push(current);
    current = null;
  };

  for (const block of blocks) {
    const text = cleanText(block.text);
    if (!text) continue;
    const heading = (block.headingPath || []).join(' › ');

    // Error messages stay on their own so they are easy to find and rank.
    if (block.kind === 'error') {
      flush();
      chunks.push({ id: `page-${chunks.length}`, source: 'page', heading, text, kind: 'error' });
      continue;
    }
    if (block.kind === 'heading') {
      flush();
      continue; // the heading travels with the chunk via `heading`
    }

    const sameSection = current && current.heading === heading;
    if (!sameSection || current.text.length + text.length + 1 > maxChars) {
      flush();
      current = { id: `page-${chunks.length}`, source: 'page', heading, text: '', kind: 'text' };
    }
    // A single block longer than the limit is split on sentence boundaries.
    for (const piece of splitLong(text, maxChars)) {
      if (current.text.length + piece.length + 1 > maxChars) {
        flush();
        current = { id: `page-${chunks.length}`, source: 'page', heading, text: '', kind: 'text' };
      }
      current.text += (current.text ? '\n' : '') + piece;
    }
  }
  flush();
  return chunks.map((chunk, index) => ({ ...chunk, id: `page-${index}` }));
}

export function cleanText(text) {
  return String(text || '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitLong(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) || [text];
  const pieces = [];
  let buffer = '';
  for (const sentence of sentences) {
    if (buffer.length + sentence.length > maxChars && buffer) {
      pieces.push(buffer.trim());
      buffer = '';
    }
    // A single run-on "sentence" longer than the limit gets cut hard.
    for (let i = 0; i < sentence.length; i += maxChars) {
      const slice = sentence.slice(i, i + maxChars);
      if (buffer.length + slice.length > maxChars && buffer) {
        pieces.push(buffer.trim());
        buffer = '';
      }
      buffer += slice;
    }
  }
  if (buffer.trim()) pieces.push(buffer.trim());
  return pieces;
}

/**
 * Describe the form for the AI: labels, types, options and whether each box
 * is filled — but never what the person typed.
 */
export function describeFields(fields, { maxFields = 60 } = {}) {
  const lines = [];
  for (const field of fields.slice(0, maxFields)) {
    const parts = [`- ${field.label || field.name || '(unlabeled box)'}`];
    const type = field.tag === 'select' ? 'dropdown' : field.type;
    parts.push(`[${type}${field.required ? ', required' : ''}]`);
    if (field.section) parts.push(`in "${field.section}"`);
    if (field.options?.length) parts.push(`choices: ${field.options.slice(0, 12).join(' | ')}`);
    if (field.type === 'file') {
      parts.push(field.files?.length ? `${field.files.length} file(s) attached` : 'no file attached');
      if (field.accept) parts.push(`accepts ${field.accept}`);
    } else if (field.type === 'checkbox') {
      parts.push(field.checked ? 'checked' : 'not checked');
    } else if (field.tag === 'select' || field.type === 'radio-group') {
      // Which option is chosen is not personal, and the AI needs it to help pick.
      parts.push(field.selectedText ? `selected: "${field.selectedText}"` : 'nothing selected');
    } else {
      parts.push(String(field.value ?? '').trim() ? 'filled in' : 'empty');
    }
    lines.push(parts.join(' '));
  }
  if (fields.length > maxFields) lines.push(`…and ${fields.length - maxFields} more boxes`);
  return lines.join('\n');
}

/** A rough guess at whether this page is a court filing page. */
export function looksLikeCourtPage(snapshot) {
  const text = `${snapshot.title} ${snapshot.url} ${(snapshot.blocks || []).slice(0, 80).map((b) => b.text).join(' ')}`.toLowerCase();
  const signals = ['e-file', 'efile', 'e-filing', 'efiling', 'case number', 'superior court', 'district court',
    'county court', 'clerk', 'unlawful detainer', 'eviction', 'envelope', 'filing type', 'lead document', 'plaintiff', 'defendant'];
  return signals.filter((s) => text.includes(s)).length >= 2;
}
