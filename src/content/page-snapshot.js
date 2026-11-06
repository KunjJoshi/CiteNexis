// Reads the court page: visible text (with the heading each piece sits under),
// on-screen error messages, form boxes, and attached files.

import { analyzePdfBytes } from '../lib/document-checker.js';

const OWN_UI = '[data-tfh-ui]';
const BLOCK_SELECTOR = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'label', 'legend', 'caption', 'th', 'td', 'dt', 'dd',
  'summary', 'blockquote', 'pre',
  '[role="alert"]', '[role="status"]', '[aria-live]',
  '.error', '.errors', '.field-error', '.validation-message', '.validation-summary-errors', '.invalid-feedback', '.help-block',
].join(',');
const ERROR_SELECTOR = '[role="alert"], .error, .errors, .field-error, .validation-message, .validation-summary-errors, .invalid-feedback';
const MAX_TEXT_CHARS = 60000;
const MAX_ELEMENTS = 3000;

function isVisible(el) {
  if (el.closest(OWN_UI)) return false;
  if (typeof el.checkVisibility === 'function') {
    return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }
  return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
}

export function extractBlocks(doc = document) {
  const blocks = [];
  const headingStack = [];
  const taken = new Set();
  let total = 0;

  const elements = [...doc.body.querySelectorAll(`${BLOCK_SELECTOR}, h1, h2, h3, h4, h5, h6`)].slice(0, MAX_ELEMENTS);
  for (const el of elements) {
    if (total > MAX_TEXT_CHARS) break;
    if (!isVisible(el)) continue;
    // Skip elements inside one we already took, so nested text is not repeated.
    if (hasTakenAncestor(el, taken)) continue;

    const text = (el.innerText || '').trim();
    if (!text) continue;

    const level = /^H([1-6])$/.exec(el.tagName)?.[1];
    if (level) {
      headingStack.length = Number(level) - 1;
      headingStack[Number(level) - 1] = text.slice(0, 120);
      blocks.push({ kind: 'heading', text, headingPath: headingStack.filter(Boolean) });
      taken.add(el);
      total += text.length;
      continue;
    }

    const kind = el.matches(ERROR_SELECTOR) || /^(error|invalid|required)\b/i.test(text) ? 'error' : el.tagName === 'LABEL' ? 'label' : 'text';
    blocks.push({ kind, text, headingPath: headingStack.filter(Boolean) });
    taken.add(el);
    total += text.length;
  }

  // Pages built from bare <div>s yield almost nothing above; fall back to plain text.
  if (total < 200) {
    const text = (doc.body.innerText || '').slice(0, MAX_TEXT_CHARS);
    for (const line of text.split(/\n+/)) {
      if (line.trim()) blocks.push({ kind: 'text', text: line.trim(), headingPath: [] });
    }
  }
  return blocks;
}

function hasTakenAncestor(el, taken) {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (taken.has(node)) return true;
  }
  return false;
}

function labelFor(el, doc) {
  const aria = el.getAttribute('aria-label');
  if (aria) return aria.trim();
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy.split(/\s+/).map((id) => doc.getElementById(id)?.innerText || '').join(' ').trim();
    if (text) return text;
  }
  if (el.id) {
    const label = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (label?.innerText.trim()) return label.innerText.trim();
  }
  const wrapping = el.closest('label');
  if (wrapping?.innerText.trim()) return wrapping.innerText.trim();
  if (el.placeholder) return el.placeholder;
  if (el.title) return el.title;
  // Last resort: the text just before the box.
  const previous = el.previousElementSibling;
  if (previous && !previous.matches('input, select, textarea') && previous.innerText?.trim()) {
    return previous.innerText.trim().slice(0, 120);
  }
  return el.name || '';
}

function sectionFor(el) {
  const fieldset = el.closest('fieldset');
  const legend = fieldset?.querySelector('legend')?.innerText.trim();
  if (legend) return legend;
  const section = el.closest('section, [role="group"], form');
  return section?.querySelector('h1, h2, h3, h4')?.innerText.trim() || '';
}

function isRequired(el, label) {
  return el.required || el.getAttribute('aria-required') === 'true' || /\*\s*$|\(required\)/i.test(label);
}

/** Collect form boxes. Each gets a data-tfh-key so we can highlight it later. */
export function extractFields(doc = document) {
  const fields = [];
  const radioGroups = new Map();
  let index = 0;

  for (const el of doc.querySelectorAll('input, select, textarea')) {
    if (el.closest(OWN_UI)) continue;
    const type = (el.type || el.tagName).toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image', 'password'].includes(type)) continue;
    if (type !== 'file' && !isVisible(el)) continue; // file inputs are often visually hidden behind a button

    if (!el.dataset.tfhKey) el.dataset.tfhKey = `f${index}`;
    index += 1;
    const key = el.dataset.tfhKey;
    const rawLabel = labelFor(el, doc).replace(/\s+/g, ' ').slice(0, 200);
    const label = rawLabel.replace(/\s*\*\s*$/, '').trim(); // the asterisk only means "required"

    if (type === 'radio') {
      const groupName = el.name || key;
      if (!radioGroups.has(groupName)) {
        const fieldset = el.closest('fieldset');
        const group = {
          key, tag: 'input', type: 'radio-group', name: groupName,
          label: fieldset?.querySelector('legend')?.innerText.trim() || groupName,
          section: sectionFor(el), required: false, value: '', selectedText: '', options: [],
        };
        radioGroups.set(groupName, group);
        fields.push(group);
      }
      const group = radioGroups.get(groupName);
      group.options.push(label);
      group.required ||= el.required;
      if (el.checked) {
        group.value = el.value;
        group.selectedText = label;
      }
      continue;
    }

    const field = {
      key,
      tag: el.tagName.toLowerCase(),
      type,
      name: el.name || '',
      id: el.id || '',
      label,
      section: sectionFor(el),
      placeholder: el.placeholder || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      required: isRequired(el, rawLabel),
      pattern: el.getAttribute('pattern') || '',
      title: el.title || '',
      maxLength: el.maxLength > 0 ? el.maxLength : 0,
      value: type === 'file' ? '' : el.value,
      checked: !!el.checked,
    };

    if (field.tag === 'select') {
      field.options = [...el.options].map((o) => o.text.trim()).filter(Boolean);
      field.selectedText = el.selectedOptions[0]?.text.trim() || '';
    }
    if (type === 'file') {
      field.accept = el.accept || '';
      field.files = [...(el.files || [])].map((f) => ({ name: f.name, size: f.size, type: f.type }));
    }
    fields.push(field);
  }
  return fields;
}

/** Attached files, with a quick look inside PDFs for locks and damage. */
export async function extractFiles(doc = document) {
  const results = [];
  for (const input of doc.querySelectorAll('input[type="file"]')) {
    if (input.closest(OWN_UI)) continue;
    const inputLabel = labelFor(input, doc);
    for (const file of input.files || []) {
      const entry = {
        name: file.name, size: file.size, type: file.type,
        inputKey: input.dataset.tfhKey, inputLabel, accept: input.accept || '',
      };
      if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
        entry.pdf = await inspectPdf(file);
      }
      results.push(entry);
    }
  }
  return results;
}

const HEAD_BYTES = 4096;
const TAIL_BYTES = 1024 * 1024;

async function inspectPdf(file) {
  try {
    const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
    const tail = new Uint8Array(await file.slice(Math.max(0, file.size - TAIL_BYTES)).arrayBuffer());
    return analyzePdfBytes(head, tail);
  } catch {
    return null;
  }
}

export async function takeSnapshot(doc = document) {
  return {
    url: location.href,
    title: doc.title,
    blocks: extractBlocks(doc),
    fields: extractFields(doc),
    files: await extractFiles(doc),
    takenAt: Date.now(),
  };
}
