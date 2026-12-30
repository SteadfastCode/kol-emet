/**
 * HTTP tests for the MCP endpoint: the auth gate, the advertised tool list, and
 * workspace scoping of the read tools.
 *
 * `/mcp` is the second front door into tenant content — Claude talks to it
 * directly, and it does not go through `requireAuth`/`resolveWorkspace` like
 * every REST mount does. It has its own bearer check and its own
 * `mcpWorkspaceId()` helper, and every tool has to remember to call it. That
 * makes it exactly the kind of surface a unit test cannot defend: the bug shape
 * is "a tool forgot the workspace clause", which only shows up when a real
 * client drives a real transport against a real database.
 *
 * So these drive the whole stack the way Claude does: `createApp()` on a real
 * listening socket (port 0, so parallel test files never collide), the SDK's
 * own `Client` + `StreamableHTTPClientTransport` over that socket, real
 * registration through `POST /auth/register`, real mongod. Nothing here stubs
 * the transport — a hand-rolled JSON-RPC POST would pass even if session
 * handling or the initialize handshake were broken.
 *
 * What each group defends:
 *
 *   The auth gate is the only thing standing between the public internet and
 *   every tool below it. `MCP_BEARER_TOKEN` and `NODE_ENV` are read once at
 *   module load in `src/routes/mcp.js` and fix the gate's behaviour for the
 *   life of the process: token configured → bearer required; token unset
 *   outside production → "dev mode", open; token unset *in* production → the
 *   endpoint is disabled and every request answers 503. The first is the
 *   deployed shape and is tested against the shared app below, where both the
 *   missing-header and wrong-token cases must be refused before any session is
 *   created. The other two are properties of a differently-started process, so
 *   they get their own group, which re-imports the router under each
 *   environment — see `mountFreshMcp` for how and why that works.
 *
 *   The 503 is the fail-closed half of that, and it is a distinct answer from
 *   the 401 on purpose: an unset token in a deployed process is a
 *   misconfiguration, not a caller who forgot their credential, and reading it
 *   as "no auth needed" would publish every tool below to the internet
 *   unauthenticated. So the group asserts both directions — a misconfigured
 *   production process refuses everything, and a configured one still answers
 *   401 rather than 503.
 *
 *   The tool list is a contract with the Claude.ai connector and with
 *   `docs/architecture.md`. A tool that is registered but undocumented, or
 *   documented but silently dropped from `createMcpServer()`, is a connector
 *   that quietly loses a capability. The assertion is set equality in both
 *   directions, so either mistake fails.
 *
 *   Workspace scoping is the tenancy boundary. The MCP connector acts as one
 *   user (`Settings.mcpUserId`) and must see exactly that user's workspace.
 *   Two failure shapes matter and are both asserted: a tool that omits the
 *   `workspaceId` clause (B's content appears in A's results), and a tool that
 *   runs with no MCP user configured at all (`mcpWorkspaceId()` must throw
 *   rather than return undefined, because Mongoose would cast an undefined
 *   filter value to null and quietly widen the query).
 *
 *   Entity types are per workspace (the EntityType registry), so the category
 *   parameters are free strings and `list_entity_types` is how the model learns
 *   the valid names. That list is scoped like any other read, and the write is
 *   the gate: `create_entity` with a name alice's workspace has no type for —
 *   here, one only bob's has — must error and write nothing, while one of her
 *   own custom types must work. A workspace that predates the registry lists
 *   the built-in names, because those are what its writes accept.
 *
 *   The relationship vocabulary is the symmetrical case one field over
 *   (KOL-203), and its group asserts the one way it differs. `RelationshipType`
 *   is per workspace too, so `list_relationship_types` is scoped and ordered
 *   exactly as `GET /relationship-types` is and bob's words never appear in
 *   alice's list; a workspace holding no types answers an empty list rather
 *   than an error, because nothing to reuse is an answer. But the write is
 *   **not** a gate: a label outside the list still writes, since the data holds
 *   a free string by design — so the tool descriptions are the whole of the
 *   mechanism, and the `tools/list` group pins that all three label-taking
 *   tools, and their label parameters, name it. It is a read, so a read-only
 *   session (lib/mcpScope.js) is offered it too.
 *
 * Both fixture accounts register through the real endpoint, so both get the
 * default workspace template seeded into them. That is deliberate: every
 * workspace here is non-empty and holds same-titled example content, so the
 * scoping assertions compare *ids* against what the database says lives in that
 * workspace rather than counting titles — a leak shows up as an extra id, and an
 * accidentally-empty response fails rather than passes.
 *
 * Falsification checks for this suite: delete the `if (auth !== ...)` block in
 * `src/routes/mcp.js` and the auth group fails; put back the old
 * `if (!MCP_TOKEN) return next()` in place of the `DISABLED` branch and the
 * production fail-closed cases fail; drop the `IS_PROD` half of `DISABLED` and
 * the dev-mode case fails; move the startup line inside the middleware and the
 * "logged once, at load" assertions fail; drop a `server.tool(...)` call
 * and the tool-list test fails; remove `workspaceId` from the `Entity.find`
 * filter in `search_entities`, or from the `Entity.findOne` filter in
 * `get_entity`, and the scoping group fails; make `mcpWorkspaceId()` return
 * `null` instead of throwing and the fail-closed test fails; put back
 * `z.enum(CATEGORIES)` on a category parameter and the schema test and the
 * custom-type create fail; drop the `workspaceId` filter from
 * `list_entity_types` and its scoping test fails; drop its empty-registry
 * fallback and the pre-registry test fails; register
 * `list_relationship_types` with `writeTool` and the read-only case fails;
 * drop its `workspaceId` filter, or its `name` sort, and the vocabulary group
 * fails; take the pointer out of any of the three label descriptions and the
 * tools/list case fails.
 *
 * Deliberately not covered: the identity model behind `Settings.mcpUserId` —
 * a single global "the MCP user" is a single-tenant assumption that KOL-014
 * replaces. This file uses `setMcpUser()` as it exists today and asserts only
 * that the tools follow whatever identity it names. Also not covered: the write
 * tools beyond the category check on create/update (their other fields, and
 * the relationship tools) and the OAuth flow the Claude.ai connector uses to
 * obtain a token, which `tests/http/oauth.test.js` owns.
 *
 * A note on "throws": a tool handler that throws does not surface as a JSON-RPC
 * error. The SDK's `McpServer` catches it and answers with a normal result
 * carrying `isError: true` and the message as text, so `client.callTool()`
 * resolves rather than rejecting. The cross-tenant assertions below therefore
 * check `isError` and the message, which is the same failure the model sees.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_MCP_LOG_LEVEL = off | light | normal | verbose (default light)
 * When one of these fails on an unattended run, the missing information is
 * always which identity the connector was acting as, which workspace that
 * resolved to, and where that id came from — never the assertion itself.
 *   off     — nothing
 *   light   — one line per fixture document and per change of MCP identity,
 *             naming the call that caused it and the workspace it points at
 *   normal  — light, plus every client connection and tool call with its status
 *   verbose — normal, plus the full text payload each tool returned
 *
 * The router has its own tiers (MCP_LOG_LEVEL, same four names). This file
 * pins it to 'off' so its per-request lines stay out of the run, except during
 * a re-import in `mountFreshMcp`, where the startup line is the subject.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import express from 'express';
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
import Settings from '../../src/models/Settings.js';
import Entity from '../../src/models/Entity.js';
import OpenQuestion from '../../src/models/OpenQuestion.js';
import EntityType from '../../src/models/EntityType.js';
import RelationshipType from '../../src/models/RelationshipType.js';
import ChangeLog from '../../src/models/ChangeLog.js';
import { CATEGORIES } from '../../src/config/categories.js';
import { setMcpUser } from '../../src/lib/mcpUserStore.js';
// The scope header chat's relay sends: a read-only session must still be offered
// list_relationship_types, which is why it is registered with server.tool (KOL-203).
import { MCP_READ_SCOPE, MCP_SCOPE_HEADER } from '../../src/lib/mcpScope.js';

// `src/routes/mcp.js` reads MCP_BEARER_TOKEN at module load, and createApp()
// reads NODE_ENV when called — so the environment has to be in place before
// src/app.js is imported, hence the dynamic import below rather than a static
// one. NODE_ENV must not be 'production' here: that arms secure/none/
// domain-scoped session cookies, which supertest's agent would refuse to send
// back when registering the two fixture accounts.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
// The origin the guard compares a session write's Origin header against;
// originAgent() above sends it. See tests/helpers/origin.js.
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Load-bearing for this file: with no token the MCP router takes its "dev mode:
// no token required" path and the auth group would pass trivially against an
// open endpoint.
const MCP_TOKEN = 'test-mcp-bearer-token';
process.env.MCP_BEARER_TOKEN = MCP_TOKEN;
// A different secret entirely, and unset on purpose. BEARER_TOKEN is the REST
// API's programmatic key; leaving it set would let a stray Authorization header
// satisfy requireAuth on /entities and blur which gate a result came from.
delete process.env.BEARER_TOKEN;
// Registration seeds a workspace per account and seedWorkspace logs at 'light'
// by default. Overridable when a seeding problem is what is being chased.
process.env.SEED_LOG_LEVEL ??= 'off';
// Same for the MCP router's own gate logging, which is per-request from
// 'normal' up. mountFreshMcp() below forces 'light' for the duration of a
// re-import, because the startup line is a thing this file asserts on.
process.env.MCP_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_MCP_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/mcp:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

/**
 * The tools the connector is promised, per the table in docs/architecture.md.
 * Kept as a literal rather than derived from the router, so that this list and
 * the code have to be changed together — a list read back out of
 * `createMcpServer()` would agree with any mistake.
 */
const DOCUMENTED_TOOLS = [
  'search_entities',
  'get_entity',
  'list_entity_types',
  'list_relationship_types',
  'create_entity',
  'update_entity',
  'add_open_question',
  'list_open_questions',
  'add_relationship',
  'add_member_to_relationship',
  'update_group_label',
  'remove_relationship',
  'update_relationship_label',
  'add_subgroup_to_relationship',
  'remove_subgroup_from_relationship',
];

let app;
let httpServer;
/** URL of the mounted endpoint on the ephemeral port, set in before(). */
let mcpUrl;
/** A connected client holding a valid token, shared by the read-only groups. */
let mcp;

/** The two tenants: a supertest agent plus the ids registration created. */
let alice;
let bob;

const ALICE_ENTITY = { title: 'Alice Alpha', category: 'Characters', summary: 'Alice content, keyword: shibboleth.' };
const ALICE_OTHER  = { title: 'Alice Beta',  category: 'Worlds',     summary: 'More alice content.' };
const BOB_ENTITY   = { title: 'Bob Only',    category: 'Characters', summary: 'Bob content, keyword: shibboleth.' };
// A title a bare `new RegExp(q, 'i')` cannot be asked for: see the search case below.
const ALICE_PUNCT  = { title: 'Alice C++ (v2)', category: 'Characters', summary: 'A punctuated title.' };

/** Ids of the fixture entities, filled in by before(). */
const owned = { aliceEntityId: null, aliceOtherId: null, alicePunctId: null, bobEntityId: null };

/**
 * Registers a user through the real endpoint and reads back the ids
 * registration created, so the fixture asserts on what the API actually did
 * rather than on what it was asked to do.
 */
async function registerUser(email) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD });
  assert.equal(res.status, 201, `POST /auth/register (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  const user = await User.findOne({ email }).select('_id').lean();
  assert.ok(user, `registration should have created a User for ${email}`);
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id').lean();
  assert.ok(workspace, `registration should have created a workspace for ${email}`);

  log('light', `registered ${email} (source: POST /auth/register) → user ${user._id}, workspace ${workspace._id} (source: Workspace.members.userId lookup)`);
  return { agent, email, userId: String(user._id), workspaceId: String(workspace._id) };
}

/** POSTs an entity as `who` over the REST API and returns the created document. */
async function createEntity(who, body) {
  const res = await who.agent.post('/entities').send(body);
  assert.equal(res.status, 201, `POST /entities as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(String(res.body.workspaceId), who.workspaceId, `${who.email}'s entity must land in their own workspace`);
  log('light', `created entity ${res.body._id} "${res.body.title}" (source: POST /entities as ${who.email}) in workspace ${res.body.workspaceId}`);
  return res.body;
}

/**
 * Opens an MCP client against the listening server.
 * `token === undefined` sends no Authorization header at all, which is the
 * unauthenticated case; any string is sent verbatim as a bearer token.
 */
async function connectClient(token, label) {
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: token === undefined ? undefined : { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'kol-emet-tests', version: '0.0.0' });
  await client.connect(transport);
  log('normal', `connected client "${label}" (source: ${token === undefined ? 'no Authorization header' : 'Authorization: Bearer …'}), session ${transport.sessionId ?? 'none'}`);
  return client;
}

/** Calls a tool and returns { isError, text }, logging what came back. */
async function callTool(name, args) {
  const res = await mcp.callTool({ name, arguments: args });
  const text = (res.content ?? []).map(part => part.text ?? '').join('');
  log('normal', `${name}(${JSON.stringify(args)}) → isError=${Boolean(res.isError)}, ${text.length} chars`);
  log('verbose', `${name} payload: ${text}`);
  return { isError: Boolean(res.isError), text };
}

/** Parses a successful tool payload, failing loudly when the tool errored. */
function parsed(name, res) {
  assert.equal(res.isError, false, `${name} should have succeeded but returned isError: ${res.text}`);
  return JSON.parse(res.text);
}

/**
 * Asserts a tool's entity list is exactly the contents of `who`'s workspace.
 *
 * Compared against a direct query rather than a hard-coded list of titles,
 * because registration seeds a template into every workspace: the interesting
 * property is "these ids and no others", which stays true however the template
 * changes. Both directions matter — an extra id is a cross-tenant leak, a
 * missing id is an over-narrow filter that hides a tenant's own content.
 */
async function assertScopedTo(who, entities) {
  const expected = await Entity.find({ workspaceId: who.workspaceId }).select('_id').lean();
  const expectedIds = expected.map(e => String(e._id)).sort();
  const actualIds = entities.map(e => String(e._id)).sort();

  log('verbose', `scoping check for ${who.email}: tool returned ${actualIds.length} id(s), workspace ${who.workspaceId} holds ${expectedIds.length} (source: direct Entity.find)`);
  assert.ok(expectedIds.length > 0, `fixture problem: ${who.email}'s workspace is empty, so this assertion proves nothing`);
  assert.deepEqual(actualIds, expectedIds, `search_entities must return exactly ${who.email}'s workspace`);
  for (const entity of entities) {
    assert.equal(String(entity.workspaceId), who.workspaceId, `${entity.title} is stamped with a foreign workspace`);
  }
}

/** Points Settings.mcpUserId at `who` and logs which workspace that implies. */
async function actAs(who) {
  await setMcpUser(who.userId);
  const stored = await Settings.findById('global').lean();
  assert.equal(String(stored.mcpUserId), who.userId, 'setMcpUser should have persisted the id it was given');
  log('light', `MCP identity is now ${who.email} / user ${who.userId} (source: setMcpUser via Settings.mcpUserId) → workspace ${who.workspaceId}`);
}

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });
  httpServer = http.createServer(app);
  // Port 0: the OS picks a free port, so this file can run alongside the other
  // test files without a hard-coded port to collide on.
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  mcpUrl = new URL(`http://127.0.0.1:${httpServer.address().port}/mcp`);
  log('light', `listening on ${mcpUrl.href} (source: httpServer.address(), port requested as 0)`);

  alice = await registerUser('mcp-alice@example.test');
  bob   = await registerUser('mcp-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  owned.aliceEntityId = String((await createEntity(alice, ALICE_ENTITY))._id);
  owned.aliceOtherId  = String((await createEntity(alice, ALICE_OTHER))._id);
  owned.alicePunctId  = String((await createEntity(alice, ALICE_PUNCT))._id);
  owned.bobEntityId   = String((await createEntity(bob,   BOB_ENTITY))._id);

  mcp = await connectClient(MCP_TOKEN, 'shared/authorized');
});

after(async () => {
  await mcp?.close();
  if (httpServer) {
    // fetch keeps its sockets alive, so close() alone would wait them out.
    httpServer.closeAllConnections();
    await new Promise(resolve => httpServer.close(resolve));
  }
  await db.disconnect();
});

describe('POST /mcp auth gate', () => {
  /** Asserts a connection attempt was refused with 401 before any handshake. */
  async function assertRefused(token, label) {
    await assert.rejects(
      () => connectClient(token, label),
      (err) => {
        log('normal', `${label} was refused with code=${err.code ?? 'none'}: ${err.message}`);
        assert.equal(err.code, 401, `${label} should be refused with 401, got: ${err.message}`);
        return true;
      },
      `${label} should not have been able to initialize a session`
    );
  }

  test('a client with no Authorization header cannot initialize', async () => {
    await assertRefused(undefined, 'no-token');
  });

  test('a client with the wrong bearer token cannot initialize', async () => {
    await assertRefused('not-the-token', 'wrong-token');
  });

  test('a client with the configured bearer token initializes', async () => {
    const client = await connectClient(MCP_TOKEN, 'right-token');
    try {
      // Reaching a tool list at all proves the handshake completed, which the
      // two refusals above never get to.
      const { tools } = await client.listTools();
      assert.ok(tools.length > 0, 'an authorized session should see the tool list');
    } finally {
      await client.close();
    }
  });
});

// ─── The gate under other startup configurations ─────────────────────────────

/**
 * `src/routes/mcp.js` decides its auth behaviour once, at module load, from
 * MCP_BEARER_TOKEN and NODE_ENV. This file loaded it with a token configured —
 * the deployed shape — so the other two configurations can only be reached by
 * evaluating the module again under a different environment.
 *
 * The `?fresh=` query is what makes that possible: Node's ESM loader keys its
 * cache on the full specifier, so a new query string yields a genuinely new
 * instance of *this* module while everything it imports (the models, the SDK)
 * stays cached and shared — no second Mongoose model registration, no second
 * mongod.
 *
 * Returns the router mounted on a bare app, plus every line the module printed
 * while it was evaluating, which is the only place "logged once at startup" is
 * observable.
 */
/**
 * Runs `fn` with MCP_LOG_LEVEL forced to 'light' and console.log captured,
 * returning every line the router printed while it ran. The startup decision
 * and the per-request refusals are both 'light' lines, so this is how either is
 * observed — and the difference between them is what "logged once at startup"
 * means.
 */
async function captureRouterLog(fn) {
  const savedLevel = process.env.MCP_LOG_LEVEL;
  process.env.MCP_LOG_LEVEL = 'light';
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try {
    return { lines, value: await fn() };
  } finally {
    // Restored before any assertion runs, so a failure still prints.
    console.log = realLog;
    if (savedLevel === undefined) delete process.env.MCP_LOG_LEVEL;
    else process.env.MCP_LOG_LEVEL = savedLevel;
  }
}

let freshCount = 0;
async function mountFreshMcp({ nodeEnv, token }) {
  const saved = { NODE_ENV: process.env.NODE_ENV, MCP_BEARER_TOKEN: process.env.MCP_BEARER_TOKEN };
  process.env.NODE_ENV = nodeEnv;
  if (token === undefined) delete process.env.MCP_BEARER_TOKEN;
  else process.env.MCP_BEARER_TOKEN = token;

  let startupLog;
  let mod;
  try {
    ({ lines: startupLog, value: mod } = await captureRouterLog(
      () => import(`../../src/routes/mcp.js?fresh=${++freshCount}`)
    ));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const app = express();
  app.use(express.json()); // as src/app.js does — the router reads req.body
  app.use('/mcp', mod.default);

  log('light', `mounted a fresh /mcp (source: re-import with NODE_ENV=${nodeEnv}, MCP_BEARER_TOKEN ${token === undefined ? 'unset' : 'set'}); it logged ${startupLog.length} line(s) at load`);
  for (const line of startupLog) log('normal', `startup line: ${line}`);
  return { app, startupLog };
}

/**
 * POSTs the `initialize` frame the SDK client sends first, with the two Accept
 * types the transport requires. Anything that answers before the handshake —
 * the auth gate — answers this.
 */
function postInitialize(app) {
  return request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'kol-emet-tests', version: '0.0.0' },
      },
    });
}

/**
 * Every refusal from `/mcp` is one JSON-RPC error body carrying a
 * machine-readable `reason` and a `retry` directive (src/lib/mcpFailure.js),
 * plus a sentence a client can show. Asserted as a whole, so a refusal that
 * loses `data` — the half a client branches on — fails here (KOL-047).
 */
function assertRefusal(res, { reason, retry, code, status }) {
  assert.equal(res.body?.jsonrpc, '2.0', `a refusal must be a JSON-RPC error body: ${JSON.stringify(res.body)}`);
  assert.equal(res.body?.error?.code, code, `wrong JSON-RPC code: ${JSON.stringify(res.body)}`);
  assert.deepEqual(res.body?.error?.data, { reason, retry, endpoint: '/mcp', status },
    `wrong machine-readable refusal data: ${JSON.stringify(res.body)}`);
  assert.ok(/[a-z]\.$/.test(res.body?.error?.message ?? ''),
    `a refusal needs a sentence a client can show, got: ${JSON.stringify(res.body?.error?.message)}`);
}

/** The one startup line the router logs, isolated from anything else it said. */
function decisionLine(startupLog) {
  const lines = startupLog.filter(line => line.includes('gate is'));
  assert.equal(
    lines.length, 1,
    `the router must log its auth decision exactly once, at load; got ${lines.length} line(s): ${JSON.stringify(startupLog)}`
  );
  return lines[0];
}

describe('the auth gate under other startup configurations', () => {
  describe('MCP_BEARER_TOKEN unset in production', () => {
    let app;
    let startupLog;

    before(async () => {
      ({ app, startupLog } = await mountFreshMcp({ nodeEnv: 'production', token: undefined }));
    });

    test('an initialize POST is refused with 503 and mints no session', async () => {
      const res = await postInitialize(app);

      assert.equal(res.status, 503, `a deployed process with no token must not serve /mcp, got ${res.status}: ${JSON.stringify(res.body)}`);
      // KOL-047: a JSON-RPC error body, and `retry` says back off rather than
      // re-handshake — an unset token clears when an operator sets it, which no
      // amount of re-initializing will do.
      assertRefusal(res, { reason: 'not_configured', retry: 'after_delay', code: -32000, status: 503 });
      // The refusal has to land before the transport does anything, or a
      // misconfigured process still accumulates sessions from the internet.
      assert.equal(res.headers['mcp-session-id'], undefined, 'a disabled endpoint must not mint a session id');
    });

    test('the gate refuses methods the router would otherwise answer itself', async () => {
      // GET is a 405 and a DELETE for an unknown session is a 204 once the
      // gate lets them past, so 503 on both proves the gate runs first rather
      // than the request happening to miss a handler.
      const get = await request(app).get('/mcp');
      assert.equal(get.status, 503, `GET /mcp should be refused, got ${get.status}`);
      assertRefusal(get, { reason: 'not_configured', retry: 'after_delay', code: -32000, status: 503 });

      const del = await request(app).delete('/mcp').set('mcp-session-id', 'no-such-session');
      assert.equal(del.status, 503, `DELETE /mcp should be refused, got ${del.status}`);
    });

    test('the decision is not re-logged per request', async () => {
      // The other half of "once, at startup": a line printed on every request
      // would satisfy the assertion below (it reads only what load time
      // printed) while burying the reason in per-request noise on a deployed
      // box that is refusing everything.
      const { lines } = await captureRouterLog(async () => {
        await postInitialize(app);
        await request(app).get('/mcp');
      });

      const repeats = lines.filter(line => line.includes('gate is'));
      assert.deepEqual(repeats, [], `the startup decision must not repeat per request: ${JSON.stringify(repeats)}`);
      // What a request should log at the default tier instead: one line each,
      // saying which request was refused and why.
      const refusals = lines.filter(line => line.includes('refused'));
      assert.equal(refusals.length, 2, `expected one refusal line per request, got: ${JSON.stringify(lines)}`);
      for (const line of refusals) assert.match(line, /503/, `a refusal line must carry the status: ${line}`);
    });

    test('the reason is logged once, at load, naming the variable to set', () => {
      const line = decisionLine(startupLog);

      assert.match(line, /DISABLED/, `the startup line must say the endpoint is off: ${line}`);
      // Whoever reads this line at 3am needs the fix in it, not just the symptom.
      assert.match(line, /MCP_BEARER_TOKEN/, `the startup line must name the variable: ${line}`);
      assert.match(line, /production/, `the startup line must say why it is refusing here and not in dev: ${line}`);
    });
  });

  describe('MCP_BEARER_TOKEN unset outside production', () => {
    let app;
    let startupLog;

    before(async () => {
      ({ app, startupLog } = await mountFreshMcp({ nodeEnv: 'development', token: undefined }));
    });

    test('dev mode is unchanged: an unauthenticated initialize is served', async () => {
      const res = await postInitialize(app);

      assert.equal(res.status, 200, `dev mode must keep serving a tokenless local client, got ${res.status}: ${JSON.stringify(res.body)}`);
      // Not just a 200: the handshake actually completed and named this server.
      assert.equal(res.body?.result?.serverInfo?.name, 'kol-emet', `expected an initialize result, got: ${JSON.stringify(res.body)}`);

      const sessionId = res.headers['mcp-session-id'];
      assert.ok(sessionId, 'a served initialize must return a session id');
      // The fresh module holds the transport in its own session map; close it
      // rather than leaving it open for the rest of the run.
      await request(app).delete('/mcp').set('mcp-session-id', sessionId).expect(204);
    });

    test('the open gate is logged once, at load', () => {
      const line = decisionLine(startupLog);

      assert.match(line, /OPEN/, `the startup line must say the endpoint is unauthenticated: ${line}`);
      assert.doesNotMatch(line, /DISABLED/, `dev mode must not claim to be disabled: ${line}`);
    });
  });

  describe('MCP_BEARER_TOKEN set in production', () => {
    let app;
    let startupLog;

    before(async () => {
      ({ app, startupLog } = await mountFreshMcp({ nodeEnv: 'production', token: MCP_TOKEN }));
    });

    test('an unauthenticated request is 401, not 503', async () => {
      // The 503 means "this deployment is misconfigured" and nothing else. A
      // configured deployment must keep answering the ordinary refusal, or the
      // status stops carrying that information.
      const res = await postInitialize(app);

      assert.equal(res.status, 401, `a configured endpoint must refuse with 401, got ${res.status}: ${JSON.stringify(res.body)}`);
      // And `retry: never` is the half a client acts on: a wrong credential is
      // not a lost session, so re-handshaking is the wrong move (KOL-047).
      assertRefusal(res, { reason: 'unauthorized', retry: 'never', code: -32000, status: 401 });
    });

    test('the configured token still initializes in production', async () => {
      const res = await postInitialize(app).set('Authorization', `Bearer ${MCP_TOKEN}`);

      assert.equal(res.status, 200, `the configured token must be accepted, got ${res.status}: ${JSON.stringify(res.body)}`);
      const sessionId = res.headers['mcp-session-id'];
      assert.ok(sessionId, 'an authorized initialize must return a session id');
      await request(app).delete('/mcp').set('mcp-session-id', sessionId).set('Authorization', `Bearer ${MCP_TOKEN}`).expect(204);
    });

    test('the enforced gate is logged once, at load', () => {
      assert.match(decisionLine(startupLog), /ENFORCED/);
    });
  });
});

describe('session loss', () => {
  const post = () => request(app).post('/mcp')
    .set('Authorization', `Bearer ${MCP_TOKEN}`).set('Accept', 'application/json, text/event-stream');

  test('an unknown session id answers 404 (re-initialize), not 400', async () => {
    const res = await post()
      .set('mcp-session-id', '00000000-dead-beef-0000-000000000000')
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
    assert.equal(res.status, 404, `${res.status} ${res.text}`);
    assert.equal(res.body.error.code, -32001);
    assertRefusal(res, { reason: 'session_unknown', retry: 'reinitialize', code: -32001, status: 404 });
  });

  /**
   * The incident KOL-047 was filed for. A client that believes it holds a
   * session, sending none, used to get `400 {"error":"Bad request: missing or
   * invalid session ID"}` — not JSON-RPC, nothing to branch on — and the chat
   * side stopped rather than re-handshaking. The status stays 400 (the spec's
   * answer for a non-initialize request with no session); what it now carries
   * is `retry: reinitialize`, which is the difference between a channel that
   * recovers and one that goes quiet.
   */
  test('no session id and no initialize is a 400 that says re-initialize', async () => {
    const res = await post().send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_entities', arguments: {} } });
    assert.equal(res.status, 400, `${res.status} ${res.text}`);
    assertRefusal(res, { reason: 'session_missing', retry: 'reinitialize', code: -32001, status: 400 });
    assert.doesNotMatch(res.text, /missing or invalid session ID/, 'the bare sentence from the incident must be gone');
  });

  /**
   * A session this process issued and then closed is diagnosed apart from one
   * it never had: same 404 on the wire, different `reason`, and the record says
   * when and how it went. Without that split, "the deploy forgot it" and "the
   * client tore it down and kept calling" are the same log line.
   */
  test('a session this process closed is reported as closed, not unknown', async () => {
    const init = await post().send({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'kol-emet-tests', version: '0.0.0' } },
    });
    const sessionId = init.headers['mcp-session-id'];
    assert.ok(sessionId, `initialize must mint a session: ${init.status} ${init.text}`);
    await request(app).delete('/mcp').set('Authorization', `Bearer ${MCP_TOKEN}`).set('mcp-session-id', sessionId).expect(204);

    const res = await post().set('mcp-session-id', sessionId).send({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} });
    assert.equal(res.status, 404, `${res.status} ${res.text}`);
    assertRefusal(res, { reason: 'session_closed', retry: 'reinitialize', code: -32001, status: 404 });
  });

  /**
   * The server-side half: one parseable record per refusal, naming the tool
   * that was refused and the caller. "bridge_poll was refused forty times for
   * this client" is the question the logs could not answer during the incident.
   */
  test('a refusal logs one JSON record with the tool, the caller and why', async () => {
    const { lines } = await captureRouterLog(() => post()
      .set('mcp-session-id', '00000000-0000-0000-0000-00000000beef')
      .set('User-Agent', 'kol-emet-tests/0.0.0')
      .send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_entity', arguments: { id: 'x' } } }));

    const records = lines
      .map((line) => line.slice(line.indexOf('{')))
      .filter((text) => text.startsWith('{'))
      .map((text) => { try { return JSON.parse(text); } catch { return null; } })
      .filter((r) => r?.event === 'mcp_request_refused');
    assert.equal(records.length, 1, `exactly one refusal record per refused request; got ${records.length} in ${JSON.stringify(lines)}`);

    const [r] = records;
    assert.equal(r.endpoint, '/mcp');
    assert.equal(r.status, 404);
    assert.equal(r.reason, 'session_unknown');
    assert.equal(r.retry, 'reinitialize');
    assert.equal(r.rpc, 'tools/call');
    assert.equal(r.tool, 'get_entity', 'the tool name is the field the incident needed');
    assert.equal(r.requestId, 6);
    assert.equal(r.caller.ua, 'kol-emet-tests/0.0.0');
    assert.equal(r.caller.auth, 'bearer', 'the presentation of the credential, never its value');
    assert.doesNotMatch(JSON.stringify(r), new RegExp(MCP_TOKEN), 'a record must never carry the token');
    // The light-tier rule: say the source of the answer, not just the answer.
    assert.match(r.source, /not in this process's session map/);
  });

  /**
   * KOL-146. The record goes out at `light`, the tier a deployment runs, and
   * the bearer gate refuses *with* it — before any credential has been
   * accepted. So an unauthenticated stranger used to choose what a deployed log
   * said, `express.json()`'s ~100 kB default at a time, where the old 401 path
   * printed one fixed line. The caps live in `mcpLogRecord`, so what is
   * asserted here is the end of that: a hostile request is answered exactly as
   * before, and the line it writes is small.
   */
  test('an unauthenticated POST carrying a 100 kB id answers 401 with a small record (KOL-146)', async () => {
    const huge = 'x'.repeat(100_000);
    const { lines, value: res } = await captureRouterLog(() => request(app).post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('User-Agent', 'z'.repeat(5_000))
      .send({ jsonrpc: '2.0', id: huge, method: 'tools/call', params: { name: 'get_entity', arguments: {} } }));

    assert.equal(res.status, 401, `an unauthenticated POST must still be refused: ${res.status} ${res.text.slice(0, 200)}`);
    assertRefusal(res, { reason: 'unauthorized', retry: 'never', code: -32000, status: 401 });
    // The answer is unchanged: a client matches a reply to its call by the id
    // it chose, so the cap is on the record and not on what the caller is told.
    assert.equal(res.body.id, huge, 'the refusal must echo the id the caller sent, whatever its size');

    const refusals = lines.filter(line => line.includes('mcp_request_refused'));
    assert.equal(refusals.length, 1, `one record per refusal; got ${refusals.length}`);
    const [line] = refusals;
    const bytes = Buffer.byteLength(line, 'utf8');
    log('light', `a ${huge.length}-character id and a 5,000-character user-agent produced a ${bytes}-byte log line (source: the light-tier refusal record)`);
    assert.ok(bytes < 2048, `a refusal record must stay small however large the request was, got ${bytes} bytes`);

    const r = JSON.parse(line.slice(line.indexOf('{')));
    assert.match(r.requestId, /^x{64}…\(\+99936\)$/, `the id must be cut and marked, got ${JSON.stringify(String(r.requestId).slice(0, 120))}`);
    assert.ok(r.caller.ua.length < 300, `the user-agent must be cut, got ${r.caller.ua.length} characters`);
    assert.equal(r.tool, 'get_entity', 'and the fields that make the record worth reading survive');
  });
});

describe('tools/list', () => {
  test('advertises exactly the tools documented in docs/architecture.md', async () => {
    const { tools } = await mcp.listTools();
    const names = tools.map(t => t.name).sort();
    const expected = [...DOCUMENTED_TOOLS].sort();
    log('normal', `tools/list returned ${names.length} tool(s): ${names.join(', ')}`);

    assert.deepEqual(
      names,
      expected,
      'tools/list must match the table in docs/architecture.md — a tool added to ' +
      'src/routes/mcp.js has to be documented, and a documented tool has to exist'
    );
    assert.equal(names.length, 15, 'the documented contract is 15 tools');
  });

  test('every tool carries a description and an input schema', async () => {
    const { tools } = await mcp.listTools();
    for (const tool of tools) {
      // The descriptions are how the model decides which tool to reach for;
      // an empty one is a tool that exists and never gets called.
      assert.ok(tool.description?.length > 0, `${tool.name} has no description`);
      assert.equal(tool.inputSchema?.type, 'object', `${tool.name} has no object input schema`);
    }
  });

  test('category parameters take any name and point at list_entity_types', async () => {
    // A fixed enum in a session's schema would offer the six built-ins to every
    // workspace — hiding user-defined types and offering deleted ones. The
    // valid names come from list_entity_types; the write refuses the rest.
    const { tools } = await mcp.listTools();
    for (const name of ['search_entities', 'create_entity', 'update_entity']) {
      const category = tools.find(t => t.name === name)?.inputSchema?.properties?.category;
      assert.ok(category, `${name} should take a category`);
      assert.equal(category.type, 'string', `${name}.category should be a string: ${JSON.stringify(category)}`);
      assert.equal(category.enum, undefined, `${name}.category must not be a fixed enum: ${JSON.stringify(category.enum)}`);
      assert.match(category.description ?? '', /list_entity_types/, `${name}.category should tell the model where the valid names come from`);
    }
  });

  test('the label-taking relationship tools point at list_relationship_types', async () => {
    // The symmetrical case one field over (KOL-203): a relationship label is a
    // free string by design, so the only thing standing between the connector
    // and `owns`/`Owns`/`owner of` in one workspace is a description that says
    // where the existing words are. Asserted on both the tool's own text and
    // the label parameter's, because the model may read either.
    const { tools } = await mcp.listTools();
    const labelProperty = {
      add_relationship: schema => schema.properties?.members?.items?.properties?.label,
      add_member_to_relationship: schema => schema.properties?.members?.items?.properties?.label,
      update_relationship_label: schema => schema.properties?.label,
    };
    for (const [name, pick] of Object.entries(labelProperty)) {
      const tool = tools.find(t => t.name === name);
      assert.ok(tool, `${name} should be advertised`);
      assert.match(tool.description ?? '', /list_relationship_types/, `${name}'s description should point at the vocabulary`);
      const label = pick(tool.inputSchema ?? {});
      assert.ok(label, `${name} should take a label`);
      // A free string, nullable on the tool that can clear one — never an enum,
      // which is the shape that would turn the registry into a gate.
      const types = [label.type].flat();
      assert.ok(types.includes('string'), `${name}'s label should accept a string: ${JSON.stringify(label)}`);
      assert.deepEqual(types.filter(t => t !== 'string'), name === 'update_relationship_label' ? ['null'] : [],
        `${name}'s label should be a plain string (nullable only where it can be cleared): ${JSON.stringify(label)}`);
      assert.equal(label.enum, undefined, `${name}'s label must not be a fixed enum — the vocabulary is a registry, not a gate`);
      assert.match(label.description ?? '', /list_relationship_types/, `${name}'s label should say where the existing words are`);
    }
  });

  test('a read-only session is offered list_relationship_types too', async () => {
    // It reads, so it is registered with `server.tool` rather than `writeTool`
    // and belongs to MCP_READ_TOOLS: the in-app assistant's relay opens exactly
    // this session (lib/mcpScope.js), and the vocabulary is as much a read for
    // it as the entity types are. writeRole.test.js owns the whole-list
    // assertion; this is the one tool, over the transport, from a second client.
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: `Bearer ${MCP_TOKEN}`, [MCP_SCOPE_HEADER]: MCP_READ_SCOPE } },
    });
    const readOnly = new Client({ name: 'kol-emet-tests-read-only', version: '0.0.0' });
    await readOnly.connect(transport);
    try {
      const names = (await readOnly.listTools()).tools.map(t => t.name);
      log('normal', `read-only tools/list returned ${names.length} tool(s): ${names.join(', ')}`);
      assert.ok(names.includes('list_relationship_types'), `a read-only session should see the vocabulary: ${names.join(', ')}`);
      assert.ok(!names.includes('add_relationship'), `a read-only session must still carry no write tool: ${names.join(', ')}`);
    } finally {
      await readOnly.close();
    }
  });
});

describe('workspace scoping', () => {
  test('fails closed when no MCP user is configured', async () => {
    // Runs before actAs(alice) below: at this point Settings has never been
    // written. An unscoped query here would return alice's *and* bob's content.
    const stored = await Settings.findById('global').lean();
    assert.equal(stored?.mcpUserId ?? null, null, 'this test must run before any setMcpUser call');

    for (const name of ['search_entities', 'list_entity_types', 'list_relationship_types']) {
      const res = await callTool(name, {});
      assert.equal(res.isError, true, `${name} must refuse to run without an MCP identity`);
      assert.match(res.text, /not authorized/i, `unexpected error text: ${res.text}`);
    }
  });

  describe('acting as alice', () => {
    before(async () => { await actAs(alice); });

    test('search_entities returns exactly the acting user\'s workspace', async () => {
      const entities = parsed('search_entities', await callTool('search_entities', {}));

      await assertScopedTo(alice, entities);
      const titles = entities.map(e => e.title);
      assert.ok(titles.includes(ALICE_ENTITY.title) && titles.includes(ALICE_OTHER.title), `alice's own entities are missing: ${titles.join(', ')}`);
      assert.ok(!titles.includes(BOB_ENTITY.title), `bob's entity leaked into alice's results: ${titles.join(', ')}`);
    });

    test('a keyword both tenants match still returns only alice\'s', async () => {
      // Both fixtures contain "shibboleth", so a missing workspace clause shows
      // up here as an extra result rather than as an empty one.
      const entities = parsed('search_entities', await callTool('search_entities', { q: 'shibboleth' }));

      assert.equal(entities.length, 1, `expected only alice's match, got: ${entities.map(e => e.title).join(', ')}`);
      assert.equal(entities[0].title, ALICE_ENTITY.title);
    });

    test('a punctuated keyword is searched for literally, not compiled as a pattern', async () => {
      // `new RegExp('C++ (v2)', 'i')` throws a SyntaxError. Thrown inside a tool
      // handler, the SDK answers isError: true, so the model got a tool failure
      // where it had asked for an ordinary title. Now it is escaped first
      // (src/lib/searchFilter.js) and the title matches itself.
      const entities = parsed('search_entities', await callTool('search_entities', { q: 'C++ (v2)' }));

      assert.deepEqual(entities.map(e => e.title), [ALICE_PUNCT.title], 'expected exactly the punctuated entity');
      assert.equal(String(entities[0]._id), owned.alicePunctId);
    });

    test('get_entity reads alice\'s own entity', async () => {
      const entity = parsed('get_entity', await callTool('get_entity', { id: owned.aliceEntityId }));

      assert.equal(entity.title, ALICE_ENTITY.title);
      assert.equal(String(entity.workspaceId), alice.workspaceId);
    });

    test('get_entity on another tenant\'s id errors and leaks nothing', async () => {
      const res = await callTool('get_entity', { id: owned.bobEntityId });

      assert.equal(res.isError, true, "bob's entity must not be readable as alice");
      // "not found", never "forbidden": the same answer a non-existent id gets,
      // so the tool cannot be used to probe which ids exist. See the matching
      // note in src/routes/entities.js.
      assert.match(res.text, /not found/i, `unexpected error text: ${res.text}`);
      assert.doesNotMatch(res.text, new RegExp(BOB_ENTITY.title, 'i'), 'the error must not echo the foreign entity');
    });

    describe('with a foreign id already stored in a populated array', () => {
      const ALICE_QUESTION = 'Alice asks about her own entity.';
      const BOB_QUESTION   = 'Bob asks something alice must never read.';
      let bobQuestionId;
      let aliceQuestionId;

      before(async () => {
        const bobQuestion = await bob.agent.post('/open-questions').send({ question: BOB_QUESTION, entry_ids: [owned.bobEntityId] });
        assert.equal(bobQuestion.status, 201, `POST /open-questions as bob failed: ${JSON.stringify(bobQuestion.body)}`);
        bobQuestionId = String(bobQuestion.body._id);

        // alice's own question is the control: the scoped populate must still
        // resolve it, or "no foreign text" would pass on an empty array.
        const aliceQuestion = await alice.agent.post('/open-questions').send({ question: ALICE_QUESTION, entry_ids: [owned.aliceEntityId] });
        assert.equal(aliceQuestion.status, 201, `POST /open-questions as alice failed: ${JSON.stringify(aliceQuestion.body)}`);
        aliceQuestionId = String(aliceQuestion.body._id);

        // Written past every route — the REST API strips open_questions and
        // filters entry_ids, so a direct write is the only way to plant one now.
        await Entity.updateOne({ _id: owned.aliceEntityId }, { $addToSet: { open_questions: bobQuestionId } });
        await OpenQuestion.updateOne({ _id: aliceQuestionId }, { $addToSet: { entry_ids: owned.bobEntityId } });
        log('light', `planted bob's question ${bobQuestionId} on alice's entity ${owned.aliceEntityId}, and bob's entity ${owned.bobEntityId} on alice's question ${aliceQuestionId} (source: direct model write)`);
      });

      test('get_entity does not resolve another tenant\'s question', async () => {
        const res = await callTool('get_entity', { id: owned.aliceEntityId });
        const entity = parsed('get_entity', res);

        assert.doesNotMatch(res.text, new RegExp(BOB_QUESTION, 'i'), "bob's question text leaked through open_questions");
        assert.ok(entity.open_questions.every(q => q && typeof q === 'object'), `no null or unresolved entry may remain: ${JSON.stringify(entity.open_questions)}`);
        assert.deepEqual(entity.open_questions.map(q => q.question), [ALICE_QUESTION], "alice's own question must still resolve");
      });

      test('list_open_questions does not resolve another tenant\'s entity', async () => {
        const res = await callTool('list_open_questions', {});
        const questions = parsed('list_open_questions', res);

        assert.doesNotMatch(res.text, new RegExp(BOB_ENTITY.title, 'i'), "bob's entity title leaked through entry_ids");
        const own = questions.find(q => String(q._id) === aliceQuestionId);
        assert.ok(own, "alice's question should be listed");
        assert.deepEqual(own.entry_ids.map(e => e.title), [ALICE_ENTITY.title], "alice's own entity must still resolve");
      });
    });

    describe('entity types from the registry', () => {
      const ALICE_TYPE = 'Starships';
      const BOB_TYPE   = 'Bob Guilds';

      before(async () => {
        for (const [who, name] of [[alice, ALICE_TYPE], [bob, BOB_TYPE]]) {
          const res = await who.agent.post('/entity-types').send({ name, icon: '*', color: { bg: '#123', text: '#fff' } });
          assert.equal(res.status, 201, `POST /entity-types as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
          assert.equal(String(res.body.workspaceId), who.workspaceId, `${who.email}'s type must land in their own workspace`);
          log('light', `created entity type ${res.body._id} "${name}" (source: POST /entity-types as ${who.email}) in workspace ${res.body.workspaceId}`);
        }
      });

      test('list_entity_types returns exactly alice\'s types, in GET /entity-types order', async () => {
        const types = parsed('list_entity_types', await callTool('list_entity_types', {}));

        const rest = await alice.agent.get('/entity-types');
        assert.equal(rest.status, 200);
        const expected = rest.body.map(({ name, icon, color, order }) => ({ name, icon, color, order }));
        assert.ok(expected.length > 1, 'fixture problem: alice should have the seeded types plus her own');
        assert.deepEqual(types, expected, 'list_entity_types must be alice\'s registry, with the same fields and order as GET /entity-types');

        const names = types.map(t => t.name);
        assert.ok(names.includes(ALICE_TYPE), `alice's custom type is missing: ${names.join(', ')}`);
        assert.ok(!names.includes(BOB_TYPE), `bob's type leaked into alice's list: ${names.join(', ')}`);
      });

      test('create_entity accepts alice\'s custom type', async () => {
        const entity = parsed('create_entity', await callTool('create_entity', { title: 'Alice Ship', category: ALICE_TYPE, summary: 'A ship of alice\'s own type.' }));

        assert.equal(entity.category, ALICE_TYPE);
        assert.equal(String(entity.workspaceId), alice.workspaceId);
        assert.ok(await Entity.exists({ _id: entity._id, workspaceId: alice.workspaceId }), 'the entity should have been written');
      });

      test('create_entity with a type alice\'s workspace lacks errors and writes nothing', async () => {
        // BOB_TYPE is registered — in bob's workspace. Refusing it here proves
        // the check reads the acting workspace, not the registry as a whole.
        const title = 'Alice Guild Hall';
        const res = await callTool('create_entity', { title, category: BOB_TYPE, summary: 'Named for a type only bob has.' });

        assert.equal(res.isError, true, `a name alice has no type for must be refused: ${res.text}`);
        assert.match(res.text, /is not an entity type in this workspace/, `the validator's message should reach the model: ${res.text}`);
        assert.equal(await Entity.countDocuments({ title }), 0, 'a refused create must not write the entity');
      });

      test('update_entity to a type alice\'s workspace lacks errors and leaves the category', async () => {
        const res = await callTool('update_entity', { id: owned.aliceOtherId, category: BOB_TYPE });

        assert.equal(res.isError, true, `a name alice has no type for must be refused: ${res.text}`);
        assert.match(res.text, /is not an entity type in this workspace/, `unexpected error text: ${res.text}`);
        const stored = await Entity.findById(owned.aliceOtherId).select('category').lean();
        assert.equal(stored.category, ALICE_OTHER.category, 'a refused update must not change the category');
      });
    });

    describe('the relationship vocabulary', () => {
      const ALICE_MEMBER_TYPE = 'Alice Quartermaster';
      const ALICE_GROUP_TYPE  = 'Alice Fleet';
      const BOB_MEMBER_TYPE   = 'Bob Harbourmaster';

      before(async () => {
        const rows = [
          [alice, ALICE_MEMBER_TYPE, 'member'],
          [alice, ALICE_GROUP_TYPE,  'group'],
          [bob,   BOB_MEMBER_TYPE,   'member'],
        ];
        for (const [who, name, scope] of rows) {
          const res = await who.agent.post('/relationship-types').send({ name, scope });
          assert.equal(res.status, 201, `POST /relationship-types as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
          assert.equal(String(res.body.workspaceId), who.workspaceId, `${who.email}'s type must land in their own workspace`);
          log('light', `created relationship type ${res.body._id} "${name}" (${scope}) (source: POST /relationship-types as ${who.email}) in workspace ${res.body.workspaceId}`);
        }
      });

      test("list_relationship_types returns exactly alice's vocabulary, in GET /relationship-types order", async () => {
        const types = parsed('list_relationship_types', await callTool('list_relationship_types', {}));

        const rest = await alice.agent.get('/relationship-types');
        assert.equal(rest.status, 200);
        const expected = rest.body.map(({ name, scope }) => ({ name, scope }));
        assert.ok(expected.length > 2, 'fixture problem: alice should have the seeded vocabulary plus her own two');
        assert.deepEqual(types, expected,
          "list_relationship_types must be alice's vocabulary, with the same fields and the same order as GET /relationship-types");

        // Both halves of the registry, which is the point of `scope`: a flat
        // list cannot be offered in the right label position.
        assert.deepEqual(types.find(t => t.name === ALICE_MEMBER_TYPE), { name: ALICE_MEMBER_TYPE, scope: 'member' });
        assert.deepEqual(types.find(t => t.name === ALICE_GROUP_TYPE), { name: ALICE_GROUP_TYPE, scope: 'group' });
      });

      test("a second workspace's vocabulary is absent", async () => {
        const types = parsed('list_relationship_types', await callTool('list_relationship_types', {}));
        const names = types.map(t => t.name);

        assert.ok(!names.includes(BOB_MEMBER_TYPE), `bob's type leaked into alice's vocabulary: ${names.join(', ')}`);
        // And the comparison is against what the database says, not a title
        // list: an extra name is a leak, a missing one an over-narrow filter.
        const ownedTypes = await RelationshipType.find({ workspaceId: alice.workspaceId }).select('name').lean();
        assert.deepEqual(names.slice().sort(), ownedTypes.map(t => t.name).sort(),
          "list_relationship_types must name exactly the calling workspace's types");
      });

      test('a label outside the vocabulary still writes — this is a registry, not a gate', async () => {
        // The counterpart to the create_entity cases above, and deliberately the
        // opposite answer: an entity type the workspace lacks is refused, while
        // a relationship label it lacks is written. The data holds a free string
        // by design (docs/build-plan.md); the tool descriptions are the only
        // thing asking the model to reuse a word, which is why KOL-203 is a read
        // tool and not a validator.
        const label = 'alice coined this label';
        const group = parsed('add_relationship', await callTool('add_relationship', {
          groupLabel: 'Alice Coinage',
          members: [{ entityId: owned.aliceEntityId, label }, { entityId: owned.aliceOtherId, label }],
        }));

        assert.equal(group.members.find(m => String(m.refId) === owned.aliceEntityId)?.label, label);
        assert.equal(await RelationshipType.countDocuments({ name: label }), 0,
          'an unlisted label must not quietly enrol itself in the vocabulary either');
      });
    });
  });

  describe('a workspace with no relationship vocabulary', () => {
    let dave;

    before(async () => {
      dave = await registerUser('mcp-dave@example.test');
      // A template with no relationshipTypes, or a workspace whose vocabulary
      // was deleted: there is nothing to reuse, and the answer is an empty list
      // rather than an error — the model should coin freely, not see a failure.
      const { deletedCount } = await RelationshipType.deleteMany({ workspaceId: dave.workspaceId });
      assert.ok(deletedCount > 0, 'fixture problem: registration should have seeded a vocabulary to remove');
      log('light', `removed ${deletedCount} relationship type(s) from workspace ${dave.workspaceId} (source: direct RelationshipType.deleteMany, simulating an unseeded vocabulary)`);
      await actAs(dave);
    });

    test('list_relationship_types answers an empty list, not an error', async () => {
      const res = await callTool('list_relationship_types', {});

      assert.equal(res.isError, false, `an empty vocabulary must not be an error: ${res.text}`);
      assert.deepEqual(JSON.parse(res.text), [], `expected an empty list, got: ${res.text}`);
    });
  });

  describe('after the MCP identity changes to bob', () => {
    before(async () => { await actAs(bob); });

    test('search_entities follows the new identity, on the live session', async () => {
      // Same client, same MCP session as the alice cases above — the workspace
      // is resolved per call, so this proves the scoping tracks the configured
      // identity rather than something latched at connect time.
      const entities = parsed('search_entities', await callTool('search_entities', {}));

      await assertScopedTo(bob, entities);
      const titles = entities.map(e => e.title);
      assert.ok(titles.includes(BOB_ENTITY.title), `bob's own entity is missing: ${titles.join(', ')}`);
      assert.ok(!titles.includes(ALICE_ENTITY.title), `alice's entity leaked into bob's results: ${titles.join(', ')}`);
    });

    test('alice\'s entity is now the unreachable one', async () => {
      const res = await callTool('get_entity', { id: owned.aliceEntityId });

      assert.equal(res.isError, true, "alice's entity must not be readable as bob");
      assert.match(res.text, /not found/i, `unexpected error text: ${res.text}`);
    });
  });

  describe('a workspace that predates the registry', () => {
    let carol;

    before(async () => {
      carol = await registerUser('mcp-carol@example.test');
      // What a workspace created before the registry looks like: no types.
      const { deletedCount } = await EntityType.deleteMany({ workspaceId: carol.workspaceId });
      assert.ok(deletedCount > 0, 'fixture problem: registration should have seeded types to remove');
      log('light', `removed ${deletedCount} entity type(s) from workspace ${carol.workspaceId} (source: direct EntityType.deleteMany, simulating a pre-registry workspace)`);
      await actAs(carol);
    });

    test('list_entity_types lists the built-in names its writes accept', async () => {
      const types = parsed('list_entity_types', await callTool('list_entity_types', {}));

      assert.deepEqual(types.map(t => t.name), CATEGORIES, 'an empty registry is held to the built-in categories, so those are the valid names');

      // And they are valid: the first one listed is one create_entity takes.
      const entity = parsed('create_entity', await callTool('create_entity', { title: 'Carol First', category: types[0].name, summary: 'Carol content.' }));
      assert.equal(String(entity.workspaceId), carol.workspaceId);

      // The tool writes its changelog entry fire-and-forget. This is the file's
      // last write, so wait for that entry rather than let it race the
      // disconnect in after().
      const deadline = Date.now() + 2000;
      while (!(await ChangeLog.exists({ entityId: entity._id })) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(await ChangeLog.exists({ entityId: entity._id, actorType: 'mcp' }), 'the create should have been logged as an MCP change');
    });
  });
});
