// Claude via the Anthropic SDK. Needs ANTHROPIC_API_KEY (or an `ant auth login` profile).
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { ModelError } from './prompts.js';

let client;

export const anthropicProvider = {
  name: 'anthropic',
  label: 'Claude',
  about: 'Sent to Anthropic. Usually faster than a local model.',
  model: config.anthropicModel,
  configured: Boolean(config.anthropicApiKey),
  // The full motion is sent with every claim and prompt-cached, so it is cheap to include.
  fullMotionInAssessments: true,
  concurrency: 4,

  async generate({ system, parts, schema, effort, maxTokens, signal }) {
    client ??= new Anthropic();
    const stream = client.beta.messages.stream(
      {
        model: config.anthropicModel,
        max_tokens: maxTokens,
        thinking: { type: 'adaptive' },
        output_config: { effort, format: { type: 'json_schema', schema } },
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: [
          {
            role: 'user',
            content: parts.map((p) =>
              p.cache
                ? { type: 'text', text: p.text, cache_control: { type: 'ephemeral' } }
                : { type: 'text', text: p.text },
            ),
          },
        ],
        // If a safety classifier declines, the API retries on Anthropic's recommended model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      { signal },
    );
    const message = await stream.finalMessage();
    if (message.stop_reason === 'refusal') throw new ModelError('The model declined to review this text.');
    if (message.stop_reason === 'max_tokens') {
      throw new ModelError('The model ran out of output space. Try a shorter document.');
    }
    return message.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');
  },

  describeError(err) {
    if (err instanceof Anthropic.AuthenticationError) return 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.';
    if (err instanceof Anthropic.RateLimitError) return 'Rate limited by the Anthropic API. Wait a minute and retry.';
    if (err instanceof Anthropic.BadRequestError) return `The request was rejected: ${err.message}`;
    if (err instanceof Anthropic.APIConnectionError) return 'Could not reach the Anthropic API.';
    if (err instanceof Anthropic.APIError) return `Anthropic API error (${err.status ?? 'unknown'}).`;
    if (/authentication method/i.test(err?.message ?? '')) {
      return 'No Anthropic credentials found. Set ANTHROPIC_API_KEY in .env, or pick another LLM_PROVIDER.';
    }
    return null;
  },
};
