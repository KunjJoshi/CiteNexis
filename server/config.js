// Runtime settings. Reads an optional .env file at the project root.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;

// An OpenRouter key ("sk-or-...") also works when pasted into OPENAI_API_KEY.
const openrouterKey =
  env.OPENROUTER_API_KEY || (env.OPENAI_API_KEY?.startsWith('sk-or-') ? env.OPENAI_API_KEY : undefined);

export const config = {
  port: Number(env.PORT ?? 3000),
  dataDir: path.resolve(ROOT, env.DATA_DIR ?? 'data'),
  // Feature flag: have the model propose what the court should do about each claim.
  // Off by default; the judge decides on each claim themselves.
  // On by default: the judge Uses, Ignores or Edits each suggestion. FEATURE_SUGGESTIONS=false turns it off.
  suggestions: !/^(0|false|off|no)$/i.test(env.FEATURE_SUGGESTIONS ?? 'true'),

  // Every provider with credentials can be picked for each review.
  // LLM_PROVIDER sets the default: "openai", "openrouter", "anthropic" (Claude), or "gemini" (free tier).
  // Unset, the first provider with a key is the default.
  llmProvider: env.LLM_PROVIDER || undefined,
  // Let visitors run reviews on their own API key (used for that review only, never saved). On unless "false".
  allowOwnKey: !/^(0|false|off|no)$/i.test(env.ALLOW_OWN_KEY ?? ''),

  // An "sk-or-" key in OPENAI_API_KEY belongs to OpenRouter, not OpenAI.
  openaiApiKey: env.OPENAI_API_KEY?.startsWith('sk-or-') ? undefined : env.OPENAI_API_KEY,
  openaiModel: env.OPENAI_MODEL ?? 'gpt-5-mini',
  openrouterApiKey: openrouterKey,
  // OpenRouter model ids are "vendor/model"; OPENAI_MODEL is accepted too, and gets "openai/" if it has no vendor.
  openrouterModel:
    env.OPENROUTER_MODEL ??
    (env.OPENAI_MODEL ? (env.OPENAI_MODEL.includes('/') ? env.OPENAI_MODEL : `openai/${env.OPENAI_MODEL}`) : 'openai/gpt-5-mini'),
  openaiReasoningEffort: env.OPENAI_REASONING_EFFORT || 'low',
  llmTimeoutMs: Number(env.LLM_TIMEOUT_MS ?? 180000),
  // Streaming: give up if the model sends nothing at all for this long.
  llmIdleMs: Number(env.LLM_IDLE_MS ?? 90000),
  openaiMaxOutput: Number(env.OPENAI_MAX_OUTPUT ?? 32000),
  assessConcurrencyOverride: env.ASSESS_CONCURRENCY ? Number(env.ASSESS_CONCURRENCY) : undefined,

  geminiApiKey: env.GEMINI_API_KEY,
  geminiModel: env.GEMINI_MODEL ?? 'gemini-2.5-flash',
  geminiRpm: Number(env.GEMINI_RPM ?? 5),

  anthropicApiKey: env.ANTHROPIC_API_KEY,
  anthropicModel: env.CLAUDE_MODEL ?? 'claude-opus-5-5',
  extractEffort: env.EXTRACT_EFFORT ?? 'medium',
  assessEffort: env.ASSESS_EFFORT ?? 'high',

  // Embeddings: "voyage" (voyage-law-2, legal-tuned) when VOYAGE_API_KEY is set,
  // otherwise a small local model that runs on this machine.
  embeddingProvider: env.EMBEDDING_PROVIDER ?? (env.VOYAGE_API_KEY ? 'voyage' : 'local'),
  voyageApiKey: env.VOYAGE_API_KEY,
  voyageModel: env.VOYAGE_MODEL ?? 'voyage-law-2',
  localModel: env.LOCAL_EMBEDDING_MODEL ?? 'Xenova/bge-small-en-v1.5',
  // fp32 (default) or q8 (quantized: about a quarter of the memory, near-identical results).
  // Changing it starts a separate index, so guidelines must be uploaded again.
  localDtype: env.LOCAL_EMBEDDING_DTYPE ?? 'fp32',
  localEmbedBatch: Math.max(1, Number(env.LOCAL_EMBEDDING_BATCH ?? 8)),

  // Load the built-in sample guidelines (Ashford County) into an empty library. On unless "false".
  sampleGuidelines: !/^(0|false|off|no)$/i.test(env.SAMPLE_GUIDELINES ?? ''),

  // Retrieval
  chunkSize: Number(env.CHUNK_SIZE ?? 1200),
  chunkOverlap: Number(env.CHUNK_OVERLAP ?? 200),
  passagesPerQuery: Number(env.PASSAGES_PER_QUERY ?? 4),
  maxPassagesPerClaim: Number(env.MAX_PASSAGES_PER_CLAIM ?? 8),

  // Case-citation check (CourtListener). Free token: https://www.courtlistener.com/sign-in/ then your profile's API page.
  courtlistenerToken: env.COURTLISTENER_API_TOKEN || undefined,
  // Cases from other states' courts are flagged as out-of-state authority. `abbr` is how this state's
  // courts and reporters are abbreviated in citations, e.g. "(Ind. Ct. App. 2019)" or "878 Ind. App. 12".
  homeJurisdiction: { name: env.HOME_JURISDICTION || 'Indiana', abbr: env.HOME_JURISDICTION_ABBR || 'Ind.' },

  // Highlight thresholds (score is 0–100, higher = better supported)
  redBelow: Number(env.RED_BELOW ?? 40),
  yellowBelow: Number(env.YELLOW_BELOW ?? 75),

  maxUploadBytes: 30 * 1024 * 1024,
};

fs.mkdirSync(config.dataDir, { recursive: true });
