// OpenAI-compatible chat APIs via the official OpenAI SDK:
//  - OpenAI itself (OPENAI_API_KEY)
//  - OpenRouter (OPENROUTER_API_KEY, or an "sk-or-" key in OPENAI_API_KEY), which routes to many models
import OpenAI from 'openai';
import { config } from '../config.js';
import { ModelError } from './prompts.js';

function makeProvider({ name, label, apiKey, baseURL, model, extraBody = {}, headers, billingUrl }) {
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
    model,
    // The motion goes first in every request, so prefix caching (where supported) reuses it.
    fullMotionInAssessments: true,
    concurrency: 4,

    async generate({ system, parts, schema, maxTokens, signal }) {
      client ??= new OpenAI({ apiKey, baseURL, maxRetries: 4, defaultHeaders: headers });
      let completion;
      try {
        completion = await client.chat.completions.create(
          {
            model,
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
          { signal },
        );
      } catch (err) {
        if (err instanceof OpenAI.NotFoundError && !suggestion) suggestion = await chatModelsForKey();
        throw err;
      }

      // OpenRouter can return HTTP 200 with an error object when the upstream model fails.
      if (completion?.error) {
        throw new ModelError(`${label} error: ${completion.error.message ?? JSON.stringify(completion.error)}`);
      }
      const choice = completion.choices?.[0];
      if (!choice) throw new ModelError(`${label} returned no answer.`);
      if (choice.message?.refusal) throw new ModelError(`The model declined: ${choice.message.refusal}`);
      if (choice.finish_reason === 'length') {
        throw new ModelError('The model ran out of output space. Try a shorter document.');
      }
      if (choice.finish_reason === 'content_filter') throw new ModelError(`${label} filtered this response.`);
      return choice.message?.content ?? '';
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

export const openaiProvider = makeProvider({
  name: 'openai',
  label: 'OpenAI',
  apiKey: config.openaiApiKey,
  model: config.openaiModel,
  billingUrl: 'platform.openai.com',
});

export const openrouterProvider = makeProvider({
  name: 'openrouter',
  label: 'OpenRouter',
  apiKey: config.openrouterApiKey,
  baseURL: 'https://openrouter.ai/api/v1',
  model: config.openrouterModel,
  // Only route to upstream providers that honour the JSON schema.
  extraBody: { provider: { require_parameters: true } },
  headers: { 'X-Title': 'Motion Review' },
  billingUrl: 'openrouter.ai/settings/credits',
});
