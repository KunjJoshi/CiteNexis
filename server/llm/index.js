// The model a review uses, and the two review tasks (find claims, assess one claim).
// A review runs on this site's model (LLM_PROVIDER, or the first provider with a key), or on the
// visitor's own API key, which is used for that review only and never saved.
import { config } from '../config.js';
import { anthropicProvider, makeAnthropicProvider } from './anthropic.js';
import { geminiProvider, makeGeminiProvider } from './gemini.js';
import { openaiProvider, openrouterProvider, makeOpenAIProvider, makeOpenRouterProvider } from './openai.js';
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

// The order in which a default is picked when LLM_PROVIDER is unset.
const ALL = [openrouterProvider, openaiProvider, anthropicProvider, geminiProvider];

if (config.llmProvider && !ALL.some((p) => p.name === config.llmProvider)) {
  throw new Error(`Unknown LLM_PROVIDER "${config.llmProvider}". Use one of: ${ALL.map((p) => p.name).join(', ')}.`);
}

// Usable without further setup. LLM_PROVIDER counts as opting in (Claude can sign in without a key).
const ready = (p) => p.configured || p.name === config.llmProvider;

/** The model this site provides: LLM_PROVIDER's, or the first with a key. Null if none is set up. */
export const siteProvider = ALL.find((p) => p.name === config.llmProvider && ready(p)) ?? ALL.find(ready) ?? null;

// Visitors can bring their own key. The provider is known from the key's prefix, checked in this order.
// `shape` is the key's full format, to catch a key cut short or with extra characters before a review starts.
// Only the provider can tell whether a well-formed key is real; that shows when the review runs.
const OWN_KEY_PROVIDERS = [
  { id: 'openrouter', label: 'OpenRouter', prefix: 'sk-or-', shape: '^sk-or-v1-[0-9a-f]{64}$', model: config.openrouterModel, make: makeOpenRouterProvider },
  { id: 'anthropic', label: 'Claude', prefix: 'sk-ant-', shape: '^sk-ant-[A-Za-z0-9_-]{80,}$', model: config.anthropicModel, make: makeAnthropicProvider },
  { id: 'gemini', label: 'Gemini', prefix: 'AIza', shape: '^AIza[A-Za-z0-9_-]{35}$', model: config.geminiModel, make: makeGeminiProvider },
  { id: 'openai', label: 'OpenAI', prefix: 'sk-', shape: '^sk-[A-Za-z0-9_-]{20,}$', model: config.openaiModel, make: makeOpenAIProvider },
];
const ownKeyKind = (key) => OWN_KEY_PROVIDERS.find((k) => key.startsWith(k.prefix));
// Model ids look like "gpt-5-mini", "openai/gpt-5-mini" or "gemini-2.5-flash:latest".
const MODEL_ID = /^[\w.:/-]{1,100}$/;

/** What the app shows in its model picker: this site's model, and whether visitors may use their own key. */
export async function listModels() {
  return {
    site: siteProvider
      ? { available: true, provider: siteProvider.name, label: siteProvider.label, model: siteProvider.model, about: siteProvider.about }
      : { available: false, reason: "This site doesn't provide a model. Choose Bring your own key instead." },
    ownKey: {
      allowed: config.allowOwnKey,
      providers: OWN_KEY_PROVIDERS.map(({ id, label, prefix, shape, model }) => ({ id, label, prefix, shape, model })),
    },
  };
}

/**
 * The provider and model for a new review: on the visitor's `apiKey` if given, otherwise this site's.
 * The key lives only in the returned provider, for this one review; it is never saved.
 * @returns {Promise<{ provider: object, model: string } | { error: string }>}
 */
export async function resolveProvider({ apiKey, model } = {}) {
  model = model?.trim() || undefined;
  if (model && !MODEL_ID.test(model)) return { error: 'That model name has characters a model id never has.' };
  apiKey = apiKey?.trim();
  if (apiKey) {
    if (!config.allowOwnKey) return { error: "This site doesn't accept your own API key." };
    const kind = ownKeyKind(apiKey);
    if (!kind) return { error: "That doesn't look like an OpenAI (sk-…), OpenRouter (sk-or-…), Claude (sk-ant-…) or Gemini (AIza…) key." };
    if (!new RegExp(kind.shape).test(apiKey)) {
      return { error: `That ${kind.label} key looks incomplete or has extra characters. Copy it again from ${kind.label}.` };
    }
    const provider = kind.make({ apiKey, model: model ?? kind.model, ownKey: true });
    return { provider, model: provider.model, ownKey: true };
  }
  if (!siteProvider) return { error: "This site doesn't provide a model. Enter your own API key." };
  // The site's model is fixed: a visitor can't run a different (maybe pricier) one on the owner's key.
  if (model && model !== siteProvider.model) return { error: `"${model}" is not the included model.` };
  return { provider: siteProvider, model: siteProvider.model };
}

/**
 * Check a visitor's own key with the provider, without running a model (so it costs nothing).
 * @returns {Promise<{ ok: true, label: string, model: string } | { ok: false, error: string }>}
 */
export async function checkOwnKey({ apiKey, model } = {}) {
  const chosen = await resolveProvider({ apiKey: apiKey?.trim() || '-', model });
  if (chosen.error) return { ok: false, error: chosen.error };
  const { provider } = chosen;
  try {
    await provider.checkKey(AbortSignal.timeout(15000));
    return { ok: true, label: provider.label, model: provider.model };
  } catch (err) {
    if (err?.name === 'TimeoutError') return { ok: false, error: `${provider.label} didn't answer in time. Try again.` };
    return { ok: false, error: provider.describeError(err) ?? 'Could not check the key.' };
  }
}

/** How a review records the model that checked it. */
export const modelInfo = (provider, model = provider.model, ownKey = false) => ({
  provider: provider.name,
  label: ownKey ? `${provider.label} (own key)` : provider.label,
  model,
  ...(ownKey ? { ownKey: true } : {}),
});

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
