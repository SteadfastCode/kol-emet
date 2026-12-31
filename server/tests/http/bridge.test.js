/**
 * HTTP tests for the Steadfast bridge (`/bridge/mcp`, routes/bridge.js).
 *
 * Driven the way tests/http/mcp.test.js drives `/mcp`, and for the same reason:
 * the endpoint has its own gate and its own workspace resolution, so the bug
 * shapes — a tool that forgot the workspace clause, a token that opens the
 * wrong door — only show up when a real client speaks the real transport
 * against a real database.
 *
 * What each group defends:
 *
 *   The gate. The box executes what it receives over this endpoint, so the gate
 *   is the line between "can edit Daniel's wiki" and "can run code on his box".
 *   The load-bearing assertion is that MCP_BEARER_TOKEN — valid for `/mcp` —
 *   is refused here. A refusal also names the bridge's protected-resource
 *   metadata in WWW-Authenticate, which is how an OAuth-capable client finds
 *   the bridge's own issuer instead of the wiki's.
 *
 *   Discovery + token issuance. Two paths must both end with BRIDGE_TOKEN: the
 *   path-based issuer under /bridge (RFC 9728 → 8414), and the origin's
 *   existing authorization server when the client says `resource=…/bridge/mcp`
 *   (RFC 8707). The latter must still hand the wiki connector MCP_BEARER_TOKEN
 *   when no resource is named — that is a regression guard on routes/oauth.js.
 *
 *   The mailbox. send → poll (delivered, once) → ack, replies linked by id,
 *   commands carrying their payload, and long-poll returning early.
 *
 *   Tenancy. The bridge acts as the MCP-associated user; switching that user
 *   must switch the visible mailbox entirely, and a foreign reply_to is refused.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';

import session from 'express-session';
import request from 'supertest';

// Every session write is checked against CLIENT_ORIGIN (src/middleware/originGuard.js),
// so this suite names one below and its agents send a matching Origin.
import { CLIENT_ORIGIN, originAgent } from '../helpers/origin.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';

import * as db from '../helpers/db.js';
// Registration is throttled per client address, and these suites register
// their fixtures through the real endpoint from one address. See the helper.
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import BridgeMessage from '../../src/models/BridgeMessage.js';
import BridgePresence from '../../src/models/BridgePresence.js';
import RoutineItem from '../../src/models/RoutineItem.js';
import RoutineLive from '../../src/models/RoutineLive.js';
import { setMcpUser, getMcpUser } from '../../src/lib/mcpUserStore.js';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
// The origin the guard compares a session write's Origin header against;
// originAgent() above sends it. See tests/helpers/origin.js.
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Both tokens set, and different: the gate group asserts the wiki token does
// not open the bridge, which is meaningless if either is unset or they match.
const MCP_TOKEN = 'test-mcp-bearer-token';
const BRIDGE_TOKEN = 'test-bridge-token-distinct';
process.env.MCP_BEARER_TOKEN = MCP_TOKEN;
process.env.BRIDGE_TOKEN = BRIDGE_TOKEN;
// The admin Routine view's own token (routes/routineView.js), distinct from both.
const VIEW_TOKEN = 'test-routine-view-token';
process.env.ROUTINE_VIEW_TOKEN = VIEW_TOKEN;
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.MCP_LOG_LEVEL ??= 'off';
process.env.BRIDGE_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');

const PASSWORD = 'correct-horse-battery-staple';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

/** The contract with the connector, per docs/architecture.md — a literal, so docs and code change together. */
const DOCUMENTED_TOOLS = ['bridge_send', 'bridge_poll', 'bridge_ack', 'bridge_announce', 'bridge_status', 'bridge_history', 'bridge_sync_routine', 'bridge_kb_status', 'bridge_kb_items', 'bridge_kb_item', 'bridge_sync_live', 'bridge_routine_now', 'bridge_routine_runs', 'bridge_item_status', 'bridge_queue_add', 'bridge_queue_promote', 'bridge_queue_prioritize', 'bridge_queue_demote', 'bridge_queue_ack', 'bridge_wait_reply'];

let app, httpServer, base, bridgeUrl, bridge, alice, bob;

async function registerUser(email) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD });
  assert.equal(res.status, 201, `register ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  const user = await User.findOne({ email }).select('_id').lean();
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id').lean();
  return { agent, email, userId: String(user._id), workspaceId: String(workspace._id) };
}

async function connectClient(token) {
  const transport = new StreamableHTTPClientTransport(bridgeUrl, {
    requestInit: token === undefined ? undefined : { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'bridge-tests', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

async function callTool(name, args = {}) {
  const res = await bridge.callTool({ name, arguments: args });
  const text = (res.content ?? []).map((p) => p.text ?? '').join('');
  return { isError: Boolean(res.isError), text };
}
function parsed(name, res) {
  assert.equal(res.isError, false, `${name} should have succeeded: ${res.text}`);
  return JSON.parse(res.text);
}
const actAs = (who) => setMcpUser(who.userId);

const pkce = (verifier) => createHash('sha256').update(verifier).digest('base64url');
const codeFrom = (res) => {
  assert.equal(res.status, 302, `authorize should redirect: ${res.status} ${res.text}`);
  const url = new URL(res.headers.location);
  assert.equal(url.origin + url.pathname, REDIRECT);
  return url.searchParams.get('code');
};

before(async () => {
  await db.connect();
  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });
  httpServer = http.createServer(app);
  await new Promise((resolve, reject) => { httpServer.once('error', reject); httpServer.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${httpServer.address().port}`;
  bridgeUrl = new URL(`${base}/bridge/mcp`);
  alice = await registerUser('bridge-alice@example.test');
  bob = await registerUser('bridge-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId);
  await actAs(alice);
  bridge = await connectClient(BRIDGE_TOKEN);
});

after(async () => {
  await bridge?.close();
  if (httpServer) { httpServer.closeAllConnections(); await new Promise((r) => httpServer.close(r)); }
  await db.disconnect();
});

describe('gate', () => {
  async function assertRefused(token, label) {
    await assert.rejects(() => connectClient(token), (err) => {
      assert.equal(err.code, 401, `${label} should be refused with 401, got: ${err.message}`);
      return true;
    });
  }
  test('no token is refused', () => assertRefused(undefined, 'no-token'));
  test('a wrong token is refused', () => assertRefused('nope', 'wrong-token'));
  test('the WIKI token (valid for /mcp) is refused here — the two doors are separate', () => assertRefused(MCP_TOKEN, 'mcp-token'));
  test('the bridge token initializes and sees tools', async () => {
    const c = await connectClient(BRIDGE_TOKEN);
    try { assert.ok((await c.listTools()).tools.length > 0); } finally { await c.close(); }
  });
  test('a refusal names the bridge\'s protected-resource metadata', async () => {
    const res = await request(app).post('/bridge/mcp')
      .set('Authorization', `Bearer ${MCP_TOKEN}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    assert.equal(res.status, 401);
    assert.match(res.headers['www-authenticate'] ?? '', /^Bearer resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/bridge\/mcp"$/);
  });
});

/**
 * Every refusal from `/bridge/mcp` is one JSON-RPC error body with a
 * machine-readable `reason` and a `retry` directive, and one parseable log
 * record (src/lib/mcpFailure.js). KOL-047: during the incident the chat side
 * saw bare 400s it could not branch on, and the server kept no record naming
 * the tool or the caller, so neither end could say what had broken.
 */
function assertRefusal(res, { reason, retry, code, status }) {
  assert.equal(res.body?.jsonrpc, '2.0', `a refusal must be a JSON-RPC error body: ${JSON.stringify(res.body)}`);
  assert.equal(res.body?.error?.code, code, `wrong JSON-RPC code: ${JSON.stringify(res.body)}`);
  assert.deepEqual(res.body?.error?.data, { reason, retry, endpoint: '/bridge/mcp', status },
    `wrong machine-readable refusal data: ${JSON.stringify(res.body)}`);
  assert.ok(/[a-z]\.$/.test(res.body?.error?.message ?? ''),
    `a refusal needs a sentence a client can show, got: ${JSON.stringify(res.body?.error?.message)}`);
}

/** Runs `fn` with BRIDGE_LOG_LEVEL forced to `level` and console.log captured. */
async function captureBridgeLog(level, fn) {
  const saved = process.env.BRIDGE_LOG_LEVEL;
  process.env.BRIDGE_LOG_LEVEL = level;
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try {
    return { lines, value: await fn() };
  } finally {
    console.log = realLog;
    if (saved === undefined) delete process.env.BRIDGE_LOG_LEVEL;
    else process.env.BRIDGE_LOG_LEVEL = saved;
  }
}

/** The JSON records of one `event` among captured log lines. */
function records(lines, event) {
  return lines
    .map((line) => line.slice(line.indexOf('{')))
    .filter((text) => text.startsWith('{'))
    .map((text) => { try { return JSON.parse(text); } catch { return null; } })
    .filter((r) => r?.event === event);
}

describe('refusals are machine-readable and logged (KOL-047)', () => {
  const post = (token) => {
    const r = request(app).post('/bridge/mcp').set('Accept', 'application/json, text/event-stream');
    return token === undefined ? r : r.set('Authorization', `Bearer ${token}`);
  };
  const frame = { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'bridge_poll', arguments: { for: 'chat' } } };

  test('a wrong token says "never retry", not "re-handshake"', async () => {
    const res = await post('nope').send(frame);
    assert.equal(res.status, 401, res.text);
    assertRefusal(res, { reason: 'unauthorized', retry: 'never', code: -32000, status: 401 });
    // The refusal still names the bridge's own issuer; the new body did not cost that.
    assert.match(res.headers['www-authenticate'] ?? '', /resource_metadata=/);
  });

  test('a refused request logs one record with the tool, the caller and why', async () => {
    const { lines } = await captureBridgeLog('light', () => post('nope')
      .set('User-Agent', 'bridge-tests/0.0.0').send(frame));
    const found = records(lines, 'mcp_request_refused');
    assert.equal(found.length, 1, `one record per refusal; got ${found.length} in ${JSON.stringify(lines)}`);
    const [r] = found;
    assert.equal(r.endpoint, '/bridge/mcp');
    assert.equal(r.status, 401);
    assert.equal(r.reason, 'unauthorized');
    assert.equal(r.tool, 'bridge_poll', 'the tool name is the field the incident needed');
    assert.equal(r.rpc, 'tools/call');
    assert.equal(r.caller.ua, 'bridge-tests/0.0.0');
    assert.equal(r.caller.auth, 'bearer');
    assert.doesNotMatch(JSON.stringify(r), /test-bridge-token-distinct|test-mcp-bearer-token/, 'no record may carry a token');
    assert.match(r.source, /did not match BRIDGE_TOKEN/);
  });

  /**
   * KOL-146. The gate refuses with the record before any credential has been
   * accepted, so whatever an unauthenticated caller puts in `id` is what the
   * deployed log says — up to `express.json()`'s ~100 kB default, per request.
   * `/bridge/mcp` has the same shape as `/mcp` because it builds the same
   * record; this is the half of that the bridge owns.
   */
  test('a 100 kB id from an unauthenticated caller does not become 100 kB of log (KOL-146)', async () => {
    const huge = 'x'.repeat(100_000);
    const { lines, value: res } = await captureBridgeLog('light', () => post('nope')
      .set('User-Agent', 'z'.repeat(5_000))
      .send({ jsonrpc: '2.0', id: huge, method: 'tools/call', params: { name: 'bridge_poll', arguments: { for: 'chat' } } }));

    assert.equal(res.status, 401, `${res.status} ${res.text.slice(0, 200)}`);
    // Unchanged on the wire: the client still matches the answer to its call.
    assert.equal(res.body.id, huge, 'the refusal must echo the id the caller sent');

    const found = records(lines, 'mcp_request_refused');
    assert.equal(found.length, 1, `one record per refusal; got ${found.length}`);
    assert.match(String(found[0].requestId), /^x{64}…\(\+99936\)$/, 'the id is cut, and marked so an operator can tell it was');
    assert.ok(found[0].caller.ua.length < 300, `the user-agent is cut too, got ${found[0].caller.ua.length} characters`);
    assert.equal(found[0].tool, 'bridge_poll', 'and the tool name still survives the capping');

    const line = lines.find((l) => l.includes('mcp_request_refused'));
    assert.ok(Buffer.byteLength(line, 'utf8') < 2048, `a refusal record stays small: ${Buffer.byteLength(line, 'utf8')} bytes`);
  });

  test('a session id on a stateless endpoint is served, and recorded as such', async () => {
    const { lines, value: res } = await captureBridgeLog('normal', () => post(BRIDGE_TOKEN)
      .set('mcp-session-id', '00000000-dead-beef-0000-000000000000')
      .send({ jsonrpc: '2.0', id: 12, method: 'tools/list', params: {} }));
    assert.equal(res.status, 200, res.text);
    const found = records(lines, 'bridge_session_header_ignored');
    assert.equal(found.length, 1, `the ignored header is recorded: ${JSON.stringify(lines)}`);
    assert.equal(found[0].reason, 'stateless_server_mismatch');
    assert.match(found[0].source, /stateless/);
  });

  test('a tool that refuses its arguments is recorded with its name', async () => {
    const { lines } = await captureBridgeLog('light', () => post(BRIDGE_TOKEN).send({
      jsonrpc: '2.0', id: 13, method: 'tools/call',
      params: { name: 'bridge_send', arguments: { to: 'box', text: 'hi', reply_to: 'not-an-id' } },
    }));
    const found = records(lines, 'bridge_tool_failed');
    assert.equal(found.length, 1, `a tool refusal is a failed request too: ${JSON.stringify(lines)}`);
    assert.equal(found[0].tool, 'bridge_send');
    assert.match(found[0].source, /reply_to is not a valid id/);
  });

  test('GET answers a JSON-RPC refusal and still names its Allow header', async () => {
    const res = await request(app).get('/bridge/mcp').set('Authorization', `Bearer ${BRIDGE_TOKEN}`);
    assert.equal(res.status, 405);
    assert.equal(res.headers['allow'], 'POST, DELETE');
    assertRefusal(res, { reason: 'method_not_allowed', retry: 'never', code: -32600, status: 405 });
  });
});

describe('stateless transport: a deploy strands no one', () => {
  const frame = { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} };
  const post = () => request(app).post('/bridge/mcp').set('Authorization', `Bearer ${BRIDGE_TOKEN}`).set('Accept', 'application/json, text/event-stream');
  test('initialize issues no session id', async () => {
    const res = await post().send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 't', version: '0' } } });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers['mcp-session-id'], undefined);
    assert.equal(res.body.result.serverInfo.name, 'steadfast-bridge');
  });
  test('a call with a stale or made-up session id is served anyway', async () => {
    const res = await post().set('mcp-session-id', '00000000-dead-beef-0000-000000000000').send(frame);
    assert.equal(res.status, 200, `${res.status} ${res.text}`);
    assert.ok(res.body.result.tools.length >= 6);
  });
  test('a call with no session id and no prior initialize on this process is served', async () => {
    const res = await post().send(frame);
    assert.equal(res.status, 200, `${res.status} ${res.text}`);
  });
  test('DELETE is a harmless 204; GET is 405', async () => {
    assert.equal((await request(app).delete('/bridge/mcp').set('Authorization', `Bearer ${BRIDGE_TOKEN}`).set('mcp-session-id', 'whatever')).status, 204);
    assert.equal((await request(app).get('/bridge/mcp').set('Authorization', `Bearer ${BRIDGE_TOKEN}`)).status, 405);
  });
  test('the SDK client works across what would have been a lost session', async () => {
    const c = await connectClient(BRIDGE_TOKEN);
    try {
      const r1 = await c.callTool({ name: 'bridge_status', arguments: {} });
      assert.equal(Boolean(r1.isError), false);
      // Nothing server-side to forget; a second call is just another request.
      const r2 = await c.callTool({ name: 'bridge_status', arguments: {} });
      assert.equal(Boolean(r2.isError), false);
    } finally { await c.close(); }
  });
});

describe('discovery and token issuance', () => {
  test('protected-resource metadata points at the path-based issuer', async () => {
    const res = await request(app).get('/.well-known/oauth-protected-resource/bridge/mcp');
    assert.equal(res.status, 200);
    assert.match(res.body.resource, /\/bridge\/mcp$/);
    assert.equal(res.body.authorization_servers.length, 1);
    assert.match(res.body.authorization_servers[0], /\/bridge$/);
  });
  test('the issuer document names the bridge endpoints', async () => {
    const res = await request(app).get('/.well-known/oauth-authorization-server/bridge');
    assert.equal(res.status, 200);
    assert.match(res.body.issuer, /\/bridge$/);
    assert.match(res.body.authorization_endpoint, /\/bridge\/authorize$/);
    assert.match(res.body.token_endpoint, /\/bridge\/oauth\/token$/);
    assert.deepEqual(res.body.code_challenge_methods_supported, ['S256']);
  });
  test('the path-based flow issues BRIDGE_TOKEN, and only for the right verifier', async () => {
    const page = await request(app).get('/bridge/authorize').query({ response_type: 'code', client_id: 'claude', redirect_uri: REDIRECT, code_challenge: pkce('v1'), code_challenge_method: 'S256', state: 's' });
    assert.equal(page.status, 200);
    assert.match(page.text, /remote-execution channel/);
    const code = codeFrom(await alice.agent.post('/bridge/authorize').type('form').send({ redirect_uri: REDIRECT, code_challenge: pkce('v1'), state: 's' }));
    const bad = await request(app).post('/bridge/oauth/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: 'wrong' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.detail, 'pkce mismatch');
    const ok = await request(app).post('/bridge/oauth/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: 'v1' });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.access_token, BRIDGE_TOKEN);
    assert.equal(ok.body.scope, 'bridge');
    const replay = await request(app).post('/bridge/oauth/token').type('form').send({ grant_type: 'authorization_code', code, code_verifier: 'v1' });
    assert.equal(replay.status, 400, 'a code is single-use');
  });
  test('only a live login session may approve the bridge (KOL-098)', async () => {
    // The code this form mints redeems for BRIDGE_TOKEN, and the box executes
    // what that token sends — so the form takes a live, unrevoked login
    // session. It used to take whatever `req.session.userId` happened to say,
    // which a device signed out by POST /auth/sessions/revoke-all still says
    // until some guarded route looks. Anyone who completes this flow acts as
    // whatever `Settings.mcpUserId` holds, so a refusal has to issue no code
    // at all, not merely decline to re-point the identity.
    const identityBefore = await getMcpUser();
    // A second session on alice's account, so the destroyed one is not the one
    // the rest of this suite drives.
    const lost = originAgent(app);
    assert.equal((await lost.post('/auth/login').send({ email: alice.email, password: PASSWORD })).status, 200);

    try {
      await actAs(bob);

      const anonymous = await request(app).post('/bridge/authorize').type('form').send({ redirect_uri: REDIRECT, code_challenge: pkce('v4') });
      assert.equal(anonymous.status, 401, 'an anonymous caller must be refused');
      assert.equal(anonymous.headers.location, undefined, 'and issued no code');

      // Revoked the way the real route does it — one timestamp on the account.
      // POST /auth/sessions/revoke-all is driven end to end in
      // tests/http/sessionRevocation.test.js; what matters here is that this
      // endpoint is behind the comparison at all.
      await User.updateOne({ _id: alice.userId }, { $set: { credentialsChangedAt: new Date(Date.now() + 1000) } });
      const revoked = await lost.post('/bridge/authorize').type('form').send({ redirect_uri: REDIRECT, code_challenge: pkce('v5') });
      assert.equal(revoked.status, 401, 'a revoked session must not be able to approve the bridge');
      assert.equal(revoked.headers.location, undefined, 'and must be issued no code');
      assert.equal(await getMcpUser(), bob.userId, 'and must re-point nothing');

      // The page it would have posted from says so, rather than offering a
      // button whose only outcome is a 401.
      const page = await request(app).get('/bridge/authorize').query({ response_type: 'code', client_id: 'claude', redirect_uri: REDIRECT, code_challenge: pkce('v6'), code_challenge_method: 'S256' });
      assert.equal(page.status, 200);
      assert.doesNotMatch(page.text, /<form/);
      assert.match(page.text, /Sign in to Kol Emet/);
    } finally {
      await User.updateOne({ _id: alice.userId }, { $unset: { credentialsChangedAt: '' } });
      if (identityBefore) await setMcpUser(identityBefore);
    }
  });
  test('the origin issuer hands out BRIDGE_TOKEN when resource names the bridge, MCP_BEARER_TOKEN otherwise', async () => {
    const forBridge = codeFrom(await alice.agent.post('/authorize').type('form').send({ redirect_uri: REDIRECT, code_challenge: pkce('v2'), resource: `${base}/bridge/mcp` }));
    const b = await request(app).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', code: forBridge, code_verifier: 'v2' });
    assert.equal(b.status, 200, b.text);
    assert.equal(b.body.access_token, BRIDGE_TOKEN);
    const forWiki = codeFrom(await alice.agent.post('/authorize').type('form').send({ redirect_uri: REDIRECT, code_challenge: pkce('v3') }));
    const w = await request(app).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', code: forWiki, code_verifier: 'v3' });
    assert.equal(w.status, 200, w.text);
    // Since KOL-014 the wiki half mints a per-authorization grant token rather
    // than handing back the deployment-wide MCP_BEARER_TOKEN; the bridge half
    // is unchanged, because its token is a relay credential and not a tenant
    // identity. The property this test is about — the two audiences get
    // *different* tokens off the same issuer — is asserted either way.
    assert.notEqual(w.body.access_token, MCP_TOKEN, 'the wiki connector no longer receives the shared env token');
    assert.notEqual(w.body.access_token, BRIDGE_TOKEN, 'and must not receive the bridge relay token');
    assert.match(w.body.access_token, /^kmg_/, 'the wiki connector gets a per-authorization grant token');
    assert.equal(w.body.scope, undefined);
  });
});

describe('tools/list', () => {
  test('advertises exactly the documented bridge tools', async () => {
    const { tools } = await bridge.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...DOCUMENTED_TOOLS].sort());
    for (const t of tools) {
      assert.ok(t.description?.length > 0, `${t.name} has no description`);
      assert.equal(t.inputSchema?.type, 'object');
    }
  });
});

describe('mailbox', () => {
  let toBox;
  test('send → pending, addressed to a session', async () => {
    toBox = parsed('bridge_send', await callTool('bridge_send', { to: 'box', session: 'steadfast-ai', text: 'What is the grading backlog?' }));
    assert.equal(toBox.status, 'pending');
    assert.equal(toBox.to, 'box');
    assert.equal(toBox.session, 'steadfast-ai');
    assert.equal(toBox.command, undefined, 'plain messages carry no command payload');
    const status = parsed('bridge_status', await callTool('bridge_status'));
    assert.deepEqual(status.pending, { box: 1, chat: 0 });
  });
  test('poll delivers once, filtered by session', async () => {
    const other = parsed('bridge_poll', await callTool('bridge_poll', { for: 'box', session: 'plumb' }));
    assert.equal(other.messages.length, 0, 'a different session sees nothing');
    const first = parsed('bridge_poll', await callTool('bridge_poll', { for: 'box', session: 'steadfast-ai' }));
    assert.equal(first.messages.length, 1);
    assert.equal(first.messages[0].id, toBox.id);
    assert.equal(first.messages[0].status, 'delivered');
    assert.ok(first.messages[0].delivered_at);
    const again = parsed('bridge_poll', await callTool('bridge_poll', { for: 'box' }));
    assert.equal(again.messages.length, 0, 'delivered messages are not delivered twice');
  });
  test('a reply links to the message it answers; ack finishes the exchange', async () => {
    const reply = parsed('bridge_send', await callTool('bridge_send', { to: 'chat', session: 'steadfast-ai', text: '94 ungraded, 19 draining.', reply_to: toBox.id }));
    assert.equal(reply.reply_to, toBox.id);
    const ack = parsed('bridge_ack', await callTool('bridge_ack', { ids: [toBox.id, 'not-an-id', '000000000000000000000000'] }));
    assert.deepEqual(ack, { acked: 1, ignored: 2 });
    const inbox = parsed('bridge_poll', await callTool('bridge_poll', { for: 'chat' }));
    assert.equal(inbox.messages.length, 1);
    assert.equal(inbox.messages[0].id, reply.id);
    const history = parsed('bridge_history', await callTool('bridge_history', { session: 'steadfast-ai' }));
    assert.deepEqual(history.messages.map((m) => [m.to, m.status]), [['box', 'acked'], ['chat', 'delivered']], 'oldest first, with final statuses');
  });
  test('commands carry their payload and need a name', async () => {
    const bad = await callTool('bridge_send', { to: 'box', text: 'restart', kind: 'command' });
    assert.equal(bad.isError, true);
    assert.match(bad.text, /command\.name/);
    const cmd = parsed('bridge_send', await callTool('bridge_send', { to: 'box', session: 'steadfast-ai', text: 'Roll the session', kind: 'command', command: { name: 'sessions.roll', args: { repo: 'steadfast-ai', force: true } } }));
    assert.equal(cmd.kind, 'command');
    assert.deepEqual(cmd.command, { name: 'sessions.roll', args: { repo: 'steadfast-ai', force: true } });
    parsed('bridge_ack', await callTool('bridge_ack', { ids: [cmd.id] }));
  });
  test('reply_to must be a real id in this workspace', async () => {
    assert.equal((await callTool('bridge_send', { to: 'chat', text: 'x', reply_to: 'garbage' })).isError, true);
    assert.equal((await callTool('bridge_send', { to: 'chat', text: 'x', reply_to: '000000000000000000000000' })).isError, true);
  });
  test('long-poll returns as soon as a message lands', async () => {
    const started = Date.now();
    const waiting = callTool('bridge_poll', { for: 'box', session: 'longpoll', wait_seconds: 8 });
    await new Promise((r) => setTimeout(r, 400));
    parsed('bridge_send', await callTool('bridge_send', { to: 'box', session: 'longpoll', text: 'wake up' }));
    const got = parsed('bridge_poll', await waiting);
    assert.equal(got.messages.length, 1);
    assert.ok(Date.now() - started < 6000, 'should have returned well before the 8 s wait ended');
  });
});

describe('presence', () => {
  test('announce replaces a host\'s sessions; status lists it', async () => {
    parsed('bridge_announce', await callTool('bridge_announce', { host: 'steadfast-ai', sessions: [{ name: 'steadfast-ai-59', repo: 'steadfast-ai', status: 'idle' }, { name: 'plumb-6f', repo: 'plumb' }] }));
    let status = parsed('bridge_status', await callTool('bridge_status'));
    assert.equal(status.presence.length, 1);
    assert.equal(status.presence[0].sessions.length, 2);
    parsed('bridge_announce', await callTool('bridge_announce', { host: 'steadfast-ai', sessions: [{ name: 'steadfast-ai-60' }] }));
    status = parsed('bridge_status', await callTool('bridge_status'));
    assert.deepEqual(status.presence[0].sessions.map((s) => s.name), ['steadfast-ai-60']);
    assert.equal(await BridgePresence.countDocuments({ host: 'steadfast-ai' }), 1, 'one document per host, replaced not appended');
  });
});

describe('routine knowledge base', () => {
  const T0 = '2026-09-22T12:00:00.000Z';
  const facts = (over = {}) => ({
    repo: 'steadfast-ai', github: 'SteadfastCode/steadfast-ai', host: 'steadfast-ai', synced_at: T0, facts_hash: 'h1',
    counts: { pending: 2, blocked: 1, done: 2, unreviewed: 1, ungraded: 1, needsHuman: 1 },
    last_completed: { itemId: 'SAI-038', title: 'Usage shows a caller its own tally', mergeSha: '0f02d89', at: '2026-09-18T14:19:00Z' },
    last_blocked: { itemId: 'SAI-020', title: 'Old blocked', detail: 'no pwsh', at: '2026-09-15T00:00:00Z' },
    last_fire: { runId: '2026-09-22T11:07:00.000Z', decision: 'gate-closed', at: '2026-09-22T11:07:30Z' },
    backpressure: { level: 'ok', count: 1, oldestDays: 1.2 },
    items: [
      { itemId: 'SAI-038', title: 'Usage shows a caller its own tally', state: 'done', completedAt: '2026-09-18T14:19:00Z', mergeSha: '0f02d89', acked: true,
        review: { localFindings: 2, localModel: 'qwen2.5-coder:14b', reviewedAt: '2026-09-19T03:10:00Z', gradedAt: '2026-09-22T05:11:00Z', confirmed: 0, falsePositive: 2, duplicate: 0 } },
      { itemId: 'SAI-037', title: 'Earlier thing', state: 'done', completedAt: '2026-09-18T14:10:00Z', mergeSha: 'c0ecd43', acked: false,
        review: { localFindings: 1, localModel: 'qwen2.5-coder:14b', reviewedAt: '2026-09-19T03:00:00Z' } },
      { itemId: 'SAI-020', title: 'Old blocked', state: 'blocked', blockedAt: '2026-09-15T00:00:00Z', blockedDetail: 'no pwsh' },
      { itemId: 'SAI-028', title: 'Orchestrator sends file contents', state: 'pending', needsHuman: true, dependsOn: ['SAI-027'] },
      { itemId: 'SAI-043', title: 'Triage verdict', state: 'pending' },
    ],
    ...over,
  });

  test('sync creates, status summarizes, item detail reads back', async () => {
    const r = parsed('bridge_sync_routine', await callTool('bridge_sync_routine', facts()));
    assert.deepEqual({ created: r.created, updated: r.updated, missing: r.missing, total: r.total }, { created: 5, updated: 0, missing: 0, total: 5 });
    const st = parsed('bridge_kb_status', await callTool('bridge_kb_status', { repo: 'steadfast-ai' }));
    assert.equal(st.repos.length, 1);
    assert.equal(st.repos[0].counts.ungraded, 1);
    assert.equal(st.repos[0].last_completed.itemId, 'SAI-038');
    assert.equal(st.repos[0].last_fire.decision, 'gate-closed');
    const one = parsed('bridge_kb_item', await callTool('bridge_kb_item', { repo: 'steadfast-ai', item: 'SAI-038' }));
    assert.equal(one.merge_sha, '0f02d89');
    assert.equal(one.review.graded, true);
    assert.equal(one.review.false_positive, 2);
    const none = await callTool('bridge_kb_item', { repo: 'steadfast-ai', item: 'SAI-999' });
    assert.equal(none.isError, true);
  });

  test('items: the filters Daniel actually asks by', async () => {
    const q = async (args) => parsed('bridge_kb_items', await callTool('bridge_kb_items', { repo: 'steadfast-ai', ...args })).items.map((i) => i.item);
    assert.deepEqual(await q({ state: 'blocked' }), ['SAI-020']);
    assert.deepEqual(await q({ needs_human: true }), ['SAI-028']);
    assert.deepEqual(await q({ unreviewed: true }), ['SAI-037'], 'done and not acked');
    assert.deepEqual(await q({ ungraded: true }), ['SAI-037'], 'local review, no grade');
    assert.deepEqual(await q({ q: 'tally' }), ['SAI-038']);
    assert.deepEqual((await q({ state: 'done' })), ['SAI-038', 'SAI-037'], 'newest completion first');
    const ungradedOnly = parsed('bridge_kb_items', await callTool('bridge_kb_items', { repo: 'steadfast-ai', ungraded: true })).items[0];
    assert.equal(ungradedOnly.review.graded, false);
    assert.equal(ungradedOnly.review.confirmed, undefined, 'no verdict fields before a grade exists');
  });

  test('re-sync updates in place, marks the vanished item missing, and hides it from lists', async () => {
    const next = facts({ synced_at: '2026-09-22T13:00:00.000Z', items: facts().items.filter((i) => i.itemId !== 'SAI-043').map((i) => (i.itemId === 'SAI-037' ? { ...i, acked: true } : i)) });
    const r = parsed('bridge_sync_routine', await callTool('bridge_sync_routine', next));
    assert.deepEqual({ created: r.created, updated: r.updated, missing: r.missing }, { created: 0, updated: 4, missing: 1 });
    assert.equal(await RoutineItem.countDocuments({ repo: 'steadfast-ai' }), 5, 'nothing deleted, nothing duplicated');
    const gone = await RoutineItem.findOne({ repo: 'steadfast-ai', itemId: 'SAI-043' }).lean();
    assert.equal(gone.missingSince.toISOString(), '2026-09-22T13:00:00.000Z');
    const listed = parsed('bridge_kb_items', await callTool('bridge_kb_items', { repo: 'steadfast-ai' })).items.map((i) => i.item);
    assert.ok(!listed.includes('SAI-043'));
    assert.deepEqual(parsed('bridge_kb_items', await callTool('bridge_kb_items', { repo: 'steadfast-ai', unreviewed: true })).items, [], 'SAI-037 acked now');
    const again = parsed('bridge_sync_routine', await callTool('bridge_sync_routine', next));
    assert.equal(again.missing, 0, 'already-missing items are not re-marked');
  });

  test('a second repo lives beside the first; status lists both', async () => {
    parsed('bridge_sync_routine', await callTool('bridge_sync_routine', facts({ repo: 'plumb', github: null, items: [{ itemId: 'PLB-001', title: 'x', state: 'pending' }], counts: { pending: 1 } })));
    const st = parsed('bridge_kb_status', await callTool('bridge_kb_status'));
    assert.deepEqual(st.repos.map((r) => r.repo), ['plumb', 'steadfast-ai']);
  });

  test('a sync past 100 kB is accepted from the box, and a stranger still gets the default limit', async () => {
    // 600 items with long titles is ~200 kB: what plumb-sized repos send once the queue fields are in.
    const items = Array.from({ length: 600 }, (_, i) => ({ itemId: `BIG-${i}`, title: `${'t'.repeat(250)} ${i}`, state: 'done', mergeSha: 'a'.repeat(40), bucket: null, why: null, position: null, priority: false, filedAt: null, filedBy: null }));
    const body = facts({ repo: 'big', items });
    assert.ok(JSON.stringify(body).length > 150_000, 'fixture must be over the default limit');
    const r = parsed('bridge_sync_routine', await callTool('bridge_sync_routine', body));
    assert.equal(r.created, 600);
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', pad: 'x'.repeat(200_000) });
    const res = await request(app).post('/bridge/mcp').set('Content-Type', 'application/json').set('Accept', 'application/json, text/event-stream').send(big);
    assert.equal(res.status, 413, 'no token: the app-wide 100 kB limit');
  });

  test('bad synced_at is refused before anything is written', async () => {
    const before = await RoutineItem.countDocuments();
    const r = await callTool('bridge_sync_routine', facts({ repo: 'nope', synced_at: 'yesterday-ish' }));
    assert.equal(r.isError, true);
    assert.equal(await RoutineItem.countDocuments(), before);
  });
});

describe('routine live view and item status', () => {
  // Times relative to now: freshness is judged against the clock.
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const ahead = (min) => new Date(Date.now() + min * 60_000).toISOString();
  const live = (over = {}) => ({
    host: 'steadfast-ai', synced_at: ago(1),
    running: [{ repo: 'plumb', runId: 'r3', phase: 'run', item: 'PLB-221', title: 'Running one', attempt: 1, startedAt: ago(12), heartbeatAt: ago(0.2), turns: 30,
      lastTool: { name: 'Bash', target: 'Run the test suite', at: ago(0.5) }, lastText: 'Tests next.' }],
    waiting: [],
    next_fire_at: ahead(20), fire_every_min: 27,
    fires: [
      { runId: 'r1', at: ago(80), decision: 'gate-closed', picked: null, reasons: ['Daniel active 4 min ago'] },
      { runId: 'r2', at: ago(50), decision: 'ran', picked: 'plumb', durationMin: 20, items: [{ item: 'PLB-219', ok: true, settled: true, killed: null, minutes: 20 }] },
      { runId: 'r4', at: ago(25), decision: 'nothing-to-pick', picked: null },
    ],
    checked: { plumb: ago(2) },
    ...over,
  });
  const plumbFacts = () => ({
    repo: 'plumb', github: 'SteadfastCode/plumb', host: 'steadfast-ai', synced_at: ago(3), facts_hash: 'p1',
    counts: { pending: 4, claimed: 1, done: 1 },
    items: [
      { itemId: 'PLB-219', title: 'Done one', state: 'done', completedAt: ago(30), mergeSha: '64d9f8135ee5f085cf785b3b92dfdddbd4439b11', acked: false },
      { itemId: 'PLB-221', title: 'Running one', state: 'claimed', claimedAt: ago(12) },
      { itemId: 'PLB-222', title: 'Next up', state: 'pending', bucket: 'eligible', position: 1, priority: true, filedAt: ago(10), filedBy: 'bridge' },
      { itemId: 'PLB-223', title: 'Second', state: 'pending', bucket: 'eligible', position: 2 },
      { itemId: 'PLB-224', title: 'Waits', state: 'pending', bucket: 'waiting', why: 'needs PLB-222', dependsOn: ['PLB-222'] },
      { itemId: 'PLB-225', title: 'Proposal', state: 'pending', proposed: true, bucket: 'proposed' },
      { itemId: 'PLB-226', title: 'Daniel only', state: 'pending', needsHuman: true },
      { itemId: 'PLB-227', title: 'Old box, no bucket', state: 'pending' },
    ],
  });

  test('before the box pushes anything, the tools answer and say so', async () => {
    const now = parsed('bridge_routine_now', await callTool('bridge_routine_now'));
    assert.equal(now.as_of, null);
    assert.equal(now.stale, true);
    assert.deepEqual(now.running, []);
    assert.equal(parsed('bridge_routine_runs', await callTool('bridge_routine_runs')).count, 0);
  });

  test('sync_live stores one view per host and replaces it whole', async () => {
    const r = parsed('bridge_sync_live', await callTool('bridge_sync_live', live()));
    assert.deepEqual({ running: r.running, fires: r.fires }, { running: 1, fires: 3 });
    parsed('bridge_sync_live', await callTool('bridge_sync_live', live({ running: [] })));
    assert.equal(await RoutineLive.countDocuments({ host: 'steadfast-ai' }), 1);
    assert.equal((await RoutineLive.findOne({ host: 'steadfast-ai' }).lean()).running.length, 0);
    assert.equal((await callTool('bridge_sync_live', live({ synced_at: 'soon' }))).isError, true);
    parsed('bridge_sync_live', await callTool('bridge_sync_live', live()));
  });

  test('routine_now: what is running, the next fire, the last fire and its reasons', async () => {
    const now = parsed('bridge_routine_now', await callTool('bridge_routine_now'));
    assert.equal(now.stale, false);
    assert.equal(now.idle, false);
    assert.equal(now.running[0].item, 'PLB-221');
    assert.equal(now.running[0].minutes_in, 12);
    assert.equal(now.running[0].last_tool.name, 'Bash');
    assert.ok(now.next_fire.in_minutes >= 19 && now.next_fire.in_minutes <= 20);
    assert.equal(now.last_fire.run_id, 'r4', 'the latest fire overall');
    const plumb = parsed('bridge_routine_now', await callTool('bridge_routine_now', { repo: 'plumb' }));
    assert.equal(plumb.last_fire.run_id, 'r2', 'the latest fire that picked plumb');
    assert.ok(plumb.queue_checked_at);
    const other = parsed('bridge_routine_now', await callTool('bridge_routine_now', { repo: 'tethered' }));
    assert.equal(other.idle, true);
  });

  test('routine_runs: newest first, filtered by repo and by whether items ran', async () => {
    const all = parsed('bridge_routine_runs', await callTool('bridge_routine_runs'));
    assert.deepEqual(all.fires.map((f) => f.run_id), ['r4', 'r2', 'r1']);
    assert.deepEqual(all.fires[2].reasons, ['Daniel active 4 min ago']);
    assert.deepEqual(parsed('bridge_routine_runs', await callTool('bridge_routine_runs', { ran_only: true })).fires.map((f) => f.run_id), ['r2']);
    assert.deepEqual(parsed('bridge_routine_runs', await callTool('bridge_routine_runs', { repo: 'plumb' })).fires[0].items[0].item, 'PLB-219');
    assert.equal(parsed('bridge_routine_runs', await callTool('bridge_routine_runs', { limit: 1 })).count, 1);
  });

  test('item_status: one plain answer per filed item', async () => {
    parsed('bridge_sync_routine', await callTool('bridge_sync_routine', plumbFacts()));
    const ids = ['PLB-219', 'PLB-221', 'PLB-222', 'PLB-223', 'PLB-224', 'PLB-225', 'PLB-226', 'PLB-227', 'PLB-999'];
    const st = parsed('bridge_item_status', await callTool('bridge_item_status', { repo: 'plumb', items: ids }));
    assert.equal(st.known_repo, true);
    assert.equal(st.last_fire.run_id, 'r2');
    assert.ok(st.next_fire);
    const by = Object.fromEntries(st.items.map((i) => [i.item, i]));
    assert.deepEqual(ids.map((id) => by[id].status), ['done', 'running', 'queued', 'queued', 'waiting', 'proposed', 'needs-human', 'pending', 'unknown']);
    assert.match(by['PLB-219'].summary, /merged 64d9f81/);
    assert.match(by['PLB-221'].summary, /12 min in/, 'the live run wins over the queue\'s "claimed"');
    assert.match(by['PLB-222'].summary, /next in line/);
    assert.equal(by['PLB-222'].priority, true);
    assert.ok(by['PLB-222'].filed_at);
    assert.equal(by['PLB-223'].position, 2);
    assert.match(by['PLB-224'].summary, /needs PLB-222/);
    assert.match(by['PLB-999'].summary, /last read the plumb queue/);
    const kb = parsed('bridge_kb_status', await callTool('bridge_kb_status', { repo: 'plumb' }));
    assert.ok(kb.repos[0].checked_at, 'kb_status says when the box last read the queue, not only when the facts last changed');
  });

  test('a claimed item with no live run says why that can be', async () => {
    parsed('bridge_sync_live', await callTool('bridge_sync_live', live({ running: [] })));
    const st = parsed('bridge_item_status', await callTool('bridge_item_status', { repo: 'plumb', items: ['PLB-221'] }));
    assert.equal(st.items[0].status, 'claimed');
    assert.match(st.items[0].summary, /no run on it/);
  });

  test('kb_items takes exact ids, and items carry their place in line', async () => {
    const r = parsed('bridge_kb_items', await callTool('bridge_kb_items', { repo: 'plumb', items: ['PLB-222', 'PLB-224'] }));
    assert.deepEqual(r.items.map((i) => i.item).sort(), ['PLB-222', 'PLB-224']);
    const next = r.items.find((i) => i.item === 'PLB-222');
    assert.deepEqual({ bucket: next.bucket, position: next.position, priority: next.priority, filed_by: next.filed_by }, { bucket: 'eligible', position: 1, priority: true, filed_by: 'bridge' });
  });

  test('a stale live view is flagged', async () => {
    parsed('bridge_sync_live', await callTool('bridge_sync_live', live({ synced_at: ago(40) })));
    const now = parsed('bridge_routine_now', await callTool('bridge_routine_now'));
    assert.equal(now.stale, true);
    assert.match(now.note, /40 min ago/);
  });
});

describe('typed queue tools and waiting for a reply', () => {
  // Stand in for the box: answer one command the way handleMessage does (a ⏳ line, then the reply).
  const boxAnswers = async (requestId, text, { progress = true } = {}) => {
    if (progress) parsed('bridge_send', await callTool('bridge_send', { to: 'chat', text: '⏳ working…', reply_to: requestId }));
    return parsed('bridge_send', await callTool('bridge_send', { to: 'chat', text, reply_to: requestId }));
  };

  test('the server tells every client how to use it', () => {
    assert.match(bridge.getInstructions() ?? '', /bridge_item_status/);
  });

  test('queue_add sends a checked command; wait_reply picks up the answer and the new id', async () => {
    const sent = parsed('bridge_queue_add', await callTool('bridge_queue_add', { repo: 'plumb', title: 'A new thing', body: 'Why and what.', wait_seconds: 0 }));
    assert.equal(sent.done, false);
    assert.equal(sent.request_status, 'pending');
    assert.match(sent.note, /not picked this up/);
    const m = await BridgeMessage.findById(sent.id).lean();
    assert.deepEqual({ to: m.to, kind: m.kind, name: m.command.name, args: m.command.args, session: m.session }, { to: 'box', kind: 'command', name: 'queue.add', args: { repo: 'plumb', title: 'A new thing', body: 'Why and what.' }, session: 'plumb' });
    await BridgeMessage.updateOne({ _id: sent.id }, { $set: { status: 'delivered' } });
    const half = parsed('bridge_wait_reply', await callTool('bridge_wait_reply', { id: sent.id, wait_seconds: 0 }));
    assert.equal(half.done, false);
    assert.match(half.note, /still working/);
    await boxAnswers(sent.id, 'Ran `orchestrator queue add plumb` (exit 0).\n\n{\n  "repo": "plumb",\n  "id": "PLB-230",\n  "tag": "proposed"\n}');
    const got = parsed('bridge_wait_reply', await callTool('bridge_wait_reply', { id: sent.id, wait_seconds: 0 }));
    assert.equal(got.done, true);
    assert.deepEqual(got.progress, ['⏳ working…']);
    assert.match(got.reply.text, /PLB-230/);
    assert.equal(parsed('bridge_poll', await callTool('bridge_poll', { for: 'chat' })).messages.filter((x) => x.reply_to === sent.id).length, 0, 'read through wait_reply, not handed out again by poll');
  });

  test('a queue tool that waits returns the answer, the id, and whether the add waits on a fire', async () => {
    const pending = callTool('bridge_queue_add', { repo: 'plumb', title: 'Second thing', body: 'b', wait_seconds: 5 });
    let req = null;
    for (let i = 0; i < 40 && !req; i++) { req = await BridgeMessage.findOne({ 'command.name': 'queue.add', 'command.args.title': 'Second thing' }).lean(); if (!req) await new Promise((r) => setTimeout(r, 50)); }
    await boxAnswers(String(req._id), 'Ran `orchestrator queue add plumb` (exit 0).\n\n{ "repo": "plumb", "action": "add", "id": null, "queued": true }', { progress: false });
    const r = parsed('bridge_queue_add', await pending);
    assert.equal(r.done, true);
    assert.equal(r.waiting_for_fire, true);
    assert.equal(r.item, undefined, 'no id until the fire lets go');
  });

  test('arguments are checked before anything is sent', async () => {
    const before = await BridgeMessage.countDocuments({ to: 'box', kind: 'command' });
    const refused = async (name, args, re) => {
      const r = await callTool(name, args);
      assert.equal(r.isError, true, `${name} should refuse ${JSON.stringify(args)}`);
      assert.match(r.text, re);
    };
    await refused('bridge_queue_promote', { repo: 'plumb', id: 'PLB-230', confirm: 'PLB-231' }, /say the id again/);
    await refused('bridge_queue_prioritize', { repo: 'plumb', id: 'plb-230', confirm: 'plb-230' }, /like PLB-221/);
    await refused('bridge_queue_demote', { repo: 'nowhere', id: 'PLB-230', confirm: 'PLB-230' }, /unknown repo "nowhere"; known: .*plumb/);
    await refused('bridge_queue_ack', {}, /needs a repo/);
    await refused('bridge_queue_ack', { items: ['nope'] }, /look like PLB-219/);
    await refused('bridge_queue_add', { repo: 'plumb', title: 'x'.repeat(121), body: 'b' }, /./);
    await refused('bridge_wait_reply', { id: 'not-an-id' }, /not a message id/);
    assert.equal(await BridgeMessage.countDocuments({ to: 'box', kind: 'command' }), before, 'nothing reached the box');
  });

  test('promote, prioritize (and off), demote and ack carry the box\'s argument shapes', async () => {
    const shape = async (name, args) => {
      const r = parsed(name, await callTool(name, { ...args, wait_seconds: 0 }));
      return (await BridgeMessage.findById(r.id).lean()).command;
    };
    assert.deepEqual(await shape('bridge_queue_promote', { repo: 'plumb', id: 'PLB-230', confirm: 'PLB-230' }), { name: 'queue.promote', args: { repo: 'plumb', id: 'PLB-230', confirm: 'PLB-230' } });
    assert.deepEqual((await shape('bridge_queue_prioritize', { repo: 'plumb', id: 'PLB-230', confirm: 'PLB-230', off: true })).args, { repo: 'plumb', id: 'PLB-230', confirm: 'PLB-230', off: true });
    assert.equal((await shape('bridge_queue_demote', { repo: 'plumb', id: 'PLB-230', confirm: 'PLB-230' })).name, 'queue.demote');
    assert.deepEqual(await shape('bridge_queue_ack', { items: ['PLB-219', 'SAI-037'] }), { name: 'queue.ack', args: { items: ['PLB-219', 'SAI-037'] } });
  });

  test('a queue edit waiting on a fire shows on the item and in routine_now', async () => {
    const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
    parsed('bridge_sync_live', await callTool('bridge_sync_live', {
      host: 'steadfast-ai', synced_at: ago(1), running: [],
      pending_edits: [{ repo: 'plumb', action: 'promote', id: 'PLB-225', at: ago(2) }, { repo: 'plumb', action: 'add', id: null, title: 'Filed mid-fire', at: ago(1) }],
    }));
    const st = parsed('bridge_item_status', await callTool('bridge_item_status', { repo: 'plumb', items: ['PLB-225'] }));
    assert.equal(st.items[0].status, 'proposed');
    assert.match(st.items[0].summary, /Waiting to apply: promote/);
    assert.equal(st.pending_edits.find((e) => e.action === 'add').title, 'Filed mid-fire');
    const now = parsed('bridge_routine_now', await callTool('bridge_routine_now', { repo: 'plumb' }));
    assert.equal(now.pending_edits.length, 2);
  });
});

describe('tenancy', () => {
  test('switching the MCP user switches the whole mailbox', async () => {
    const aliceCount = await BridgeMessage.countDocuments({ workspaceId: alice.workspaceId });
    assert.ok(aliceCount >= 4, 'fixture: alice should have messages by now');
    await actAs(bob);
    try {
      assert.deepEqual(parsed('bridge_status', await callTool('bridge_status')), { presence: [], pending: { box: 0, chat: 0 } });
      assert.equal(parsed('bridge_history', await callTool('bridge_history')).messages.length, 0);
      assert.deepEqual(parsed('bridge_kb_status', await callTool('bridge_kb_status')).repos, [], 'alice\'s routine facts are invisible to bob');
      assert.equal(parsed('bridge_kb_items', await callTool('bridge_kb_items')).count, 0);
      assert.equal(parsed('bridge_routine_now', await callTool('bridge_routine_now')).as_of, null, 'alice\'s live view is invisible to bob');
      assert.equal(parsed('bridge_routine_runs', await callTool('bridge_routine_runs')).count, 0);
      assert.equal(parsed('bridge_poll', await callTool('bridge_poll', { for: 'chat' })).messages.length, 0, 'alice\'s pending reply must not reach bob');
      const mine = parsed('bridge_send', await callTool('bridge_send', { to: 'box', text: 'bob here' }));
      assert.equal(String((await BridgeMessage.findById(mine.id).lean()).workspaceId), bob.workspaceId);
      const aliceMsg = await BridgeMessage.findOne({ workspaceId: alice.workspaceId }).lean();
      assert.equal((await callTool('bridge_send', { to: 'chat', text: 'x', reply_to: String(aliceMsg._id) })).isError, true, 'a foreign reply_to is refused');
    } finally {
      await actAs(alice);
    }
    assert.equal(await BridgeMessage.countDocuments({ workspaceId: alice.workspaceId }), aliceCount, 'bob\'s activity left alice\'s mailbox untouched');
  });
  test('with no MCP user configured every tool refuses', async () => {
    await setMcpUser(null);
    try {
      const res = await callTool('bridge_status');
      assert.equal(res.isError, true);
      assert.match(res.text, /not authorized/);
    } finally {
      await actAs(alice);
    }
  });
});

describe('the admin Routine view (routes/routineView.js)', () => {
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const view = () => request(app).get('/bridge/routine').set('Authorization', `Bearer ${VIEW_TOKEN}`);
  const queue = (body) => request(app).post('/bridge/routine/queue').set('Authorization', `Bearer ${VIEW_TOKEN}`).send(body);
  const status = {
    usage: { fiveHourPct: 12, weeklyAllPct: 61, weeklyCapPct: 80, fiveHourCapPct: 70, reservePct: 5, sampledAt: ago(30), unreadable: false, unreadableSince: null, unreadableReason: null },
    gate: { ok: false, reasons: ['Daniel active 2 min ago on box (< 30)'], at: ago(20), inFlight: 0, concurrencyCap: 2 },
    checks: [{ id: 'disk-free', ok: true, summary: 'ok', at: ago(60) }],
  };

  before(async () => {
    await actAs(alice);
    parsed('bridge_sync_routine', await callTool('bridge_sync_routine', {
      repo: 'steadfast-ai', github: 'SteadfastCode/steadfast-ai', host: 'steadfast-ai', synced_at: ago(2), facts_hash: 'v1',
      counts: { pending: 1, proposed: 1, done: 2, unreviewed: 1 },
      items: [
        { itemId: 'SAI-300', title: 'Shipped and read', state: 'done', mergeSha: 'aaa', acked: true },
        { itemId: 'SAI-301', title: 'Shipped, unread', state: 'done', mergeSha: 'bbb', acked: false, bucket: 'unreviewed' },
        { itemId: 'SAI-302', title: 'A proposal', state: 'pending', proposed: true, bucket: 'proposed', body: 'What it would do.', auto: { status: 'held', reason: 'inside the veto window' } },
        { itemId: 'SAI-303', title: 'Next', state: 'pending', bucket: 'eligible', position: 1 },
      ],
    }));
    parsed('bridge_sync_live', await callTool('bridge_sync_live', { host: 'steadfast-ai', synced_at: ago(0.5), running: [], fires: [{ runId: 'v1', at: ago(20), decision: 'gate-closed', reasons: ['Daniel active'] }], status }));
  });

  test('fails closed with no token set, and only its own token opens it', async () => {
    const saved = process.env.ROUTINE_VIEW_TOKEN;
    delete process.env.ROUTINE_VIEW_TOKEN;
    try {
      assert.equal((await view()).status, 503);
    } finally {
      process.env.ROUTINE_VIEW_TOKEN = saved;
    }
    assert.equal((await request(app).get('/bridge/routine')).status, 401);
    assert.equal((await request(app).get('/bridge/routine').set('Authorization', `Bearer ${BRIDGE_TOKEN}`)).status, 401, 'the bridge token is not this door');
    assert.equal((await request(app).get('/bridge/routine').set('Authorization', `Bearer ${MCP_TOKEN}`)).status, 401);
    assert.equal((await view()).status, 200);
  });

  test('one read carries usage, the gate, the checks, the fires and each repo\'s open items', async () => {
    const r = await view();
    assert.equal(r.status, 200);
    assert.equal(r.body.live.status.usage.weeklyAllPct, 61);
    assert.equal(r.body.live.status.gate.ok, false);
    assert.equal(r.body.live.status.checks[0].id, 'disk-free');
    assert.equal(r.body.live.stale, false);
    assert.equal(r.body.live.fires[0].run_id, 'v1');
    const repo = r.body.repos.find((x) => x.repo === 'steadfast-ai');
    assert.deepEqual(repo.items.map((i) => i.item), ['SAI-301', 'SAI-302', 'SAI-303'], 'done and acked is history');
    const prop = repo.items.find((i) => i.item === 'SAI-302');
    assert.equal(prop.body, 'What it would do.');
    assert.deepEqual(prop.auto, { status: 'held', reason: 'inside the veto window' });
  });

  test('a box that sends no status keeps the last one rather than blanking it', async () => {
    parsed('bridge_sync_live', await callTool('bridge_sync_live', { host: 'steadfast-ai', synced_at: ago(0.2), running: [] }));
    assert.equal((await view()).body.live.status.usage.weeklyAllPct, 61);
  });

  test('the supercharge card comes through with the status (2026-12-26)', async () => {
    const supercharge = { on: true, onAt: ago(30), pacePct: 86.7, weeklyPct: 35, behindPct: 51.7, endsWhenWithinPct: 3, released: 4, lastOff: null };
    parsed('bridge_sync_live', await callTool('bridge_sync_live', { host: 'steadfast-ai', synced_at: ago(0.15), running: [], status: { ...status, supercharge } }));
    assert.deepEqual((await view()).body.live.status.supercharge, supercharge);
  });

  test('unreadable usage comes through as the box said it', async () => {
    const unreadable = { ...status, usage: { ...status.usage, unreadable: true, unreadableSince: ago(90), unreadableReason: 'no "Current week" line' } };
    parsed('bridge_sync_live', await callTool('bridge_sync_live', { host: 'steadfast-ai', synced_at: ago(0.1), running: [], status: unreadable }));
    const u = (await view()).body.live.status.usage;
    assert.equal(u.unreadable, true);
    assert.equal(u.unreadableReason, 'no "Current week" line');
    assert.equal((await callTool('bridge_sync_live', { host: 'steadfast-ai', synced_at: ago(0), running: [], status: { usage: {} } })).isError, true, 'a malformed status is refused');
  });

  test('kb_item hands back a proposal\'s text', async () => {
    const it = parsed('bridge_kb_item', await callTool('bridge_kb_item', { repo: 'steadfast-ai', item: 'SAI-302' }));
    assert.equal(it.body, 'What it would do.');
  });

  test('a queue edit becomes the same typed command a chat would send, labelled as the admin\'s', async () => {
    const r = await queue({ action: 'promote', repo: 'steadfast-ai', id: 'SAI-302', wait_seconds: 0 });
    assert.equal(r.status, 200);
    assert.equal(r.body.done, false);
    const m = await BridgeMessage.findById(r.body.id).lean();
    assert.deepEqual({ to: m.to, kind: m.kind, name: m.command.name, args: m.command.args, session: m.session }, { to: 'box', kind: 'command', name: 'queue.promote', args: { repo: 'steadfast-ai', id: 'SAI-302', confirm: 'SAI-302' }, session: 'admin-routine' });
    const p = await queue({ action: 'prioritize', repo: 'steadfast-ai', id: 'SAI-303', off: true, wait_seconds: 0 });
    assert.deepEqual((await BridgeMessage.findById(p.body.id).lean()).command.args, { repo: 'steadfast-ai', id: 'SAI-303', confirm: 'SAI-303', off: true });
    const a = await queue({ action: 'ack', items: ['SAI-301'], wait_seconds: 0 });
    assert.deepEqual((await BridgeMessage.findById(a.body.id).lean()).command, { name: 'queue.ack', args: { items: ['SAI-301'] } });
  });

  test('Fire now, Retry, Run check and Run audit become their typed box commands (2026-12-18)', async () => {
    const cmd = async (body) => (await BridgeMessage.findById((await queue({ ...body, wait_seconds: 0 })).body.id).lean()).command;
    // Mongo drops an empty args object; the box reads a missing one as {}.
    assert.deepEqual({ args: {}, ...(await cmd({ action: 'fire' })) }, { name: 'fire.now', args: {} });
    assert.deepEqual(await cmd({ action: 'fire', repo: 'steadfast-ai', id: 'SAI-303' }), { name: 'fire.now', args: { repo: 'steadfast-ai', item: 'SAI-303' } });
    assert.deepEqual(await cmd({ action: 'retry', repo: 'steadfast-ai', id: 'SAI-303' }), { name: 'queue.retry', args: { repo: 'steadfast-ai', id: 'SAI-303', confirm: 'SAI-303' } });
    assert.deepEqual(await cmd({ action: 'check', id: 'disk-free' }), { name: 'checks.run', args: { id: 'disk-free' } });
    assert.deepEqual(await cmd({ action: 'resupply', repo: 'steadfast-ai' }), { name: 'queue.resupply', args: { repo: 'steadfast-ai' } });
    assert.deepEqual(await cmd({ action: 'cancel', id: '20261223T042500Z-ab12' }), { name: 'fire.cancel', args: { id: '20261223T042500Z-ab12' } });
  });

  test('supercharge is a switch: on or off, a boolean and nothing else (2026-12-26)', async () => {
    const cmd = async (body) => (await BridgeMessage.findById((await queue({ ...body, wait_seconds: 0 })).body.id).lean()).command;
    assert.deepEqual(await cmd({ action: 'supercharge', on: true }), { name: 'supercharge.set', args: { on: true } });
    assert.deepEqual(await cmd({ action: 'supercharge', on: false }), { name: 'supercharge.set', args: { on: false } });
    for (const body of [{ action: 'supercharge' }, { action: 'supercharge', on: 'true' }, { action: 'supercharge', on: 1 }]) {
      assert.equal((await queue({ ...body, wait_seconds: 0 })).status, 400, `should refuse ${JSON.stringify(body)}`);
    }
  });

  test('settling Needs you items: ids and one of three words, and each item says why it is tagged (2026-12-26)', async () => {
    const cmd = async (body) => (await BridgeMessage.findById((await queue({ ...body, wait_seconds: 0 })).body.id).lean()).command;
    assert.deepEqual(await cmd({ action: 'settle', repo: 'steadfast-ai', items: ['SAI-302', 'SAI-303', 'SAI-302'], as: 'routine' }), { name: 'queue.settle', args: { repo: 'steadfast-ai', items: ['SAI-302', 'SAI-303'], as: 'routine' } });
    for (const body of [
      { action: 'settle', repo: 'steadfast-ai', items: ['SAI-302'], as: 'delete' },
      { action: 'settle', repo: 'steadfast-ai', items: ['SAI-302'] },
      { action: 'settle', repo: 'steadfast-ai', items: [], as: 'done' },
      { action: 'settle', repo: 'steadfast-ai', items: ['rm -rf'], as: 'done' },
      { action: 'settle', items: ['SAI-302'], as: 'done' },
      { action: 'settle', repo: 'steadfast-ai', items: Array.from({ length: 61 }, (_, i) => `SAI-${i + 1}`), as: 'dropped' },
    ]) {
      assert.equal((await queue({ ...body, wait_seconds: 0 })).status, 400, `should refuse ${JSON.stringify(body)}`);
    }
    parsed('bridge_sync_routine', await callTool('bridge_sync_routine', {
      repo: 'steadfast-ai', synced_at: ago(1),
      items: [{ itemId: 'SAI-320', title: 'Play Console form', state: 'pending', needsHuman: true, bucket: 'needs-human', why: 'Tagged when it was written.', humanKind: 'unexplained', body: 'Fill in the form.' }],
    }));
    const item = (await view()).body.repos.find((x) => x.repo === 'steadfast-ai').items.find((i) => i.item === 'SAI-320');
    assert.deepEqual({ kind: item.human_kind, why: item.why, body: item.body }, { kind: 'unexplained', why: 'Tagged when it was written.', body: 'Fill in the form.' });
  });

  test('a press waiting for a slot says what it is aimed at, for its Cancel button (2026-12-23)', async () => {
    parsed('bridge_sync_live', await callTool('bridge_sync_live', {
      host: 'steadfast-ai', synced_at: ago(0), running: [], fires: [],
      waiting: [{ id: '20261223T042500Z-ab12', since: ago(2), reason: 'concurrency cap 4/4', repo: 'steadfast-ai', item: 'SAI-303' }],
    }));
    const w = (await view()).body.live.waiting[0];
    assert.deepEqual({ id: w.id, repo: w.repo, item: w.item }, { id: '20261223T042500Z-ab12', repo: 'steadfast-ai', item: 'SAI-303' });
  });

  test('the repo carries its backlog audit for Run audit', async () => {
    parsed('bridge_sync_routine', await callTool('bridge_sync_routine', {
      repo: 'steadfast-ai', synced_at: ago(1), audit: { id: 'SAI-310', notBefore: '2026-12-25' },
      items: [{ itemId: 'SAI-310', title: 'Backlog audit', state: 'pending', bucket: 'waiting', notBefore: '2026-12-25' }],
    }));
    const repo = (await view()).body.repos.find((x) => x.repo === 'steadfast-ai');
    assert.deepEqual(repo.audit, { id: 'SAI-310', not_before: '2026-12-25' });
  });

  test('anything but the typed edits is refused before it is sent', async () => {
    const before = await BridgeMessage.countDocuments({ to: 'box' });
    for (const body of [
      { action: 'add', repo: 'steadfast-ai', title: 'x', body: 'y' },
      { action: 'session.start', repo: 'steadfast-ai' },
      { action: 'promote', repo: 'steadfast-ai', id: 'sai-1' },
      { action: 'demote', repo: 'nowhere', id: 'SAI-302' },
      { action: 'ack' },
      { action: 'ack', items: ['rm -rf'] },
      { action: 'fire', id: 'SAI-302' },
      { action: 'check', id: 'Disk; rm' },
      { action: 'check' },
      { action: 'resupply' },
      { action: 'cancel' },
      { action: 'cancel', id: 'timer-20261223' },
      { action: 'cancel', id: '../x' },
      { action: 'retry', repo: 'steadfast-ai' },
      { action: 'ops.restart', unit: 'orchestrator-bridge' },
    ]) {
      const r = await queue({ ...body, wait_seconds: 0 });
      assert.equal(r.status, 400, `should refuse ${JSON.stringify(body)}`);
    }
    assert.equal(await BridgeMessage.countDocuments({ to: 'box' }), before);
  });

  test('signing the box in: typed commands, the code never in the text, and wiped once answered (2026-12-31)', async () => {
    const cmd = async (body) => (await BridgeMessage.findById((await queue({ ...body, wait_seconds: 0 })).body.id).lean()).command;
    assert.deepEqual(await cmd({ action: 'login-start', kind: 'cli' }), { name: 'login.start', args: { kind: 'cli' } });
    assert.deepEqual(await cmd({ action: 'login-start', kind: 'token' }), { name: 'login.start', args: { kind: 'token' } });
    assert.deepEqual(await cmd({ action: 'login-cancel', id: 'abcdef123456' }), { name: 'login.cancel', args: { id: 'abcdef123456' } });
    const sent = (await queue({ action: 'login-finish', id: 'abcdef123456', code: ' the-code_123#state ', wait_seconds: 0 })).body;
    const stored = await BridgeMessage.findById(sent.id).lean();
    assert.deepEqual(stored.command, { name: 'login.finish', args: { id: 'abcdef123456', code: 'the-code_123#state' } });
    assert.doesNotMatch(stored.text, /the-code/, 'the code is in the args only, never the text');
    parsed('bridge_send', await callTool('bridge_send', { to: 'chat', text: 'Signed in.\nlogin: {"ok":true}', reply_to: sent.id }));
    const got = await request(app).get(`/bridge/routine/reply/${sent.id}?wait=0`).set('Authorization', `Bearer ${VIEW_TOKEN}`);
    assert.equal(got.body.done, true);
    assert.deepEqual((await BridgeMessage.findById(sent.id).lean()).command.args, { id: 'abcdef123456' }, 'wiped once the box answered');
    for (const body of [
      { action: 'login-start', kind: 'root' },
      { action: 'login-start' },
      { action: 'login-finish', id: 'abcdef123456', code: 'has space in it' },
      { action: 'login-finish', id: 'abcdef123456', code: 'x;rm' },
      { action: 'login-finish', id: '../../etc', code: 'the-code_123#state' },
      { action: 'login-cancel', id: 'ABC' },
    ]) {
      assert.equal((await queue({ ...body, wait_seconds: 0 })).status, 400, `should refuse ${JSON.stringify(body)}`);
    }
  });

  test('the reply route reads the box\'s answer to its own edits and nothing else', async () => {
    const sent = (await queue({ action: 'demote', repo: 'steadfast-ai', id: 'SAI-303', wait_seconds: 0 })).body;
    parsed('bridge_send', await callTool('bridge_send', { to: 'chat', text: 'Ran `orchestrator queue demote` (exit 0).', reply_to: sent.id }));
    const got = await request(app).get(`/bridge/routine/reply/${sent.id}?wait=0`).set('Authorization', `Bearer ${VIEW_TOKEN}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.done, true);
    assert.match(got.body.reply.text, /demote/);
    const chat = parsed('bridge_send', await callTool('bridge_send', { to: 'box', text: 'a question from a chat', session: 'plumb' }));
    assert.equal((await request(app).get(`/bridge/routine/reply/${chat.id}?wait=0`).set('Authorization', `Bearer ${VIEW_TOKEN}`)).status, 404, 'a chat\'s conversation is not readable with this token');
    assert.equal((await request(app).get('/bridge/routine/reply/nope').set('Authorization', `Bearer ${VIEW_TOKEN}`)).status, 400);
  });
});
