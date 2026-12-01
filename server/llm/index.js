// The model providers a review can use, and the two review tasks (find claims, assess one claim).
// Every provider with credentials is offered, plus Ollama, which runs locally and needs none.
// Each review picks one; LLM_PROVIDER sets the default.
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

// Display order, and the order in which a default is picked when LLM_PROVIDER is unset.
const ALL = [openrouterProvider, openaiProvider, anthropicProvider, geminiProvider, ollamaProvider];

if (config.llmProvider && !ALL.some((p) => p.name === config.llmProvider)) {
  throw new Error(`Unknown LLM_PROVIDER "${config.llmProvider}". Use one of: ${ALL.map((p) => p.name).join(', ')}.`);
}

// Usable without further setup. LLM_PROVIDER counts as opting in (Claude can sign in without a key).
const ready = (p) => p.configured || p.local || p.name === config.llmProvider;

/**
 * The providers shown in the app: every ready one, plus OpenAI even without a key, so people can see
 * it is an option. It shows as unavailable, with how to set it up, until OPENAI_API_KEY is set.
 */
export const providers = ALL.filter((p) => ready(p) || p === openaiProvider);

export const defaultProvider =
  providers.find((p) => p.name === config.llmProvider) ?? providers.find((p) => ready(p) && !p.local) ?? ollamaProvider;

const statusOf = async (p) => {
  if (!ready(p)) return { available: false, reason: p.setupHint };
  return p.check ? p.check() : { available: true };
};

// A provider either has one configured model, or (Ollama) a list of installed ones to choose from.
function withModel(p, { choices, defaultChoice, ...status }) {
  return choices ? { ...status, model: defaultChoice, choices } : { ...status, model: p.model };
}

/** What the app shows in its model picker. */
export async function listModels() {
  return Promise.all(
    providers.map(async (p) => ({
      id: p.name,
      label: p.label,
      about: p.about,
      local: Boolean(p.local),
      default: p === defaultProvider,
      ...withModel(p, await statusOf(p)),
    })),
  );
}

/**
 * The provider and model for a new review: the ones named, or the defaults.
 * @returns {Promise<{ provider: object, model: string } | { error: string }>}
 *   an error if either is unknown or the provider is not usable right now.
 */
export async function resolveProvider(name, model) {
  const provider = name ? providers.find((p) => p.name === name) : defaultProvider;
  if (!provider) return { error: `"${name}" is not one of the models set up on this server.` };
  const status = withModel(provider, await statusOf(provider));
  if (!status.available) return { error: status.reason };
  if (!model) return { provider, model: status.model };
  if (status.choices ? !status.choices.includes(model) : model !== status.model) {
    return { error: `"${model}" is not available for ${provider.label}.` };
  }
  return { provider, model };
}

/** How a review records the model that checked it. */
export const modelInfo = (provider, model = provider.model) => ({ provider: provider.name, label: provider.label, model });

/** The review tasks, run on one provider and model. */
export function reviewerFor(provider, model = provider.model) {
  /** Run a task and parse its JSON, retrying once if the model returns malformed output. */
  async function generateJSON(request) {
    for (let attempt = 0; ; attempt++) {
      const text = await provider.generate({ ...request, model });
      try {
        return parseJSON(text);
      } catch {
        if (attempt >= 1) throw new ModelError('The model returned malformed output twice in a row.');
      }
    }
  }

  return {
    concurrency: config.assessConcurrencyOverride ?? provider.concurrency,

    async extractClaims(motionText, { signal } = {}) {
      const data = await generateJSON({
        system: EXTRACT_SYSTEM,
        parts: [{ text: extractUserText(motionText) }],
        schema: EXTRACT_SCHEMA,
        effort: config.extractEffort,
        maxTokens: 64000,
        signal,
      });
      return normalizeExtraction(data);
    },

    async assessClaim({ motionText, claim, passages, signal }) {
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
    },

    describeError(err) {
      if (err instanceof ModelError) return err.message;
      return provider.describeError(err) ?? err?.message ?? 'Unknown error.';
    },
  };
}
