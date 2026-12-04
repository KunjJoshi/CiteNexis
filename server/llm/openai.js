// OpenAI-compatible chat APIs via the official OpenAI SDK:
//  - OpenAI itself (OPENAI_API_KEY)
//  - OpenRouter (OPENROUTER_API_KEY, or an "sk-or-" key in OPENAI_API_KEY), which routes to many models
import OpenAI from 'openai';
import { config } from '../config.js';
import { ModelError } from './prompts.js';

function makeProvider({ name, label, about, setupHint, apiKey, baseURL, model, extraBody = {}, headers, billingUrl }) {
  let client;
  let suggestion = null; // available models, looked up after a "model not found" error

  async function chatModelsForKey() {
    try {
      const ids = [];
      for await (const m of client.models.list()) ids.push(m.id);
      const wanted = /(^|\/)(gpt|o\d|chatgpt|claude|gemini|llama|qwen|mistral|deepseek)/i;
      return ids.filter((id) => wanted.test(id)).sort().slice(-15);
    } catch {
      return [];
    }
  }

  return {
    name,
    label,
    about,
    setupHint,
    model,
    configured: Boolean(apiKey),
    // The motion goes first in every request, so prefix caching (where supported) reuses it.
    fullMotionInAssessments: true,
    concurrency: 4,

    async generate({ system, parts, schema, maxTokens, signal }) {
      client ??= new OpenAI({ apiKey, baseURL, maxRetries: 1, timeout: config.llmTimeoutMs, defaultHeaders: headers });

      // Streamed, so the connection never sits silent while the model works. If nothing arrives
      // for llmIdleMs (no reasoning, no text), the request is abandoned instead of hanging.
      const idle = new AbortController();
      const onAbort = () => idle.abort(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      let idleTimer;
      let stalled = false;
      const kick = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          stalled = true;
          idle.abort();
        }, config.llmIdleMs);
      };

      let content = '';
      let refusal = '';
      let finish = null;
      try {
        kick();
        const stream = await client.chat.completions.create(
          {
            model,
            stream: true,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: parts.map((p) => p.text).join('\n\n') },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'review_output', schema, strict: true },
            },
            max_completion_tokens: Math.min(maxTokens, config.openaiMaxOutput),
            ...(config.openaiReasoningEffort ? { reasoning_effort: config.openaiReasoningEffort } : {}),
            ...extraBody,
          },
          { signal: idle.signal },
        );
        for await (const chunk of stream) {
          kick();
          // OpenRouter reports upstream failures mid-stream as a chunk with an error object.
          if (chunk?.error) {
            throw new ModelError(`${label} error: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.delta?.content) content += choice.delta.content;
          if (choice.delta?.refusal) refusal += choice.delta.refusal;
          if (choice.finish_reason) finish = choice.finish_reason;
        }
      } catch (err) {
        if (stalled) {
          throw new ModelError(`${label} stopped responding for ${Math.round(config.llmIdleMs / 1000)} seconds. Try again.`);
        }
        if (err instanceof OpenAI.NotFoundError && !suggestion) suggestion = await chatModelsForKey();
        throw err;
      } finally {
        clearTimeout(idleTimer);
        signal?.removeEventListener('abort', onAbort);
      }

      if (refusal) throw new ModelError(`The model declined: ${refusal}`);
      if (finish === 'length') throw new ModelError('The model ran out of output space. Try a shorter document.');
      if (finish === 'content_filter') throw new ModelError(`${label} filtered this response.`);
      if (!content && !finish) throw new ModelError(`${label} returned no answer.`);
      return content;
    },

    describeError(err) {
      const keyVar = name === 'openrouter' ? 'OPENROUTER_API_KEY' : 'OPENAI_API_KEY';
      if (err instanceof OpenAI.AuthenticationError) return `The ${label} API key was rejected. Check ${keyVar} in .env.`;
      if (err?.status === 402 || (err instanceof OpenAI.RateLimitError && err.code === 'insufficient_quota')) {
        return `Your ${label} account is out of credit. Add credit at ${billingUrl}.`;
      }
      if (err instanceof OpenAI.RateLimitError) {
        return `Rate limited by ${label}. Wait a minute and retry, or set ASSESS_CONCURRENCY=1.`;
      }
      if (err instanceof OpenAI.NotFoundError) {
        const options = suggestion?.length ? ` Models on your key include: ${suggestion.join(', ')}.` : '';
        return `${label} model "${model}" is not available. Set OPENAI_MODEL in .env.${options}`;
      }
      if (err instanceof OpenAI.PermissionDeniedError) return `Your ${label} key is not allowed to use this model.`;
      if (err instanceof OpenAI.BadRequestError) return `${label} rejected the request: ${err.message}`;
      if (err instanceof OpenAI.APIConnectionError) return `Could not reach the ${label} API.`;
      if (err instanceof OpenAI.APIError) return `${label} API error (${err.status ?? 'unknown'}): ${err.message}`;
      return null;
    },
  };
}

// The company behind an OpenRouter model id: "openai/gpt-5-mini" -> "OpenAI".
const VENDORS = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', 'meta-llama': 'Meta', mistralai: 'Mistral', deepseek: 'DeepSeek', 'x-ai': 'xAI', qwen: 'Qwen' };
export function openrouterAbout(model) {
  const [vendor, name] = String(model ?? '').split('/');
  if (!name) return "Sent to OpenRouter and the model's vendor.";
  const company = VENDORS[vendor] ?? vendor;
  return `Runs ${company}'s ${name} through OpenRouter. Sent to OpenRouter and ${company}.`;
}

export const openaiProvider = makeProvider({
  name: 'openai',
  label: 'OpenAI',
  about: 'Sent to OpenAI.',
  setupHint: config.openaiKeyIsOpenRouter
    ? "The key in OPENAI_API_KEY is an OpenRouter key (sk-or-…), so it's used under OpenRouter, which runs the same models. To use OpenAI directly, add an OpenAI key (sk-proj-…) and restart the server."
    : 'Add OPENAI_API_KEY to .env and restart the server.',
  apiKey: config.openaiApiKey,
  model: config.openaiModel,
  billingUrl: 'platform.openai.com',
});

export const openrouterProvider = makeProvider({
  name: 'openrouter',
  label: 'OpenRouter',
  about: openrouterAbout(config.openrouterModel),
  apiKey: config.openrouterApiKey,
  baseURL: 'https://openrouter.ai/api/v1',
  model: config.openrouterModel,
  // Only route to upstream providers that honour the JSON schema.
  extraBody: { provider: { require_parameters: true } },
  headers: { 'X-Title': 'Motion Review' },
  billingUrl: 'openrouter.ai/settings/credits',
});
