/**
 * HTTP tests for `GET /drafts` — the draft list request (KOL-172).
 *
 * The route sorted newest-first and `.limit(50)`, the client sent no query
 * string at all, and `DraftList.vue` rendered whatever arrived. A workspace that
 * had generated 51 times could not reach its oldest draft: not to review it, not
 * to finish a half-reviewed one, not to discard it — and nothing said a row was
 * missing. The rows do not age out on their own either; `DELETE` is a soft
 * discard precisely because the row is the training corpus.
 *
 * It now serves the keyset contract `GET /open-questions` serves (KOL-092), with
 * a bare-id cursor — this sort is `_id` alone — and the sort moved from
 * `createdAt: -1` to `_id: -1`, which is the same newest-first order over a
 * field that is unique and already indexed.
 *
 * What can only be asserted over real requests, and is asserted below:
 *
 *   The old shape survives — no `?limit=` is the bare array the compose, SQL,
 *   manifest and draft-failure suites read, still capped at 50 — and every "not
 *   a page size" value lands there rather than reaching `.limit()` as a NaN.
 *
 *   A page is never longer than its limit, and the pages concatenate to the
 *   whole set with nothing served twice and nothing skipped. `discarded` is
 *   excluded on *every* page, not only the first, and no page of one tenant's
 *   walk can carry another tenant's row — including when the cursor it is
 *   walking from is the other tenant's id.
 *
 *   The lazy sweep of runs stuck on `generating` runs on the **first** page and
 *   not on a continued one. It is a per-workspace pass, not a per-page one: a
 *   run that started during a walk must not be aged into `failed` by the walk
 *   reading past it.
 *
 *   A malformed `?after=` is a 400 naming the parameter, not the CastError the
 *   handler's `catch` would turn into a 500, and not a silent first page (a
 *   client that pages until `nextAfter` is null would then never stop).
 *
 * Falsification: drop `query.limit(limit + 1)` and `nextAfter` is null on a full
 * page, so the walk stops one page in; sort ascending and the newest-first case
 * fails; use `$gt` instead of `$lt` for the cursor and the walk never advances;
 * ignore an unusable `after` instead of refusing it and the 400 case answers
 * page one; move `expireStuckGenerations` back above the cursor check and the
 * sweep case fails on a row it aged mid-walk.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_DRAFT_LIST_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture account and per bulk load, naming the
 *             workspace the rows landed in
 *   normal  — light, plus every list request with its result count
 *   verbose — normal, plus the ids each page came back with, in order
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
// Registration is throttled per client address, and these suites register
// their fixtures through the real endpoint from one address. See the helper.
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import Draft from '../../src/models/Draft.js';

// The environment has to be in place before src/app.js is imported — same
// reasoning as tests/http/openQuestionList.test.js, hence the dynamic import.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Unset on purpose: every request here authenticates with a session cookie, so
// a stray Authorization header must not be able to satisfy requireAuth.
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.DRAFT_LIST_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
// The route's own cap, so the cap cases cannot drift from it. Imported after
// the environment above and from the cache app.js has already filled: a static
// import would evaluate the auth middleware's module-level token gate before
// the `delete process.env.BEARER_TOKEN` above had run.
const { DRAFT_LIMIT_MAX } = await import('../../src/routes/drafts.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_DRAFT_LIST_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/draftList:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

let app;
let alice;
let bob;
let carol;
let sweeper;
let bulkCount;

/**
 * Registers a user through the real endpoint and reads back the ids
 * registration created, so the fixture asserts on what the API actually did.
 */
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

/**
 * Inserts drafts straight through the model rather than generating them: what
 * is being asserted is the list, and `POST /drafts` costs a provider call. One
 * at a time and awaited, so the ObjectIds — which are this route's sort key —
 * are issued in the order the titles name.
 */
async function seedDrafts(who, specs) {
  const made = [];
  for (const spec of specs) {
    const doc = await Draft.create({
      workspaceId: who.workspaceId,
      createdBy: who.userId,
      title: spec.title,
      status: spec.status ?? 'ready',
      source: { producer: 'braindump', producerVersion: 'braindump@1', text: 'notes', droppedSpans: [] },
      counts: { proposed: 1, pending: 1 },
      ...(spec.extra ?? {}),
    });
    // Through the driver, not the model: `timestamps: true` marks `createdAt`
    // immutable, so mongoose strips it from an update and answers
    // `acknowledged: false`. The sweep reads `createdAt`, and a run that has
    // been stuck for an hour is the only way to exercise it without waiting
    // ten minutes.
    if (spec.createdAt) {
      const { modifiedCount } = await Draft.collection.updateOne({ _id: doc._id }, { $set: { createdAt: spec.createdAt } });
      assert.equal(modifiedCount, 1, `backdating ${doc._id} did not stick, so the sweep cases would assert nothing`);
    }
    made.push(String(doc._id));
    log('light', `seeded draft ${doc._id} "${spec.title}" (${doc.status}) in workspace ${who.workspaceId}`);
  }
  return made;
}

/** GETs `/drafts<query>` as `who`, asserts a 200 bare array, returns it. */
async function list(who, query = '') {
  const res = await who.agent.get(`/drafts${query}`);
  assert.equal(res.status, 200, `GET /drafts${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  assert.ok(Array.isArray(res.body), `GET /drafts${query} should answer an array, got ${JSON.stringify(res.body).slice(0, 200)}`);
  log('normal', `GET /drafts${query} as ${who.email} → ${res.status}, ${res.body.length} draft(s)`);
  return res.body;
}

/** GETs one page and asserts the envelope's shape. */
async function pageOf(who, query) {
  const res = await who.agent.get(`/drafts${query}`);
  assert.equal(res.status, 200, `GET /drafts${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);

  const body = res.body;
  assert.ok(
    body && !Array.isArray(body) && Array.isArray(body.items),
    `GET /drafts${query} should answer { items, nextAfter }, got ${JSON.stringify(body).slice(0, 300)}`,
  );
  assert.ok('nextAfter' in body, `the envelope must carry nextAfter, even as null: ${Object.keys(body).join(', ')}`);

  log('normal', `GET /drafts${query} as ${who.email} → ${body.items.length} draft(s), nextAfter ${body.nextAfter ?? '(none)'}`);
  log('verbose', `page ids: ${body.items.map(d => d._id).join(', ') || '(empty)'}`);
  return body;
}

function pageQuery(limit, cursor) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('after', cursor);
  return `?${params}`;
}

/**
 * Walks every page at `pageSize` and returns the rows in the order they were
 * served, plus how many requests it took.
 */
async function walk(who, pageSize) {
  const rows = [];
  let cursor = null;
  let requests = 0;

  do {
    // A cursor that does not advance is an infinite loop, and a test that hangs
    // says less than one that fails: the bound is the workspace plus slack.
    assert.ok(requests < 200, `the walk did not terminate after ${requests} requests`);
    const body = await pageOf(who, pageQuery(pageSize, cursor));
    requests += 1;

    assert.ok(body.items.length <= pageSize, `a page served ${body.items.length} rows for limit ${pageSize}`);
    rows.push(...body.items);
    cursor = body.nextAfter;
  } while (cursor);

  log('light', `walked ${rows.length} draft(s) of ${who.email} in ${requests} request(s) at limit ${pageSize}`);
  return { rows, requests };
}

/**
 * Every listable draft id in `who`'s workspace in the route's own order
 * (newest first), straight from the database.
 */
async function listableIds(who) {
  const docs = await Draft.find({ workspaceId: who.workspaceId, status: { $ne: 'discarded' } })
    .select('_id').sort({ _id: -1 }).lean();
  return docs.map(d => String(d._id));
}

const ids = (rows) => rows.map(d => String(d._id));

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('drafts-alice@example.test');
  bob = await registerUser('drafts-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  // Oldest first, so the ids ascend and the route's newest-first order is the
  // reverse of this list. A `discarded` row in the middle, so its exclusion is
  // asserted across a page boundary rather than at the end of the set.
  await seedDrafts(alice, [
    { title: 'the first evening of notes' },
    { title: 'docker-compose.yml', status: 'applied' },
    { title: 'a draft nobody wanted', status: 'discarded' },
    { title: 'openapi.json', status: 'partially_applied' },
    { title: 'the Conductor and the key' },
    { title: 'a run that broke', status: 'failed' },
    { title: 'last night’s braindump' },
  ]);

  await seedDrafts(bob, [{ title: "Bob's own notes" }]);
});

after(async () => {
  await db.disconnect();
});

describe('GET /drafts without a limit', () => {
  test('the response is the bare array it has always been, newest first, discarded excluded', async () => {
    const body = await list(alice);

    assert.deepEqual(ids(body), await listableIds(alice), 'the unpaged list should be the workspace, newest first');
    assert.equal(body.length, 6, `six listable drafts, got ${body.length}`);
    assert.ok(!body.some(d => d.status === 'discarded'), 'a discarded draft was listed');
    assert.ok(!body.some(d => d.title === 'a draft nobody wanted'), 'the discarded row was listed by title');

    // The ObjectId order the sort now uses is the creation order the route has
    // always answered in.
    const created = body.map(d => new Date(d.createdAt).getTime());
    for (let i = 1; i < created.length; i++) {
      assert.ok(created[i] <= created[i - 1], `the order is not newest-first: ${JSON.stringify(body.map(d => d.createdAt))}`);
    }
  });

  test('the projection is unchanged — no items, no source text, no raw output, no system prompt', async () => {
    const [row] = await list(alice);

    assert.equal(row.items, undefined, 'items must not be sent to the list view');
    assert.equal(row.source?.text, undefined, 'the source text must not be sent to the list view');
    assert.equal(row.diagnostics?.rawOutput, undefined, 'the raw model output must not be sent to the list view');
    assert.equal(row.grounding?.systemPrompt, undefined, 'the system prompt must not be sent to the list view');
    // And what a row is *for* is still there.
    assert.ok(row.counts, `a row should carry its counts: ${JSON.stringify(row)}`);
    assert.ok(row.source?.producer, 'a row should name its producer');
  });

  test('a value that is not a page size is no page size, rather than a NaN reaching .limit()', async () => {
    const all = await listableIds(alice);

    // `?limit[$gt]=1` percent-encoded, as the extended query parser receives
    // it, and a repeated `?limit=`, which arrives as an array.
    for (const query of ['?limit=0', '?limit=abc', '?limit=-1', '?limit%5B%24gt%5D=1', '?limit=1&limit=2', '?limit=1.5', '?limit=']) {
      assert.deepEqual(ids(await list(alice, query)), all, `${query} was read as a page size`);
    }
  });

  test('an unauthenticated caller gets nothing', async () => {
    for (const query of ['', '?limit=2']) {
      const res = await request(app).get(`/drafts${query}`);
      assert.equal(res.status, 401, `GET /drafts${query} with no session answered ${res.status}`);
    }
  });
});

describe('GET /drafts pagination', () => {
  before(async () => {
    carol = await registerUser('drafts-carol@example.test');
    bulkCount = DRAFT_LIMIT_MAX + 3;
    // Straight through the model in one write: what is being asserted is the
    // cap, and the route's own write path is pinned elsewhere. insertMany
    // issues the ids in array order, so the titles ascend with them.
    await Draft.insertMany(
      Array.from({ length: bulkCount }, (_, i) => ({
        workspaceId: carol.workspaceId,
        createdBy: carol.userId,
        title: `Bulk draft ${String(i).padStart(4, '0')}`,
        status: 'ready',
        source: { producer: 'braindump', producerVersion: 'braindump@1', text: '', droppedSpans: [] },
      })),
    );
    log('light', `bulk-loaded ${bulkCount} drafts into carol's workspace ${carol.workspaceId} (cap is ${DRAFT_LIMIT_MAX})`);
  });

  test('?limit=2 answers the two newest rows, with the last of them as the cursor', async () => {
    const all = await listableIds(alice);
    const body = await pageOf(alice, '?limit=2');

    assert.equal(body.items.length, 2, 'a page of two');
    assert.deepEqual(ids(body.items), all.slice(0, 2), 'the two newest rows');
    assert.equal(body.nextAfter, String(body.items[1]._id), 'the cursor is the last row served');
  });

  test('?after= continues strictly after that row, in the same newest-first order', async () => {
    const all = await listableIds(alice);
    const first = await pageOf(alice, '?limit=2');

    const second = await pageOf(alice, pageQuery(2, first.nextAfter));

    assert.deepEqual(ids(second.items), all.slice(2, 4), 'the second page is the next two rows, not the first two again');
    assert.ok(!ids(second.items).includes(first.nextAfter), 'the cursor row was served twice');
    // Strictly after, in the sort: every id on page two is below the cursor.
    for (const id of ids(second.items)) {
      assert.ok(id < first.nextAfter, `${id} is not below the cursor ${first.nextAfter}`);
    }
  });

  test('paging one row at a time serves every draft exactly once, and no discarded one on any page', async () => {
    const expected = await listableIds(alice);
    const { rows, requests } = await walk(alice, 1);

    assert.deepEqual(ids(rows), expected, 'the walk is the workspace, newest first, no row dropped or repeated');
    assert.equal(new Set(ids(rows)).size, rows.length, `a row was served twice: ${ids(rows).join(', ')}`);
    // One request per row and no more: the route reads one row past the page,
    // so the last page that has rows is also the one that ends the walk.
    assert.equal(requests, rows.length, `${rows.length} rows at limit 1 took ${requests} requests`);
    assert.ok(!rows.some(d => d.status === 'discarded'), 'a discarded draft was served on a page');
    assert.ok(!rows.some(d => d.title === 'a draft nobody wanted'), 'the discarded row was walked');
  });

  test('a limit above the cap is capped, not refused', async () => {
    const body = await pageOf(carol, '?limit=9999');

    assert.equal(body.items.length, DRAFT_LIMIT_MAX, `a page of ${body.items.length} for ?limit=9999`);
    assert.ok(body.nextAfter, 'a capped page is not the last one');
  });

  test('the unpaged array is still capped, so the rows past it are reachable only by paging', async () => {
    const unpaged = await list(carol);
    assert.equal(unpaged.length, DRAFT_LIMIT_MAX, `the bare array served ${unpaged.length} rows`);

    const expected = await listableIds(carol);
    assert.ok(expected.length > DRAFT_LIMIT_MAX, `premise: carol's workspace should be bigger than the cap, is ${expected.length}`);

    const { rows } = await walk(carol, DRAFT_LIMIT_MAX);

    assert.deepEqual(ids(rows), expected, 'the walk is the workspace, in order');
    assert.equal(new Set(ids(rows)).size, expected.length, 'no row served twice across the boundary');
    // The point of the item: the oldest draft is unreachable without the walk.
    const oldest = expected[expected.length - 1];
    assert.ok(!ids(unpaged).includes(oldest), 'premise: the oldest row should be past the cap');
    assert.ok(ids(rows).includes(oldest), 'the walk did not reach the oldest draft');
  });
});

describe('GET /drafts cursors', () => {
  test("an after naming another workspace's draft answers the caller's own rows and none of theirs", async () => {
    // Bob's only draft sorts above every one of alice's, so paging from it
    // covers her whole set — and would cover bob's rows too if the workspace
    // clause were ever lost.
    const [bobNewest] = await listableIds(bob);
    assert.ok(bobNewest, 'premise: bob should have a draft of his own');

    const body = await pageOf(alice, pageQuery(DRAFT_LIMIT_MAX, bobNewest));
    const bobIds = new Set(await listableIds(bob));
    // Below the cursor and nothing else, which for a hex id is a string
    // comparison.
    const aliceBelow = (await listableIds(alice)).filter(id => id < bobNewest);
    assert.ok(aliceBelow.length >= 6, `premise: alice's rows should sit below bob's, ${aliceBelow.length} do`);

    assert.deepEqual(ids(body.items), aliceBelow, "a foreign cursor should page alice's own rows");
    assert.ok(!ids(body.items).some(id => bobIds.has(id)), `bob's draft leaked into alice's page: ${ids(body.items).join(', ')}`);
  });

  test('an after below everything the caller has yields nothing', async () => {
    const planted = new mongoose.Types.ObjectId('000000000000000000000001');

    const body = await pageOf(alice, pageQuery(DRAFT_LIMIT_MAX, String(planted)));

    assert.deepEqual(body.items, [], `paging below the whole set returned ${JSON.stringify(ids(body.items))}`);
    assert.equal(body.nextAfter, null);
  });

  test('a cursor the server did not issue is 400 naming the parameter, not a CastError 500 and not page one', async () => {
    const queries = [
      '?limit=2&after=nonsense',
      '?limit=2&after=not-an-id',
      '?after=nonsense',
      '?limit=2&after%5B_id%5D=000000000000000000000000',
      '?limit=2&after%5B%24lt%5D=000000000000000000000000',
      '?limit=2&after=000000000000000000000000&after=000000000000000000000001',
    ];

    for (const query of queries) {
      const res = await alice.agent.get(`/drafts${query}`);
      assert.equal(res.status, 400, `GET /drafts${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.match(res.body.error ?? '', /after/, `the refusal should name the parameter: ${JSON.stringify(res.body)}`);
    }
  });

  test('an empty after is no cursor rather than a refusal', async () => {
    // A client that built a query string around a value it does not have.
    const body = await pageOf(alice, '?limit=2&after=');

    assert.deepEqual(ids(body.items), (await listableIds(alice)).slice(0, 2), 'it should be page one');
  });

  test('a cursor for a draft that has since been discarded still pages from that position', async () => {
    // A keyset is a position in the sort, not a row reference — and a discard
    // mid-walk is the likeliest mutation on this list, since discarding is what
    // the list is for.
    const all = await listableIds(alice);
    const first = await pageOf(alice, '?limit=1');
    const del = await alice.agent.delete(`/drafts/${first.nextAfter}`);
    assert.equal(del.status, 204, `DELETE answered ${del.status}`);

    const body = await pageOf(alice, pageQuery(DRAFT_LIMIT_MAX, first.nextAfter));

    assert.deepEqual(ids(body.items), all.slice(1), 'paging continues from where the discarded row was');
    // And it is gone from the list it was discarded out of.
    assert.ok(!(await listableIds(alice)).includes(first.nextAfter), 'the discarded row is still listable');
  });
});

describe('GET /drafts and the stuck-generation sweep', () => {
  before(async () => {
    sweeper = await registerUser('drafts-sweeper@example.test');
    // Oldest first again: the stuck run is the oldest row, so a continued page
    // reaches it while the first page does not.
    await seedDrafts(sweeper, [
      { title: 'a run interrupted an hour ago', status: 'generating', createdAt: new Date(Date.now() - 60 * 60 * 1000) },
      { title: 'a finished draft', status: 'ready' },
      { title: 'the newest draft', status: 'ready' },
    ]);
  });

  const stuckStatus = async () => {
    const row = await Draft.findOne({ workspaceId: sweeper.workspaceId, title: 'a run interrupted an hour ago' })
      .select('status diagnostics.errorCode').lean();
    return { status: row.status, code: row.diagnostics?.errorCode ?? null };
  };

  test('a continued page does not sweep, and the first page does', async () => {
    const all = await listableIds(sweeper);
    assert.equal(all.length, 3, `premise: three rows, got ${all.length}`);

    // ── a continued page: the cursor is present, so the sweep must not run.
    const continued = await pageOf(sweeper, pageQuery(DRAFT_LIMIT_MAX, all[0]));
    assert.deepEqual(ids(continued.items), all.slice(1), 'the continued page is the two older rows');

    const onPage = continued.items.find(d => d.title === 'a run interrupted an hour ago');
    assert.ok(onPage, 'the stuck row should be on the continued page');
    assert.equal(onPage.status, 'generating', 'a continued page aged a run the walk was reading past');
    assert.deepEqual(await stuckStatus(), { status: 'generating', code: null }, 'a continued page wrote to the stuck row');

    // ── the first page: no cursor, so the sweep runs, over the whole workspace
    //    and not just the page.
    await pageOf(sweeper, '?limit=1');

    assert.deepEqual(
      await stuckStatus(),
      { status: 'failed', code: 'GENERATION_INTERRUPTED' },
      'the first page did not sweep the stuck run',
    );
  });

  test('the unpaged list sweeps too, as it always has', async () => {
    await seedDrafts(sweeper, [
      { title: 'another interrupted run', status: 'generating', createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    ]);

    await list(sweeper);

    const row = await Draft.findOne({ workspaceId: sweeper.workspaceId, title: 'another interrupted run' })
      .select('status diagnostics.errorCode').lean();
    assert.equal(row.status, 'failed', 'the unpaged list stopped sweeping');
    assert.equal(row.diagnostics?.errorCode, 'GENERATION_INTERRUPTED');
  });

  test('a generating run that is not stale is listed as it is, on a page or not', async () => {
    const fresh = await seedDrafts(sweeper, [{ title: 'a run still going', status: 'generating' }]);

    const page = await pageOf(sweeper, '?limit=1');
    assert.deepEqual(ids(page.items), fresh, 'the newest row is the fresh run');
    assert.equal(page.items[0].status, 'generating', 'the sweep aged a run that is still inside its window');
  });
});
