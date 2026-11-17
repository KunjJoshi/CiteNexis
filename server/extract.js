// Turns an uploaded PDF or text file into plain text, page by page.
import { extractText, getDocumentProxy } from 'unpdf';

const TEXT_TYPES = new Set(['.txt', '.md', '.markdown', '.text']);

export class UnsupportedFileError extends Error {}

function extension(name = '') {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

/** Collapse PDF line-wrapping noise while keeping paragraph breaks. */
export function normalizeText(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .replace(/-\n(?=[a-z])/g, '') // re-join hyphenated line breaks
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * @returns {Promise<{ pages: string[], text: string, pageOffsets: number[] }>}
 *   `text` is the pages joined by blank lines; `pageOffsets[i]` is where page i starts in it.
 */
export async function extractDocument(buffer, filename, mimetype = '') {
  const ext = extension(filename);
  let pages;

  if (ext === '.pdf' || mimetype === 'application/pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const result = await extractText(pdf, { mergePages: false });
    pages = result.text.map(normalizeText);
    if (!pages.some((p) => p.length > 0)) {
      throw new UnsupportedFileError(
        `"${filename}" has no selectable text. It may be a scanned image; run OCR on it first.`,
      );
    }
  } else if (TEXT_TYPES.has(ext) || mimetype.startsWith('text/')) {
    pages = [normalizeText(buffer.toString('utf8'))];
  } else {
    throw new UnsupportedFileError(`"${filename}" is not a PDF or text file.`);
  }

  const pageOffsets = [];
  let text = '';
  pages.forEach((page, i) => {
    if (i > 0) text += '\n\n';
    pageOffsets.push(text.length);
    text += page;
  });
  return { pages, text, pageOffsets };
}

export function pageAt(pageOffsets, offset) {
  let page = 0;
  for (let i = 0; i < pageOffsets.length; i++) if (pageOffsets[i] <= offset) page = i;
  return page + 1;
}
