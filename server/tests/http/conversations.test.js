/**
 * HTTP tests for `GET /conversations` — the saved-chat list (KOL-185).
 *
 * The route answered with **every chat the user had ever saved** in the acting
 * workspace: `find(filter).sort({ updatedAt: -1 }).select(…).lean()` with no
 * `.limit()` of any kind and no cursor, and `client/src/api/conversations.js`
 * asked for it whole. It was the last list route in the product with neither a
 * cap nor a cursor — `/entities` (KOL-067), `/open-questions` (KOL-092),
 * `/relationship-groups`, `/drafts` (KOL-172) and the activity feed all page —
 * and a saved chat is created by every conversation the assistant holds while
 * nothing ages one out, so it grew for the life of an account.
 *
 * It now serves the contract those routes publish: `?limit=` opts into
 * `{ items, nextAfter }`, no `?limit=` is the bare array it has always answered,
 * and an unusable `?after=` is 400 rather than a silent first page.
 *
 * **The cursor is compound**, which is the one wrinkle this list carries and the
 * reason for its own suite. The sort stays `updatedAt: -1` — a chat that was
 * just continued or renamed belongs at the top, which is the whole point of the
 * list — and `updatedAt` is not unique, so `idCursor` (lib/searchFilter.js),
 * keyed on `_id` alone, is not a position here. `?after=` is therefore
 * `{ updatedAt, _id }`, as `GET /entities`'s is `{ title, _id }`.
 *
 * What can only be asserted over real requests, and is asserted below:
 *
 *   The old shape survives — no `?limit=` is the bare array
 *   `tests/http/conversationScope.test.js` reads, every "not a page size" value
 *   lands there too, and the row's fields are unchanged (minus the dead
 *   `messageCount: undefined`, which `JSON.stringify` had always removed, so no
 *   client ever received the count the comment above it promised).
 *
 *   A page is never longer than its limit, and the pages concatenate to the
 *   whole set with nothing served twice and nothing skipped — **including when
 *   two chats share an `updatedAt`**, which is the case a cursor on `updatedAt`
 *   alone loses a row to, and which is why this one carries `_id`.
 *
 *   Tenancy holds on every page: another user's chats and the same user's chats
 *   in another workspace never appear, not even when the cursor names one of
 *   them (`lib/personalScope.js` is unchanged and must stay that way).
 *
 * Falsification: drop `query.limit(limit + 1)` and the cap case serves
 * everything; sort ascending and the newest-updated-first case fails; drop `_id`
 * from either the sort or the cursor clause and the shared-`updatedAt` walk
 * repeats or loses a row; use `$gt` instead of `$lt` and the walk never
 * advances; ignore an unusable `after` instead of refusing it and the 400 cases
 * answer page one.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_CONVERSATION_LIST_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture chat, naming the request that created it, the
 *             workspace it landed in and the `updatedAt` it was stamped with
 *   normal  — light, plus every list request with its status and result count
 *   verbose — normal, plus the `(updatedAt, _id)` positions each page came back
 *             with, in order — what a boundary bug is visible in
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import mongoose from 'mongoose';
import session from 'express-session';
import request from 'supertest';

// Every session write is checked against CLIENT_ORIGIN (src/middleware/originGuard.js),
// so this suite names one below and its agents send a matching Origin.
import { CLIENT_ORIGIN, originAgent } from '../helpers/origin.js';

import * as db from '../helpers/db.js';
// Registration is throttled per client address, and these suites register their
// fixtures through the real endpoint from one address. See the helper.
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import Conversation from '../../src/models/Conversation.js';

// The environment has to be in place before src/app.js is imported — same
// reasoning as tests/http/entityList.test.js, hence the dynamic imports below.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Unset on purpose: every request here authenticates with a session cookie, so
// a stray Authorization header must not be able to satisfy requireAuth.
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.WORKSPACE_LOG_LEVEL ??= 'off';
process.env.CONVERSATION_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
// The route's own cap, so the cap cases cannot drift from it. Imported after the
// environment above and from the cache app.js has already filled: a static
// import would evaluate the auth middleware's module-level token gate before the
// `delete process.env.BEARER_TOKEN` above had run.
const { CONVERSATION_LIMIT_MAX } = await import('../../src/routes/conversations.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_CONVERSATION_LIST_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/conversationList:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';
/** Any id in `PROVIDERS` is accepted by the write; no key is needed to save a chat. */
const PROVIDER = 'steadfast';
const MODEL = 'llama3.2:3b';

/**
 * The instant the fixture chats are stamped around. Fixed rather than `now` so
 * a failure's log reads the same on every run, and comfortably in the past so
 * nothing a test creates mid-walk can collide with it.
 */
const BASE = Date.parse('2026-01-02T03:04:05.678Z');

let app;
let alice;
let bob;
/** A second workspace of alice's own, for the cross-workspace cases. */
let second;
/** Alice's ws1 chats, in creation order. */
let aliceChats = [];
/** The two chats sharing one `updatedAt`, newest-first by the `_id` tie-break. */
let tied = [];
let bulkCount;

/** Registers through the real endpoint and reads back the ids it created. */
async function registerUser(email) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD });
  assert.equal(res.status, 201, `POST /auth/register (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  const user = await User.findOne({ email }).select('_id').lean();
  assert.ok(user, `registration should have created a User for ${email}`);
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id').lean();
  assert.ok(workspace, `registration should have created a workspace for ${email}`);

  log('light', `registered ${email} (source: POST /auth/register) → user ${user._id}, workspace ${workspace._id}`);
  return { agent, email, userId: String(user._id), workspaceId: String(workspace._id) };
}

/** Switches `who`'s session to `workspaceId` and asserts the server agreed. */
async function act(who, workspaceId, label) {
  const res = await who.agent.post(`/workspaces/${workspaceId}/select`).send({});
  assert.equal(res.status, 200, `selecting ${workspaceId} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(String(res.body._id), workspaceId);
  log('light', `${who.email} now acts in workspace ${workspaceId}${label ? ` — ${label}` : ''}`);
}

/**
 * POSTs a chat as `who` and stamps its `updatedAt`.
 *
 * Through the real endpoint, so the row is the one the write path produces;
 * through the raw driver for the timestamp, because Mongoose's own `timestamps`
 * would overwrite it and the whole point is a *known* position in the sort.
 */
async function createChat(who, title, updatedAt) {
  const res = await who.agent.post('/conversations').send({ provider: PROVIDER, model: MODEL });
  assert.equal(res.status, 201, `POST /conversations as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  const id = String(res.body._id);

  const set = { title };
  if (updatedAt !== undefined) set.updatedAt = new Date(updatedAt);
  await Conversation.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: set });

  log('light', `created chat ${id} "${title}" (source: POST /conversations as ${who.email}) in workspace ${res.body.workspaceId}, updatedAt ${updatedAt === undefined ? '(left as written)' : new Date(updatedAt).toISOString()}`);
  return id;
}

/** GETs `/conversations<query>` as `who`, asserts a 200 bare array, returns it. */
async function list(who, query = '') {
  const res = await who.agent.get(`/conversations${query}`);
  assert.equal(res.status, 200, `GET /conversations${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  assert.ok(Array.isArray(res.body), `GET /conversations${query} should answer an array, got ${JSON.stringify(res.body).slice(0, 200)}`);
  log('normal', `GET /conversations${query} as ${who.email} → ${res.status}, ${res.body.length} chat(s)`);
  return res.body;
}

/** GETs one page and asserts the envelope's shape. */
async function pageOf(who, query) {
  const res = await who.agent.get(`/conversations${query}`);
  assert.equal(res.status, 200, `GET /conversations${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);

  const body = res.body;
  assert.ok(
    body && !Array.isArray(body) && Array.isArray(body.items),
    `GET /conversations${query} should answer { items, nextAfter }, got ${JSON.stringify(body).slice(0, 300)}`,
  );
  assert.ok('nextAfter' in body, `the envelope must carry nextAfter, even as null: ${Object.keys(body).join(', ')}`);

  log('normal', `GET /conversations${query} as ${who.email} → ${body.items.length} chat(s), nextAfter ${body.nextAfter ? `${body.nextAfter.updatedAt}/${body.nextAfter._id}` : '(none)'}`);
  log('verbose', `page positions: ${body.items.map(c => `${c.updatedAt}/${c._id}`).join(', ') || '(empty)'}`);
  return body;
}

/** The query string for one page: the cursor goes back as the two fields it is. */
function pageQuery(limit, cursor) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('after[updatedAt]', cursor.updatedAt);
    params.set('after[_id]', cursor._id);
  }
  return `?${params}`;
}

/**
 * Walks every page at `pageSize` and returns the rows in the order they were
 * served, plus how many requests it took. `between` runs after each page, so a
 * test can land a write in the middle of a walk.
 */
async function walk(who, pageSize, { between = null } = {}) {
  const rows = [];
  let cursor = null;
  let requests = 0;

  do {
    // A cursor that does not advance is an infinite loop, and a test that hangs
    // says less than one that fails: the bound is the fixture plus slack.
    assert.ok(requests < 400, `the walk did not terminate after ${requests} requests`);
    const body = await pageOf(who, pageQuery(pageSize, cursor));
    requests += 1;

    assert.ok(body.items.length <= pageSize, `a page served ${body.items.length} rows for limit ${pageSize}`);
    rows.push(...body.items);
    cursor = body.nextAfter;
    if (between) await between(body, requests);
  } while (cursor);

  log('light', `walked ${rows.length} chat(s) of ${who.email} in ${requests} request(s) at limit ${pageSize}`);
  return { rows, requests };
}

/**
 * Every chat id the route would serve `who` in `workspaceId`, in the route's own
 * order, straight from the database — the same `$in: [workspaceId, null]` scope
 * `lib/personalScope.js` applies, so a legacy row is counted where it is read.
 */
async function servedIds(who, workspaceId = who.workspaceId) {
  const docs = await Conversation.find({ userId: who.userId, workspaceId: { $in: [workspaceId, null] } })
    .select('_id').sort({ updatedAt: -1, _id: -1 }).lean();
  return docs.map(d => String(d._id));
}

/**
 * The same, for the rows that sort *below* a cursor position — the page a
 * cursor naming another tenant's row should answer.
 */
async function servedIdsBelow(who, updatedAt, id, workspaceId = who.workspaceId) {
  const docs = await Conversation.find({
    userId: who.userId,
    workspaceId: { $in: [workspaceId, null] },
    $or: [
      { updatedAt: { $lt: updatedAt } },
      { updatedAt, _id: { $lt: new mongoose.Types.ObjectId(String(id)) } },
    ],
  }).select('_id').sort({ updatedAt: -1, _id: -1 }).lean();
  return docs.map(d => String(d._id));
}

const ids = (rows) => rows.map(c => String(c._id));

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('conversations-alice@example.test');
  bob = await registerUser('conversations-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  // A second workspace of alice's, created directly as
  // tests/http/workspaceSelect.test.js does it. Created after the registered
  // one, so the resolved default stays the registered one until something
  // selects this.
  const doc = await Workspace.create({
    name: 'The Second Compendium',
    ownerId: alice.userId,
    members: [{ userId: alice.userId, role: 'owner' }],
  });
  second = { workspaceId: String(doc._id) };
  log('light', `created workspace ${second.workspaceId} owned by ${alice.email} (source: direct Workspace.create)`);

  // Five distinct instants and one tie, newest first: the tie is the pair the
  // compound cursor exists for.
  aliceChats = [
    await createChat(alice, 'Night run rota',        BASE + 6000),
    await createChat(alice, 'Where the coal comes from', BASE + 5000),
    await createChat(alice, 'Gauge of the northern line', BASE + 4000),
    await createChat(alice, 'Tied, written first',   BASE + 3000),
    await createChat(alice, 'Tied, written second',  BASE + 3000),
    await createChat(alice, 'Boiler pressure',       BASE + 2000),
    await createChat(alice, 'Station naming',        BASE + 1000),
  ];
  // Both carry the same `updatedAt`, so `_id` decides — descending, so the one
  // written second sorts above the one written first.
  tied = [aliceChats[4], aliceChats[3]];

  // Bob's own chat, in his own workspace, stamped above everything of alice's:
  // a cursor naming it covers her whole set, and would cover his older rows too
  // if the user half of the scope were ever lost.
  await createChat(bob, "Bob's own chat", BASE + 60000);

  // And one of alice's in her *other* workspace, stamped the same way.
  await act(alice, second.workspaceId, 'to create a chat in the other workspace');
  await createChat(alice, 'Held in the second workspace', BASE + 60000);
  await act(alice, alice.workspaceId, 'back to the workspace the list cases read');
});

after(async () => {
  await db.disconnect();
});

describe('GET /conversations without a limit', () => {
  test('the response is the bare array it has always been, newest updated first', async () => {
    const body = await list(alice);

    assert.deepEqual(ids(body), await servedIds(alice), 'the unpaged list should be the whole workspace, newest updated first');
    assert.equal(body.length, aliceChats.length, `alice should have exactly her ${aliceChats.length} fixture chats, has ${body.length}`);

    const updated = body.map(c => new Date(c.updatedAt).getTime());
    for (let i = 1; i < updated.length; i++) {
      assert.ok(updated[i] <= updated[i - 1], `the order is not newest-updated-first: ${JSON.stringify(body.map(c => c.updatedAt))}`);
    }
  });

  test('a row carries the list fields and nothing else', async () => {
    const [row] = await list(alice);

    assert.deepEqual(
      Object.keys(row).sort(),
      ['_id', 'autoTitle', 'createdAt', 'model', 'provider', 'title', 'updatedAt'],
      `the list row's shape changed: ${JSON.stringify(row)}`,
    );
    // The workspace is a filter, not a field a client reads (KOL-091), and
    // `messages` is the half of the document this list exists to leave out.
    assert.equal(row.workspaceId, undefined, 'the list must not have grown a workspaceId');
    assert.equal(row.messages, undefined, 'the list must never carry message content');
    // `messageCount: undefined` used to be assigned here, which `JSON.stringify`
    // removed — the comment above it promised a count no client ever received.
    assert.ok(!('messageCount' in row), 'the dead messageCount key is gone for good');
  });

  test('a value that is not a page size is no page size', async () => {
    const all = await servedIds(alice);

    // `?limit[$gt]=1` percent-encoded, as the extended query parser receives it.
    for (const query of ['?limit=0', '?limit=abc', '?limit=-1', '?limit%5B%24gt%5D=1', '?limit=1&limit=2', '?limit=1.5', '?limit=']) {
      assert.deepEqual(ids(await list(alice, query)), all, `${query} was read as a page size`);
    }
  });

  test('an unauthenticated caller gets nothing', async () => {
    for (const query of ['', '?limit=2']) {
      const res = await request(app).get(`/conversations${query}`);
      assert.equal(res.status, 401, `GET /conversations${query} with no session answered ${res.status}`);
    }
  });
});

describe('GET /conversations pagination', () => {
  test('?limit=2 answers the two most recently updated chats, with the last of them as the cursor', async () => {
    const all = await servedIds(alice);
    const body = await pageOf(alice, '?limit=2');

    assert.equal(body.items.length, 2, 'a page of two');
    assert.deepEqual(ids(body.items), all.slice(0, 2), 'the two most recently updated chats');
    assert.deepEqual(
      body.nextAfter,
      { updatedAt: new Date(body.items[1].updatedAt).toISOString(), _id: String(body.items[1]._id) },
      'the cursor is the position of the last row served',
    );
  });

  test('?limit=2 walks the rest exactly once', async () => {
    const expected = await servedIds(alice);
    const { rows, requests } = await walk(alice, 2);

    assert.deepEqual(ids(rows), expected, 'the walk is the whole list, in order, no chat dropped or repeated');
    assert.equal(new Set(ids(rows)).size, rows.length, `a chat was served twice: ${ids(rows).join(', ')}`);
    // Seven rows at two a page: four requests, the last of them short. The route
    // reads one row past the page, so a full last page does not cost an extra
    // empty one.
    assert.equal(requests, Math.ceil(expected.length / 2), `${expected.length} rows at limit 2 took ${requests} requests`);
  });

  test('paging one row at a time serves every chat exactly once', async () => {
    const expected = await servedIds(alice);
    const { rows, requests } = await walk(alice, 1);

    assert.deepEqual(ids(rows), expected, 'the walk is the whole list, in order');
    assert.equal(new Set(ids(rows)).size, rows.length, `a chat was served twice: ${ids(rows).join(', ')}`);
    assert.equal(requests, rows.length, `${rows.length} rows at limit 1 took ${requests} requests`);
  });

  test('two chats sharing an updatedAt each appear exactly once across the walk', async () => {
    // The reason the cursor is compound. On `updatedAt` alone the page that ends
    // on the first of the pair hands out a cursor both rows are at, so `$lt`
    // skips the second and a chat vanishes from the sidebar — or `$lte` serves
    // the first one twice.
    // `above` is the one the `_id` tie-break puts first: descending `_id`, so
    // the chat written second sorts above the one written first.
    const [above, below] = tied;
    const stamp = await Conversation.findById(above).select('updatedAt').lean();
    const other = await Conversation.findById(below).select('updatedAt').lean();
    assert.equal(
      new Date(stamp.updatedAt).getTime(), new Date(other.updatedAt).getTime(),
      'premise: the two fixture chats should share an updatedAt',
    );
    assert.ok(above > below, `premise: the pair should be ordered by _id, got ${above} and ${below}`);

    // Every page size, so the boundary falls in a different place each time —
    // including exactly between the pair.
    for (const pageSize of [1, 2, 3, 4]) {
      const { rows } = await walk(alice, pageSize);
      const served = ids(rows);

      for (const [which, id] of [['upper', above], ['lower', below]]) {
        const seen = served.filter(x => x === id).length;
        assert.equal(seen, 1, `at limit ${pageSize} the ${which} half of the tied pair appeared ${seen} time(s): ${served.join(', ')}`);
      }
      assert.equal(
        served.indexOf(below), served.indexOf(above) + 1,
        `at limit ${pageSize} the tied pair is not adjacent in _id order: ${served.join(', ')}`,
      );
    }
  });

  test('a chat continued mid-walk neither repeats nor displaces a row', async () => {
    // The sort is by `updatedAt`, so a chat that is written to jumps to the
    // *head* of the list — above the cursor. Under `skip` that shifts every
    // later row down one place and the row at the boundary comes back twice; a
    // keyset cursor names a position, so the walk sees the set it started with.
    const before = await servedIds(alice);
    let touched = null;

    const { rows } = await walk(alice, 2, {
      between: async (page, requests) => {
        if (touched || requests !== 1) return;
        // The oldest chat, renamed: the route's own write path, which bumps
        // `updatedAt` to now — far above every fixture stamp.
        touched = aliceChats[aliceChats.length - 1];
        const res = await alice.agent.patch(`/conversations/${touched}`).send({ title: 'Renamed mid-walk' });
        assert.equal(res.status, 200, `PATCH mid-walk answered ${res.status}`);
        log('light', `mid-walk: renamed ${touched} after the page ending at ${page.nextAfter?.updatedAt}/${page.nextAfter?._id}`);
      },
    });

    const served = ids(rows);
    assert.equal(new Set(served).size, served.length, `a chat was served twice: ${served.join(', ')}`);
    // The renamed chat moved above the cursor, so this walk no longer reaches
    // it — and nothing else moved.
    assert.deepEqual(served, before.filter(id => id !== touched), 'the walk lost or gained a chat');

    // It is still there, now at the top, for the next walk.
    const after = await servedIds(alice);
    assert.equal(after[0], touched, `the renamed chat should now sort first: ${after.join(', ')}`);
    assert.equal(after.length, before.length, 'the rename neither created nor removed a row');
  });
});

describe('GET /conversations limit bounds', () => {
  before(async () => {
    // One more than the cap, straight through the driver: what is being asserted
    // is the cap, and the route's own write path is pinned above.
    bulkCount = CONVERSATION_LIMIT_MAX + 1;
    await Conversation.collection.insertMany(
      Array.from({ length: bulkCount }, (_, i) => ({
        userId: new mongoose.Types.ObjectId(bob.userId),
        workspaceId: new mongoose.Types.ObjectId(bob.workspaceId),
        provider: PROVIDER,
        model: MODEL,
        title: `Bulk chat ${String(i).padStart(4, '0')}`,
        autoTitle: true,
        messages: [],
        createdAt: new Date(BASE - i * 1000),
        updatedAt: new Date(BASE - i * 1000),
      })),
    );
    log('light', `bulk-loaded ${bulkCount} chats into bob's workspace ${bob.workspaceId} (cap is ${CONVERSATION_LIMIT_MAX})`);
  });

  test('a limit above the cap is capped, not refused', async () => {
    const body = await pageOf(bob, '?limit=9999');

    assert.equal(body.items.length, CONVERSATION_LIMIT_MAX, `a page of ${body.items.length} for ?limit=9999`);
    assert.ok(body.nextAfter, 'a capped page is not the last one');
  });

  test('the cap holds across a walk of a list larger than it', async () => {
    const expected = await servedIds(bob);
    assert.ok(expected.length > CONVERSATION_LIMIT_MAX, `premise: bob's list should be bigger than the cap, is ${expected.length}`);

    const { rows } = await walk(bob, CONVERSATION_LIMIT_MAX);

    assert.deepEqual(ids(rows), expected, 'the walk is the whole list, in order');
    assert.equal(new Set(ids(rows)).size, expected.length, 'no row served twice across the boundary');
  });
});

describe('GET /conversations cursors', () => {
  test('a cursor the server did not issue is refused rather than answered with page one', async () => {
    // Silently dropping it would answer page 1 to a request for page 2 — and a
    // client that pages until nextAfter is null would never stop.
    const iso = new Date(BASE).toISOString();
    const id = aliceChats[0];
    const queries = [
      '?limit=2&after=nonsense',
      `?limit=2&after=${encodeURIComponent(iso)}`,
      `?limit=2&after%5B_id%5D=${id}`,
      `?limit=2&after%5BupdatedAt%5D=${encodeURIComponent(iso)}`,
      `?limit=2&after%5BupdatedAt%5D=yesterday&after%5B_id%5D=${id}`,
      `?limit=2&after%5BupdatedAt%5D=2026-13-45T99%3A99%3A99Z&after%5B_id%5D=${id}`,
      `?limit=2&after%5BupdatedAt%5D=${encodeURIComponent(iso)}&after%5B_id%5D=not-an-id`,
      `?limit=2&after%5BupdatedAt%5D%5B%24lt%5D=${encodeURIComponent(iso)}&after%5B_id%5D=${id}`,
      `?limit=2&after%5BupdatedAt%5D=${encodeURIComponent(iso)}&after%5B_id%5D%5B%24gt%5D=${id}`,
    ];

    for (const query of queries) {
      const res = await alice.agent.get(`/conversations${query}`);
      assert.equal(res.status, 400, `GET /conversations${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.match(res.body.error ?? '', /after/, `the refusal should name the parameter: ${JSON.stringify(res.body)}`);
      // Refused before anything is read: no page comes back with the 400.
      assert.equal(res.body.items, undefined, `the refusal carried rows: ${JSON.stringify(res.body).slice(0, 200)}`);
    }
  });

  test('an empty after is no cursor rather than a refusal', async () => {
    // A client that built a query string around a value it does not have.
    const body = await pageOf(alice, '?limit=2&after=');

    assert.deepEqual(ids(body.items), (await servedIds(alice)).slice(0, 2), 'it should be page one');
  });

  test('a cursor for a chat that no longer exists still pages from that position', async () => {
    // A keyset is a position in the sort, not a row reference.
    const all = await servedIds(alice);
    const first = await pageOf(alice, '?limit=1');
    const del = await alice.agent.delete(`/conversations/${first.nextAfter._id}`);
    assert.equal(del.status, 204, `DELETE answered ${del.status}`);

    const body = await pageOf(alice, pageQuery(CONVERSATION_LIMIT_MAX, first.nextAfter));

    assert.deepEqual(ids(body.items), all.slice(1), 'paging continues from where the deleted row was');
  });
});

describe("GET /conversations never pages into someone else's chats", () => {
  test("a cursor naming another user's chat answers the caller's own rows and none of theirs", async () => {
    // Bob's newest chat is stamped above nearly every one of alice's, so paging
    // from it covers most of her set — and would cover his 200-odd older rows
    // too if the user half of the scope were ever lost, which is the point.
    const [bobNewest] = await servedIds(bob);
    const bobRow = await Conversation.findById(bobNewest).select('updatedAt').lean();
    const cursor = { updatedAt: new Date(bobRow.updatedAt).toISOString(), _id: String(bobNewest) };

    // What sorts below that position in alice's own list. Not her whole list: a
    // test above renamed one of her chats, which moved it to `now` — above this
    // cursor, and so onto the page before it rather than this one.
    const expected = await servedIdsBelow(alice, bobRow.updatedAt, bobNewest);
    assert.ok(expected.length >= 4, `premise: most of alice's chats should sit below bob's newest, ${expected.length} do`);

    const body = await pageOf(alice, pageQuery(CONVERSATION_LIMIT_MAX, cursor));

    const bobIds = new Set(await servedIds(bob));
    assert.deepEqual(ids(body.items), expected, "a foreign cursor should page alice's own rows");
    assert.ok(!ids(body.items).some(id => bobIds.has(id)), `bob's chat leaked into alice's page: ${ids(body.items).join(', ')}`);
  });

  test("another workspace's chats never appear on any page of this one", async () => {
    const here = await servedIds(alice, alice.workspaceId);
    const there = await servedIds(alice, second.workspaceId);
    assert.ok(there.length >= 1, `premise: alice should have a chat in her other workspace, has ${there.length}`);
    const elsewhere = new Set(there.filter(id => !here.includes(id)));
    assert.ok(elsewhere.size >= 1, 'premise: at least one of them should belong only to the other workspace');

    for (const pageSize of [1, CONVERSATION_LIMIT_MAX]) {
      const { rows } = await walk(alice, pageSize);
      assert.deepEqual(ids(rows), here, `the walk at limit ${pageSize} is this workspace's list`);
      assert.ok(!ids(rows).some(id => elsewhere.has(id)), `a chat from the other workspace appeared at limit ${pageSize}: ${ids(rows).join(', ')}`);
    }

    // And from over there, the walk is that workspace's list — the same cursor,
    // the other side of the filter.
    await act(alice, second.workspaceId, 'to walk the other workspace');
    try {
      const { rows } = await walk(alice, 1);
      assert.deepEqual(ids(rows), there, "the other workspace's own walk");
      assert.ok(!ids(rows).some(id => here.includes(id)), `this workspace's chats appeared over there: ${ids(rows).join(', ')}`);
    } finally {
      await act(alice, alice.workspaceId, 'back');
    }
  });
});
