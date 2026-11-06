// Builds what the chatbot sees for one question: the most relevant parts of
// the court page, the form layout, any errors on screen, and matching entries
// from the built-in guide.

import { chunkBlocks, describeFields } from './context-parser.js';
import { rankChunks } from './retrieval.js';
import { redactSensitive } from './redact.js';
import { KNOWLEDGE_BASE } from '../data/knowledge-base.js';

const PAGE_BUDGET_CHARS = 7000;
const KB_BUDGET_CHARS = 2500;

const KB_CHUNKS = KNOWLEDGE_BASE.map((entry) => ({ ...entry, source: 'guide', kind: 'text' }));

/**
 * snapshot: { url, title, blocks, fields } from the content script (or null).
 * situation: short text describing the person's case and plan progress.
 * Returns { prompt, sources } where sources lists what was included, for the UI.
 */
export function buildQuestionContext({ question, snapshot, situation }) {
  const sources = [];
  const sections = [];

  if (snapshot) {
    const pageChunks = chunkBlocks(snapshot.blocks || []);
    const errors = pageChunks.filter((c) => c.kind === 'error');
    const ranked = rankChunks(question, pageChunks, { k: 8 });

    // Always include on-screen errors, then the best matches, then the top of
    // the page so a vague question ("what do I do here?") still has context.
    const picked = takeWithinBudget(uniqueById([...errors, ...ranked, ...pageChunks.slice(0, 3)]), PAGE_BUDGET_CHARS);
    for (const chunk of picked) sources.push({ source: 'page', heading: chunk.heading, preview: chunk.text.slice(0, 120) });

    sections.push(
      `<court_page url="${escapeAttr(snapshot.url)}" title="${escapeAttr(snapshot.title)}">`,
      picked.map((c) => formatChunk(c)).join('\n\n') || '(No readable text found on this page.)',
      '</court_page>',
    );
    if (snapshot.fields?.length) {
      sections.push('<form_boxes_on_page>', describeFields(snapshot.fields), '</form_boxes_on_page>');
    }
  } else {
    sections.push('<court_page>(The extension could not read the current tab.)</court_page>');
  }

  const guide = takeWithinBudget(rankChunks(question, KB_CHUNKS, { k: 3, minRelative: 0.5 }), KB_BUDGET_CHARS);
  if (guide.length) {
    for (const chunk of guide) sources.push({ source: 'guide', heading: chunk.heading, preview: chunk.text.slice(0, 120) });
    sections.push('<general_guide>', guide.map((c) => formatChunk(c)).join('\n\n'), '</general_guide>');
  }

  if (situation) sections.push('<their_situation>', situation, '</their_situation>');
  sections.push('<question>', question, '</question>');

  return { prompt: redactSensitive(sections.join('\n')), sources: uniqueSources(sources) };
}

/** For offline mode: the best passages to show when the AI is unavailable. */
export function offlineAnswer({ question, snapshot }) {
  const pageChunks = snapshot ? chunkBlocks(snapshot.blocks || []) : [];
  const page = rankChunks(question, pageChunks, { k: 2 });
  const guide = rankChunks(question, KB_CHUNKS, { k: 2, minRelative: 0.5 });
  return [...page, ...guide].map((c) => ({ source: c.source, heading: c.heading, text: redactSensitive(c.text) }));
}

function formatChunk(chunk) {
  const heading = chunk.heading ? `## ${chunk.heading}\n` : '';
  const tag = chunk.kind === 'error' ? '[ERROR MESSAGE ON SCREEN] ' : '';
  return `${heading}${tag}${chunk.text}`;
}

function uniqueSources(sources) {
  const seen = new Set();
  return sources.filter((s) => {
    const key = `${s.source}|${s.heading}`;
    return seen.has(key) ? false : seen.add(key);
  });
}

function uniqueById(chunks) {
  const seen = new Set();
  return chunks.filter((c) => (seen.has(c.id) ? false : seen.add(c.id)));
}

function takeWithinBudget(chunks, budget) {
  const picked = [];
  let used = 0;
  for (const chunk of chunks) {
    if (used + chunk.text.length > budget) continue;
    picked.push(chunk);
    used += chunk.text.length;
  }
  return picked;
}

function escapeAttr(text) {
  return String(text || '').replace(/"/g, '&quot;').slice(0, 300);
}
