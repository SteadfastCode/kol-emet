/**
 * Shared AI provider registry and client factory.
 * Used by both the chat route and the conversations route.
 *
 * Provider tiers:
 *   OpenRouter  — primary SaaS path. One API key, all models, per-request cost data.
 *   Native      — power-user / self-hosted fallback. Individual provider keys.
 *                 xAI and OpenAI native providers also support the Responses API + MCP path.
 *   Steadfast   — self-hosted models on the steadfast-ai box, behind an
 *                 OpenAI-compatible gateway. Free at the point of use, but only
 *                 reachable over the tailnet, so it is a local-dev / self-hosted
 *                 deployment option rather than a production default.
 *   Ollama      — a model server running beside this API (`ollama serve`).
 *                 Configured by ADDRESS, not by key: its OpenAI-compatible
 *                 endpoint ignores `Authorization`, so there is nothing for a
 *                 `.env` to hold but where it answers. Its model list is
 *                 DISCOVERED rather than curated — see `listModels` (KOL-125).
 *
 * Two shapes of entry live here, and the difference is what makes a provider
 * usable:
 *   - `envKey` set   → configured when that key is in the environment.
 *   - `envKey: null` → configured when `baseUrlEnvKey` names an address.
 * Nothing else about a keyless provider is special: it is one more
 * OpenAI-compatible endpoint, which is the whole point of this layer.
 */

import OpenAI from 'openai';

// ─── Tiered debug logging ─────────────────────────────────────────────────────
// AI_PROVIDER_LOG_LEVEL = off | light | normal | verbose (default light).
// Model discovery is a network call made on someone else's box, behind a
// cache, in the middle of a page load — the failure mode is a picker that is
// silently empty, which looks identical to "nothing pulled yet".
//   light   — every discovery that actually went out and what came back, and
//             every discovery that failed, each naming the ADDRESS it used and
//             where that address came from. Cheap: at most one line per
//             provider per cache window.
//   normal  — adds cache hits, with the age of the entry served.
//   verbose — adds the model ids themselves.
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.AI_PROVIDER_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[aiProviders:${level}] ${msg}`);
}

/**
 * Where a local `ollama serve` answers by default.
 *
 * Deliberately NOT enough on its own to make the provider usable — see
 * `isConfigured`. It is the value `.env.example` ships for `OLLAMA_BASE_URL`
 * and the address `makeClient` falls back to if something builds a client
 * without one, so the literal only ever has to be written down once.
 */
export const OLLAMA_DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1';

/** The placeholder key Ollama's OpenAI-compatible endpoint ignores. */
const OLLAMA_PLACEHOLDER_KEY = 'ollama';

export const PROVIDERS = {
  // ── Primary: OpenRouter ───────────────────────────────────────────────────
  openrouter: {
    name: 'OpenRouter',
    envKey: 'OPENROUTER_API_KEY',
    baseURL: 'https://openrouter.ai/api/v1',
    // Curated model list — verify against https://openrouter.ai/api/v1/models
    models: [
      'anthropic/claude-opus-4.7',
      'anthropic/claude-sonnet-4.6',
      'openai/gpt-5.4',
      'openai/gpt-5.4-mini',
      'openai/gpt-5.4-nano',
      'google/gemini-3.1-pro-preview',
      'google/gemini-3-flash-preview',
      'google/gemini-3.1-flash-lite-preview',
      'x-ai/grok-4.20',
    ],
    defaultModel: 'anthropic/claude-sonnet-4.6',
    responsesApi: false,
  },

  // ── Native fallback providers (power users / self-hosted) ─────────────────
  claude: {
    name: 'Claude (Anthropic)',
    envKey: 'ANTHROPIC_API_KEY',
    baseURL: 'https://api.anthropic.com/v1',
    models: ['claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'],
    defaultModel: 'claude-sonnet-4-6',
    responsesApi: false,
  },
  xai: {
    name: 'xAI (Grok)',
    envKey: 'XAI_API_KEY',
    baseURL: 'https://api.x.ai/v1',
    models: ['grok-4-1-fast-reasoning', 'grok-4.20-0309-reasoning'],
    defaultModel: 'grok-4-1-fast-reasoning',
    responsesApi: true,
  },
  openai: {
    name: 'OpenAI',
    envKey: 'OPENAI_API_KEY',
    baseURL: null,
    models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
    defaultModel: 'gpt-4o',
    responsesApi: true,
  },
  gemini: {
    name: 'Google Gemini',
    envKey: 'GEMINI_API_KEY',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    models: ['gemini-2.0-flash', 'gemini-2.0-flash-thinking-exp', 'gemini-1.5-pro'],
    defaultModel: 'gemini-2.0-flash',
    responsesApi: false,
  },

  // ── Self-hosted: the steadfast-ai box ─────────────────────────────────────
  steadfast: {
    name: 'Steadfast AI (self-hosted)',
    envKey: 'STEADFAST_AI_API_KEY',
    // Tailnet address of the gateway; override per-environment.
    baseURL: 'http://100.88.32.7:3011/v1',
    baseUrlEnvKey: 'STEADFAST_AI_BASE_URL',
    models: ['qwen2.5-coder:14b', 'gemma4:12b', 'llama3.2:3b', 'qwen2.5:3b', 'granite3.3:2b'],
    defaultModel: 'qwen2.5-coder:14b',
    responsesApi: false,
  },

  // ── Self-hosted: a local Ollama server (KOL-125) ──────────────────────────
  ollama: {
    name: 'Ollama (local)',
    // No key exists to hold. The address is the configuration.
    envKey: null,
    // Sent anyway, because the OpenAI SDK refuses to construct without one.
    // Ollama ignores it.
    placeholderKey: OLLAMA_PLACEHOLDER_KEY,
    baseURL: OLLAMA_DEFAULT_BASE_URL,
    baseUrlEnvKey: 'OLLAMA_BASE_URL',
    // Empty on purpose. The models on an Ollama server are whatever its owner
    // has pulled, which no list written here can know; `discoverModels` sends
    // the question to the server instead.
    models: [],
    discoverModels: true,
    defaultModel: null,
    // Ollama advertises no Responses API, so chat always takes the
    // Completions + server-run function tools path for it.
    responsesApi: false,
  },
};

/**
 * The base URL a provider's client should be built against: the environment's
 * override if it names one, else the entry's own literal, else nothing (the
 * SDK's default, which is what `openai` wants).
 *
 * Resolved at call time, not module load, so dotenv ordering can't bite.
 */
export function resolveBaseURL(providerId) {
  const p = PROVIDERS[providerId];
  if (!p) return null;
  const configured = p.baseUrlEnvKey ? process.env[p.baseUrlEnvKey]?.trim() : '';
  return configured || p.baseURL || null;
}

/**
 * True when a provider has what it needs to be used.
 *
 * Key-based providers are unchanged: a key in the environment, or nothing.
 *
 * A keyless provider (`envKey: null`) is configured by ADDRESS — and
 * deliberately by the environment variable alone, never by the entry's own
 * default. `http://127.0.0.1:11434/v1` is where a local `ollama serve`
 * answers; if its presence in the registry counted as configuration, every
 * cloud deploy of this product would offer a provider that nothing is
 * listening behind. Saying where the server is IS the opt-in.
 */
export function isConfigured(providerId) {
  const p = PROVIDERS[providerId];
  if (!p) return false;
  if (p.envKey) return Boolean(process.env[p.envKey]);
  return Boolean(p.baseUrlEnvKey && process.env[p.baseUrlEnvKey]?.trim());
}

/**
 * Why a provider cannot be used, as a sentence for the caller, or `null` when
 * it can. The two tiers fail for different reasons and a deployment can only
 * fix the one it actually has.
 */
export function missingConfig(providerId) {
  const p = PROVIDERS[providerId];
  if (!p) return `Unknown provider: ${providerId}`;
  if (isConfigured(providerId)) return null;
  return p.envKey
    ? `${p.name} API key is not configured`
    : `${p.name} is not configured: set ${p.baseUrlEnvKey} to where the model server answers`;
}

export function makeClient(providerId, overrides = {}) {
  const p = PROVIDERS[providerId];
  if (!p) throw new Error(`Unknown provider: ${providerId}`);
  const apiKey = p.envKey ? process.env[p.envKey] : p.placeholderKey;
  if (!apiKey) throw new Error(`${p.envKey} is not configured on the server`);
  const opts = { apiKey };
  const baseURL = resolveBaseURL(providerId);
  if (baseURL) opts.baseURL = baseURL;
  return new OpenAI({ ...opts, ...overrides });
}

// ─── Model discovery ──────────────────────────────────────────────────────────

/**
 * How long a discovered list is reused. Short: a model pulled on the box
 * should show up in the picker on the next page load, not after a restart.
 */
const DISCOVERY_TTL_MS = Number(process.env.AI_MODEL_CACHE_MS) || 60_000;
/**
 * A discovery is made while a user waits for the provider list, so it gets a
 * short timeout and no retries — a model server that is slow to answer must
 * not hold the whole picker open.
 */
const DISCOVERY_TIMEOUT_MS = Number(process.env.AI_MODEL_DISCOVERY_TIMEOUT_MS) || 4_000;

/**
 * Keyed by provider AND address: re-pointing `OLLAMA_BASE_URL` at another box
 * must not serve the previous box's models.
 * @type {Map<string, {at: number, models: string[]}>}
 */
const discoveryCache = new Map();

/** Drops every cached discovery. For tests and for a deliberate refresh. */
export function clearModelCache() {
  discoveryCache.clear();
}

/**
 * The models a provider can serve.
 *
 * Curated entries answer from the registry, exactly as before. A
 * `discoverModels` entry asks the server: `GET {baseURL}/models`, cached for
 * `DISCOVERY_TTL_MS`.
 *
 * A server that is unreachable, slow, or answers nothing useful yields an
 * EMPTY LIST and never throws. That is the whole contract: the provider stays
 * listed and the picker says "no models pulled", because for a local server
 * those two states — not started yet, nothing pulled yet — look the same from
 * here and neither is an error page's worth of news. The empty result is
 * cached like any other, so a dead address costs one timeout per window
 * rather than one per request.
 */
export async function listModels(providerId) {
  const p = PROVIDERS[providerId];
  if (!p) return [];
  if (!p.discoverModels) return p.models ?? [];
  if (!isConfigured(providerId)) return [];

  const baseURL = resolveBaseURL(providerId);
  const key = `${providerId}@${baseURL}`;
  const hit = discoveryCache.get(key);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) {
    log('normal', `${providerId}: serving ${hit.models.length} model(s) from cache (source: ${baseURL}, ${Date.now() - hit.at}ms old)`);
    return hit.models;
  }

  let models = [];
  try {
    const client = makeClient(providerId, { timeout: DISCOVERY_TIMEOUT_MS, maxRetries: 0 });
    const page = await client.models.list();
    models = (page?.data ?? []).map(m => m?.id).filter(Boolean).sort();
    log('light', `${providerId}: discovered ${models.length} model(s) (source: GET ${baseURL}/models)`);
    log('verbose', `${providerId}: ${JSON.stringify(models)}`);
  } catch (err) {
    log('light', `${providerId}: discovery failed, listing no models (source: GET ${baseURL}/models) — ${err.message}`);
    models = [];
  }
  discoveryCache.set(key, { at: Date.now(), models });
  return models;
}

/**
 * The model to use when a caller names none.
 *
 * Curated providers have a `defaultModel`. A discovered provider cannot: the
 * first model its owner pulled is as good a guess as this layer is entitled
 * to make, and `null` — no models pulled — is a real answer the callers handle
 * rather than a failure.
 */
export async function resolveDefaultModel(providerId) {
  const p = PROVIDERS[providerId];
  if (!p) return null;
  if (p.defaultModel) return p.defaultModel;
  const models = await listModels(providerId);
  return models[0] ?? null;
}
