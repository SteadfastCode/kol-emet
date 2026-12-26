/**
 * Which AI providers a deployment offers, and on what it depends (KOL-125).
 *
 * Until this item, a provider was usable only when it had an API key:
 * `isConfigured` was `Boolean(process.env[p.envKey])` and `GET /chat/providers`
 * filtered on the same expression. That rule has no answer for a model server
 * running beside the API — Ollama's OpenAI-compatible endpoint ignores
 * `Authorization`, so there is no key to put in a `.env`, and the only thing a
 * deployment can say about it is *where it answers*. Someone self-hosting this
 * product next to `ollama serve` therefore could not use its AI at all without
 * inventing a dummy key.
 *
 * The rule is now two rules, and the risk in widening it is that the second
 * one leaks onto the first — that some provider becomes usable without the key
 * it genuinely needs, and the server starts sending unauthenticated requests
 * to a paid API on a user's behalf. Half the cases below exist for that, not
 * for Ollama.
 *
 * What is pinned here:
 *   - a keyless provider is configured by `OLLAMA_BASE_URL` ALONE, and by the
 *     environment variable rather than by the registry's own
 *     `http://127.0.0.1:11434/v1` default — otherwise every cloud deploy of
 *     this product would list a provider that nothing is listening behind;
 *   - every key-based provider still needs its key, with a base URL present
 *     and with none;
 *   - the listing includes `ollama` when its address is set, carrying the
 *     models the server itself advertises rather than a list written here;
 *   - a discovery that fails leaves the provider LISTED with no models — a
 *     200 with `models: []`, not a 500 and not a provider that vanishes,
 *     because "not running yet" and "nothing pulled yet" are the ordinary
 *     states of a local box and neither is an error;
 *   - the discovered list is cached, so a picker open in three tabs is not
 *     three round trips to the box.
 *
 * Falsification: restore `Boolean(process.env[p.envKey])` and every Ollama
 * case fails; make the registry's default address count as configuration and
 * the "omitted when unset" case fails; let a discovery error escape
 * `listModels` and the unreachable-server case fails with a 500; drop the
 * cache and the single-round-trip case fails.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_PROVIDERS_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture and per environment change, naming what was
 *             set and which case asked for it
 *   normal  — light, plus every request the fake model server received
 *   verbose — normal, plus each listing response in full
 */

import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import session from 'express-session';
import request from 'supertest';

import { CLIENT_ORIGIN, originAgent } from '../helpers/origin.js';
import * as db from '../helpers/db.js';
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';

// Environment before src/app.js is imported, for the reasons in tenancy.test.js.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.AI_PROVIDER_LOG_LEVEL ??= 'off';
delete process.env.BEARER_TOKEN;

/**
 * Every provider key, cleared, so the listing is this suite's own doing and
 * not a developer's shell. Restored after the run would be pointless — the
 * process is this file's alone — but the list is named once here so a new
 * registry entry that needs a key is an obvious addition.
 */
const KEY_VARS = [
  'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY',
  'XAI_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'STEADFAST_AI_API_KEY',
];
for (const v of KEY_VARS) delete process.env[v];
delete process.env.OLLAMA_BASE_URL;
delete process.env.STEADFAST_AI_BASE_URL;

const { createApp } = await import('../../src/app.js');
const { isConfigured, listModels, clearModelCache, OLLAMA_DEFAULT_BASE_URL } =
  await import('../../src/lib/aiProviders.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };
function log(level, msg) {
  const active = LEVELS[process.env.TEST_PROVIDERS_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/chatProviders:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';
/** Deliberately unsorted, so the listing's ordering is its own and not the server's. */
const PULLED = ['qwen2.5:3b', 'llama3.2:3b'];

let app;
let user;
/** The fake Ollama. */
let ollama;
let ollamaUrl;
/** How many `/v1/models` requests it has answered. */
let modelRequests = 0;
/** A port with nothing on it, for the unreachable case. */
let deadUrl;

/** A stand-in for Ollama's OpenAI-compatible `GET /v1/models`. */
function startFakeOllama() {
  const server = http.createServer((req, res) => {
    log('normal', `fake ollama got ${req.method} ${req.url}`);
    if (req.method === 'GET' && req.url === '/v1/models') {
      modelRequests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: PULLED.map(id => ({ id, object: 'model', created: 0, owned_by: 'library' })),
      }));
      return;
    }
    res.writeHead(404).end('{}');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/**
 * A URL nothing answers on: a server opened for a port and closed again, so
 * the address is real and the connection is refused rather than hanging.
 */
async function reserveDeadUrl() {
  const probe = http.createServer(() => {});
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return `http://127.0.0.1:${port}/v1`;
}

/** Points the provider at `url` (or unsets it) and drops the discovery cache. */
function setOllama(url, why) {
  if (url === null) delete process.env.OLLAMA_BASE_URL;
  else process.env.OLLAMA_BASE_URL = url;
  clearModelCache();
  log('light', `OLLAMA_BASE_URL = ${url ?? '(unset)'} (source: ${why})`);
}

/** The providers the API offers this user, by id. */
async function listed() {
  const res = await user.agent.get('/chat/providers');
  assert.equal(res.status, 200, `GET /chat/providers failed: ${res.status} ${res.text}`);
  log('verbose', `listing: ${JSON.stringify(res.body)}`);
  return res.body;
}

const byId = (rows, id) => rows.find(r => r.id === id);

before(async () => {
  await db.connect();
  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  ollama = await startFakeOllama();
  ollamaUrl = `http://127.0.0.1:${ollama.address().port}/v1`;
  deadUrl = await reserveDeadUrl();
  log('light', `fake ollama on ${ollamaUrl}; dead address ${deadUrl} (source: ports requested as 0)`);

  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email: 'providers@example.test', password: PASSWORD });
  assert.equal(res.status, 201, `POST /auth/register failed: ${res.status} ${JSON.stringify(res.body)}`);
  user = { agent, email: 'providers@example.test' };
  log('light', `registered ${user.email} (source: POST /auth/register)`);
});

after(async () => {
  if (ollama) {
    ollama.closeAllConnections();
    await new Promise(resolve => ollama.close(resolve));
  }
  await db.disconnect();
});

beforeEach(() => {
  for (const v of KEY_VARS) delete process.env[v];
  setOllama(null, 'beforeEach reset');
  modelRequests = 0;
});

describe('isConfigured: a key, or an address', () => {
  test('a local model server is configured by its base URL alone', () => {
    setOllama(ollamaUrl, 'the base-URL-alone case');
    assert.equal(isConfigured('ollama'), true);
  });

  test('and is not configured with neither a key nor a URL', () => {
    // The registry carries `http://127.0.0.1:11434/v1` as the address a local
    // `ollama serve` answers on. It is a default, not a configuration: if its
    // mere presence counted, the provider would be offered on Railway, where
    // nothing is listening behind it.
    assert.equal(process.env.OLLAMA_BASE_URL, undefined);
    assert.equal(isConfigured('ollama'), false);
    assert.ok(OLLAMA_DEFAULT_BASE_URL.includes('11434'), 'the default address should still be recorded in the registry');
  });

  test('a blank or whitespace OLLAMA_BASE_URL is not an address', () => {
    // A half-filled `.env` is the normal state of a `.env`, and the shipped
    // example has `OLLAMA_BASE_URL=` in it.
    for (const blank of ['', '   ', '\t']) {
      setOllama(blank, `the blank case ${JSON.stringify(blank)}`);
      assert.equal(isConfigured('ollama'), false, `${JSON.stringify(blank)} should not configure the provider`);
    }
  });

  test('a key-based provider with no key is still unconfigured', () => {
    for (const id of ['openrouter', 'claude', 'xai', 'openai', 'gemini', 'steadfast']) {
      assert.equal(isConfigured(id), false, `${id} should need its key`);
    }
  });

  test('the new rule does not widen the old one: a base URL is no substitute for a key', () => {
    // `steadfast` is the entry that makes this worth asserting — it has BOTH
    // an `envKey` and a `baseUrlEnvKey`, so a rule written as "configured when
    // it has a key or an address" would hand its paid gateway unauthenticated
    // requests.
    process.env.STEADFAST_AI_BASE_URL = ollamaUrl;
    setOllama(ollamaUrl, 'the no-substitute case');
    try {
      assert.equal(isConfigured('steadfast'), false, 'an address must not stand in for STEADFAST_AI_API_KEY');
      process.env.STEADFAST_AI_API_KEY = 'a-key';
      assert.equal(isConfigured('steadfast'), true, 'the key is what configures it');
    } finally {
      delete process.env.STEADFAST_AI_BASE_URL;
    }
  });

  test('an unknown provider id is never configured', () => {
    setOllama(ollamaUrl, 'the unknown-id case');
    assert.equal(isConfigured('not-a-provider'), false);
    assert.equal(isConfigured(undefined), false);
  });
});

describe('GET /chat/providers', () => {
  test('refuses a caller with no session', async () => {
    setOllama(ollamaUrl, 'the signed-out case');
    const res = await request(app).get('/chat/providers');
    assert.equal(res.status, 401, `expected 401, got ${res.status} ${res.text}`);
  });

  test('lists ollama, with the models the server itself advertises', async () => {
    setOllama(ollamaUrl, 'the discovery case');
    const rows = await listed();

    const row = byId(rows, 'ollama');
    assert.ok(row, `ollama should be listed: ${JSON.stringify(rows)}`);
    assert.deepEqual(row.models, [...PULLED].sort(), 'the picker should offer what the server has pulled, sorted');
    assert.equal(row.defaultModel, [...PULLED].sort()[0], 'with no curated default, the first pulled model stands in');
    assert.equal(row.name, 'Ollama (local)');
  });

  test('omits ollama when no address is set, whatever the registry default says', async () => {
    const rows = await listed();
    assert.equal(byId(rows, 'ollama'), undefined, `ollama should not be offered: ${JSON.stringify(rows)}`);
    assert.deepEqual(rows, [], 'with no keys and no address, nothing is configured');
  });

  test('a failed discovery leaves the provider listed with no models', async () => {
    setOllama(deadUrl, 'the unreachable-server case');
    const rows = await listed();

    const row = byId(rows, 'ollama');
    assert.ok(row, `an unreachable server is still a configured provider: ${JSON.stringify(rows)}`);
    assert.deepEqual(row.models, [], 'nothing reachable means nothing to offer');
    assert.equal(row.defaultModel, null, 'and no model to default to');
  });

  test('a key-based provider appears only with its key, and keeps its curated list', async () => {
    setOllama(ollamaUrl, 'the mixed-deployment case');
    assert.equal(byId(await listed(), 'xai'), undefined, 'xai has no key yet');

    process.env.XAI_API_KEY = 'a-key';
    const rows = await listed();
    const xai = byId(rows, 'xai');
    assert.ok(xai, `xai should be listed once keyed: ${JSON.stringify(rows)}`);
    assert.ok(xai.models.length > 0, 'a curated list is still read from the registry');
    assert.equal(xai.defaultModel, 'grok-4-1-fast-reasoning', 'a curated default is unchanged');
    assert.ok(byId(rows, 'ollama'), 'both tiers can be configured at once');
  });

  test('the discovered list is cached rather than refetched per request', async () => {
    setOllama(ollamaUrl, 'the caching case');
    await listed();
    const afterFirst = modelRequests;
    assert.equal(afterFirst, 1, 'the first listing should ask the server exactly once');

    await listed();
    await listed();
    assert.equal(modelRequests, afterFirst, 'later listings should come from the cache');
  });

  test('re-pointing the address discovers again rather than serving the old box', async () => {
    // The cache is keyed by provider AND address: the models of the box that
    // was configured a moment ago are not this box's models.
    setOllama(deadUrl, 'the re-point case, first address');
    assert.deepEqual((await listed()).find(r => r.id === 'ollama').models, []);

    process.env.OLLAMA_BASE_URL = ollamaUrl;
    log('light', `OLLAMA_BASE_URL = ${ollamaUrl} (source: the re-point case, WITHOUT clearing the cache)`);
    const row = byId(await listed(), 'ollama');
    assert.deepEqual(row.models, [...PULLED].sort(), 'the new address should be asked');
  });
});

describe('listModels', () => {
  test('answers from the registry for a curated provider, with no key needed', async () => {
    // Discovery is for entries that ask for it; everything else is a lookup,
    // so adding it must not have made the registry's lists conditional on the
    // network.
    assert.deepEqual(await listModels('xai'), ['grok-4-1-fast-reasoning', 'grok-4.20-0309-reasoning']);
  });

  test('is an empty list, never a throw, for an unconfigured or unknown provider', async () => {
    assert.deepEqual(await listModels('ollama'), []);
    assert.deepEqual(await listModels('not-a-provider'), []);
  });
});
