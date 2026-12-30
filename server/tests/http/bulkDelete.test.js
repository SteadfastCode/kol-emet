/**
 * HTTP tests for `POST /entities/bulk-delete` (KOL-202) — removing a named set
 * of entities in a single request.
 *
 * The verb the selection bar was missing. The ticks could already tag
 * (`POST /tags/bulk`, KOL-192) and re-type (`POST /entities/bulk-category`,
 * KOL-196) a dozen entities at once, and the fifty a bad import left behind
 * could still only be removed by opening and deleting each one.
 * `tests/http/bulkCategory.test.js` is this suite's template — the shared
 * properties are asserted here again rather than assumed, since they are the
 * route's contract and not the template's — and what is particular to a delete
 * is:
 *
 *   **One `ChangeLog` row and one `entity:deleted` frame per deleted entity,
 *   written before the response.** On a re-type those rows are a history; here
 *   they are the only way back. Each carries the snapshot Recently deleted
 *   (`GET /deleted`, KOL-060) restores from, so a route that wrote one row for
 *   the batch — or ran a single `deleteMany` and wrote none — would be the one
 *   unrecoverable write in the product. The last case below deletes two
 *   entities and puts *each* back from its own row, which is the property the
 *   confirmation in the sidebar is allowed to rely on.
 *
 *   **The relationship-group prune, exactly as a single delete runs it.** Both
 *   routes share one body (`afterEntityDeleted` in routes/entities.js), so a
 *   group left with fewer than two entity members is deleted and its
 *   back-reference pulled from the entities that remain, while a group left
 *   with two is kept. A second delete path that skipped this would leave groups
 *   pointing at documents that no longer exist.
 *
 *   **No `unchanged`.** A re-type of an entity already on that type is a no-op
 *   worth reporting; a delete of an entity that is already gone is `notFound`,
 *   which the same read produces. Hence `{ deleted, notFound }`.
 *
 *   **Tenancy, from the caller's direction.** The ids come from the client, so
 *   a well-formed id naming another tenant's entity is the normal hostile case:
 *   it must land in `notFound` with that entity *and that workspace's history*
 *   untouched, and never be confirmed to exist.
 *
 *   **The role gate.** `/entities` is mounted behind `requireWriteRole`, so a
 *   viewer is 403 and deletes nothing — the property the bar relies on when it
 *   keeps the ticks after a refusal. A signed-out caller is 401.
 *
 *   **The cap**, 200 named ids, refused 400 naming both the count and the cap.
 *
 * Falsification: drop `workspaceId` from the delete filter and the cross-tenant
 * case fails; replace the per-entity deletes with one `deleteMany` and both the
 * changelog counts and the group-prune cases fail; make the changelog
 * fire-and-forget and the row counts go flaky-to-zero; drop the de-duplication
 * and the doubled-id case reports two deletes for one entity.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_BULK_DELETE_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture document, naming the request that created it
 *             and the workspace it landed in
 *   normal  — light, plus every bulk request with its status and body
 *   verbose — normal, plus which entities are still live after each operation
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
import RelationshipGroup from '../../src/models/RelationshipGroup.js';
import ChangeLog from '../../src/models/ChangeLog.js';

// The environment has to be in place before src/app.js is imported — same
// reasoning as tests/http/bulkCategory.test.js, hence the dynamic import below.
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
process.env.RELATIONSHIP_EVENT_LOG_LEVEL ??= 'off';
process.env.SSE_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
// The same module instance the app broadcasts through — one process, one
// client map — so a listener registered here receives the route's real frames.
const { addClient, removeClient } = await import('../../src/lib/broadcaster.js');
const { MAX_BULK_IDS } = await import('../../src/routes/entities.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_BULK_DELETE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/bulkDelete:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

/** Alice's four entities: three to delete from and one to leave alone. */
const ENGINE    = { title: 'The Engine',    category: 'Worlds',     summary: 'Pulls the rest',     tags: ['train'] };
const CABOOSE   = { title: 'The Caboose',   category: 'Worlds',     summary: 'Brings up the rear', tags: ['train'] };
const CONDUCTOR = { title: 'The Conductor', category: 'Characters', summary: 'Punches tickets',    tags: ['crew'] };
const STOKER    = { title: 'The Stoker',    category: 'Characters', summary: 'Feeds the fire',     tags: ['crew'] };

/** Bob's row, for the cross-tenant case. */
const BOB_ENTITY = { title: "Bob's Engine", category: 'Worlds', summary: 'Another workspace entirely', tags: [] };

let app;
let alice;
let bob;
let viewer;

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
  log('light', `created entity ${res.body._id} "${res.body.title}" (source: POST /entities as ${who.email})`);
  return res.body;
}

/** The titles still live in `who`'s workspace, sorted, straight from the database. */
async function liveTitles(who) {
  const docs = await Entity.find({ workspaceId: who.workspaceId }).select('title').lean();
  const titles = docs.map(d => d.title).sort();
  log('verbose', `${who.email}'s live entities: ${titles.join(', ') || '(none)'}`);
  return titles;
}

/** `{ title: _id }` for every entity in `who`'s workspace, straight from the database. */
async function idsByTitle(who) {
  const docs = await Entity.find({ workspaceId: who.workspaceId }).select('title').lean();
  return Object.fromEntries(docs.map(d => [d.title, String(d._id)]));
}

/** The 'deleted' ChangeLog entries in `who`'s workspace, by entity title. */
async function deleteLogTitles(who) {
  const docs = await ChangeLog.find({ workspaceId: who.workspaceId, changeType: 'deleted' })
    .select('entityTitle')
    .lean();
  return docs.map(d => d.entityTitle).sort();
}

const deleteAs = (who, body) => who.agent.post('/entities/bulk-delete').send(body);

function logged(res, what) {
  log('normal', `${what} → ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/**
 * A listener in `who`'s workspace, collecting the `entity:deleted` frames it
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
  return { clientId, deletes: () => received.filter((e) => e === 'entity:deleted') };
}

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('bulkdel-alice@example.test');
  bob = await registerUser('bulkdel-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  // A third member of *alice's* workspace, marked `viewer`: the role gate at
  // the mount (requireWriteRole, KOL-103) is what has to refuse the write, and
  // it can only be exercised by a member who is in the workspace and may not
  // write in it.
  viewer = await addMember('bulkdel-viewer@example.test', alice.workspaceId, 'viewer');
});

// Every test deletes from the same set, so the entities, their groups and the
// audit trail are rebuilt per test; the accounts and their workspaces are not.
// The fixtures' own 'created' entries are not waited for or cleared — POST
// /entities logs those fire-and-forget, so they can land at any moment — which
// is why every assertion below counts 'deleted' entries only.
beforeEach(async () => {
  await Entity.deleteMany({});
  await RelationshipGroup.deleteMany({});
  await ChangeLog.deleteMany({});
  for (const body of [ENGINE, CABOOSE, CONDUCTOR, STOKER]) await createEntity(alice, body);
  await createEntity(bob, BOB_ENTITY);
});

afterEach(() => {
  for (const clientId of listeners) removeClient(clientId);
  listeners = [];
});

after(async () => {
  await db.disconnect();
});

describe('POST /entities/bulk-delete', () => {
  test('deletes the named entities: one ChangeLog row and one frame each', async () => {
    const ids = await idsByTitle(alice);
    const other = listen('alice-second-tab', alice);

    const res = logged(await deleteAs(alice, {
      entityIds: [ids['The Engine'], ids['The Caboose']],
    }), 'POST /entities/bulk-delete × 2');

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.deleted.sort(), [ids['The Engine'], ids['The Caboose']].sort());
    assert.deepEqual(res.body.notFound, []);

    assert.deepEqual(await liveTitles(alice), ['The Conductor', 'The Stoker'], 'and nothing else went');

    // No wait, no retry: the route awaits the trail, so it exists by now.
    assert.deepEqual(await deleteLogTitles(alice), ['The Caboose', 'The Engine']);
    assert.equal(
      await ChangeLog.countDocuments({ workspaceId: alice.workspaceId, changeType: 'deleted' }),
      2,
      'exactly one entry per deleted entity, as a single delete writes',
    );
    assert.equal(other.deletes().length, 2, 'one entity:deleted frame per deleted entity');

    const entry = await ChangeLog.findOne({ workspaceId: alice.workspaceId, changeType: 'deleted', entityTitle: 'The Caboose' }).lean();
    assert.equal(entry.snapshot.title, 'The Caboose', 'the snapshot is what Recently deleted restores');
    assert.equal(entry.snapshot.category, 'Worlds');
    assert.deepEqual(entry.snapshot.tags, ['train']);
    assert.equal(entry.actorLabel, alice.email, 'the session user is the actor, per requireActor');
  });

  test('the deleting tab is left out of its own frames, like every other write here', async () => {
    const ids = await idsByTitle(alice);
    const mine = listen('alice-deleting-tab', alice);
    const other = listen('alice-second-tab', alice);
    const elsewhere = listen('bob-tab', bob);

    const res = await alice.agent
      .post('/entities/bulk-delete')
      .set('X-SSE-Client-Id', mine.clientId)
      .send({ entityIds: [ids['The Conductor']] });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(mine.deletes().length, 0, 'it already has the response');
    assert.equal(other.deletes().length, 1);
    assert.equal(elsewhere.deletes().length, 0, 'and no tab in another workspace hears anything');
  });

  test("an id from another workspace lands in notFound, and that workspace's row and history are untouched", async () => {
    const aliceIds = await idsByTitle(alice);
    const bobIds = await idsByTitle(bob);

    const res = logged(await deleteAs(alice, {
      entityIds: [aliceIds['The Caboose'], bobIds["Bob's Engine"]],
    }), "POST /entities/bulk-delete naming one of bob's entities");

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.notFound, [bobIds["Bob's Engine"]], "bob's entity is not in alice's workspace");
    assert.deepEqual(res.body.deleted, [aliceIds['The Caboose']]);

    assert.deepEqual(await liveTitles(bob), ["Bob's Engine"], "bob's row must be exactly as it was");
    assert.equal(
      await ChangeLog.countDocuments({ workspaceId: bob.workspaceId, changeType: 'deleted' }), 0,
      "nothing should be logged in bob's workspace",
    );
  });

  test('an id nobody owns is notFound too, and the rest of the batch still lands', async () => {
    const ids = await idsByTitle(alice);
    const ghost = String(new mongoose.Types.ObjectId());

    const res = await deleteAs(alice, { entityIds: [ids['The Caboose'], ghost] });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.notFound, [ghost]);
    assert.deepEqual(res.body.deleted, [ids['The Caboose']]);
    assert.deepEqual(await liveTitles(alice), ['The Conductor', 'The Engine', 'The Stoker']);
  });

  test('a viewer is 403 and deletes nothing', async () => {
    const ids = await idsByTitle(alice);

    const res = logged(await deleteAs(viewer, {
      entityIds: [ids['The Caboose']],
    }), 'POST /entities/bulk-delete as a viewer');

    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.error, 'NOT_WORKSPACE_EDITOR');
    assert.deepEqual(await liveTitles(alice), ['The Caboose', 'The Conductor', 'The Engine', 'The Stoker']);
    assert.equal(await ChangeLog.countDocuments({ changeType: 'deleted' }), 0);
  });

  test('a signed-out caller is 401', async () => {
    const ids = await idsByTitle(alice);

    const res = await request(app)
      .post('/entities/bulk-delete')
      .send({ entityIds: [ids['The Caboose']] });

    assert.equal(res.status, 401, JSON.stringify(res.body));
    assert.deepEqual(await liveTitles(alice), ['The Caboose', 'The Conductor', 'The Engine', 'The Stoker']);
    assert.equal(await ChangeLog.countDocuments({ changeType: 'deleted' }), 0);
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

    const over = logged(await deleteAs(alice, { entityIds: all }), 'POST /entities/bulk-delete past the cap');
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.match(over.body.error, new RegExp(String(MAX_BULK_IDS + 1)), `the refusal should name the count: ${over.body.error}`);
    assert.match(over.body.error, new RegExp(String(MAX_BULK_IDS)), `and the cap: ${over.body.error}`);
    assert.equal(over.body.named, MAX_BULK_IDS + 1);
    assert.equal(over.body.limit, MAX_BULK_IDS);
    assert.equal(await Entity.countDocuments({ workspaceId, title: /^Bulk / }), MAX_BULK_IDS + 1, 'a refused write deletes nothing');
    assert.equal(await ChangeLog.countDocuments({ changeType: 'deleted' }), 0);

    const at = await deleteAs(alice, { entityIds: all.slice(0, MAX_BULK_IDS) });
    assert.equal(at.status, 200, JSON.stringify(at.body));
    assert.equal(at.body.deleted.length, MAX_BULK_IDS);
    assert.equal(await Entity.countDocuments({ workspaceId, title: /^Bulk / }), 1, 'the one id that was not named is still there');
    assert.equal(
      await ChangeLog.countDocuments({ workspaceId, changeType: 'deleted' }), MAX_BULK_IDS,
      'one entry per deleted entity, still, at the cap',
    );
  });

  test('an id sent twice is one entity, one row and one frame', async () => {
    const ids = await idsByTitle(alice);
    const other = listen('alice-second-tab', alice);

    const res = await deleteAs(alice, {
      entityIds: [ids['The Conductor'], ids['The Conductor']],
    });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.deleted, [ids['The Conductor']], 'counted once, not twice');
    assert.deepEqual(res.body.notFound, [], 'and the second copy is not a miss either');
    assert.equal(await ChangeLog.countDocuments({ workspaceId: alice.workspaceId, changeType: 'deleted' }), 1);
    assert.equal(other.deletes().length, 1);
  });

  test('a group left with one entity member is deleted and its back-reference pulled; one left with two is kept', async () => {
    const ids = await idsByTitle(alice);

    // A pair — it loses one member and so falls below two entity members.
    const pair = await alice.agent.post('/relationship-groups').send({
      label: 'Coupled to',
      members: [{ entityId: ids['The Engine'] }, { entityId: ids['The Caboose'] }],
    });
    assert.equal(pair.status, 201, `POST /relationship-groups failed: ${JSON.stringify(pair.body)}`);

    // A trio — it loses one member and still has two, so it stays.
    const trio = await alice.agent.post('/relationship-groups').send({
      label: 'Crew of',
      members: [{ entityId: ids['The Engine'] }, { entityId: ids['The Conductor'] }, { entityId: ids['The Stoker'] }],
    });
    assert.equal(trio.status, 201, `POST /relationship-groups failed: ${JSON.stringify(trio.body)}`);

    const res = logged(await deleteAs(alice, { entityIds: [ids['The Engine']] }), 'POST /entities/bulk-delete over a group member');
    assert.equal(res.status, 200, JSON.stringify(res.body));

    // The pair is gone, and the entity it left behind no longer points at it.
    assert.equal(await RelationshipGroup.countDocuments({ _id: pair.body._id }), 0, 'a group left with one entity member is deleted');
    const caboose = await Entity.findById(ids['The Caboose']).select('relationships').lean();
    assert.deepEqual(
      caboose.relationships.map(String), [],
      'and its back-reference is pulled — a dangling id here is what the prune exists to prevent',
    );

    // The trio is kept, with the deleted member pruned out of its members.
    const kept = await RelationshipGroup.findById(trio.body._id).lean();
    assert.ok(kept, 'a group left with two entity members is kept');
    assert.deepEqual(
      kept.members.map((m) => String(m.refId)).sort(),
      [ids['The Conductor'], ids['The Stoker']].sort(),
      'with the deleted entity pruned out of it',
    );
    const conductor = await Entity.findById(ids['The Conductor']).select('relationships').lean();
    assert.deepEqual(conductor.relationships.map(String), [String(trio.body._id)], 'and the kept group is still back-referenced');
  });

  test('each deleted entity is still restorable from its own row afterwards', async () => {
    const ids = await idsByTitle(alice);

    const res = await deleteAs(alice, { entityIds: [ids['The Engine'], ids['The Caboose']] });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    // Recently deleted is the surface: it lists an entry per deleted entity.
    const deleted = await alice.agent.get('/deleted');
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const rows = deleted.body.filter((d) => ['The Engine', 'The Caboose'].includes(d.entityTitle));
    assert.equal(rows.length, 2, `both should be offered back: ${JSON.stringify(deleted.body)}`);

    // And each goes back on its own, from its own row — not as a batch.
    for (const row of rows) {
      const back = await alice.agent.post(`/entities/${row.entityId}/rollback/${row._id}`).send({});
      assert.equal(back.status, 201, `restoring "${row.entityTitle}" failed: ${JSON.stringify(back.body)}`);
      assert.equal(back.body.title, row.entityTitle);
      assert.equal(String(back.body._id), String(row.entityId), 'restored at its own id, as a single delete restores');
    }

    assert.deepEqual(await liveTitles(alice), ['The Caboose', 'The Conductor', 'The Engine', 'The Stoker']);
  });

  test('a malformed body is 400 rather than a 500, and deletes nothing', async () => {
    const ids = await idsByTitle(alice);
    const id = ids['The Caboose'];

    const bodies = [
      {},                                // nothing at all
      { entityIds: id },                 // a bare string, not an array
      { entityIds: { 0: id } },          // an object posing as one
      { entityIds: [] },                 // named no entity
      { entityIds: null },               // null
      { entityIds: [id, 'not-an-id'] },  // a malformed id
      { entityIds: [id, 7] },            // an id that is not a string
      { entityIds: [id, null] },         // nor is null
    ];

    for (const body of bodies) {
      const res = logged(await deleteAs(alice, body), `POST /entities/bulk-delete ${JSON.stringify(body)}`);
      assert.equal(res.status, 400, `${JSON.stringify(body)} should be refused with 400: ${res.status} ${JSON.stringify(res.body)}`);
      assert.ok(res.body.error, `every refusal should say what was wrong: ${JSON.stringify(res.body)}`);
    }

    assert.deepEqual(await liveTitles(alice), ['The Caboose', 'The Conductor', 'The Engine', 'The Stoker']);
    assert.equal(await ChangeLog.countDocuments({ changeType: 'deleted' }), 0);
  });

  test('a malformed id is INVALID_ID, not a CastError turned into a 500', async () => {
    const ids = await idsByTitle(alice);

    const res = await deleteAs(alice, { entityIds: [ids['The Caboose'], 'nope'] });

    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error, 'INVALID_ID');
    assert.equal(res.body.param, 'entityIds');
    assert.deepEqual(await liveTitles(alice), ['The Caboose', 'The Conductor', 'The Engine', 'The Stoker']);
  });
});
