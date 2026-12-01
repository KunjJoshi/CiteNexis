// A local model served by Ollama (https://ollama.com). Free, and nothing leaves this machine.
import { config } from '../config.js';
import { ModelError } from './prompts.js';

class OllamaError extends Error {
  constructor(status, message, model) {
    super(message);
    this.status = status;
    this.model = model;
  }
}

// Models without a thinking mode reject the `think` option; remember which, and stop sending it to them.
const noThink = new Set();

async function chat({ system, parts, schema, maxTokens, signal, model }) {
  const sendThink = !noThink.has(model);
  // Ollama silently drops text that does not fit the context window; fail clearly instead.
  const approxTokens = Math.ceil((system.length + parts.reduce((n, p) => n + p.text.length, 0)) / 3.5);
  if (approxTokens > config.ollamaContext - 2048) {
    throw new ModelError(
      `This document (~${approxTokens.toLocaleString()} tokens) is too long for the local model's context window ` +
        `(OLLAMA_CONTEXT=${config.ollamaContext}). Raise OLLAMA_CONTEXT if your machine has the memory, or split the motion.`,
    );
  }
  let res;
  try {
    res = await fetch(`${config.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: schema,
        ...(sendThink ? { think: false } : {}),
        options: { temperature: 0.1, num_ctx: config.ollamaContext, num_predict: Math.min(maxTokens, 8192) },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: parts.map((p) => p.text).join('\n\n') },
        ],
      }),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new OllamaError(0, `Could not reach Ollama at ${config.ollamaUrl}.`);
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 400 && sendThink && /think/i.test(body.error ?? '')) {
      noThink.add(model);
      return chat({ system, parts, schema, maxTokens, signal, model });
    }
    throw new OllamaError(res.status, body.error ?? `HTTP ${res.status}`, model);
  }
  if (body.done_reason === 'length') throw new ModelError('The local model ran out of output space.');
  return body.message?.content ?? '';
}

// Whether Ollama is running, and which models it has, checked at most every few seconds.
const CHECK_TTL_MS = 5000;
let lastCheck = { at: 0, result: null };

async function checkOllama() {
  try {
    const res = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { models = [] } = await res.json();
    // Embedding-only models can't answer chat requests, so leave them out of the choices.
    const choices = models
      .filter((m) => !/embed/i.test(m.name) && !(m.details?.family ?? '').match(/bert/i))
      .map((m) => m.name)
      .sort();
    if (!choices.length) {
      return { available: false, reason: `No models are downloaded yet. Pull one with: ollama pull <model>` };
    }
    // The first is selected until someone picks another; the browser remembers each person's pick.
    return { available: true, choices, defaultChoice: choices[0] };
  } catch {
    return { available: false, reason: `Ollama isn't running at ${config.ollamaUrl}. Install it from ollama.com and start it.` };
  }
}

export const ollamaProvider = {
  name: 'ollama',
  label: 'Local (Ollama)',
  about: 'Runs on the computer hosting Motion Review. Nothing is sent anywhere. Usually slower than a cloud model.',
  model: null, // chosen per review from the installed models
  local: true,

  /** @returns {Promise<{ available: boolean, reason?: string, choices?: string[], defaultChoice?: string }>} */
  check() {
    if (Date.now() - lastCheck.at > CHECK_TTL_MS) lastCheck = { at: Date.now(), result: checkOllama() };
    return lastCheck.result;
  },
  // Local models run one request at a time and have smaller context windows,
  // so each claim gets the surrounding part of the motion rather than all of it.
  fullMotionInAssessments: false,
  concurrency: 1,
  generate: chat,

  describeError(err) {
    if (!(err instanceof OllamaError)) return null;
    if (err.status === 0) return `${err.message} Install Ollama from ollama.com and make sure it is running.`;
    if (err.status === 404) return `Local model "${err.model}" is not installed. Run: ollama pull ${err.model}`;
    return `Ollama error: ${err.message}`;
  },
};
