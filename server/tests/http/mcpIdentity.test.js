/**
 * Per-authorization connector identity (KOL-014).
 *
 * The bug this file exists to keep closed: `POST /authorize` wrote the single
 * `Settings.mcpUserId` and `POST /oauth/token` handed every connector the same
 * `MCP_BEARER_TOKEN`, so the second account to authorize the Claude.ai
 * connector re-pointed *every* connector in the deployment — including the
 * first account's, which kept working and silently started reading and writing
 * the newcomer's workspace. One row cannot hold two tenants.
 *
 * So the whole flow is driven twice here, once per account, through the real
 * endpoints: register → sign in → `POST /authorize` with PKCE → `POST
 * /oauth/token` → open an MCP session with the token that came back → call
 * `search_entities`. Then both assertions that matter:
 *
 *   - each token sees exactly its own workspace (a leak shows up as an extra
 *     id, an over-narrow filter as a missing one), and
 *   - alice's token still sees *alice's* workspace after bob has authorized,
 *     which is the regression itself. Under the old code this is the step that
 *     returned bob's content.
 *
 * Driven over the SDK's own client and transport against a real listening
 * socket and a real mongod, like tests/http/mcp.test.js — the failure shape is
 * "a tool resolved the wrong identity", which only appears when a real session
 * carries a real token.
 *
 * Also covered, because each is a way the fix could be true in the test and
 * false in production:
 *   - the two tokens are different strings, and neither is MCP_BEARER_TOKEN;
 *   - a revoked grant stops working, on `/mcp` and on the REST API alike —
 *     revocation is the only thing that makes a long-lived token safe;
 *   - a session opened with one grant refuses a request presenting another,
 *     so a captured session id is not a way around the identity;
 *   - the shared env token still works and still resolves through
 *     `Settings.mcpUserId`, which is what keeps the deployed connector and the
 *     chat relay running across this change;
 *   - `Settings.mcpUserId` is *not* re-pointed by the second authorization.
 *
 * Falsification checks: make `/oauth/token` return `MCP_BEARER_TOKEN` again and
 * the cross-tenant test fails; drop the `runWithGrant()` wrapper in
 * `routes/mcp.js` and both per-account scoping tests fail; drop the
 * `revokedAt` check in `resolveGrant` and the revocation tests fail; drop the
 * `grantId` comparison on an existing session and the borrowed-session test
 * fails; put `await setMcpUser(...)` back unconditionally in `POST /authorize`
 * and the env-token test fails.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_MCP_IDENTITY_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — every account registered and every authorization completed,
 *             naming the grant fingerprint and the workspace it pinned
 *   normal  — light, plus each client connection and tool call
 *   verbose — normal, plus the tool payloads
 * No tier prints a token: a grant is named by the first 8 hex of its digest,
 * exactly as the server names it.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

import session from 'express-session';

import { CLIENT_ORIGIN, originAgent } from '../helpers/origin.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import * as db from '../helpers/db.js';
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import Settings from '../../src/models/Settings.js';
import Entity from '../../src/models/Entity.js';
import McpGrant from '../../src/models/McpGrant.js';
import { setMcpUser } from '../../src/lib/mcpUserStore.js';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Load-bearing: with no token the MCP router takes its dev-mode path and the
// env-token case below would pass against an open endpoint.
const MCP_TOKEN = 'identity-suite-mcp-bearer-token';
process.env.MCP_BEARER_TOKEN = MCP_TOKEN;
// The REST API's programmatic key, set here on purpose: one test asserts a
// grant works on `/entities` where this token's identity would be the global.
const REST_TOKEN = 'identity-suite-rest-bearer-token';
process.env.BEARER_TOKEN = REST_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.MCP_LOG_LEVEL ??= 'off';
process.env.MCP_GRANT_LOG_LEVEL ??= 'off';
process.env.MCP_WORKSPACE_LOG_LEVEL ??= 'off';
process.env.WORKSPACE_LOG_LEVEL ??= 'off';
process.env.OAUTH_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };
function log(level, msg) {
  const active = LEVELS[process.env.TEST_MCP_IDENTITY_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/mcp-identity:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

let app;
let httpServer;
let mcpUrl;
let baseUrl;

/** The two tenants, each with its own agent, ids and connector token. */
let alice;
let bob;

/** How the server names a grant in a log line — never the token itself. */
const fingerprint = (token) => createHash('sha256').update(token).digest('hex').slice(0, 8);

async function registerUser(email) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD });
  assert.equal(res.status, 201, `POST /auth/register (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);
  const user = await User.findOne({ email }).select('_id').lean();
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id').lean();
  log('light', `registered ${email} → user ${user._id}, workspace ${workspace._id} (source: POST /auth/register)`);
  return { agent, email, userId: String(user._id), workspaceId: String(workspace._id) };
}

/**
 * Walks the real OAuth flow as `who` and returns the connector token it issued.
 *
 * PKCE for real: a random verifier, its S256 challenge to `/authorize`, the
 * verifier to `/oauth/token`. Anything less would not exercise the code path
 * the Claude.ai connector takes, which is the one that mints the grant.
 */
async function authorizeConnector(who, { clientId = 'claude-ai-test' } = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const approval = await who.agent
    .post('/authorize')
    .type('form')
    .send({
      client_id: clientId,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_challenge: challenge,
      state: 'test-state',
    });
  assert.equal(approval.status, 302, `POST /authorize as ${who.email} should redirect: ${approval.status} ${approval.text}`);
  const code = new URL(approval.headers.location).searchParams.get('code');
  assert.ok(code, 'the redirect must carry a code');

  const token = await who.agent
    .post('/oauth/token')
    .type('form')
    .send({ grant_type: 'authorization_code', code, code_verifier: verifier });
  assert.equal(token.status, 200, `POST /oauth/token as ${who.email} failed: ${token.status} ${JSON.stringify(token.body)}`);
  const accessToken = token.body.access_token;
  assert.ok(typeof accessToken === 'string' && accessToken.length > 0, 'the token response must carry an access_token');

  const grant = await McpGrant.findOne({ fingerprint: fingerprint(accessToken) }).lean();
  assert.ok(grant, 'redeeming a code must have stored a grant');
  log('light', `${who.email} authorized → grant ${grant.fingerprint} for user ${grant.userId}, pinned workspace ${grant.pinnedWorkspaceId} (source: POST /oauth/token)`);
  return { token: accessToken, grant };
}

async function createEntity(who, body) {
  const res = await who.agent.post('/entities').send(body);
  assert.equal(res.status, 201, `POST /entities as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function connectClient(token, label) {
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: token === undefined ? undefined : { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'kol-emet-tests', version: '0.0.0' });
  await client.connect(transport);
  log('normal', `connected "${label}", session ${transport.sessionId ?? 'none'}`);
  return { client, transport };
}

/** Calls `search_entities` on a fresh session for `token` and returns the ids. */
async function entityIdsSeenBy(token, label) {
  const { client } = await connectClient(token, label);
  try {
    const res = await client.callTool({ name: 'search_entities', arguments: {} });
    const text = (res.content ?? []).map(part => part.text ?? '').join('');
    log('verbose', `${label} search_entities payload: ${text}`);
    assert.ok(!res.isError, `search_entities as ${label} errored: ${text}`);
    return JSON.parse(text).map(e => String(e._id)).sort();
  } finally {
    await client.close();
  }
}

/** The ids a workspace actually holds, so the comparison is against the database. */
async function idsInWorkspace(workspaceId) {
  const docs = await Entity.find({ workspaceId }).select('_id').lean();
  return docs.map(d => String(d._id)).sort();
}

before(async () => {
  await db.connect();
  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });
  httpServer = http.createServer(app);
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const port = httpServer.address().port;
  baseUrl = `http://127.0.0.1:${port}`;
  mcpUrl = new URL(`${baseUrl}/mcp`);

  alice = await registerUser('grant-alice@example.test');
  bob   = await registerUser('grant-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  alice.entityId = String((await createEntity(alice, {
    title: 'Alice Only', category: 'Characters', summary: 'Alice content.',
  }))._id);
  bob.entityId = String((await createEntity(bob, {
    title: 'Bob Only', category: 'Characters', summary: 'Bob content.',
  }))._id);

  // Order matters: alice authorizes first, bob second. Under the old code
  // bob's approval is the write that stole alice's connector.
  alice.connector = await authorizeConnector(alice, { clientId: 'claude-ai-alice' });
  bob.connector   = await authorizeConnector(bob,   { clientId: 'claude-ai-bob' });
});

after(async () => {
  if (httpServer) {
    httpServer.closeAllConnections();
    await new Promise(resolve => httpServer.close(resolve));
  }
  await db.disconnect();
});

describe('the token each authorization issues', () => {
  test('is its own opaque token, not the shared MCP_BEARER_TOKEN', () => {
    assert.notEqual(alice.connector.token, MCP_TOKEN, "alice's token must not be the deployment-wide secret");
    assert.notEqual(bob.connector.token, MCP_TOKEN, "bob's token must not be the deployment-wide secret");
    assert.notEqual(alice.connector.token, bob.connector.token, 'two authorizations must not share a token');
    assert.ok(alice.connector.token.startsWith('kmg_'), 'a connector token is recognizable before it is looked up');
  });

  test('is stored with the account and the workspace that approved it, and never in the clear', async () => {
    assert.equal(String(alice.connector.grant.userId), alice.userId);
    assert.equal(String(alice.connector.grant.pinnedWorkspaceId), alice.workspaceId);
    assert.equal(String(bob.connector.grant.userId), bob.userId);
    assert.equal(String(bob.connector.grant.pinnedWorkspaceId), bob.workspaceId);

    const stored = await McpGrant.find({}).lean();
    for (const grant of stored) {
      assert.ok(!Object.values(grant).includes(alice.connector.token), 'a token must never be stored in the clear');
      assert.equal(grant.tokenHash.length, 64, 'the stored credential is a SHA-256 digest');
    }
  });
});

describe('two accounts authorize, each sees only its own workspace', () => {
  test("alice's connector sees exactly alice's workspace", async () => {
    const seen = await entityIdsSeenBy(alice.connector.token, 'alice');
    const expected = await idsInWorkspace(alice.workspaceId);
    assert.ok(expected.length > 0, "fixture problem: alice's workspace is empty");
    assert.deepEqual(seen, expected, "alice's connector must see exactly alice's workspace");
    assert.ok(!seen.includes(bob.entityId), "bob's entity must not be visible to alice's connector");
  });

  test("bob's connector sees exactly bob's workspace", async () => {
    const seen = await entityIdsSeenBy(bob.connector.token, 'bob');
    const expected = await idsInWorkspace(bob.workspaceId);
    assert.ok(expected.length > 0, "fixture problem: bob's workspace is empty");
    assert.deepEqual(seen, expected, "bob's connector must see exactly bob's workspace");
    assert.ok(!seen.includes(alice.entityId), "alice's entity must not be visible to bob's connector");
  });

  test("bob authorizing did not re-point Settings.mcpUserId away from alice", async () => {
    const settings = await Settings.findById('global').lean();
    assert.equal(String(settings.mcpUserId), alice.userId,
      'the first authorization claims the global for the legacy env token; later ones must leave it alone');
  });

  test('a write through one connector lands in its own workspace', async () => {
    const { client } = await connectClient(bob.connector.token, 'bob/write');
    try {
      const res = await client.callTool({
        name: 'create_entity',
        arguments: { title: 'Written by bob via MCP', category: 'Characters', summary: 'From the connector.' },
      });
      const text = (res.content ?? []).map(part => part.text ?? '').join('');
      assert.ok(!res.isError, `create_entity errored: ${text}`);
      const created = await Entity.findOne({ title: 'Written by bob via MCP' }).lean();
      assert.ok(created, 'create_entity should have written an entity');
      assert.equal(String(created.workspaceId), bob.workspaceId, "bob's connector must write into bob's workspace");
    } finally {
      await client.close();
    }
  });
});

describe('the REST API honours a connector grant', () => {
  test('GET /entities with a grant token answers out of that grant\'s workspace', async () => {
    const res = await fetch(`${baseUrl}/entities`, {
      headers: { Authorization: `Bearer ${alice.connector.token}` },
    });
    assert.equal(res.status, 200, `GET /entities with a grant token failed: ${res.status}`);
    const ids = (await res.json()).map(e => String(e._id)).sort();
    assert.deepEqual(ids, await idsInWorkspace(alice.workspaceId), "alice's grant must answer out of alice's workspace");
  });
});

describe('revocation', () => {
  test('a revoked grant is refused by /mcp and by the REST API', async () => {
    const revoked = await authorizeConnector(alice, { clientId: 'claude-ai-throwaway' });

    // Alive first, so the refusal below is the revocation and not a token that
    // never worked.
    const before = await entityIdsSeenBy(revoked.token, 'throwaway/alive');
    assert.ok(before.length > 0, 'the throwaway grant should work before it is revoked');

    await McpGrant.updateOne({ _id: revoked.grant._id }, { $set: { revokedAt: new Date() } });

    await assert.rejects(
      () => connectClient(revoked.token, 'throwaway/revoked'),
      (err) => {
        assert.equal(err.code, 401, `a revoked grant should be refused with 401, got: ${err.message}`);
        return true;
      },
      'a revoked grant must not be able to open an MCP session'
    );

    const rest = await fetch(`${baseUrl}/entities`, { headers: { Authorization: `Bearer ${revoked.token}` } });
    assert.equal(rest.status, 401, 'a revoked grant must be refused by the REST API too');
  });

  test('an unknown token shaped like a grant is refused', async () => {
    const res = await fetch(`${baseUrl}/entities`, {
      headers: { Authorization: `Bearer kmg_${randomBytes(32).toString('base64url')}` },
    });
    assert.equal(res.status, 401, 'a well-formed but unknown grant token must be refused');
  });
});

describe('a session belongs to the credential that opened it', () => {
  test("alice's session id presented with bob's token is refused", async () => {
    const { client, transport } = await connectClient(alice.connector.token, 'alice/borrowed');
    try {
      const sessionId = transport.sessionId;
      assert.ok(sessionId, 'the handshake must have produced a session id');

      const res = await fetch(mcpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'Authorization': `Bearer ${bob.connector.token}`,
          'mcp-session-id': sessionId,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      assert.equal(res.status, 403, `borrowing a session with another grant must be refused, got ${res.status}`);
    } finally {
      await client.close();
    }
  });
});

describe('the shared env token still works', () => {
  test('MCP_BEARER_TOKEN resolves through Settings.mcpUserId', async () => {
    // Pointed at bob explicitly: the env token names no user, so whatever the
    // global says is who it is — which is exactly why it cannot be per-tenant
    // and why grants exist.
    await setMcpUser(bob.userId);
    try {
      const seen = await entityIdsSeenBy(MCP_TOKEN, 'env-token');
      assert.deepEqual(seen, await idsInWorkspace(bob.workspaceId),
        'the env token must act as whoever Settings.mcpUserId names');
    } finally {
      await setMcpUser(alice.userId);
    }
  });
});
