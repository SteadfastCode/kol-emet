/**
 * HTTP tests for `POST /entities/bulk-category` (KOL-196) — moving a named set
 * of entities onto one entity type in a single request.
 *
 * The entity-first companion of `POST /tags/bulk`, one field over, and the one
 * Phase 6 made unavoidable: entity types are per-workspace now, so a type added
 * to a workspace that already holds three hundred entities leaves every one of
 * them on the type it was created with, and before this route the only way to
 * move them was to open each detail panel and change its category one at a
 * time. `tests/http/tags.test.js`'s bulk group is this suite's template; what
 * is asserted here is what is particular to a category write:
 *
 *   **The registry is the gate, and it is the same gate a single write goes
 *   through.** `Entity.category` has no enum any more — the EntityType registry
 *   is the only check (`lib/entityTypeRegistry.js`) — and a bulk write that
 *   skipped it could plant a name on three hundred rows that no single `PUT`
 *   would accept on one, which the pills, the pickers and the rename cascade
 *   all then have to live with. A name the workspace has no type for is 400,
 *   before anything is written; a name *another* workspace has a type for is
 *   the same 400, because a registry is per tenant.
 *
 *   **One `ChangeLog` row and one `entity:updated` frame per *moved* entity,
 *   and none at all for one already on that type.** A route that ran its
 *   `updateMany` over every named id would answer 200 with the right categories
 *   while bumping `updatedAt` and writing history for entities it did not
 *   change — and the rows it wrote would claim a move that never happened. The
 *   per-entity row is also what makes a bulk re-type roll back one entity at a
 *   time through `/entities/:id/rollback/:logId`, rather than needing a
 *   rollback of its own.
 *
 *   **Tenancy, from the caller's direction.** The ids come from the client, so
 *   a well-formed id naming another tenant's entity is the normal hostile case:
 *   it must land in `notFound` with that entity untouched, and never be
 *   confirmed to exist.
 *
 *   **The role gate.** `/entities` is mounted behind `requireWriteRole`, so a
 *   viewer is 403 and writes nothing — the property the sidebar's picker relies
 *   on when it keeps the ticks after a refusal.
 *
 *   **The cap**, 200 named ids, refused 400 naming both the count and the cap.
 *
 * Falsification: drop `workspaceId` from the `updateMany` filter and the
 * cross-tenant case fails; scope that write to every named id instead of the
 * changed ones and the `unchanged` cases fail; drop the `isRegisteredCategory`
 * check and the unregistered-name cases fail; make the changelog
 * fire-and-forget and the per-entity counts go flaky-to-zero.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_BULK_CATEGORY_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture document, naming the request that created it
 *             and the workspace it landed in
 *   normal  — light, plus every bulk request with its status and body
 *   verbose — normal, plus every entity's category after each operation
 */

import { describe, test, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';

import bcrypt from 'bcrypt';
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
import Entity from '../../src/models/Entity.js';
import EntityType from '../../src/models/EntityType.js';
import ChangeLog from '../../src/models/ChangeLog.js';

// The environment has to be in place before src/app.js is imported — same
// reasoning as tests/http/tags.test.js, hence the dynamic import below.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Unset on purpose: every request here authenticates with a session cookie, so
// a stray Authorization header must not be able to satisfy requireAuth.
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.ENTITY_BULK_LOG_LEVEL ??= 'off';
process.env.ENTITY_LIST_LOG_LEVEL ??= 'off';
process.env.ENTITY_TYPE_LOG_LEVEL ??= 'off';
process.env.CHANGELOG_LOG_LEVEL ??= 'off';
process.env.SSE_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
// The same module instance the app broadcasts through — one process, one
// client map — so a listener registered here receives the route's real frames.
const { addClient, removeClient } = await import('../../src/lib/broadcaster.js');
const { MAX_BULK_IDS } = await import('../../src/routes/entities.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_BULK_CATEGORY_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/bulkCategory:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

/**
 * Alice's three entities, across two of her registry's types, so a move has
 * something to move *from* and something already where it is being sent.
 */
const ENGINE    = { title: 'The Engine',    category: 'Worlds',     summary: 'Pulls the rest',     tags: ['train'] };
const CABOOSE   = { title: 'The Caboose',   category: 'Worlds',     summary: 'Brings up the rear', tags: ['train'] };
const CONDUCTOR = { title: 'The Conductor', category: 'Characters', summary: 'Punches tickets',    tags: ['crew'] };

/** Bob's row, for the cross-tenant case. */
const BOB_ENTITY = { title: "Bob's Engine", category: 'Worlds', summary: 'Another workspace entirely', tags: [] };

let app;
let alice;
let bob;
let viewer;

/**
 * Registers a user through the real endpoint and reads back the ids
 * registration created, so the fixture asserts on what the API actually did.
 * Registration also seeds the workspace's entity types, which is what makes
 * "Worlds" and "Characters" below registered names rather than the
 * pre-registry fallback.
 */
async function registerUser(email) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD });
  assert.equal(res.status, 201, `POST /auth/register (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  const user = await User.findOne({ email }).select('_id').lean();
  assert.ok(user, `registration should have created a User for ${email}`);
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id').lean();
  assert.ok(workspace, `registration should have created a workspace for ${email}`);

  const types = await EntityType.countDocuments({ workspaceId: workspace._id });
  assert.ok(types > 0, `registration should have seeded ${email}'s entity type registry — these tests are about that registry being the gate`);

  log('light', `registered ${email} (source: POST /auth/register) → user ${user._id}, workspace ${workspace._id} with ${types} entity type(s)`);
  return { agent, email, userId: String(user._id), workspaceId: String(workspace._id) };
}

/** A signed-in user whose only membership is `role` in `workspaceId`. */
async function addMember(email, workspaceId, role) {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const user = await User.create({ email, passwordHash });
  await Workspace.updateOne({ _id: workspaceId }, { $push: { members: { userId: user._id, role } } });

  const agent = originAgent(app);
  const res = await agent.post('/auth/login').send({ email, password: PASSWORD });
  assert.equal(res.status, 200, `POST /auth/login (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  log('light', `added ${email} to workspace ${workspaceId} as ${role} (source: direct User.create + $push, signed in via POST /auth/login)`);
  return { agent, email, role, userId: String(user._id), workspaceId: String(workspaceId) };
}

/** POSTs an entity as `who` and returns the created document. */
async function createEntity(who, body) {
  const res = await who.agent.post('/entities').send(body);
  assert.equal(res.status, 201, `POST /entities as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(String(res.body.workspaceId), who.workspaceId, `${who.email}'s entity must land in their own workspace`);
  log('light', `created entity ${res.body._id} "${res.body.title}" on "${res.body.category}" (source: POST /entities as ${who.email})`);
  return res.body;
}

/** `{ title: category }` for every entity in `who`'s workspace, straight from the database. */
async function categoriesByTitle(who) {
  const docs = await Entity.find({ workspaceId: who.workspaceId }).select('title category').lean();
  const map = Object.fromEntries(docs.map(d => [d.title, d.category]));
  log('verbose', `${who.email}'s categories: ${JSON.stringify(map)}`);
  return map;
}

/** `{ title: _id }` for every entity in `who`'s workspace, straight from the database. */
async function idsByTitle(who) {
  const docs = await Entity.find({ workspaceId: who.workspaceId }).select('title').lean();
  return Object.fromEntries(docs.map(d => [d.title, String(d._id)]));
}

/** The 'updated' ChangeLog entries in `who`'s workspace, by entity title. */
async function updateLogTitles(who) {
  const docs = await ChangeLog.find({ workspaceId: who.workspaceId, changeType: 'updated' })
    .select('entityTitle')
    .lean();
  return docs.map(d => d.entityTitle).sort();
}

const moveAs = (who, body) => who.agent.post('/entities/bulk-category').send(body);

function logged(res, what) {
  log('normal', `${what} → ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/**
 * A listener in `who`'s workspace, collecting the `entity:updated` frames it
 * receives. The returned `clientId` is what a browser echoes back as
 * `X-SSE-Client-Id`; the fixtures' own `entity:created` frames are written
 * fire-and-forget by `POST /entities` and can land at any moment, which is why
 * only one event name is ever counted.
 */
let listeners = [];
let listenerCounter = 0;

function listen(label, who) {
  const received = [];
  const clientId = `${label}-${(listenerCounter += 1)}`;
  const added = addClient(
    clientId,
    { write: (chunk) => received.push(/^event: (.*)$/m.exec(chunk)?.[1] ?? null) },
    who.workspaceId,
    { userId: who.userId },
  );
  assert.ok(added.accepted, `the broadcaster refused a listener for ${label}: ${JSON.stringify(added)}`);
  listeners.push(clientId);
  return { clientId, updates: () => received.filter((e) => e === 'entity:updated') };
}

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('bulkcat-alice@example.test');
  bob = await registerUser('bulkcat-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  // A third member of *alice's* workspace, marked `viewer`: the role gate at
  // the mount (requireWriteRole, KOL-103) is what has to refuse the write, and
  // it can only be exercised by a member who is in the workspace and may not
  // write in it.
  viewer = await addMember('bulkcat-viewer@example.test', alice.workspaceId, 'viewer');
});

// Every test rewrites the same categories, so the entities and the audit trail
// are rebuilt per test; the accounts, their workspaces and their registries are
// not. The fixtures' own 'created' entries are not waited for or cleared — POST
// /entities logs those fire-and-forget, so they can land at any moment — which
// is why every assertion below counts 'updated' entries only.
beforeEach(async () => {
  await Entity.deleteMany({});
  await ChangeLog.deleteMany({});
  for (const body of [ENGINE, CABOOSE, CONDUCTOR]) await createEntity(alice, body);
  await createEntity(bob, BOB_ENTITY);
});

afterEach(() => {
  for (const clientId of listeners) removeClient(clientId);
  listeners = [];
});

after(async () => {
  await db.disconnect();
});

describe('POST /entities/bulk-category', () => {
  test('moves the named entities onto the type: one ChangeLog row and one frame each', async () => {
    const ids = await idsByTitle(alice);
    const other = listen('alice-second-tab', alice);

    const res = logged(await moveAs(alice, {
      entityIds: [ids['The Engine'], ids['The Caboose']],
      category: 'Organizations',
    }), 'POST /entities/bulk-category {category: Organizations} × 2');

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.category, 'Organizations');
    assert.equal(res.body.updated.length, 2, 'both moved');
    assert.deepEqual(res.body.unchanged, []);
    assert.deepEqual(res.body.notFound, []);

    assert.deepEqual(await categoriesByTitle(alice), {
      'The Engine':    'Organizations',
      'The Caboose':   'Organizations',
      'The Conductor': 'Characters',
    });

    // No wait, no retry: the route awaits the trail, so it exists by now.
    assert.deepEqual(await updateLogTitles(alice), ['The Caboose', 'The Engine']);
    assert.equal(
      await ChangeLog.countDocuments({ workspaceId: alice.workspaceId, changeType: 'updated' }),
      2,
      'exactly one entry per moved entity, as a single edit writes',
    );
    assert.equal(other.updates().length, 2, 'one entity:updated frame per moved entity');

    const entry = await ChangeLog.findOne({ workspaceId: alice.workspaceId, changeType: 'updated', entityTitle: 'The Caboose' }).lean();
    assert.deepEqual(entry.changes.fieldsChanged, ['category'], 'the diff should name the field that moved');
    assert.equal(entry.snapshot.category, 'Worlds', 'the snapshot is what a rollback restores');
    assert.equal(entry.actorLabel, alice.email, 'the session user is the actor, per requireActor');
  });

  test('the response carries each moved entity as it now is, so the caller can repaint without a refetch', async () => {
    const ids = await idsByTitle(alice);

    const res = await moveAs(alice, { entityIds: [ids['The Caboose']], category: 'Timeline' });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [updated] = res.body.updated;
    assert.equal(String(updated._id), ids['The Caboose']);
    assert.equal(updated.title, 'The Caboose');
    assert.equal(updated.category, 'Timeline', 'the category the row now has, not the one it was sent from');
    assert.deepEqual(updated.tags, ['train'], 'and nothing else about it moved');
  });

  test('an entity already on that type is reported unchanged, and writes no row and no frame', async () => {
    const ids = await idsByTitle(alice);
    const other = listen('alice-second-tab', alice);
    const before = await Entity.findById(ids['The Caboose']).select('updatedAt').lean();

    const res = logged(await moveAs(alice, {
      entityIds: [ids['The Caboose'], ids['The Conductor']],
      category: 'Worlds',
    }), 'POST /entities/bulk-category {category: Worlds} over one entity already on it');

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.unchanged, [ids['The Caboose']], 'it was already on "Worlds"');
    assert.deepEqual(res.body.updated.map((e) => String(e._id)), [ids['The Conductor']]);

    assert.deepEqual(await updateLogTitles(alice), ['The Conductor'], 'no history for the entity that did not move');
    assert.equal(other.updates().length, 1, 'and no frame for it either');

    const after = await Entity.findById(ids['The Caboose']).select('updatedAt').lean();
    assert.equal(
      after.updatedAt.getTime(), before.updatedAt.getTime(),
      'an unchanged entity is not even touched — a route that ran its updateMany over every named id would bump this',
    );
  });

  test('a re-press of the same write is free: nothing changes and nothing is written', async () => {
    const ids = await idsByTitle(alice);
    const body = { entityIds: [ids['The Engine'], ids['The Caboose']], category: 'Timeline' };

    await moveAs(alice, body);
    await ChangeLog.deleteMany({});
    const other = listen('alice-second-tab', alice);

    const again = logged(await moveAs(alice, body), 'POST /entities/bulk-category, a second time');

    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(again.body.updated, []);
    assert.deepEqual(again.body.unchanged.sort(), [ids['The Engine'], ids['The Caboose']].sort());
    assert.equal(await ChangeLog.countDocuments({ changeType: 'updated' }), 0);
    assert.equal(other.updates().length, 0);
  });

  test('a category the workspace has no type for is 400 and writes nothing', async () => {
    const ids = await idsByTitle(alice);
    const other = listen('alice-second-tab', alice);

    const res = logged(await moveAs(alice, {
      entityIds: [ids['The Caboose']],
      category: 'Starships',
    }), 'POST /entities/bulk-category {category: Starships}');

    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.category, 'Starships');
    assert.match(res.body.error, /Starships/);
    assert.deepEqual((await categoriesByTitle(alice))['The Caboose'], 'Worlds', 'nothing may have moved');
    assert.equal(await ChangeLog.countDocuments({ changeType: 'updated' }), 0);
    assert.equal(other.updates().length, 0);
  });

  test('a bulk write cannot do what a single write refuses', async () => {
    const ids = await idsByTitle(alice);

    // The same name through the single-entity route, which is checked by
    // `categoryValidator` on the schema. Both must refuse it, or the bulk route
    // is a way around the registry.
    const single = await alice.agent.put(`/entities/${ids['The Caboose']}`).send({ category: 'Starships' });
    assert.equal(single.status, 400, `PUT /entities/:id should refuse it too: ${JSON.stringify(single.body)}`);

    const bulk = await moveAs(alice, { entityIds: [ids['The Caboose']], category: 'Starships' });
    assert.equal(bulk.status, 400, JSON.stringify(bulk.body));
  });

  test("a type only *another* workspace has is refused: a registry is per tenant", async () => {
    const ids = await idsByTitle(alice);

    // Bob adds a type alice has never had. Her write must still be refused —
    // isRegisteredCategory reads the *caller's* workspace, not any workspace.
    const created = await bob.agent.post('/entity-types').send({ name: 'Rolling Stock' });
    assert.equal(created.status, 201, `bob should be able to add a type: ${JSON.stringify(created.body)}`);

    const res = logged(await moveAs(alice, {
      entityIds: [ids['The Caboose']],
      category: 'Rolling Stock',
    }), "POST /entities/bulk-category naming a type only bob has");

    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal((await categoriesByTitle(alice))['The Caboose'], 'Worlds');

    // And bob, who does have it, is allowed it — so the refusal above is about
    // the registry and not about the name.
    const bobIds = await idsByTitle(bob);
    const his = await moveAs(bob, { entityIds: [bobIds["Bob's Engine"]], category: 'Rolling Stock' });
    assert.equal(his.status, 200, JSON.stringify(his.body));
    assert.equal((await categoriesByTitle(bob))["Bob's Engine"], 'Rolling Stock');

    await EntityType.deleteOne({ workspaceId: bob.workspaceId, name: 'Rolling Stock' });
  });

  test('an id from another workspace lands in notFound and that entity is untouched', async () => {
    const aliceIds = await idsByTitle(alice);
    const bobIds = await idsByTitle(bob);

    const res = logged(await moveAs(alice, {
      entityIds: [aliceIds['The Caboose'], bobIds["Bob's Engine"]],
      category: 'Timeline',
    }), "POST /entities/bulk-category naming one of bob's entities");

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.notFound, [bobIds["Bob's Engine"]], "bob's entity is not in alice's workspace");
    assert.deepEqual(res.body.updated.map((e) => String(e._id)), [aliceIds['The Caboose']]);

    assert.deepEqual(await categoriesByTitle(bob), { "Bob's Engine": 'Worlds' }, "bob's row must be exactly as it was");
    assert.equal(
      await ChangeLog.countDocuments({ workspaceId: bob.workspaceId, changeType: 'updated' }), 0,
      "nothing should be logged in bob's workspace",
    );
  });

  test('an id nobody owns is notFound too, and the rest of the batch still lands', async () => {
    const ids = await idsByTitle(alice);
    const ghost = String(new mongoose.Types.ObjectId());

    const res = await moveAs(alice, { entityIds: [ids['The Caboose'], ghost], category: 'Timeline' });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.notFound, [ghost]);
    assert.equal((await categoriesByTitle(alice))['The Caboose'], 'Timeline');
  });

  test('a viewer is 403 and changes nothing', async () => {
    const ids = await idsByTitle(alice);

    const res = logged(await moveAs(viewer, {
      entityIds: [ids['The Caboose']],
      category: 'Timeline',
    }), 'POST /entities/bulk-category as a viewer');

    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.error, 'NOT_WORKSPACE_EDITOR');
    assert.equal((await categoriesByTitle(alice))['The Caboose'], 'Worlds');
    assert.equal(await ChangeLog.countDocuments({ changeType: 'updated' }), 0);
  });

  test('a signed-out caller is 401', async () => {
    const ids = await idsByTitle(alice);

    const res = await request(app)
      .post('/entities/bulk-category')
      .send({ entityIds: [ids['The Caboose']], category: 'Timeline' });

    assert.equal(res.status, 401, JSON.stringify(res.body));
    assert.equal((await categoriesByTitle(alice))['The Caboose'], 'Worlds');
  });

  test(`${MAX_BULK_IDS} ids is allowed and ${MAX_BULK_IDS + 1} is 400, naming the cap and the count`, async () => {
    const workspaceId = new mongoose.Types.ObjectId(alice.workspaceId);
    const now = new Date();
    // Straight through the driver: MAX_BULK_IDS + 1 POSTs would make this suite
    // minutes long, and what is under test is the route's bound, not the
    // create path these documents would take through it.
    await Entity.collection.insertMany(
      Array.from({ length: MAX_BULK_IDS + 1 }, (_, i) => ({
        title: `Bulk ${i}`, category: 'Worlds', summary: '', tags: [],
        blocks: [], relationships: [], open_questions: [],
        workspaceId, createdAt: now, updatedAt: now,
      })),
    );
    const all = (await Entity.find({ workspaceId, title: /^Bulk / }).select('_id').lean()).map((d) => String(d._id));
    assert.equal(all.length, MAX_BULK_IDS + 1);

    const over = logged(await moveAs(alice, { entityIds: all, category: 'Timeline' }), 'POST /entities/bulk-category past the cap');
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.match(over.body.error, new RegExp(String(MAX_BULK_IDS + 1)), `the refusal should name the count: ${over.body.error}`);
    assert.match(over.body.error, new RegExp(String(MAX_BULK_IDS)), `and the cap: ${over.body.error}`);
    assert.equal(over.body.named, MAX_BULK_IDS + 1);
    assert.equal(over.body.limit, MAX_BULK_IDS);
    assert.equal(await Entity.countDocuments({ workspaceId, category: 'Timeline' }), 0, 'a refused write writes nothing');
    assert.equal(await ChangeLog.countDocuments({ changeType: 'updated' }), 0);

    const at = await moveAs(alice, { entityIds: all.slice(0, MAX_BULK_IDS), category: 'Timeline' });
    assert.equal(at.status, 200, JSON.stringify(at.body));
    assert.equal(at.body.updated.length, MAX_BULK_IDS);
    assert.equal(
      await ChangeLog.countDocuments({ workspaceId, changeType: 'updated' }), MAX_BULK_IDS,
      'one entry per moved entity, still, at the cap',
    );
  });

  test('an id sent twice is one entity, one row and one frame', async () => {
    const ids = await idsByTitle(alice);
    const other = listen('alice-second-tab', alice);

    const res = await moveAs(alice, {
      entityIds: [ids['The Conductor'], ids['The Conductor']],
      category: 'Timeline',
    });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.updated.length, 1);
    assert.equal(await ChangeLog.countDocuments({ workspaceId: alice.workspaceId, changeType: 'updated' }), 1);
    assert.equal(other.updates().length, 1);
  });

  test('the writing tab is left out of its own frames, like every other write here', async () => {
    const ids = await idsByTitle(alice);
    const mine = listen('alice-writing-tab', alice);
    const other = listen('alice-second-tab', alice);
    const elsewhere = listen('bob-tab', bob);

    const res = await alice.agent
      .post('/entities/bulk-category')
      .set('X-SSE-Client-Id', mine.clientId)
      .send({ entityIds: [ids['The Conductor']], category: 'Timeline' });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(mine.updates().length, 0, 'it already has the response');
    assert.equal(other.updates().length, 1);
    assert.equal(elsewhere.updates().length, 0, 'and no tab in another workspace hears anything');
  });

  test('the category is trimmed, as `to` is on PUT /tags/:tag', async () => {
    const ids = await idsByTitle(alice);

    const res = await moveAs(alice, { entityIds: [ids['The Caboose']], category: '  Timeline  ' });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.category, 'Timeline');
    assert.equal((await categoriesByTitle(alice))['The Caboose'], 'Timeline', 'stored untrimmed nowhere');
  });

  test('a malformed body is 400 rather than a 500', async () => {
    const ids = await idsByTitle(alice);
    const id = ids['The Caboose'];

    const bodies = [
      {},                                                   // nothing at all
      { category: 'Timeline' },                             // no entityIds
      { entityIds: id, category: 'Timeline' },              // a bare string, not an array
      { entityIds: { 0: id }, category: 'Timeline' },       // an object posing as one
      { entityIds: [], category: 'Timeline' },              // named no entity
      { entityIds: [id] },                                  // no category
      { entityIds: [id], category: '' },                    // a blank one
      { entityIds: [id], category: '   ' },                 // blank once trimmed
      { entityIds: [id], category: 7 },                     // not a string
      { entityIds: [id], category: ['Timeline'] },          // an array
      { entityIds: [id], category: null },                  // null
      { entityIds: [id], category: 'Nope' },                // not a type in this workspace
      { entityIds: [id, 'not-an-id'], category: 'Timeline' }, // a malformed id
      { entityIds: [id, 7], category: 'Timeline' },         // an id that is not a string
    ];

    for (const body of bodies) {
      const res = logged(await moveAs(alice, body), `POST /entities/bulk-category ${JSON.stringify(body)}`);
      assert.equal(res.status, 400, `${JSON.stringify(body)} should be refused with 400: ${res.status} ${JSON.stringify(res.body)}`);
      assert.ok(res.body.error, `every refusal should say what was wrong: ${JSON.stringify(res.body)}`);
    }

    assert.equal((await categoriesByTitle(alice))['The Caboose'], 'Worlds');
    assert.equal(await ChangeLog.countDocuments({ changeType: 'updated' }), 0);
  });

  test('a malformed id is INVALID_ID, not a CastError turned into a 500', async () => {
    const ids = await idsByTitle(alice);

    const res = await moveAs(alice, { entityIds: [ids['The Caboose'], 'nope'], category: 'Timeline' });

    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error, 'INVALID_ID');
    assert.equal(res.body.param, 'entityIds');
  });

  test('each moved entity rolls back on its own, from its own entry', async () => {
    const ids = await idsByTitle(alice);

    await moveAs(alice, { entityIds: [ids['The Engine'], ids['The Caboose']], category: 'Timeline' });

    const entry = await ChangeLog
      .findOne({ workspaceId: alice.workspaceId, changeType: 'updated', entityTitle: 'The Caboose' })
      .lean();
    assert.ok(entry, 'the bulk write should have left The Caboose an entry of its own');

    const res = await alice.agent.post(`/entities/${ids['The Caboose']}/rollback/${entry._id}`).send({});
    assert.equal(res.status, 200, `rollback failed: ${JSON.stringify(res.body)}`);

    assert.deepEqual(await categoriesByTitle(alice), {
      'The Engine':    'Timeline',
      'The Caboose':   'Worlds',
      'The Conductor': 'Characters',
    }, 'one entity went back and the other stayed where the bulk write put it');
  });
});
