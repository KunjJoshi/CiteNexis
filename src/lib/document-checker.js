// Checks the filing packet: which documents the person needs for their
// situation, whether the files attached on the page match them, and whether
// each file will survive the court's upload rules.

import { DOCUMENTS, documentIdsFor } from '../data/workflows.js';

const UNSAFE_FILENAME_CHARS = /[#%&{}\\<>*?$!'":@+`|=]/;
const MAX_FILENAME_LENGTH = 100;

/** Look at the raw bytes of a PDF without parsing it fully. */
export function analyzePdfBytes(head, tail = head) {
  const headText = bytesToLatin1(head.subarray(0, 1024));
  const tailText = bytesToLatin1(tail);
  const isPdf = headText.includes('%PDF-');
  return {
    isPdf,
    // Encrypted PDFs declare an /Encrypt entry in the trailer, near the end of the file.
    encrypted: isPdf && (/\/Encrypt\s/.test(tailText) || /\/Encrypt\s/.test(headText)),
    truncated: isPdf && !tailText.includes('%%EOF'),
  };
}

function bytesToLatin1(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return text;
}

function extensionOf(name) {
  const match = /\.[^.]+$/.exec(name || '');
  return match ? match[0].toLowerCase() : '';
}

/**
 * Check one attached file against the court's upload rules.
 * file: { name, size, type, pdf?: { isPdf, encrypted, truncated }, inputKey, inputLabel, accept }
 */
export function checkFile(file, profile) {
  const issues = [];
  const add = (severity, message, fix) => issues.push({ fieldKey: file.inputKey, label: file.name, severity, message, fix });
  const rules = profile.upload;
  const ext = extensionOf(file.name);
  const sizeMB = file.size / (1024 * 1024);

  if (file.size === 0) {
    add('error', 'This file is empty (0 bytes). It may not have saved correctly.', 'Open it on your computer to check it, then attach it again.');
    return issues;
  }
  if (sizeMB > rules.maxFileMB) {
    add('error', `This file is ${sizeMB.toFixed(1)} MB. The court allows up to ${rules.maxFileMB} MB per file.`,
      'Split it into smaller files, or scan at a lower quality (black and white, 200–300 DPI).');
  }

  const accepted = acceptedTypes(file.accept, rules);
  const typeOk = accepted.extensions.includes(ext) || accepted.mimeTypes.includes(file.type);
  if (!typeOk) {
    const isImage = /^image\//.test(file.type) || ['.jpg', '.jpeg', '.png', '.heic'].includes(ext);
    add('error',
      isImage
        ? 'This is a photo file. The court only accepts PDF files here.'
        : `This file type (${ext || file.type || 'unknown'}) is not accepted here.`,
      isImage
        ? 'Put your photos into one PDF. On most phones: open the photos, choose Print, then "Save as PDF".'
        : `Save it as a PDF and attach it again.`);
  }

  if (file.pdf) {
    if (ext === '.pdf' && !file.pdf.isPdf) {
      add('error', 'This file ends in .pdf but is not really a PDF inside. The court will not be able to open it.',
        'Open the original and use "Save as PDF" or "Print to PDF".');
    }
    if (file.pdf.encrypted) {
      add('error', 'This PDF is password-protected or locked. Courts reject locked files.',
        'Open it, then use "Print to PDF" to save an unlocked copy.');
    }
    if (file.pdf.truncated) {
      add('warning', 'This PDF may be incomplete or damaged.', 'Open it and check that every page is there.');
    }
  }

  if (UNSAFE_FILENAME_CHARS.test(file.name)) {
    add('warning', 'The file name has special characters (like # & or %) that some court websites reject.',
      'Rename it using only letters, numbers, and dashes, for example "Answer-Lopez.pdf".');
  }
  if (file.name.length > MAX_FILENAME_LENGTH) {
    add('warning', 'The file name is very long. Some court websites cut it off or reject it.', 'Use a short name.');
  }
  return issues;
}

function acceptedTypes(accept, rules) {
  const extensions = [...rules.allowedExtensions];
  const mimeTypes = [...rules.allowedTypes];
  // If the page says what it accepts, trust the page over our profile.
  if (accept) {
    extensions.length = 0;
    mimeTypes.length = 0;
    for (const part of accept.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean)) {
      if (part.startsWith('.')) extensions.push(part);
      else mimeTypes.push(part);
    }
    if (mimeTypes.includes('image/*')) mimeTypes.push('image/jpeg', 'image/png');
  }
  return { extensions, mimeTypes };
}

/** Which required document does this attached file most likely contain? */
export function matchFileToDocument(fileName, inputLabel, docIds) {
  const haystack = `${fileName} ${inputLabel || ''}`.toLowerCase().replace(/[_\-.]+/g, ' ');
  let best = null;
  let bestScore = 0;
  for (const id of docIds) {
    const doc = DOCUMENTS[id];
    const score = doc.keywords.reduce((sum, word) => sum + (haystack.includes(word) ? word.length : 0), 0);
    if (score > bestScore) {
      best = id;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Put it all together.
 *  answers:    intake answers (decides which documents are needed)
 *  files:      files attached on the current page (from the content script)
 *  checklist:  { [docId]: true } for papers the person says they have ready
 * Returns { documents[], fileIssues[], duplicates[], readyToSubmit }
 */
export function checkPacket({ answers, files = [], checklist = {}, profile }) {
  const docIds = documentIdsFor(answers);
  const attachedByDoc = {};
  const fileIssues = [];

  const seen = new Map();
  const duplicates = [];
  for (const file of files) {
    const signature = `${file.name}|${file.size}`;
    if (seen.has(signature)) {
      duplicates.push(file.name);
      fileIssues.push({ fieldKey: file.inputKey, label: file.name, severity: 'warning',
        message: 'This same file is attached twice.', fix: 'Remove one copy so the clerk does not reject the filing as a duplicate.' });
    }
    seen.set(signature, true);

    fileIssues.push(...checkFile(file, profile));
    const docId = matchFileToDocument(file.name, file.inputLabel, docIds);
    if (docId) (attachedByDoc[docId] ||= []).push(file.name);
  }

  const documents = docIds.map((id) => {
    const doc = DOCUMENTS[id];
    const attached = attachedByDoc[id] || [];
    let status = 'missing';
    if (attached.length) status = 'attached';
    else if (checklist[id]) status = 'ready';
    else if (doc.optional) status = 'optional';
    return { id, ...doc, status, attached };
  });

  // Only documents that must be uploaded block submission; evidence goes to the hearing.
  const blocking = documents.filter((d) => d.attach && d.status !== 'attached');
  const hasFileErrors = fileIssues.some((i) => i.severity === 'error');
  const leadMissing = answers.papers === 'summons' && files.length > 0 && !attachedByDoc.answer;

  return {
    documents,
    fileIssues,
    duplicates,
    leadMissing,
    readyToSubmit: files.length > 0 && blocking.length === 0 && !hasFileErrors,
    blocking: blocking.map((d) => d.title),
  };
}
