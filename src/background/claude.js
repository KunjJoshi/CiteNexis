// Talks to Claude. The page context arrives already built and redacted by rag.js.

import Anthropic from '@anthropic-ai/sdk';

export const MODEL = 'claude-opus-5-5';

export const SYSTEM_PROMPT = `You are a calm, kind helper built into a browser extension. You help people who are representing themselves in an eviction case use their court's e-filing website. Many of them are tenants facing eviction after asking for repairs or living with poor conditions. They are often stressed, short on time, and new to courts.

How to answer:
- Use plain words at about a 6th-grade reading level. Short sentences. Explain any legal term the first time you use it.
- Start with the direct answer or the next concrete step, then add detail only if it helps.
- When the question is about the website, ground your answer in the <court_page> text and <form_boxes_on_page>. Name the exact box, button, or menu choice as it appears on the page. If the page does not say, say so rather than guessing.
- Use <general_guide> for background, but if it conflicts with the court page, the court page wins.
- If an [ERROR MESSAGE ON SCREEN] is present and related, explain what it means and how to fix it.
- Never invent form numbers, fees, deadlines, or rules. If you are unsure, tell them how to confirm (the summons, the court self-help center, or the clerk).
- Be warm but not gushing. Acknowledge stress briefly when it fits; do not lecture.
- You give legal information, not legal advice. For decisions that depend on their specific facts (which defenses to raise, whether to settle), share general information and suggest free legal aid (lawhelp.org) or the court self-help center. Mention this once, not in every message.
- If they mention a lockout happening now, utilities shut off, threats, or violence, tell them right away to contact legal aid or call 911 if they are in danger.
- Do not ask them to type sensitive numbers (Social Security, bank, or card numbers) into this chat.
- Keep answers short: usually under 150 words. Use a numbered list for steps.`;

export function friendlyError(error) {
  if (error instanceof Anthropic.AuthenticationError) {
    return 'The API key was not accepted. Please check it in Settings.';
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'The helper is busy right now. Please wait a minute and try again.';
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return 'Could not connect. Please check your internet connection.';
  }
  if (error instanceof Anthropic.APIError) {
    return `Something went wrong on our side (${error.status ?? 'error'}). Please try again.`;
  }
  return 'Something went wrong. Please try again.';
}

/**
 * Stream an answer. `messages` is the full conversation, ending with the new
 * user turn. Calls onText for each piece of text as it arrives and resolves
 * with the final message (whose content is appended to history unchanged).
 */
export async function streamAnswer({ apiKey, messages, onText, signal }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const stream = client.beta.messages.stream(
    {
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages,
      // If a safety classifier declines, retry on Anthropic's recommended model instead of failing.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    },
    { signal },
  );

  stream.on('text', (text) => onText(text));
  const message = await stream.finalMessage();

  if (message.stop_reason === 'refusal') {
    return {
      message,
      refused: true,
      notice: 'I can\'t help with that one. For questions about your case, the court self-help center or a legal aid office (lawhelp.org) can help.',
    };
  }
  return { message, refused: false };
}
