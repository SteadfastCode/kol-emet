/**
 * The entity-type registry (Phase 6) across real accounts.
 *
 * Same harness and reasoning as tenancy.test.js: `createApp()` over supertest,
 * real `POST /auth/register` — so the six default types arrive through the real
 * `seedWorkspace` — and real mongod. The registry is tenant content like any
 * other: a foreign id is 404, never 403, and every type the fixture creates is
 * checked for its owner's workspace id. That write-side check is what goes red
 * if the mount loses `resolveWorkspace` (reads fail closed; creates would stamp
 * null). As in that file, the catch-all changelog mount already sets
 * `req.workspaceId` for every later mount, so falsifying by hand means taking
 * the middleware off both.
 *
 * Types are referenced by *name* from `Entity.category` and from a relationship
 * type's source/target category, and the registry must not drift from either
 * (src/lib/entityTypeRegistry.js, src/routes/entityTypes.js): an entity or
 * relationship type cannot name a type its workspace lacks, a type something
 * uses cannot be deleted, and renaming one carries the new name to everything
 * that used the old. With the Entity enum gone (Phase 6 step 2), the registry
 * is the only gate, so any name a type is given is one an entity can use.
 *
 * The last group covers what a rename *leaves behind* (KOL-151), which for six
 * months was nothing: three unbounded `updateMany`s, no `ChangeLog` and no
 * broadcast. A rename is the largest single write the product can make to a
 * workspace's entities, so what is asserted there is the shape KOL-053 settled
 * for the same problem on the same documents (tests/http/tags.test.js):
 *
 *   **One `ChangeLog` entry per moved entity, written before the response**, so
 *   a rename is as reversible as the single edit it replaces — the count is
 *   asserted exactly, because a route that logged once for the whole cascade,
 *   or not at all, would still answer 200 with the right categories. Each entry
 *   pairs the old category with the new, is readable through
 *   `GET /entities/:id/history`, and its snapshot really does put the category
 *   back.
 *
 *   **The bound.** Past `MAX_AFFECTED` moved entities the rename is 413 naming
 *   the count and the limit, and writes nothing at all — not the type, not an
 *   entity, not a changelog row, not the icon in the same body.
 *
 *   **The frames.** One `entity:updated` per moved entity (the logger's own)
 *   plus one `entity-type:updated` for the type, both workspace-scoped and
 *   both excluding the tab that asked. Without the second one the other tab
 *   went on rendering a pill no entity carried any more.
 *
 * The group after it covers what a **create and a delete** now leave behind
 * (KOL-158): one frame each, on the same terms, and *no* frame from any of the
 * three refusals — the duplicate name, the in-use count, the workspace's last
 * type. KOL-151 left those two writes unbroadcast because neither can strand a
 * name a tab is filtering on; that stopped being the whole story once the
 * registry got a screen a user adds and removes types from
 * (`client/src/components/EntityTypeSettings.vue`), since the browser loads the
 * registry once on mount and nothing else fetches it.
 *
 * Falsification for that group: drop `logEach` and the per-entity counts go to
 * zero; make it fire-and-forget and they go flaky; drop the `movedBy` bound and
 * the 413 case fails; drop `broadcastTypeRenamed` and the frame cases fail with
 * no type frame; drop `excludeClientId` and the writing tab receives its own
 * write; drop `workspaceId` from either broadcast and every frame case fails,
 * since the broadcaster then delivers to nobody.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_ENTITY_TYPES_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture document: the request that created it and
 *             the workspace it landed in
 *   normal  — light, plus each cross-tenant probe and refused write, with the
 *             status it got back
 *   verbose — normal, plus the names returned by every list read
 */

import { describe, test, before, beforeEach, after, afterEach } from 'node:test';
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
import EntityType from '../../src/models/EntityType.js';
import Entity from '../../src/models/Entity.js';
import RelationshipType from '../../src/models/RelationshipType.js';
import RelationshipGroup from '../../src/models/RelationshipGroup.js';
import OpenQuestion from '../../src/models/OpenQuestion.js';
import ChangeLog from '../../src/models/ChangeLog.js';
import { CATEGORIES } from '../../src/config/categories.js';
import { seedEntityTypes } from '../../src/lib/workspaceSeeder.js';

// Environment before src/app.js is imported, for the reasons in tenancy.test.js.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
// The origin the guard compares a session write's Origin header against;
// originAgent() above sends it. See tests/helpers/origin.js.
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.CHANGELOG_LOG_LEVEL ??= 'off';
// The rename group below drives real broadcasts; this narrates every one of
// them, which is readable when a frame is being chased and noise here.
process.env.SSE_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
const { MAX_AFFECTED } = await import('../../src/routes/entityTypes.js');
// The same module instance the app broadcasts through — one process, one client
// map — so a connection registered here really is a listener on the route's
// fan-out, as tests/http/relationshipEvents.test.js explains at more length.
const { addClient, removeClient } = await import('../../src/lib/broadcaster.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_ENTITY_TYPES_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/entityTypes:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

let app;
let alice;
let bob;

/** One of alice's types, marked in before(), for bob to probe. */
let aliceSecret;

/** Registers `email`, naming `template` in the body when one is given. */
async function registerUser(email, template) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD, ...(template && { template }) });
  assert.equal(res.status, 201, `POST /auth/register (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  const user = await User.findOne({ email }).select('_id').lean();
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id').lean();
  assert.ok(workspace, `registration should have created a workspace for ${email}`);

  log('light', `registered ${email} (source: POST /auth/register, template ${template ? `"${template}"` : 'not named'}) → workspace ${workspace._id} (source: Workspace.members.userId lookup)`);
  return { agent, email, workspaceId: String(workspace._id) };
}

/** POSTs a type as `who`, asserts it landed in their workspace, returns it. */
async function createType(who, body) {
  const res = await who.agent.post('/entity-types').send(body);
  assert.equal(res.status, 201, `POST /entity-types as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(String(res.body.workspaceId), who.workspaceId, `${who.email}'s type must land in their own workspace`);
  log('light', `created entity type ${res.body._id} "${res.body.name}" (source: POST /entity-types as ${who.email}) in workspace ${res.body.workspaceId}`);
  return res.body;
}

/** Deletes one of `who`'s types by name, asserting it was unused and went. */
async function deleteType(who, name) {
  const type = await typeNamed(who, name);
  const res = await who.agent.delete(`/entity-types/${type._id}`);
  assert.equal(res.status, 204, `DELETE "${name}" as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  log('light', `deleted entity type ${type._id} "${name}" (source: DELETE /entity-types as ${who.email})`);
  return type;
}

/** GETs `who`'s registry, logging the names at the 'verbose' tier. */
async function listTypes(who, query = {}) {
  const res = await who.agent.get('/entity-types').query(query);
  assert.equal(res.status, 200, `GET /entity-types as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.ok(Array.isArray(res.body), 'GET /entity-types should return an array');
  log('verbose', `GET /entity-types${query.q ? `?q=${query.q}` : ''} as ${who.email} → ${res.body.map(t => t.name).join(', ') || '(none)'}`);
  return res.body;
}

async function typeNamed(who, name) {
  const type = (await listTypes(who)).find(t => t.name === name);
  assert.ok(type, `${who.email} should have a "${name}" type`);
  return type;
}

/** POSTs an entity as `who` and returns the response, whatever its status. */
async function postEntity(who, category, title = `${who.email} ${category}`) {
  const res = await who.agent.post('/entities').send({ title, category, summary: 'fixture' });
  log('normal', `${who.email} POST /entities category "${category}" → ${res.status}${res.status === 201 ? '' : ` ${JSON.stringify(res.body)}`}`);
  return res;
}

/** Logs a probe or refused write and its answer at the 'normal' tier. */
function probed(who, what, res) {
  log('normal', `${who.email} ${what} → ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/**
 * ─── Listening to the fan-out ───────────────────────────────────────────────
 * Shared by the two frame groups at the bottom — the rename's (KOL-151) and the
 * create's and delete's (KOL-158) — because both ask the same question of the
 * same broadcaster: which clients received the frame, and which did not.
 */

/** Every client registered by the current test, dropped in afterEach. */
let connected = [];
let clientCounter = 0;

/** One SSE frame as the broadcaster wrote it. */
function parseFrame(chunk) {
  const event = /^event: (.*)$/m.exec(chunk)?.[1] ?? null;
  const raw = /^data: (.*)$/m.exec(chunk)?.[1] ?? null;
  let data = null;
  try { data = raw === null ? null : JSON.parse(raw); } catch { data = raw; }
  return { event, data };
}

/**
 * A listener in `who`'s workspace, collecting what it receives. The returned
 * `clientId` is what a browser would echo back as `X-SSE-Client-Id`.
 *
 * `named` reads one frame name only, never "received nothing at all": the
 * fixture entities are created through `POST /entities`, which logs and
 * broadcasts `entity:created` fire-and-forget, so one of those can still land
 * at any point after.
 */
function listen(label, who) {
  const received = [];
  const clientId = `${label}-${(clientCounter += 1)}`;
  const added = addClient(clientId, { write: (chunk) => received.push(parseFrame(chunk)) },
    who.workspaceId, { userId: who.userId });
  assert.ok(added.accepted, `the broadcaster refused a listener for ${label}: ${JSON.stringify(added)}`);
  connected.push(clientId);
  log('normal', `listening as ${clientId} in workspace ${who.workspaceId} (source: addClient)`);
  return {
    clientId,
    named: (event) => {
      const frames = received.filter(f => f.event === event);
      for (const frame of frames) log('verbose', `${clientId} received ${frame.event}: ${JSON.stringify(frame.data)}`);
      return frames;
    },
  };
}

/** Reads back the user id `listen` needs to register a listener for `who`. */
async function withUserId(who) {
  who.userId = String((await User.findOne({ email: who.email }).select('_id').lean())._id);
  return who;
}

// Every listener any test opened, whichever group it was in. Harmless for the
// groups that open none.
afterEach(() => {
  for (const clientId of connected) removeClient(clientId);
  connected = [];
});

before(async () => {
  await db.connect();
  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('alice@example.test');
  bob   = await registerUser('bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');

  const lore = await typeNamed(alice, 'Lore & Mechanics');
  const marked = await alice.agent.put(`/entity-types/${lore._id}`).send({ icon: '🔒' });
  assert.equal(marked.status, 200, JSON.stringify(marked.body));
  aliceSecret = marked.body;
  log('light', `marked alice's entity type ${aliceSecret._id} "${aliceSecret.name}" (source: PUT /entity-types as ${alice.email})`);
});

after(async () => { await db.disconnect(); });

describe('seeding', () => {
  test('registration gives each workspace the six current categories, in order, with their colours', async () => {
    for (const who of [alice, bob]) {
      const seeded = (await listTypes(who)).filter(t => CATEGORIES.includes(t.name));

      assert.deepEqual(seeded.map(t => t.name), CATEGORIES, `${who.email}'s registry must match the built-in categories, in their order`);
      assert.deepEqual(seeded.map(t => t.order), [0, 1, 2, 3, 4, 5]);
      for (const t of seeded) assert.equal(String(t.workspaceId), who.workspaceId, `seeded "${t.name}" must be in ${who.email}'s workspace`);
    }

    const characters = await typeNamed(alice, 'Characters');
    assert.deepEqual(characters.color, { bg: '#B5D4F4', text: '#0C447C' }, "the client's pill colours must carry over");
    assert.equal(characters.icon, null);

    const aliceIds = new Set((await listTypes(alice)).map(t => String(t._id)));
    assert.ok((await listTypes(bob)).every(t => !aliceIds.has(String(t._id))), 'each workspace gets its own rows, not shared ones');
  });

  test('registering with the software-architecture template seeds its five types, in order, with their own colours, and its relationship vocabulary', async () => {
    const architect = await registerUser('architect@example.test', 'software-architecture');

    const types = await listTypes(architect);
    assert.deepEqual(types.map(t => t.name), ['Service', 'Data Store', 'API', 'Team', 'External Dependency'], 'exactly the five types, in order — none of the worldbuilding six');
    assert.deepEqual(types.map(t => t.order), [0, 1, 2, 3, 4]);
    for (const t of types) {
      assert.equal(String(t.workspaceId), architect.workspaceId, `seeded "${t.name}" must be in architect's workspace`);
      assert.match(t.color?.bg ?? '', /^#[0-9A-F]{6}$/i, `"${t.name}" needs a background colour`);
      assert.match(t.color?.text ?? '', /^#[0-9A-F]{6}$/i, `"${t.name}" needs a text colour`);
    }
    const pair = t => `${t.color.bg}/${t.color.text}`.toUpperCase();
    assert.equal(new Set(types.map(pair)).size, types.length, 'no two of the five share a colour pair');
    const worldbuildingPairs = new Set((await listTypes(alice)).map(pair));
    assert.ok(types.every(t => !worldbuildingPairs.has(pair(t))), 'none reuses a worldbuilding colour pair');

    const vocabulary = await architect.agent.get('/relationship-types');
    assert.equal(vocabulary.status, 200, JSON.stringify(vocabulary.body));
    log('verbose', `GET /relationship-types as ${architect.email} → ${vocabulary.body.map(t => `${t.name} (${t.scope})`).join(', ')}`);
    const named = scope => vocabulary.body.filter(t => t.scope === scope).map(t => t.name).sort();
    assert.deepEqual(named('group'), ['Calls', 'Depends on', 'Exposes', 'Owned by']);
    for (const role of ['Dependent', 'Dependency', 'Owner', 'Owned', 'Caller', 'Callee', 'Provider', 'Endpoint']) {
      assert.ok(named('member').includes(role), `member role "${role}" should be seeded`);
    }
    assert.ok(!vocabulary.body.some(t => t.name === 'Marriage'), 'no worldbuilding vocabulary');
    const owner = vocabulary.body.find(t => t.name === 'Owner');
    assert.deepEqual([owner.sourceCategory, owner.targetCategory], ['Team', 'Service'], 'category hints name the template\'s own types');

    // Seeding swallows its errors so registration never fails on it, so a
    // starter entity its own registry refused would leave only this to notice.
    const workspaceId = architect.workspaceId;
    const entities = await Entity.find({ workspaceId }).sort({ title: 1 }).lean();
    assert.deepEqual(entities.map(e => [e.title, e.category]), [['Example Database', 'Data Store'], ['Example Service', 'Service']]);
    const [database, service] = entities;

    const groups = await RelationshipGroup.find({ workspaceId }).lean();
    assert.equal(groups.length, 1, 'one starter relationship group');
    assert.equal(groups[0].label, 'Depends on');
    assert.deepEqual(
      groups[0].members.map(m => [String(m.refId), m.label]),
      [[String(service._id), 'Dependent'], [String(database._id), 'Dependency']],
    );

    const questions = await OpenQuestion.find({ workspaceId }).lean();
    assert.equal(questions.length, 1, 'one starter open question');
    assert.deepEqual(questions[0].entry_ids.map(String), [String(service._id)]);
    log('light', `software-architecture seed checked in workspace ${workspaceId} (source: POST /auth/register as ${architect.email}): ${types.length} types, ${vocabulary.body.length} relationship types, ${entities.length} entities, ${groups.length} group, ${questions.length} question`);
  });

  test('a registration that names no template still gets exactly the six worldbuilding types', async () => {
    const plain = await registerUser('no-template@example.test');

    const types = await listTypes(plain);
    assert.deepEqual(types.map(t => t.name), CATEGORIES, 'the six and nothing else');
    const vocabulary = await plain.agent.get('/relationship-types');
    assert.equal(vocabulary.status, 200, JSON.stringify(vocabulary.body));
    assert.ok(vocabulary.body.some(t => t.name === 'Marriage' && t.scope === 'group'), 'worldbuilding vocabulary');
    assert.ok(!vocabulary.body.some(t => t.name === 'Depends on'), 'no software-architecture vocabulary');
  });

  test('seedEntityTypes adds only what is missing, so a re-run never duplicates', async () => {
    // A real workspace: content written under an id with no workspace behind it
    // is discarded by the owner guard (lib/ownerGuard.js).
    const { _id: workspaceId } = await Workspace.create({ name: 'Seeding', ownerId: new mongoose.Types.ObjectId() });
    await EntityType.create({ name: 'characters', workspaceId }); // a user's own, differently cased

    const wouldAdd = await seedEntityTypes(workspaceId, undefined, { apply: false });
    assert.deepEqual(wouldAdd, CATEGORIES.slice(1), 'an existing name matches case-insensitively');
    assert.equal(await EntityType.countDocuments({ workspaceId }), 1, 'apply: false writes nothing');

    assert.deepEqual(await seedEntityTypes(workspaceId), CATEGORIES.slice(1));
    assert.deepEqual(await seedEntityTypes(workspaceId), [], 'a second run adds nothing');
    assert.equal(await EntityType.countDocuments({ workspaceId }), CATEGORIES.length);
  });
});

describe("CRUD in the caller's workspace", () => {
  test('create, read, update and delete a type', async () => {
    const created = await createType(alice, { name: '  Airships  ', icon: '🎈', color: { bg: '#111111', text: '#EEEEEE' } });
    assert.equal(created.name, 'Airships', 'the name is trimmed');
    const before = await listTypes(alice);
    assert.equal(created.order, Math.max(...before.filter(t => t._id !== created._id).map(t => t.order)) + 1,
      'with no order given, a new type goes after the last one');
    assert.equal(before.at(-1).name, 'Airships', 'the list is sorted by order');

    const put = await alice.agent.put(`/entity-types/${created._id}`).send({ name: ' Airships ', order: 99, color: { text: '#FFFFFF' } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.name, 'Airships');
    assert.equal(put.body.relabelled, undefined, 'resending the current name is not a rename');
    assert.equal(put.body.order, 99);
    assert.deepEqual(put.body.color, { bg: '#111111', text: '#FFFFFF' }, 'a partial colour update keeps the other half');
    assert.equal(put.body.icon, '🎈', 'fields not in the body are untouched');

    const gone = await deleteType(alice, 'Airships');
    assert.ok(!(await listTypes(alice)).some(t => t._id === gone._id), 'a deleted type is no longer listed');
    assert.equal((await alice.agent.delete(`/entity-types/${gone._id}`)).status, 404, 'a second delete finds nothing');
  });

  test('names are unique per workspace, case-insensitively', async () => {
    const dup = probed(alice, 'POST /entity-types "characters"', await alice.agent.post('/entity-types').send({ name: 'characters' }));
    assert.equal(dup.status, 409);
    assert.equal(dup.body.existing.name, 'Characters');

    const openQuestions = await typeNamed(alice, 'Open Questions');
    const rename = probed(alice, 'PUT rename onto "worlds"', await alice.agent.put(`/entity-types/${openQuestions._id}`).send({ name: 'worlds' }));
    assert.equal(rename.status, 409);
    assert.equal((await typeNamed(alice, 'Open Questions'))._id, openQuestions._id, 'the refused rename changed nothing');
  });

  test('a name that is not a built-in category is 201, and an entity can use it at once', async () => {
    const vehicles = await createType(alice, { name: 'Vehicles' });
    assert.equal(vehicles.name, 'Vehicles');

    const entity = await postEntity(alice, 'Vehicles', 'The Night Express');
    assert.equal(entity.status, 201, JSON.stringify(entity.body));
    assert.equal(entity.body.category, 'Vehicles');

    const foreign = await postEntity(bob, 'Vehicles');
    assert.equal(foreign.status, 400, "alice's type opens the name in her workspace only");
    // The gate is the registry validator on `category`, which is what `fields`
    // names. Since KOL-075 the validator's own sentence is logged rather than
    // published — see tests/http/errorShape.test.js — so the path is what the
    // body carries, and it is the same claim: this request was refused for its
    // category and not for anything else it sent.
    assert.equal(foreign.body.error, 'VALIDATION_FAILED', JSON.stringify(foreign.body));
    assert.deepEqual(foreign.body.fields, ['category']);
  });

  test('a missing or blank name is 400', async () => {
    assert.equal((await alice.agent.post('/entity-types').send({})).status, 400);
    assert.equal((await alice.agent.post('/entity-types').send({ name: '   ' })).status, 400);
    assert.equal((await alice.agent.put(`/entity-types/${aliceSecret._id}`).send({ name: '' })).status, 400);
    assert.equal((await alice.agent.post('/entity-types').send({ name: 'Colourful', color: 'red' })).status, 400, 'color must be a { bg, text } pair');
  });

  test('?q= fuzzy-filters by name', async () => {
    const names = (await listTypes(alice, { q: 'charact' })).map(t => t.name);
    assert.ok(names.includes('Characters'));
    assert.ok(!names.includes('Timeline'));
  });
});

describe('tenancy', () => {
  test("another tenant's type is never listed", async () => {
    const ids = (await listTypes(bob)).map(t => t._id);
    assert.ok(ids.length > 0, "bob should see his own seeded types — an empty list would prove nothing");
    assert.ok(!ids.includes(aliceSecret._id), "alice's type must not be listed for bob, though he has one of the same name");
    assert.ok(!(await listTypes(bob, { q: aliceSecret.name })).some(t => t._id === aliceSecret._id), 'nor found by search');
  });

  test("a foreign type cannot be updated or deleted: 404, and nothing changes", async () => {
    const put = probed(bob, `PUT /entity-types/${aliceSecret._id}`, await bob.agent
      .put(`/entity-types/${aliceSecret._id}`)
      .send({ name: 'Timeline', icon: '💀' }));
    assert.equal(put.status, 404);
    assert.equal(put.body.name, undefined, 'no field of the foreign type may appear in the response');

    const del = probed(bob, `DELETE /entity-types/${aliceSecret._id}`, await bob.agent.delete(`/entity-types/${aliceSecret._id}`));
    assert.equal(del.status, 404);

    const survivor = await typeNamed(alice, 'Lore & Mechanics');
    assert.equal(survivor.icon, '🔒', "alice's type must survive both attempts untouched");
  });

  test('a malformed id is 404, not 400 or 500', async () => {
    assert.equal(probed(bob, 'PUT /entity-types/not-an-id', await bob.agent.put('/entity-types/not-an-id').send({ icon: 'x' })).status, 404);
    assert.equal(probed(bob, 'DELETE /entity-types/not-an-id', await bob.agent.delete('/entity-types/not-an-id')).status, 404);
  });

  test("a client-supplied workspaceId is ignored on create and update", async () => {
    const planted = await createType(bob, { name: 'Planted', workspaceId: alice.workspaceId });
    assert.ok(!(await listTypes(alice)).some(t => t._id === planted._id), "the planted type must not appear in alice's registry");

    const moved = await alice.agent.put(`/entity-types/${aliceSecret._id}`).send({ workspaceId: bob.workspaceId, order: 50 });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.order, 50, 'the rest of the update still applies');
    assert.equal(String(moved.body.workspaceId), alice.workspaceId, 'the type must not move workspaces');
  });
});

describe('the registry gates the category names data can hold', () => {
  test("an entity cannot take a category its workspace has no type for, on create or update", async () => {
    await deleteType(bob, 'Lore & Mechanics');

    const refused = await postEntity(bob, 'Lore & Mechanics');
    assert.equal(refused.status, 400);
    // `fields: ['category']` rather than the validator's sentence: see the note
    // in the previous group and tests/http/errorShape.test.js.
    assert.equal(refused.body.error, 'VALIDATION_FAILED', JSON.stringify(refused.body));
    assert.deepEqual(refused.body.fields, ['category']);
    assert.equal((await postEntity(alice, 'Lore & Mechanics')).status, 201, "alice still has the type; bob's registry must not decide for her");

    const worlds = await postEntity(bob, 'Worlds');
    assert.equal(worlds.status, 201, JSON.stringify(worlds.body));
    const moved = probed(bob, 'PUT entity onto "Lore & Mechanics"', await bob.agent
      .put(`/entities/${worlds.body._id}`)
      .send({ category: 'Lore & Mechanics' }));
    assert.equal(moved.status, 400);
    assert.equal((await bob.agent.get(`/entities/${worlds.body._id}`)).body.category, 'Worlds', 'the refused update changed nothing');

    // A rename moves the gate with it: the old name closes, the new one opens.
    const openQuestions = await typeNamed(bob, 'Open Questions');
    const rename = await bob.agent.put(`/entity-types/${openQuestions._id}`).send({ name: 'Lore & Mechanics' });
    assert.equal(rename.status, 200, JSON.stringify(rename.body));
    assert.equal(rename.body.name, 'Lore & Mechanics');
    assert.equal((await postEntity(bob, 'Lore & Mechanics')).status, 201);
    assert.equal((await postEntity(bob, 'Open Questions')).status, 400);
  });

  test('relationship types that name a type count as uses, and their categories are checked', async () => {
    // Seeded member roles like "Member" and "Leader" target Organizations; no entity does.
    const organizations = await typeNamed(alice, 'Organizations');
    const del = probed(alice, 'DELETE "Organizations"', await alice.agent.delete(`/entity-types/${organizations._id}`));
    assert.equal(del.status, 409);
    assert.equal(del.body.entities, 0);
    assert.ok(del.body.relationshipTypes > 0, `the refusal should count the relationship types: ${JSON.stringify(del.body)}`);
    assert.equal(del.body.inUse, del.body.entities + del.body.relationshipTypes);

    // bob renamed his Open Questions away above.
    const refused = probed(bob, 'POST /relationship-types targeting "Open Questions"', await bob.agent
      .post('/relationship-types')
      .send({ name: 'Witness', sourceCategory: 'Characters', targetCategory: 'Open Questions' }));
    assert.equal(refused.status, 400);

    const witness = await bob.agent.post('/relationship-types').send({ name: 'Witness', sourceCategory: 'Characters', targetCategory: 'Lore & Mechanics' });
    assert.equal(witness.status, 201, JSON.stringify(witness.body));

    const retarget = probed(bob, 'PUT relationship type onto "Open Questions"', await bob.agent
      .put(`/relationship-types/${witness.body._id}`)
      .send({ sourceCategory: 'Open Questions' }));
    assert.equal(retarget.status, 400);
    const cleared = await bob.agent.put(`/relationship-types/${witness.body._id}`).send({ sourceCategory: null });
    assert.equal(cleared.status, 200, 'null still means any type');
    assert.equal(cleared.body.sourceCategory, null);
  });

  test("a workspace's last type cannot be deleted", async () => {
    const carol = await registerUser('carol@example.test');
    // Set up in the database directly: the route would refuse most of these
    // deletes, since the starter content uses them.
    await EntityType.deleteMany({ workspaceId: carol.workspaceId, name: { $ne: 'Timeline' } });

    const timeline = await typeNamed(carol, 'Timeline');
    const del = probed(carol, 'DELETE last type "Timeline"', await carol.agent.delete(`/entity-types/${timeline._id}`));
    assert.equal(del.status, 409);
    assert.match(del.body.error, /at least one entity type/);
    assert.equal((await postEntity(carol, 'Timeline')).status, 201, 'the kept type is usable');
    assert.equal((await postEntity(carol, 'Characters')).status, 400, 'an emptied-out registry still gates');
  });
});

describe('types in use by entities', () => {
  /** Sorted string ids of `model` documents in `workspaceId` matching `filter`. */
  async function idsWhere(model, workspaceId, filter) {
    return (await model.find({ workspaceId, ...filter }).select('_id').lean()).map(d => String(d._id)).sort();
  }

  test('a rename is 200 and cascades to the entities and relationship types that named it; a delete is still 409', async () => {
    // The starter "Example Character" and most seeded member roles use Characters.
    const characters = await typeNamed(bob, 'Characters');
    const ws = bob.workspaceId;
    const entityIds = await idsWhere(Entity, ws, { category: 'Characters' });
    const sourceIds = await idsWhere(RelationshipType, ws, { sourceCategory: 'Characters' });
    const targetIds = await idsWhere(RelationshipType, ws, { targetCategory: 'Characters' });
    assert.ok(entityIds.length && sourceIds.length && targetIds.length,
      `the type must be in use on every path the cascade covers, or this proves nothing: ${entityIds.length}/${sourceIds.length}/${targetIds.length}`);
    const aliceBefore = {
      entities: await idsWhere(Entity, alice.workspaceId, { category: 'Characters' }),
      sources: await idsWhere(RelationshipType, alice.workspaceId, { sourceCategory: 'Characters' }),
    };
    assert.ok(aliceBefore.entities.length, 'alice uses a "Characters" of her own, so a leak across workspaces would show');

    const rename = probed(bob, 'PUT rename in-use "Characters" → "People"', await bob.agent
      .put(`/entity-types/${characters._id}`)
      .send({ name: 'People' }));
    assert.equal(rename.status, 200, JSON.stringify(rename.body));
    assert.equal(rename.body.name, 'People');
    assert.deepEqual(rename.body.relabelled,
      { entities: entityIds.length, sourceCategories: sourceIds.length, targetCategories: targetIds.length },
      'the response counts what moved');

    assert.deepEqual(await idsWhere(Entity, ws, { category: 'People' }), entityIds, 'exactly the entities that named the type moved');
    assert.deepEqual(await idsWhere(RelationshipType, ws, { sourceCategory: 'People' }), sourceIds);
    assert.deepEqual(await idsWhere(RelationshipType, ws, { targetCategory: 'People' }), targetIds);
    assert.equal(await Entity.countDocuments({ workspaceId: ws, category: 'Characters' }), 0, 'nothing is left on the old name');
    assert.equal(await RelationshipType.countDocuments({ workspaceId: ws, $or: [{ sourceCategory: 'Characters' }, { targetCategory: 'Characters' }] }), 0);

    assert.deepEqual(await idsWhere(Entity, alice.workspaceId, { category: 'Characters' }), aliceBefore.entities, "alice's entities are untouched");
    assert.deepEqual(await idsWhere(RelationshipType, alice.workspaceId, { sourceCategory: 'Characters' }), aliceBefore.sources, "alice's relationship types are untouched");

    // Read back through the API, and still writable under the new name.
    assert.equal((await bob.agent.get(`/entities/${entityIds[0]}`)).body.category, 'People');
    const edit = await bob.agent.put(`/entities/${entityIds[0]}`).send({ category: 'People', summary: 'renamed type' });
    assert.equal(edit.status, 200, `a relabelled entity must pass validation: ${JSON.stringify(edit.body)}`);
    assert.equal((await postEntity(bob, 'Characters')).status, 400, 'the old name is closed');

    // Case alone is a rename too: entities store the name as spelled.
    const recased = await bob.agent.put(`/entity-types/${characters._id}`).send({ name: 'PEOPLE' });
    assert.equal(recased.status, 200, JSON.stringify(recased.body));
    assert.equal(recased.body.relabelled.entities, entityIds.length);
    assert.equal((await bob.agent.get(`/entities/${entityIds[0]}`)).body.category, 'PEOPLE');

    const del = probed(bob, 'DELETE in-use "PEOPLE"', await bob.agent.delete(`/entity-types/${characters._id}`));
    assert.equal(del.status, 409);
    assert.ok(del.body.entities >= 1, `the refusal should say how many entities use the type: ${JSON.stringify(del.body)}`);

    const restyle = await bob.agent.put(`/entity-types/${characters._id}`).send({ name: 'PEOPLE', icon: '👤' });
    assert.equal(restyle.status, 200, 'resending the current name is not a rename');
    assert.equal(restyle.body.icon, '👤');
    assert.equal(restyle.body.relabelled, undefined);
  });

  test("use is counted in the caller's workspace only — and a deleted type stays unusable", async () => {
    assert.equal((await postEntity(bob, 'Timeline', "Bob's Epoch")).status, 201);

    const bobTimeline = await typeNamed(bob, 'Timeline');
    assert.equal(probed(bob, 'DELETE in-use "Timeline"', await bob.agent.delete(`/entity-types/${bobTimeline._id}`)).status, 409);

    // alice has no Timeline entity; bob's must not block her.
    await deleteType(alice, 'Timeline');

    // The drift this guards against: a deleted type must not come back through an entity.
    assert.equal((await postEntity(bob, 'Timeline', "Bob's Second Epoch")).status, 201, 'bob still has it');
    assert.equal((await postEntity(alice, 'Timeline')).status, 400, 'alice deleted Timeline, so her entities cannot use it');
  });
});

describe("a rename's audit trail and frames (KOL-151)", () => {
  /** Fresh accounts: the groups above rename bob's types out from under him. */
  let renamer;
  let stranger;

  /** Three entities on one type, and a fourth on another that must not move. */
  const MOVED = ['The Conductor', 'The Stoker', 'The Signaller'];
  const STAYS = 'The Yard';

  /** The 'updated' entries in `renamer`'s workspace, by entity title, sorted. */
  async function updatedTitles() {
    const docs = await ChangeLog.find({ workspaceId: renamer.workspaceId, changeType: 'updated' })
      .select('entityTitle').lean();
    return docs.map(d => d.entityTitle).sort();
  }

  /** PUTs a rename as `renamer`, optionally echoing a client id. */
  function rename(typeId, body, clientId = null) {
    const req = renamer.agent.put(`/entity-types/${typeId}`);
    if (clientId) req.set('X-SSE-Client-Id', clientId);
    return req.send(body);
  }

  before(async () => {
    // registerUser reads the workspace back but not the user; a listener the
    // broadcaster will count needs the id, which `withUserId` reads.
    renamer = await withUserId(await registerUser('renamer@example.test'));
    stranger = await withUserId(await registerUser('rename-stranger@example.test'));
    assert.notEqual(renamer.workspaceId, stranger.workspaceId);
  });

  // The whole point of these cases is a count, so the registry, the entities
  // and the audit trail are all rebuilt per test — each of these tests renames
  // a type out from under the next one, which is exactly the drift the route
  // exists to cascade. The two accounts and their workspaces are not rebuilt,
  // and the starter content the template seeded is cleared with the rest, so
  // every count below is of fixtures this group made.
  //
  // The seeded relationship vocabulary goes too: a relationship type's
  // source/target category moves in the same cascade, and the group above
  // already asserts that half. Clearing it keeps `relabelled`'s two other
  // counts at zero here, so what these cases read is the entity half.
  beforeEach(async () => {
    await Entity.deleteMany({ workspaceId: renamer.workspaceId });
    await RelationshipType.deleteMany({ workspaceId: renamer.workspaceId });
    await EntityType.deleteMany({ workspaceId: renamer.workspaceId });
    await seedEntityTypes(renamer.workspaceId);
    await ChangeLog.deleteMany({ workspaceId: renamer.workspaceId });
    for (const title of MOVED) {
      assert.equal((await postEntity(renamer, 'Characters', title)).status, 201);
    }
    assert.equal((await postEntity(renamer, 'Worlds', STAYS)).status, 201);
  });

  test('writes one ChangeLog entry per moved entity, pairing the old category with the new', async () => {
    const characters = await typeNamed(renamer, 'Characters');

    const res = probed(renamer, 'PUT rename "Characters" → "People"', await rename(characters._id, { name: 'People' }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.relabelled.entities, MOVED.length);

    // No wait and no retry: the route awaits the trail, so it exists by now.
    assert.deepEqual(await updatedTitles(), [...MOVED].sort(),
      'one entry per moved entity, and none for the entity on another type');

    for (const title of MOVED) {
      const entry = await ChangeLog.findOne({
        workspaceId: renamer.workspaceId, changeType: 'updated', entityTitle: title,
      }).lean();
      assert.deepEqual(entry.changes.fieldsChanged, ['category'], `${title}: the diff should name the field that moved`);
      assert.equal(entry.snapshot.category, 'Characters', `${title}: the snapshot holds the name as it was spelled`);
      assert.equal(entry.actorLabel, renamer.email, 'the session user is the actor, per requireActor');
      assert.equal(entry.actorType, 'user');
    }

    const stayed = await Entity.findOne({ workspaceId: renamer.workspaceId, title: STAYS }).lean();
    assert.equal(stayed.category, 'Worlds', 'an entity on another type is untouched');
  });

  test("the entry is readable through GET /entities/:id/history, and its snapshot puts the category back", async () => {
    const characters = await typeNamed(renamer, 'Characters');
    const conductor = await Entity.findOne({ workspaceId: renamer.workspaceId, title: MOVED[0] }).select('_id').lean();

    assert.equal((await rename(characters._id, { name: 'People' })).status, 200);

    const history = await renamer.agent.get(`/entities/${conductor._id}/history`);
    assert.equal(history.status, 200, JSON.stringify(history.body));
    const entry = history.body.find(e => e.changeType === 'updated');
    assert.ok(entry, `the rename must appear in the entity's own history: ${JSON.stringify(history.body.map(e => e.changeType))}`);
    assert.deepEqual(entry.changes.fieldsChanged, ['category']);
    assert.equal(entry.snapshot.category, 'Characters');
    // The old name is gone from the registry, so the history route flags the
    // entry ahead of the click, exactly as it does for any stale snapshot.
    assert.equal(entry.snapshotCategoryMissing, true,
      'the page should mark a snapshot naming a type the workspace no longer has');

    // And the rollback asks rather than failing — the KOL-059 contract, which
    // this trail now reaches: 409 naming the type that is gone.
    const refused = probed(renamer, `POST rollback to "Characters"`,
      await renamer.agent.post(`/entities/${conductor._id}/rollback/${entry._id}`));
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.snapshotCategory, 'Characters');
    assert.ok(refused.body.availableCategories.includes('People'));

    // Give the workspace a "Characters" again and the same entry restores the
    // category it recorded, with no choice needed.
    await createType(renamer, { name: 'Characters' });
    const rolled = probed(renamer, 'POST rollback once "Characters" exists again',
      await renamer.agent.post(`/entities/${conductor._id}/rollback/${entry._id}`));
    assert.equal(rolled.status, 200, JSON.stringify(rolled.body));
    assert.equal(rolled.body.category, 'Characters', 'the snapshot is what puts the category back');
    assert.equal((await Entity.findById(conductor._id).lean()).category, 'Characters');
  });

  test(`a rename moving more than ${MAX_AFFECTED} entities is 413, and writes nothing at all`, async () => {
    const timeline = await typeNamed(renamer, 'Timeline');
    // Straight through the driver: MAX_AFFECTED + 1 POSTs would make this suite
    // minutes long, and what is under test is the route's count.
    const now = new Date();
    await Entity.collection.insertMany(
      Array.from({ length: MAX_AFFECTED + 1 }, (_, i) => ({
        title: `Epoch ${i}`, category: 'Timeline', summary: '', tags: [],
        blocks: [], relationships: [], open_questions: [],
        workspaceId: new mongoose.Types.ObjectId(renamer.workspaceId), createdAt: now, updatedAt: now,
      })),
    );
    log('light', `seeded ${MAX_AFFECTED + 1} entities on "Timeline" (source: Entity.collection.insertMany, bypassing the route)`);
    await ChangeLog.deleteMany({ workspaceId: renamer.workspaceId });
    const other = listen('renamer/other-tab', renamer);

    // An icon rides along in the same body: a 413 means nothing happened.
    const res = probed(renamer, 'PUT rename "Timeline" past the bound',
      await rename(timeline._id, { name: 'Epochs', icon: '🕰️' }));

    assert.equal(res.status, 413, JSON.stringify(res.body));
    assert.equal(res.body.affected, MAX_AFFECTED + 1);
    assert.equal(res.body.limit, MAX_AFFECTED);
    assert.match(res.body.error, new RegExp(String(MAX_AFFECTED + 1)), `the refusal should name the count: ${res.body.error}`);
    assert.match(res.body.error, new RegExp(String(MAX_AFFECTED)), `and the limit: ${res.body.error}`);

    const after = await EntityType.findById(timeline._id).lean();
    assert.equal(after.name, 'Timeline', 'the type keeps its name');
    assert.equal(after.icon, timeline.icon ?? null, 'and the icon in the same body is refused with the rename');
    assert.equal(await Entity.countDocuments({ workspaceId: renamer.workspaceId, category: 'Timeline' }), MAX_AFFECTED + 1);
    assert.equal(await Entity.countDocuments({ workspaceId: renamer.workspaceId, category: 'Epochs' }), 0);
    assert.equal(await ChangeLog.countDocuments({ workspaceId: renamer.workspaceId, changeType: 'updated' }), 0,
      'a refused rename writes no history');
    assert.equal(other.named('entity-type:updated').length, 0, 'and no frame');
  });

  test(`a rename moving exactly ${MAX_AFFECTED} entities is allowed, and still logs one entry each`, async () => {
    const timeline = await typeNamed(renamer, 'Timeline');
    const now = new Date();
    await Entity.collection.insertMany(
      Array.from({ length: MAX_AFFECTED }, (_, i) => ({
        title: `Epoch ${i}`, category: 'Timeline', summary: '', tags: [],
        blocks: [], relationships: [], open_questions: [],
        workspaceId: new mongoose.Types.ObjectId(renamer.workspaceId), createdAt: now, updatedAt: now,
      })),
    );
    await ChangeLog.deleteMany({ workspaceId: renamer.workspaceId });

    const res = await rename(timeline._id, { name: 'Epochs' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.relabelled.entities, MAX_AFFECTED);
    assert.equal(await ChangeLog.countDocuments({ workspaceId: renamer.workspaceId, changeType: 'updated' }), MAX_AFFECTED,
      'one entry per moved entity, still, at the limit');
  });

  test('sends one entity:updated per moved entity and one entity-type:updated, scoped to the workspace and never to the writer', async () => {
    const characters = await typeNamed(renamer, 'Characters');
    const writer = listen('renamer/writing-tab', renamer);
    const other = listen('renamer/other-tab', renamer);
    const outside = listen('stranger/tab', stranger);

    const res = await rename(characters._id, { name: 'People' }, writer.clientId);
    assert.equal(res.status, 200, JSON.stringify(res.body));

    assert.equal(other.named('entity:updated').length, MOVED.length, 'one per moved entity');
    const typeFrames = other.named('entity-type:updated');
    assert.equal(typeFrames.length, 1, 'and exactly one for the type');
    assert.deepEqual(typeFrames[0].data.entityType, {
      _id: String(characters._id),
      name: 'People',
      icon: characters.icon ?? null,
      color: characters.color,
      order: characters.order,
    }, 'the frame carries the whole row, so a tab can repaint its pills without a refetch');
    assert.equal(typeFrames[0].data.from, 'Characters', 'the old name is what the other tab has on screen');
    assert.equal(typeFrames[0].data.to, 'People');
    assert.equal(typeFrames[0].data.relabelled.entities, MOVED.length);
    assert.deepEqual(typeFrames[0].data.actor, { label: renamer.email, type: 'user' });

    assert.equal(writer.named('entity:updated').length, 0, 'the writing tab has the response');
    assert.equal(writer.named('entity-type:updated').length, 0);
    assert.equal(outside.named('entity:updated').length, 0, 'another workspace sees nothing');
    assert.equal(outside.named('entity-type:updated').length, 0);
  });

  test('a rename that moves no entity still renames the type and sends the type frame alone', async () => {
    // Seeded, and nothing in this workspace uses it.
    const unused = await typeNamed(renamer, 'Open Questions');
    const other = listen('renamer/other-tab', renamer);

    const res = probed(renamer, 'PUT rename unused "Open Questions"', await rename(unused._id, { name: 'Loose Ends' }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.relabelled, { entities: 0, sourceCategories: 0, targetCategories: 0 });
    assert.equal((await typeNamed(renamer, 'Loose Ends'))._id, String(unused._id));

    assert.equal(other.named('entity-type:updated').length, 1, 'the type frame is sent for the type, not for the cascade');
    assert.equal(other.named('entity:updated').length, 0, 'no entity moved, so no entity frame');
    assert.deepEqual(await updatedTitles(), [], 'and no history: nothing changed to have a before-state');
  });

  /**
   * ─── The cascade's two windows (KOL-169) ─────────────────────────────────
   *
   * The cascade reads its batch, renames the type, then writes the batch. It is
   * ordered, not transactional (transactions need a replica set), so a
   * concurrent entity write can land in that gap from either side, and the
   * design is to accept both windows and report them rather than to lock:
   *
   *   · an entity **created** on the old name in the gap is outside the read
   *     batch, so the cascade leaves it on a name the registry no longer has —
   *     the `stranded` count KOL-151 shipped;
   *   · an entity **moved off** the old name in the gap is *inside* the read
   *     batch. KOL-151 scoped the entity write to those ids and dropped the
   *     `category: from` predicate with them, so the write forced such a row
   *     back to the new name — **silently reverting the user's edit** — and
   *     `logEach` then read the row's current state and wrote a `ChangeLog`
   *     entry pairing `from` with `to`, signing a cascade that never found it
   *     on `from`. So the edit was gone and the trail said otherwise.
   *
   * The fix is both predicates on one write: the ids keep the batch the one the
   * bound was checked against, and `category: from` keeps the cascade off a row
   * that left on its own. A row the write skipped gets no changelog entry, is
   * not counted in `relabelled.entities`, and is logged at `light` the way
   * `stranded` is.
   *
   * These cases drive the window directly rather than hoping for a race: the
   * concurrent write is landed from inside `Entity.updateMany`, which is the
   * cascade's own entity write, so it is provably after the read and before the
   * write every run. `duringCascade` asserts the hook fired, so an
   * implementation that stops going through `Entity.updateMany` fails here
   * rather than passing vacuously.
   *
   * Falsification: drop `category: from` from the filter and the first two
   * cases fail — the entity is back on the new name, `relabelled.entities`
   * counts it, and a row appears for it; keep the filter but let `logEach` log
   * every id it read and the first case fails on the row count alone; drop the
   * id scope instead and the third case fails, since the latecomer is swept in.
   */
  describe("the cascade's two windows (KOL-169)", () => {
    /**
     * Runs `body` with `midCascade` landing inside the cascade's window — after
     * `movedBy` has read the batch and before the entity write that moves it.
     *
     * `Entity.updateMany` is patched for one call only, so anything the
     * concurrent write itself does goes straight through, and the patch is
     * removed however the case ends. A rejection from `midCascade` surfaces as
     * itself rather than as the route's 500, which is what a failed concurrent
     * write would otherwise look like from out here.
     */
    async function duringCascade(midCascade, body) {
      const ownProperty = Object.prototype.hasOwnProperty.call(Entity, 'updateMany');
      const original = Entity.updateMany;
      let fired = 0;
      let midError = null;

      Entity.updateMany = function patched(...args) {
        if (fired !== 0) return original.apply(this, args);
        fired = 1;
        return Promise.resolve()
          .then(midCascade)
          .catch(err => { midError = err; throw err; })
          .then(() => {
            fired = 2;
            log('normal', 'the concurrent write landed between the cascade\'s read and its write (source: one-shot Entity.updateMany patch)');
            return original.apply(this, args);
          });
      };

      try {
        const result = await body();
        if (midError) throw midError;
        assert.equal(fired, 2,
          'the cascade must still reach Entity.updateMany for the window to open, or this case proves nothing');
        return result;
      } finally {
        if (ownProperty) Entity.updateMany = original;
        else delete Entity.updateMany;
      }
    }

    test('an entity moved off the old name inside the window keeps its new type, is not counted, and gets no ChangeLog row', async () => {
      const characters = await typeNamed(renamer, 'Characters');
      const diverted = await Entity.findOne({ workspaceId: renamer.workspaceId, title: MOVED[0] }).select('_id').lean();
      const other = listen('renamer/other-tab', renamer);

      // Straight through the driver: the only `updated` row that can exist for
      // this entity afterwards is then one the cascade wrote, which is the
      // assertion this case is for. The real trigger — a `PUT /entities/:id`
      // from another tab — is the case below.
      const res = probed(renamer, 'PUT rename "Characters" → "People" over a concurrent move', await duringCascade(
        () => Entity.collection.updateOne(
          { _id: diverted._id },
          { $set: { category: 'Worlds', updatedAt: new Date() } },
        ),
        () => rename(characters._id, { name: 'People' }),
      ));

      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body.relabelled,
        { entities: MOVED.length - 1, sourceCategories: 0, targetCategories: 0 },
        'the response counts what moved, and this entity is not one the cascade moved');

      assert.equal((await Entity.findById(diverted._id).lean()).category, 'Worlds',
        'the concurrent edit stands: the cascade must not drag an entity back onto a name it was moved off');
      for (const title of MOVED.slice(1)) {
        assert.equal((await Entity.findOne({ workspaceId: renamer.workspaceId, title }).lean()).category, 'People',
          `${title}: every other entity in the batch still moves`);
      }

      assert.deepEqual(await updatedTitles(), [...MOVED.slice(1)].sort(),
        'no row for the entity the write skipped: there is no cascade change to record for it');
      assert.equal(await ChangeLog.countDocuments({
        workspaceId: renamer.workspaceId, changeType: 'updated', entityId: diverted._id,
      }), 0, 'and none under its id either — a row pairing "Characters" with "People" would be a claim about a move that did not happen');

      assert.equal(other.named('entity:updated').length, MOVED.length - 1,
        "the logger's frame goes with the row, so the skipped entity sends none");
      assert.equal(other.named('entity-type:updated').length, 1, 'the type itself still renamed, and still says so once');
      assert.equal(await Entity.countDocuments({ workspaceId: renamer.workspaceId, category: 'Characters' }), 0,
        'and nothing is stranded: the skipped entity is on a third type, not on the retired name');
    });

    test('the same window driven by a real PUT /entities/:id — the user\'s edit survives the cascade', async () => {
      const characters = await typeNamed(renamer, 'Characters');
      const edited = await Entity.findOne({ workspaceId: renamer.workspaceId, title: MOVED[1] }).lean();

      const res = await duringCascade(
        async () => {
          const moved = probed(renamer, `PUT /entities mid-cascade "${edited.title}" → "Worlds"`, await renamer.agent
            .put(`/entities/${edited._id}`)
            .send({ title: edited.title, category: 'Worlds', summary: edited.summary }));
          assert.equal(moved.status, 200, `the concurrent edit must land, or this case proves nothing: ${JSON.stringify(moved.body)}`);
          assert.equal(moved.body.category, 'Worlds');
        },
        () => rename(characters._id, { name: 'People' }),
      );

      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.relabelled.entities, MOVED.length - 1, 'the edited entity is not counted as moved');

      // Read back the way the user would, through the API rather than the driver.
      const after = await renamer.agent.get(`/entities/${edited._id}`);
      assert.equal(after.status, 200, JSON.stringify(after.body));
      assert.equal(after.body.category, 'Worlds',
        'the edit the user made is still the one in the database — the whole failure was that this said "People"');
      // The row count is asserted in the case above rather than here:
      // `PUT /entities/:id` logs its own entry fire-and-forget
      // (src/routes/entities.js), so counting rows here would be counting a
      // write that may still be in flight.
    });

    test('an entity created on the old name inside the window is still stranded, not swept into the cascade', async () => {
      const characters = await typeNamed(renamer, 'Characters');
      const other = listen('renamer/other-tab', renamer);
      let latecomer;

      const res = await duringCascade(
        async () => {
          // Through the driver because the registry is the gate the route would
          // apply: by now the type is renamed, so "Characters" is a name
          // `POST /entities` would refuse. That is what makes this window
          // narrow, and it is not what is under test here.
          const { insertedId } = await Entity.collection.insertOne({
            title: 'The Latecomer', category: 'Characters', summary: 'fixture', tags: [],
            blocks: [], relationships: [], open_questions: [],
            workspaceId: new mongoose.Types.ObjectId(renamer.workspaceId),
            createdAt: new Date(), updatedAt: new Date(),
          });
          latecomer = insertedId;
        },
        () => rename(characters._id, { name: 'People' }),
      );

      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body.relabelled,
        { entities: MOVED.length, sourceCategories: 0, targetCategories: 0 },
        'the batch read before the rename still moves in full — the id scope is what keeps the latecomer out of it');
      assert.equal((await Entity.findById(latecomer).lean()).category, 'Characters',
        'the stranded window is unchanged: the entity is left on a name the registry no longer has, and the light tier says so');
      assert.deepEqual(await updatedTitles(), [...MOVED].sort(), 'and it gets no row of its own');
      assert.equal(other.named('entity:updated').length, MOVED.length);
    });
  });

  test('a case-only rename cascades, logs and broadcasts like any other', async () => {
    const characters = await typeNamed(renamer, 'Characters');
    const other = listen('renamer/other-tab', renamer);

    const res = probed(renamer, 'PUT recase "Characters" → "CHARACTERS"', await rename(characters._id, { name: 'CHARACTERS' }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.relabelled.entities, MOVED.length);

    assert.deepEqual(await updatedTitles(), [...MOVED].sort());
    const entry = await ChangeLog.findOne({
      workspaceId: renamer.workspaceId, changeType: 'updated', entityTitle: MOVED[0],
    }).lean();
    assert.equal(entry.snapshot.category, 'Characters', 'the snapshot keeps the old spelling');
    assert.deepEqual(entry.changes.fieldsChanged, ['category']);
    assert.equal((await Entity.findOne({ workspaceId: renamer.workspaceId, title: MOVED[0] }).lean()).category, 'CHARACTERS');

    const typeFrames = other.named('entity-type:updated');
    assert.equal(typeFrames.length, 1);
    assert.equal(typeFrames[0].data.from, 'Characters');
    assert.equal(typeFrames[0].data.to, 'CHARACTERS');
    assert.equal(other.named('entity:updated').length, MOVED.length);
  });
});

describe("a create's and a delete's frames (KOL-158)", () => {
  /**
   * The registry's other two writes, which broadcast nothing until the registry
   * had a screen. KOL-151 gave the rename its frame and left these out, on the
   * reasoning that "neither can strand a name a tab is filtering on" — true of
   * the name, and beside the point once a user can add and remove types from
   * `client/src/components/EntityTypeSettings.vue`: the browser loads the
   * registry once, when the layout mounts
   * (`client/src/composables/useEntityTypes.js`), so a type added or removed in
   * another tab left this one offering a category picker without it and
   * rendering a pill for a type that is gone, with only a reload to repair it.
   *
   * Asserted on the rename frame's terms, since it is the same list being
   * patched: the whole row, delivered to the workspace and to no other, and
   * never to the tab that asked — it has the response. Plus the half that is
   * easy to get wrong in the other direction: **a refused write sends nothing
   * at all**, which is what putting the broadcast after the write buys, and
   * which matters here because every refusal this route gives (the duplicate
   * name, the in-use count, the last type) is one a person will hit while
   * tidying a vocabulary.
   *
   * Falsification: drop either broadcast and its case fails with no frame; move
   * one above its write and the refusal cases see a frame for something that
   * never happened; drop `excludeClientId` and the writing tab receives its own
   * write; drop `workspaceId` and every case fails, since `lib/broadcaster.js`
   * then delivers to nobody.
   */
  let writer;
  let outsider;

  before(async () => {
    writer = await withUserId(await registerUser('type-writer@example.test'));
    outsider = await withUserId(await registerUser('type-outsider@example.test'));
    assert.notEqual(writer.workspaceId, outsider.workspaceId);
  });

  /** POSTs a type as `writer`, optionally echoing a client id. */
  function create(body, clientId = null) {
    const req = writer.agent.post('/entity-types');
    if (clientId) req.set('X-SSE-Client-Id', clientId);
    return req.send(body);
  }

  /** DELETEs one of `writer`'s types, optionally echoing a client id. */
  function destroy(typeId, clientId = null) {
    const req = writer.agent.delete(`/entity-types/${typeId}`);
    if (clientId) req.set('X-SSE-Client-Id', clientId);
    return req.send();
  }

  test('a create sends one entity-type:created, scoped to the workspace and never to the writer', async () => {
    const writing = listen('type-writer/writing-tab', writer);
    const other = listen('type-writer/other-tab', writer);
    const outside = listen('type-outsider/tab', outsider);

    const res = probed(writer, 'POST /entity-types "Airships"', await create({ name: 'Airships', icon: '🎈', color: { bg: '#111111', text: '#EEEEEE' } }, writing.clientId));
    assert.equal(res.status, 201, JSON.stringify(res.body));

    const frames = other.named('entity-type:created');
    assert.equal(frames.length, 1, 'exactly one frame for the new type');
    assert.deepEqual(frames[0].data.entityType, {
      _id: String(res.body._id),
      name: 'Airships',
      icon: '🎈',
      color: { bg: '#111111', text: '#EEEEEE' },
      order: res.body.order,
    }, 'the whole row, so a tab paints the new pill and fills its picker without a refetch');
    assert.deepEqual(frames[0].data.actor, { label: writer.email, type: 'user' });

    assert.equal(writing.named('entity-type:created').length, 0, 'the writing tab has the response');
    assert.equal(outside.named('entity-type:created').length, 0, 'another workspace sees nothing');
  });

  test('a delete sends one entity-type:deleted, scoped to the workspace and never to the writer', async () => {
    const created = await createType(writer, { name: 'Signals', icon: '🚦' });
    const writing = listen('type-writer/writing-tab', writer);
    const other = listen('type-writer/other-tab', writer);
    const outside = listen('type-outsider/tab', outsider);

    const res = await destroy(created._id, writing.clientId);
    assert.equal(res.status, 204, JSON.stringify(res.body));

    const frames = other.named('entity-type:deleted');
    assert.equal(frames.length, 1, 'exactly one frame for the type that went');
    // The id is what a listener drops; the row is what it can say went, and its
    // name is what a category filter standing on that pill is set to.
    assert.equal(frames[0].data.entityTypeId, String(created._id));
    assert.equal(frames[0].data.entityType.name, 'Signals');
    assert.equal(frames[0].data.entityType.icon, '🚦');
    assert.deepEqual(frames[0].data.actor, { label: writer.email, type: 'user' });

    assert.equal(writing.named('entity-type:deleted').length, 0, 'the writing tab has the response');
    assert.equal(outside.named('entity-type:deleted').length, 0, 'another workspace sees nothing');
  });

  test('a create refused as a duplicate name sends no frame', async () => {
    await createType(writer, { name: 'Rolling Stock' });
    const other = listen('type-writer/other-tab', writer);

    const res = probed(writer, 'POST /entity-types "rolling stock"', await create({ name: 'rolling stock' }));
    assert.equal(res.status, 409);

    assert.equal(other.named('entity-type:created').length, 0, 'nothing was created, so nothing is announced');
  });

  test('a delete refused while the type is in use sends no frame', async () => {
    const inUse = await createType(writer, { name: 'Yards' });
    assert.equal((await postEntity(writer, 'Yards', 'The Marshalling Yard')).status, 201);
    const other = listen('type-writer/other-tab', writer);

    const res = probed(writer, 'DELETE in-use "Yards"', await destroy(inUse._id));
    assert.equal(res.status, 409);
    assert.equal(res.body.entities, 1, 'the refusal names what still holds the type');

    assert.equal(other.named('entity-type:deleted').length, 0, 'the type is still there, so nothing is announced');
  });

  test("a delete refused as a workspace's last type sends no frame", async () => {
    const last = await withUserId(await registerUser('type-last@example.test'));
    // Directly, as the 'last type' case above does: the route would refuse most
    // of these deletes, since the starter content uses the types.
    await EntityType.deleteMany({ workspaceId: last.workspaceId, name: { $ne: 'Timeline' } });
    const timeline = await typeNamed(last, 'Timeline');
    const other = listen('type-last/other-tab', last);

    const res = probed(last, 'DELETE last type "Timeline"', await last.agent.delete(`/entity-types/${timeline._id}`));
    assert.equal(res.status, 409);
    assert.match(res.body.error, /at least one entity type/);

    assert.equal(other.named('entity-type:deleted').length, 0);
    assert.ok(await EntityType.findById(timeline._id), 'and the type is still there');
  });

  test('a rename still sends the rename frame alone, and no create or delete frame', async () => {
    const type = await createType(writer, { name: 'Sidings' });
    const other = listen('type-writer/other-tab', writer);

    const res = await writer.agent.put(`/entity-types/${type._id}`).send({ name: 'Loops' });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    assert.equal(other.named('entity-type:updated').length, 1, 'the rename frame is unchanged');
    assert.equal(other.named('entity-type:created').length, 0, 'a rename creates nothing');
    assert.equal(other.named('entity-type:deleted').length, 0, 'and retires no row, only a name');
  });
});
