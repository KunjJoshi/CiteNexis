// Google Gemini via its REST API. A free key from https://aistudio.google.com/apikey works,
// within the free tier's per-minute limits, which this module paces itself to respect.
import { config } from '../config.js';
import { ModelError } from './prompts.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

class GeminiError extends Error {
  constructor(status, message, retryAfterMs) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

// ---- pacing: keep under the requests-per-minute limit ---------------------------

// One pacer per key, since the limit is per key.
function makePacer() {
  let nextSlot = 0;
  return async function waitForSlot(signal) {
    const interval = 60_000 / config.geminiRpm;
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + interval;
    if (at > now) await sleep(at - now, signal);
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error('Aborted'));
    }, { once: true });
  });
}

function retryDelayMs(body) {
  const info = body?.error?.details?.find((d) => d['@type']?.endsWith('RetryInfo'));
  const secs = parseFloat(info?.retryDelay);
  return Number.isFinite(secs) ? secs * 1000 : null;
}

// Some models reject a JSON schema in the request; `state.schemaSupported` remembers that, per provider.
async function call({ apiKey, model, state, system, text, schema, maxTokens, signal }) {
  const generationConfig = { responseMimeType: 'application/json', maxOutputTokens: maxTokens, temperature: 0.2 };
  if (state.schemaSupported) generationConfig.responseJsonSchema = schema;

  const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig,
    }),
    signal,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = body?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 400 && state.schemaSupported && /schema/i.test(message)) {
      state.schemaSupported = false;
      return call({ apiKey, model, state, system, text, schema, maxTokens, signal });
    }
    throw new GeminiError(res.status, message, retryDelayMs(body));
  }

  const candidate = body.candidates?.[0];
  if (!candidate) {
    throw new ModelError(`Gemini returned no answer${body.promptFeedback?.blockReason ? ` (blocked: ${body.promptFeedback.blockReason})` : ''}.`);
  }
  if (candidate.finishReason === 'MAX_TOKENS') {
    throw new ModelError('The model ran out of output space. Try a shorter document.');
  }
  if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST'].includes(candidate.finishReason)) {
    throw new ModelError(`Gemini declined to answer (${candidate.finishReason.toLowerCase()}).`);
  }
  return (candidate.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

/** A Gemini provider. `ownKey` marks a visitor's own key, so errors don't point at this server's .env. */
export function makeGeminiProvider({ apiKey = config.geminiApiKey, model = config.geminiModel, ownKey = false } = {}) {
  const waitForSlot = makePacer();
  const state = { schemaSupported: true };
  const keyVar = ownKey ? 'the key you entered' : 'GEMINI_API_KEY';
  return {
  name: 'gemini',
  label: 'Gemini',
  about: 'Sent to Google, which may use free-tier data to improve its products. Not for confidential filings.',
  model,
  configured: Boolean(apiKey),
  fullMotionInAssessments: true,
  concurrency: 2,

  async generate({ system, parts, schema, maxTokens, signal }) {
    const text = parts.map((p) => p.text).join('\n\n');
    for (let attempt = 0; ; attempt++) {
      await waitForSlot(signal);
      try {
        return await call({ apiKey, model, state, system, text, schema, maxTokens: Math.min(maxTokens, 65536), signal });
      } catch (err) {
        const retryable = err instanceof GeminiError && (err.status === 429 || err.status >= 500);
        if (!retryable || attempt >= 4) throw err;
        await sleep(err.retryAfterMs ?? 2 ** attempt * 5000, signal);
      }
    }
  },

  /** Does the key work, and can it use the model? Looking the model up costs nothing. */
  async checkKey(signal) {
    const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': apiKey }, signal });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new GeminiError(res.status, body?.error?.message ?? `HTTP ${res.status}`);
    }
  },

  describeError(err) {
    if (!(err instanceof GeminiError)) return null;
    if (err.status === 400 && /api key/i.test(err.message)) return `The Gemini API key was rejected. Check ${keyVar}.`;
    if (err.status === 403) return `The Gemini API key is not allowed to use ${model}. Check ${keyVar}.`;
    if (err.status === 404) return `Gemini model "${model}" was not found.${ownKey ? ' Enter a current model name.' : ' Set GEMINI_MODEL to a current model.'}`;
    if (err.status === 429) return 'Gemini free-tier limit reached. Wait a minute (or until tomorrow for the daily limit) and retry.';
    return `Gemini API error (${err.status}): ${err.message}`;
  },
};
}

export const geminiProvider = makeGeminiProvider();
