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

let nextSlot = 0;
async function waitForSlot(signal) {
  const interval = 60_000 / config.geminiRpm;
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + interval;
  if (at > now) await sleep(at - now, signal);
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

// Some models reject a JSON schema in the request; remember and fall back to prompt-only JSON.
let schemaSupported = true;

async function call({ system, text, schema, maxTokens, signal }) {
  const generationConfig = { responseMimeType: 'application/json', maxOutputTokens: maxTokens, temperature: 0.2 };
  if (schemaSupported) generationConfig.responseJsonSchema = schema;

  const res = await fetch(`${BASE}/models/${encodeURIComponent(config.geminiModel)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiApiKey },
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
    if (res.status === 400 && schemaSupported && /schema/i.test(message)) {
      schemaSupported = false;
      return call({ system, text, schema, maxTokens, signal });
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

export const geminiProvider = {
  name: 'gemini',
  label: 'Gemini',
  about: 'Sent to Google, which may use free-tier data to improve its products. Not for confidential filings.',
  model: config.geminiModel,
  configured: Boolean(config.geminiApiKey),
  fullMotionInAssessments: true,
  concurrency: 2,

  async generate({ system, parts, schema, maxTokens, signal }) {
    const text = parts.map((p) => p.text).join('\n\n');
    for (let attempt = 0; ; attempt++) {
      await waitForSlot(signal);
      try {
        return await call({ system, text, schema, maxTokens: Math.min(maxTokens, 65536), signal });
      } catch (err) {
        const retryable = err instanceof GeminiError && (err.status === 429 || err.status >= 500);
        if (!retryable || attempt >= 4) throw err;
        await sleep(err.retryAfterMs ?? 2 ** attempt * 5000, signal);
      }
    }
  },

  describeError(err) {
    if (!(err instanceof GeminiError)) return null;
    if (err.status === 400 && /api key/i.test(err.message)) return 'The Gemini API key was rejected. Check GEMINI_API_KEY.';
    if (err.status === 403) return 'The Gemini API key is not allowed to use this model. Check GEMINI_API_KEY and GEMINI_MODEL.';
    if (err.status === 404) return `Gemini model "${config.geminiModel}" was not found. Set GEMINI_MODEL to a current model.`;
    if (err.status === 429) return 'Gemini free-tier limit reached. Wait a minute (or until tomorrow for the daily limit) and retry.';
    return `Gemini API error (${err.status}): ${err.message}`;
  },
};
