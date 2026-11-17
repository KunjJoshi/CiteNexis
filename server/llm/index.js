// Picks the configured model provider and runs the two review tasks on it.
import { config } from '../config.js';
import { anthropicProvider } from './anthropic.js';
import { geminiProvider } from './gemini.js';
import { ollamaProvider } from './ollama.js';
import { openaiProvider, openrouterProvider } from './openai.js';
import {
  EXTRACT_SYSTEM,
  EXTRACT_SCHEMA,
  ASSESS_SYSTEM,
  ASSESS_SCHEMA,
  extractUserText,
  assessClaimText,
  motionExcerpt,
  normalizeExtraction,
  normalizeAssessment,
  parseJSON,
  ModelError,
} from './prompts.js';

const PROVIDERS = {
  openai: openaiProvider,
  openrouter: openrouterProvider,
  anthropic: anthropicProvider,
  gemini: geminiProvider,
  ollama: ollamaProvider,
};

export const provider = PROVIDERS[config.llmProvider];
if (!provider) {
  throw new Error(`Unknown LLM_PROVIDER "${config.llmProvider}". Use one of: ${Object.keys(PROVIDERS).join(', ')}.`);
}

export const assessConcurrency = config.assessConcurrencyOverride ?? provider.concurrency;

/** Run a task and parse its JSON, retrying once if the model returns malformed output. */
async function generateJSON(request) {
  for (let attempt = 0; ; attempt++) {
    const text = await provider.generate(request);
    try {
      return parseJSON(text);
    } catch {
      if (attempt >= 1) throw new ModelError('The model returned malformed output twice in a row.');
    }
  }
}

export async function extractClaims(motionText, { signal } = {}) {
  const data = await generateJSON({
    system: EXTRACT_SYSTEM,
    parts: [{ text: extractUserText(motionText) }],
    schema: EXTRACT_SCHEMA,
    effort: config.extractEffort,
    maxTokens: 64000,
    signal,
  });
  return normalizeExtraction(data);
}

export async function assessClaim({ motionText, claim, passages, signal }) {
  const motion = provider.fullMotionInAssessments
    ? `<motion>\n${motionText}\n</motion>`
    : `<motion excerpt="around the claim">\n${motionExcerpt(motionText, claim.span)}\n</motion>`;
  const data = await generateJSON({
    system: ASSESS_SYSTEM,
    // The motion block is identical for every claim, so providers that cache prefixes reuse it.
    parts: [{ text: motion, cache: true }, { text: assessClaimText(claim, passages) }],
    schema: ASSESS_SCHEMA,
    effort: config.assessEffort,
    maxTokens: 32000,
    signal,
  });
  return normalizeAssessment(data, passages);
}

export function describeError(err) {
  if (err instanceof ModelError) return err.message;
  return provider.describeError(err) ?? err?.message ?? 'Unknown error.';
}

export const modelLabel = `${provider.name}: ${provider.model}`;
