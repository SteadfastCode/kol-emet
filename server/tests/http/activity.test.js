/**
 * HTTP tests for `GET /activity` — the workspace's whole change trail (KOL-163).
 *
 * Invites shipped (KOL-124), so a workspace holds an owner, editors and viewers,
 * and the only history any of them could read was one entity at a time
 * (`GET /entities/:id/history`) plus the restorable-deletions list
 * (`GET /deleted`). Every entity write already recorded who made it and how —
 * `actorId`, `actorType`, `actorLabel`, the fields and blocks that changed, and
 * an `origin` naming the draft, item and producer a generated write came from —
 * and none of it was readable across a workspace.
 *
 * What can only be asserted over real requests, and is asserted below:
 *
 *   **No `snapshot` on any row.** A snapshot is a whole entity, so a page of 50
 *   would carry 50 of them. The projection is positive, so this holds for a
 *   field added to the model later too — the assertion is on the *absence* of
 *   `snapshot` and on the presence of every field a row is supposed to carry.
 *
 *   **A page continues on the cursor.** The pages concatenate to the whole
 *   trail with nothing served twice and nothing skipped, including across a
 *   write that lands mid-walk: the sort is descending, so a new entry belongs at
 *   the *head* of the trail, above the cursor — under `skip` that shifts every
 *   later row down one place and the row at the boundary is served twice.
 *
 *   **A workspace's trail is its own.** Asserted for a user who is a member of
 *   two: bob reads his own workspace's rows, selects alice's and reads hers, and
 *   neither answer contains one of the other's. A trail is where the whole point
 *   of `?actorType=`/`?changeType=` could quietly become a tenancy hole, because
 *   a filter is a query the caller wrote.
 *
 *   **The two filters hold, and a value nobody wrote is no filter.**
 *   `?actorType=generator` is only the generated writes, `?changeType=deleted`
 *   only the deletions, and an operator object or a repeated parameter is the
 *   unfiltered feed rather than a 500 or a filter the caller wrote. The same
 *   typing rule for `?limit=`, where "no filter" means this route's default page
 *   — it always answers a page — while an unusable `?after=` is 400, which is
 *   `idCursor`'s own contract (dropping it would answer page 1 to a request for
 *   page 2).
 *
 *   **A viewer reads it**, because it is a read. The role sweep in
 *   `tests/http/writeRole.test.js` discovers this route and asserts the viewer's
 *   status equals the owner's; what it does not assert is that a viewer sees the
 *   workspace's *content*, which is the point of the feature for a collaborator.
 *
 *   **The horizon it publishes is the expiry its rows actually get** (KOL-199).
 *   `horizonDays` used to be asserted against the route's own constant alone,
 *   which is the copy that would be wrong: when the route typed its own `30`
 *   under a comment claiming the number was the `ChangeLog` TTL, moving the TTL
 *   would have left the route publishing 30 and this suite still green. So the
 *   case below reads *both* ends — the route's constant against
 *   `lib/historyRetention.js`, and the published number against the `expiresAt`
 *   the model's stamping hook put on every row of the workspace.
 *
 * Falsification: drop `.limit(limit + 1)` and the walk never terminates; sort
 * ascending and the newest-first case fails; retype the horizon as a literal in
 * routes/changelog.js and the horizon case fails even when the literal is still
 * 30, because it is read against the retention the rows carry; use `$gt` for the
 * cursor and the walk does not advance; project `-snapshot` instead of the field list and the
 * shape case still passes but the forward-compatibility comment stops being
 * true; drop the `workspaceId` clause and the two-membership case fails; let
 * `enumFilter` pass a non-string through and the typing case becomes a query the
 * caller wrote.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_ACTIVITY_LOG_LEVEL = off | light | normal | verbose (default light)
 * When one of these fails unattended the missing information is always which
 * workspace answered and which filter the route kept — never the assertion.
 *   off     — nothing
 *   light   — one line per fixture document, naming the request that created it
 *             and the workspace it landed in
 *   normal  — light, plus every request with its status and result count
 *   verbose — normal, plus the ids each page came back with, in order
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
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
import ChangeLog from '../../src/models/ChangeLog.js';

// The environment has to be in place before src/app.js is imported — same
// reasoning as tests/http/entityList.test.js, hence the dynamic import below.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Unset on purpose: every request here authenticates with a session cookie, so
// a stray Authorization header must not be able to satisfy requireAuth.
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.CHANGELOG_LOG_LEVEL ??= 'off';
process.env.WORKSPACE_LOG_LEVEL ??= 'off';
// Every fixture write below stamps an expiry (models/ChangeLog.js), and the
// horizon case reads those stamps back.
process.env.HISTORY_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
// The route's own numbers, so the cases cannot drift from them. Imported after
// the environment above and from the cache app.js has already filled: a static
// import would evaluate the auth middleware's module-level token gate before
// the `delete process.env.BEARER_TOKEN` above had run.
const {
  ACTIVITY_LIMIT_DEFAULT,
  ACTIVITY_LIMIT_MAX,
  ACTIVITY_HORIZON_DAYS,
  ACTOR_TYPES,
  CHANGE_TYPES,
} = await import('../../src/routes/changelog.js');
// The *other* end of the horizon: the one value a row's expiry is stamped from
// (models/ChangeLog.js → lib/historyRetention.js). The case below asserts the
// route's constant IS this one rather than a second copy of it.
const { DEFAULT_HISTORY_RETENTION_DAYS } = await import('../../src/lib/historyRetention.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_ACTIVITY_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/activity:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** `Worlds` is in the default template's entity-type registry. */
const entityBody = (title) => ({
  title,
  category: 'Worlds',
  summary: `${title}, for the trail to record.`,
  tags: ['stations'],
});

let app;
/** alice: owner of her own workspace, where the whole trail below lives. */
let alice;
/** bob: his own workspace, and a viewer membership in alice's. */
let bob;
/** The viewer added straight into alice's workspace. */
let viewer;
/** The entity alice deletes, so a `deleted` row exists. */
let deletedEntityId;
/** The `_id`s of the generated rows inserted into alice's workspace. */
let generatedIds = [];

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
 * A signed-in user whose only membership is `role` in `workspaceId`. Built the
 * way tests/http/writeRole.test.js builds its editor: registering would give
 * them a workspace of their own, and the default resolution would then pick
 * that one rather than the shared workspace under test.
 */
async function addMember(email, workspaceId, role) {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const user = await User.create({ email, passwordHash });
  await Workspace.updateOne({ _id: workspaceId }, { $push: { members: { userId: user._id, role } } });

  const agent = originAgent(app);
  const res = await agent.post('/auth/login').send({ email, password: PASSWORD });
  assert.equal(res.status, 200, `POST /auth/login (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  log('light', `added ${email} to workspace ${workspaceId} as ${role} (source: User.create + members $push, signed in via POST /auth/login)`);
  return { agent, email, role, userId: String(user._id), workspaceId: String(workspaceId) };
}

/** POSTs an entity as `who` and returns its id. */
async function createEntity(who, title) {
  const res = await who.agent.post('/entities').send(entityBody(title));
  assert.equal(res.status, 201, `POST /entities as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  log('light', `created entity ${res.body._id} "${title}" (source: POST /entities as ${who.email}) in workspace ${res.body.workspaceId}`);
  return String(res.body._id);
}

/** GETs one page of `/activity` as `who` and asserts the envelope's shape. */
async function pageOf(who, query = '') {
  const res = await who.agent.get(`/activity${query}`);
  assert.equal(res.status, 200, `GET /activity${query} as ${who.email} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);

  const body = res.body;
  assert.ok(
    body && !Array.isArray(body) && Array.isArray(body.items),
    `GET /activity${query} should answer { items, nextAfter }, got ${JSON.stringify(body).slice(0, 300)}`,
  );
  assert.ok('nextAfter' in body, `the envelope must carry nextAfter, even as null: ${Object.keys(body).join(', ')}`);

  log('normal', `GET /activity${query} as ${who.email} → ${body.items.length} entr${body.items.length === 1 ? 'y' : 'ies'}, nextAfter ${body.nextAfter ?? '(none)'}`);
  log('verbose', `page ids: ${body.items.map(e => e._id).join(', ') || '(empty)'}`);
  return body;
}

function pageQuery(limit, cursor, prefix = '') {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('after', cursor);
  return `${prefix ? `${prefix}&` : '?'}${params}`;
}

/**
 * Walks every page at `pageSize` and returns the rows in the order they were
 * served, plus how many requests it took. `between` runs after each page, so a
 * test can land a write in the middle of a walk.
 */
async function walk(who, pageSize, { prefix = '', between = null } = {}) {
  const rows = [];
  let cursor = null;
  let requests = 0;

  do {
    // A cursor that does not advance is an infinite loop, and a test that hangs
    // says less than one that fails: the bound is the workspace plus slack.
    assert.ok(requests < 400, `the walk did not terminate after ${requests} requests`);
    const body = await pageOf(who, pageQuery(pageSize, cursor, prefix));
    requests += 1;

    assert.ok(body.items.length <= pageSize, `a page served ${body.items.length} rows for limit ${pageSize}`);
    rows.push(...body.items);
    cursor = body.nextAfter;
    if (between) await between(body, requests);
  } while (cursor);

  log('light', `walked ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'} of ${who.email} in ${requests} request(s) at limit ${pageSize}`);
  return { rows, requests };
}

/**
 * Every change-log id in `workspaceId`, in the route's own order (newest
 * first), straight from the database — the template a registration seeds and
 * every write the fixtures make are both in the trail, so the fixture list is
 * not the whole set.
 */
async function allActivityIds(workspaceId, filter = {}) {
  const docs = await ChangeLog.find({ workspaceId, ...filter })
    .select('_id').sort({ _id: -1 }).lean();
  return docs.map(d => String(d._id));
}

const ids = (rows) => rows.map(r => String(r._id));

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('activity-alice@example.test');
  bob = await registerUser('activity-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  // One of each change type, through the real routes, so the trail is the one
  // the product writes rather than one this file invented.
  const kept = await createEntity(alice, 'Boiler Room');
  await createEntity(alice, 'Coupling Rod');
  const update = await alice.agent.put(`/entities/${kept}`).send({ ...entityBody('Boiler Room'), summary: 'Rebuilt after the northern run.' });
  assert.equal(update.status, 200, `PUT /entities/:id answered ${update.status}: ${JSON.stringify(update.body).slice(0, 200)}`);

  deletedEntityId = await createEntity(alice, 'Signal Box');
  const del = await alice.agent.delete(`/entities/${deletedEntityId}`);
  assert.equal(del.status, 204, `DELETE /entities/:id answered ${del.status}`);

  // Two generated rows, inserted straight through the model: a real one needs a
  // provider call and an applied draft, and what is asserted here is that the
  // feed carries `origin` and that `?actorType=generator` selects on it.
  const generated = await ChangeLog.insertMany([
    {
      workspaceId: alice.workspaceId,
      entityId: new mongoose.Types.ObjectId(),
      entityTitle: 'The Night Stoker',
      changeType: 'created',
      actorId: alice.userId,
      actorType: 'generator',
      actorLabel: `${alice.email} via Generator`,
      origin: { kind: 'draft', draftId: new mongoose.Types.ObjectId(), itemId: new mongoose.Types.ObjectId(), producer: 'braindump' },
      changes: { fieldsChanged: ['title', 'summary'], blocksAdded: [{ type: 'text', order: 0 }] },
      snapshot: null,
    },
    {
      workspaceId: alice.workspaceId,
      entityId: new mongoose.Types.ObjectId(),
      entityTitle: 'The Coal Ledger',
      changeType: 'updated',
      actorId: alice.userId,
      actorType: 'generator',
      actorLabel: `${alice.email} via Generator`,
      origin: { kind: 'draft', draftId: new mongoose.Types.ObjectId(), itemId: new mongoose.Types.ObjectId(), producer: 'manifest' },
      changes: { fieldsChanged: ['tags'] },
      // A snapshot on a row the feed must not carry one for.
      snapshot: { title: 'The Coal Ledger', category: 'Worlds', blocks: [] },
    },
  ]);
  generatedIds = generated.map(g => String(g._id));
  log('light', `inserted ${generatedIds.length} generator rows into workspace ${alice.workspaceId} (source: ChangeLog.insertMany)`);

  // Bob's own trail, so his workspace is not empty when he reads it.
  await createEntity(bob, "Bob's Own Carriage");

  // The viewer of alice's workspace, and bob as a second member of it: one user
  // in two workspaces is what the isolation case needs.
  viewer = await addMember('activity-viewer@example.test', alice.workspaceId, 'viewer');
  await Workspace.updateOne({ _id: alice.workspaceId }, { $push: { members: { userId: bob.userId, role: 'viewer' } } });
  log('light', `added ${bob.email} to alice's workspace ${alice.workspaceId} as viewer (source: members $push)`);
});

after(async () => {
  await db.disconnect();
});

describe('GET /activity', () => {
  test('answers a page of the workspace, newest first, with no snapshot on any row', async () => {
    const expected = await allActivityIds(alice.workspaceId);
    assert.ok(expected.length >= 6, `premise: alice's trail should hold the fixture writes, holds ${expected.length}`);

    const body = await pageOf(alice);

    assert.deepEqual(ids(body.items), expected.slice(0, ACTIVITY_LIMIT_DEFAULT), 'the default page is the newest rows of the workspace');
    for (const row of body.items) {
      assert.ok(!('snapshot' in row), `a feed row carried a snapshot: ${JSON.stringify(row).slice(0, 200)}`);
      // Every field a row *is*, so a projection narrowed later fails here
      // rather than quietly emptying a panel.
      for (const field of ['_id', 'entityId', 'entityTitle', 'changeType', 'actorType', 'actorLabel', 'createdAt']) {
        assert.ok(row[field] !== undefined, `a feed row is missing ${field}: ${JSON.stringify(row).slice(0, 200)}`);
      }
      assert.ok(CHANGE_TYPES.includes(row.changeType), `unknown changeType ${row.changeType}`);
      assert.ok(ACTOR_TYPES.includes(row.actorType), `unknown actorType ${row.actorType}`);
    }

    const created = body.items.map(r => new Date(r.createdAt).getTime());
    for (let i = 1; i < created.length; i++) {
      assert.ok(created[i] <= created[i - 1], `the order is not newest-first: ${JSON.stringify(body.items.map(r => r.createdAt))}`);
    }

    assert.equal(body.horizonDays, ACTIVITY_HORIZON_DAYS, 'the page states how far back the trail can reach');
  });

  /**
   * The horizon the page states and the expiry its rows are given are one
   * number, read at two ends (KOL-199).
   *
   * The assertion above — `horizonDays` equals the route's own constant — is
   * the one that cannot catch the failure this guards: when that constant was a
   * literal `30` typed under a comment calling it the `ChangeLog` TTL, moving
   * the TTL would have left the route publishing 30 and the assertion passing,
   * because the response and the expectation were the same copy. Since KOL-019
   * the number has exactly one home, `DEFAULT_HISTORY_RETENTION_DAYS`, which
   * stamps `Workspace.historyRetentionDays` and, through it, every row's
   * `expiresAt`.
   *
   * So this reads both ends and neither reads the route twice:
   *   - the constant the route exports is read against the one the retention
   *     policy defines — a retyped literal that happens to still be 30 passes,
   *     but the day the retention moves, the stale copy is what fails here
   *     instead of what ships;
   *   - the `horizonDays` this workspace is served is the number of days its
   *     rows are *actually* stamped to live, straight out of the database,
   *     which fails if the published horizon and the real expiry ever diverge.
   * Change the retention in its one place and both follow.
   */
  test('the horizon it publishes is the expiry its rows are actually stamped with', async () => {
    assert.equal(
      ACTIVITY_HORIZON_DAYS,
      DEFAULT_HISTORY_RETENTION_DAYS,
      "the route's default horizon must be read off lib/historyRetention.js, not typed again in the route",
    );

    const body = await pageOf(alice);
    assert.equal(
      typeof body.horizonDays,
      'number',
      `a workspace that has never set a retention reaches back a number of days, got ${JSON.stringify(body.horizonDays)}`,
    );

    const rows = await ChangeLog.find({ workspaceId: alice.workspaceId })
      .select('createdAt expiresAt').lean();
    assert.ok(rows.length > 0, "premise: alice's workspace should hold the fixture writes");

    for (const row of rows) {
      assert.ok(row.expiresAt instanceof Date, `row ${row._id} carries no expiry: ${row.expiresAt} — a row that never expires in a workspace told its trail reaches back ${body.horizonDays} days`);
      const stampedDays = (row.expiresAt.getTime() - row.createdAt.getTime()) / MS_PER_DAY;
      log('verbose', `row ${row._id} stamped ${stampedDays}d vs published horizon ${body.horizonDays}d (source: the row's own expiresAt and GET /activity)`);
      assert.ok(
        Math.abs(stampedDays - body.horizonDays) < 1 / 86400,
        `the page says the trail reaches back ${body.horizonDays} days, but row ${row._id} expires ${stampedDays} days after it was written`,
      );
    }
    log('normal', `${rows.length} row(s) expire ${body.horizonDays} day(s) after they were written, which is what the page says (source: GET /activity vs models/ChangeLog.js stamping)`);
  });

  test('a generated row carries the draft, item and producer it came from', async () => {
    const body = await pageOf(alice, `?limit=${ACTIVITY_LIMIT_MAX}`);
    const row = body.items.find(r => String(r._id) === generatedIds[0]);
    assert.ok(row, `the generated row should be in the feed: ${ids(body.items).join(', ')}`);

    assert.equal(row.actorType, 'generator');
    assert.equal(row.origin?.kind, 'draft');
    assert.equal(row.origin?.producer, 'braindump');
    assert.ok(row.origin?.draftId, `the row should name its draft: ${JSON.stringify(row.origin)}`);
    assert.deepEqual(row.changes?.fieldsChanged, ['title', 'summary'], `the row should say what changed: ${JSON.stringify(row.changes)}`);
  });

  test('an unauthenticated caller gets nothing', async () => {
    for (const query of ['', '?limit=2']) {
      const res = await request(app).get(`/activity${query}`);
      assert.equal(res.status, 401, `GET /activity${query} with no session answered ${res.status}`);
    }
  });
});

describe('GET /activity pagination', () => {
  test('the second page continues on the cursor, with no row repeated or dropped', async () => {
    const expected = await allActivityIds(alice.workspaceId);

    const first = await pageOf(alice, '?limit=3');
    assert.equal(first.items.length, 3, 'a page of three');
    assert.deepEqual(ids(first.items), expected.slice(0, 3), 'page one is the three newest rows');
    assert.equal(first.nextAfter, String(first.items[2]._id), 'the cursor is the last row served');

    const second = await pageOf(alice, pageQuery(3, first.nextAfter));
    assert.deepEqual(ids(second.items), expected.slice(3, 6), 'page two continues where page one stopped');

    const across = [...ids(first.items), ...ids(second.items)];
    assert.equal(new Set(across).size, across.length, `a row straddled the boundary: ${across.join(', ')}`);
  });

  test('paging one row at a time serves every entry exactly once', async () => {
    const expected = await allActivityIds(alice.workspaceId);
    const { rows, requests } = await walk(alice, 1);

    assert.deepEqual(ids(rows), expected, 'the walk is the workspace trail, newest first, no row dropped or repeated');
    assert.equal(new Set(ids(rows)).size, rows.length, `a row was served twice: ${ids(rows).join(', ')}`);
    // One request per row and no more: the route reads one row past the page,
    // so the last page that has rows is also the one that ends the walk.
    assert.equal(requests, rows.length, `${rows.length} rows at limit 1 took ${requests} requests`);
  });

  test('a write that lands mid-walk neither repeats nor displaces a row', async () => {
    // The sort is descending, so a new entry belongs at the *head* of the trail
    // — above the cursor. Under `skip` that shifts every later row down one
    // place and the row at the boundary comes back twice.
    const before = await allActivityIds(alice.workspaceId);
    let created = null;

    const { rows } = await walk(alice, 2, {
      between: async (page, requests) => {
        if (created || requests !== 1) return;
        created = await createEntity(alice, 'Landed Mid-Walk');
        log('light', `mid-walk: created entity ${created} after the page ending at ${page.nextAfter}`);
      },
    });

    const served = ids(rows);
    assert.equal(new Set(served).size, served.length, `a row was served twice: ${served.join(', ')}`);
    assert.deepEqual(served, before, 'the walk lost or gained a row');
  });

  test('a limit above the cap is capped, not refused', async () => {
    const body = await pageOf(alice, '?limit=9999');
    const expected = await allActivityIds(alice.workspaceId);

    assert.ok(body.items.length <= ACTIVITY_LIMIT_MAX, `a page of ${body.items.length} for ?limit=9999`);
    assert.deepEqual(ids(body.items), expected.slice(0, ACTIVITY_LIMIT_MAX), 'the capped page is still the newest rows');
  });

  test('a cursor the server did not issue is refused rather than answered with page one', async () => {
    // Silently dropping it would answer page 1 to a request for page 2 — and a
    // client that pages until nextAfter is null would never stop. `?after[...]`
    // and the repeated parameter are the extended query parser's object and
    // array, percent-encoded as it receives them.
    const queries = [
      '?limit=2&after=nonsense',
      '?limit=2&after%5B_id%5D=000000000000000000000000',
      '?limit=2&after%5B%24lt%5D=000000000000000000000000',
      '?limit=2&after=000000000000000000000000&after=000000000000000000000001',
    ];

    for (const query of queries) {
      const res = await alice.agent.get(`/activity${query}`);
      assert.equal(res.status, 400, `GET /activity${query} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.match(res.body.error ?? '', /after/, `the refusal should name the parameter: ${JSON.stringify(res.body)}`);
    }
  });

  test('an empty after is no cursor rather than a refusal', async () => {
    // A client that built a query string around a value it does not have.
    const body = await pageOf(alice, '?limit=2&after=');
    const expected = await allActivityIds(alice.workspaceId);

    assert.deepEqual(ids(body.items), expected.slice(0, 2), 'it should be page one');
  });

  test('a value that is not a page size falls back to the default page', async () => {
    // This route always answers a page, so "no limit" is the default rather
    // than everything — but it is never a limit the caller did not write, and
    // never a 500 from NaN reaching `.limit()`.
    const expected = await allActivityIds(alice.workspaceId);
    const queries = ['?limit=0', '?limit=abc', '?limit=-1', '?limit%5B%24gt%5D=1', '?limit=1&limit=2', '?limit=1.5', '?limit='];

    for (const query of queries) {
      const body = await pageOf(alice, query);
      assert.deepEqual(ids(body.items), expected.slice(0, ACTIVITY_LIMIT_DEFAULT), `${query} was read as a page size`);
    }
  });
});

describe('GET /activity filters', () => {
  test('?actorType=generator is only the generated writes', async () => {
    const expected = await allActivityIds(alice.workspaceId, { actorType: 'generator' });
    assert.deepEqual(expected.slice().sort(), generatedIds.slice().sort(), 'premise: the generated rows are the inserted ones');

    const { rows } = await walk(alice, ACTIVITY_LIMIT_MAX, { prefix: '?actorType=generator' });

    assert.deepEqual(ids(rows), expected, `the filter returned ${ids(rows).join(', ')}`);
    for (const row of rows) assert.equal(row.actorType, 'generator');
  });

  test('?changeType=deleted is only the deletions', async () => {
    const expected = await allActivityIds(alice.workspaceId, { changeType: 'deleted' });
    assert.ok(expected.length >= 1, 'premise: alice deleted an entity');

    const { rows } = await walk(alice, ACTIVITY_LIMIT_MAX, { prefix: '?changeType=deleted' });

    assert.deepEqual(ids(rows), expected, `the filter returned ${ids(rows).join(', ')}`);
    for (const row of rows) assert.equal(row.changeType, 'deleted');
    assert.ok(rows.some(r => String(r.entityId) === deletedEntityId), 'the deleted fixture entity should be in it');
  });

  test('both filters together intersect rather than replace one another', async () => {
    const expected = await allActivityIds(alice.workspaceId, { actorType: 'generator', changeType: 'updated' });
    assert.equal(expected.length, 1, `premise: one generated update, got ${expected.length}`);

    const body = await pageOf(alice, '?actorType=generator&changeType=updated');
    assert.deepEqual(ids(body.items), expected);
  });

  test('a filter value the enum does not have is no filter, not a refusal and not a query the caller wrote', async () => {
    const expected = await allActivityIds(alice.workspaceId);
    const queries = [
      '?actorType=robot',
      '?actorType=',
      '?actorType%5B%24ne%5D=user',
      '?actorType=user&actorType=generator',
      '?changeType=renamed',
      '?changeType%5B%24ne%5D=created',
      '?changeType=created&changeType=deleted',
    ];

    for (const query of queries) {
      const body = await pageOf(alice, `${query}&limit=${ACTIVITY_LIMIT_MAX}`);
      assert.deepEqual(ids(body.items), expected.slice(0, ACTIVITY_LIMIT_MAX), `${query} was read as a filter`);
    }
  });
});

describe('GET /activity is one workspace at a time', () => {
  test("a member of two workspaces reads each one's own trail and never the other's", async () => {
    const aliceIds = new Set(await allActivityIds(alice.workspaceId));
    const bobIds = new Set(await allActivityIds(bob.workspaceId));
    assert.ok(bobIds.size >= 1, "premise: bob should have a trail of his own");

    // His default: his own workspace, the oldest he owns.
    const own = await pageOf(bob, `?limit=${ACTIVITY_LIMIT_MAX}`);
    assert.ok(ids(own.items).every(id => bobIds.has(id)), `alice's trail leaked into bob's own workspace: ${ids(own.items).join(', ')}`);
    assert.ok(!ids(own.items).some(id => aliceIds.has(id)), "bob's feed carried one of alice's rows");

    const select = await bob.agent.post(`/workspaces/${alice.workspaceId}/select`);
    assert.equal(select.status, 200, `POST /workspaces/:id/select answered ${select.status}: ${JSON.stringify(select.body).slice(0, 200)}`);
    log('light', `bob selected alice's workspace ${alice.workspaceId} (source: POST /workspaces/:id/select)`);

    const shared = await pageOf(bob, `?limit=${ACTIVITY_LIMIT_MAX}`);
    assert.ok(shared.items.length >= 1, "selecting alice's workspace should answer her trail");
    assert.ok(ids(shared.items).every(id => aliceIds.has(id)), `a foreign row answered from alice's workspace: ${ids(shared.items).join(', ')}`);
    assert.ok(!ids(shared.items).some(id => bobIds.has(id)), "bob's own rows leaked into alice's feed");
  });

  test("a cursor naming another workspace's entry pages the caller's own rows and none of theirs", async () => {
    // A foreign entry planted at the very top of the id order: paging below it
    // covers alice's whole trail, and would cover bob's rows too if the
    // workspace clause were ever lost.
    const planted = await ChangeLog.create({
      _id: new mongoose.Types.ObjectId('ffffffffffffffffffffffff'),
      workspaceId: bob.workspaceId,
      entityId: new mongoose.Types.ObjectId(),
      entityTitle: "Bob's Newest",
      changeType: 'created',
      actorType: 'user',
      actorLabel: bob.email,
    });

    const body = await pageOf(alice, pageQuery(ACTIVITY_LIMIT_MAX, String(planted._id)));
    const expected = (await allActivityIds(alice.workspaceId)).filter(id => id < String(planted._id));

    assert.deepEqual(ids(body.items), expected, "a foreign cursor should page alice's own rows");
    assert.ok(!ids(body.items).some(id => id === String(planted._id)), "the foreign row was served");
  });

  test("an after below everything the caller has yields an empty page", async () => {
    const planted = await ChangeLog.create({
      _id: new mongoose.Types.ObjectId('000000000000000000000001'),
      workspaceId: bob.workspaceId,
      entityId: new mongoose.Types.ObjectId(),
      entityTitle: "Bob's Oldest",
      changeType: 'created',
      actorType: 'user',
      actorLabel: bob.email,
    });

    const body = await pageOf(alice, pageQuery(ACTIVITY_LIMIT_MAX, String(planted._id)));

    assert.deepEqual(body.items, [], `paging below the whole trail returned ${JSON.stringify(ids(body.items))}`);
    assert.equal(body.nextAfter, null);
  });
});

describe('GET /activity is a read every role can make', () => {
  test('a viewer reads the whole trail, not an empty one', async () => {
    // The role sweep in tests/http/writeRole.test.js pins that the status is
    // the owner's; what it cannot pin is that a collaborator sees the content,
    // which is the point of the feature for a collaborator.
    const expected = await allActivityIds(alice.workspaceId);
    const body = await pageOf(viewer, `?limit=${ACTIVITY_LIMIT_MAX}`);

    assert.deepEqual(ids(body.items), expected.slice(0, ACTIVITY_LIMIT_MAX), 'a viewer should read the same trail the owner does');
    assert.ok(body.items.some(r => r.actorLabel === alice.email), `the viewer should see who made each change: ${JSON.stringify(body.items.slice(0, 2))}`);
  });

  test("a viewer's filters work the same way", async () => {
    const expected = await allActivityIds(alice.workspaceId, { changeType: 'deleted' });
    const body = await pageOf(viewer, `?changeType=deleted&limit=${ACTIVITY_LIMIT_MAX}`);

    assert.deepEqual(ids(body.items), expected);
  });
});
