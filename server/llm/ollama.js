// A local model served by Ollama (https://ollama.com). Free, and nothing leaves this machine.
import { config } from '../config.js';
import { ModelError } from './prompts.js';

class OllamaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Models without a thinking mode reject the `think` option; remember and stop sending it.
let sendThink = true;

async function chat({ system, parts, schema, maxTokens, signal }) {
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
        model: config.ollamaModel,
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
      sendThink = false;
      return chat({ system, parts, schema, maxTokens, signal });
    }
    throw new OllamaError(res.status, body.error ?? `HTTP ${res.status}`);
  }
  if (body.done_reason === 'length') throw new ModelError('The local model ran out of output space.');
  return body.message?.content ?? '';
}

export const ollamaProvider = {
  name: 'ollama',
  model: config.ollamaModel,
  // Local models run one request at a time and have smaller context windows,
  // so each claim gets the surrounding part of the motion rather than all of it.
  fullMotionInAssessments: false,
  concurrency: 1,
  generate: chat,

  describeError(err) {
    if (!(err instanceof OllamaError)) return null;
    if (err.status === 0) return `${err.message} Install Ollama from ollama.com and make sure it is running.`;
    if (err.status === 404) return `Local model "${config.ollamaModel}" is not installed. Run: ollama pull ${config.ollamaModel}`;
    return `Ollama error: ${err.message}`;
  },
};
