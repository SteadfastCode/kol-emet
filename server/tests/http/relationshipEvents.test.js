/**
 * The frames `/relationship-groups` writes put on `/events` (KOL-149).
 *
 * KOL-116 found this exact hole in `/open-questions` and closed it; the sibling
 * collection still had it. The route has **nine** write paths — create, relabel,
 * add members, reorder, relabel a member, remove a member, add and remove a
 * subgroup, and delete a group — and it imported neither `broadcaster` nor
 * `changeLogger`, so nothing any of them wrote reached another client, while the
 * browser has echoed `X-SSE-Client-Id` on every one of those requests since
 * KOL-104 (`client/src/api/relationshipGroups.js`): the header was inert because
 * no frame ever carried an exclusion. The other tab went on drawing edges that
 * no longer existed — and the graph, whose entire content is relationships, is
 * the view with no other way to notice, since it reads the group list once on
 * mount.
 *
 * What can only be asserted over real requests, and is asserted below:
 *
 *   **Every one of the nine writes emits exactly one frame, of the right name.**
 *   One `group:updated` for every write that changes a group's own row —
 *   membership, order, a member's label, the group's label, a subgroup link — so
 *   there is one vocabulary and not nine; `group:created` for the create;
 *   `group:deleted` for the delete *and* for the removal that leaves a group
 *   with fewer than two entity members, because that path deletes the group and
 *   a listener has edges to drop rather than a row to re-read.
 *
 *   **`entityIds` is the flattened entity set, nested subgroups included, as
 *   plain strings.** A subgroup is a reference — the parent holds its id and
 *   nothing else — so the entities it contributes are not in the document the
 *   route has in hand, and they are exactly the entities whose panels and edges
 *   a write to the parent changes. They are bare strings for the reason KOL-116
 *   gives for `entry_ids`: a listener that had to branch on which of the nine
 *   writes a frame came from would be reading the server's internals.
 *
 *   **And it flattens upward too (KOL-161).** The entities a write changes a
 *   panel for are not only the ones below the group: `resolveGroupLabels`
 *   traverses upward, and an entity that is a direct member of a parent group P
 *   is shown P's labeled subgroup S expanded inline, members and all. A write
 *   to S is a change to their panels, and a downward-only frame named S's
 *   members and never theirs — while the client matches the frame's group id
 *   against the panel's top-level groups, which are P and not S. So the panel
 *   went on rendering S's old member list under P, with nothing on screen to
 *   say it was stale.
 *
 *   **And sideways, out of every ancestor (KOL-193).** P expands *every*
 *   labeled sub-group it holds, so an entity that is a member of a sibling
 *   sub-group G is shown S expanded under P as well — reached by the same
 *   parent lookup, and a member of neither S nor P. Taking only each ancestor's
 *   own entity members left that panel rendering S's old member list, so the
 *   walk descends from every ancestor it finds: `entityIds` is the entities of
 *   every group nested under any group the written one is nested in.
 *
 *   **A removal still names the member that left.** It is no longer in the row
 *   the frame is built from, and its panel is as affected as the ones that
 *   stayed.
 *
 *   **A delete still names the entities the group held**, which is all a
 *   listener has to refresh from: a 204 carries nothing and this collection
 *   keeps no snapshot anywhere else (no `ChangeLog` trail, no rollback route).
 *
 *   **Tenancy and the echo.** Every frame reaches the workspace's other tabs
 *   and no tab in another workspace, and never the tab that asked for the write
 *   — which already has the response.
 *
 * Falsification: drop any one `broadcastGroup*` call from
 * `src/routes/relationshipGroups.js` and that write's case fails with no frame;
 * drop `workspaceId` from the options and every case fails (the broadcaster
 * delivers to nobody); drop `excludeClientId` and the writer's-own-tab
 * assertions fail; stop walking subgroups in `lib/relationshipEvents.js` and the
 * nested cases lose their entities; stop walking parents and every case in
 * *what entityIds carries upward* fails; stop descending from the parents and
 * every case in *what entityIds carries sideways* fails; drop `alsoTouched` and
 * the two removal cases stop naming the member that left; emit `group:updated` from the orphaning
 * removal and that case fails on the frame name.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_GROUP_SSE_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture document, naming the request that created it
 *             and the workspace it landed in
 *   normal  — light, plus every listener registered and every write with its
 *             status
 *   verbose — normal, plus every frame a listener received
 */

import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import mongoose from 'mongoose';
import session from 'express-session';

// Every session write is checked against CLIENT_ORIGIN (src/middleware/originGuard.js),
// so this suite names one below and its agents send a matching Origin.
import { CLIENT_ORIGIN, originAgent } from '../helpers/origin.js';

import * as db from '../helpers/db.js';
// Registration is throttled per client address, and these suites register
// their fixtures through the real endpoint from one address. See the helper.
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import RelationshipGroup from '../../src/models/RelationshipGroup.js';

// The environment has to be in place before src/app.js is imported — same
// reasoning as tests/http/relationshipGroupList.test.js, hence the dynamic
// imports below.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
// Unset on purpose: every request here authenticates with a session cookie, so
// a stray Authorization header must not be able to satisfy requireAuth.
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.GROUP_LIST_LOG_LEVEL ??= 'off';
process.env.CHANGELOG_LOG_LEVEL ??= 'off';
// This suite drives real broadcasts; both of these narrate every one of them,
// which is readable when a frame is being chased and noise here.
process.env.SSE_LOG_LEVEL ??= 'off';
process.env.RELATIONSHIP_SSE_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
// The same module instance the app broadcasts through — one process, one client
// map — so a connection registered here really is a listener on the route's
// fan-out. `tests/http/events.test.js` owns the socket's own behaviour over real
// sockets and `tests/unit/broadcaster.test.js` the fan-out's; the subject here
// is the route: whether it broadcasts at all, with what payload, scoped to whom.
const { addClient, removeClient } = await import('../../src/lib/broadcaster.js');
// The bound the two walks share, read from the module rather than restated, so
// the depth-cap case below follows it if it ever moves.
const { MAX_SUBGROUP_DEPTH } = await import('../../src/lib/relationshipEvents.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_GROUP_SSE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/groupSse:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';

/** `Worlds` is in the default template's entity-type registry. */
const entityBody = (title) => ({
  title,
  category: 'Worlds',
  summary: `${title}, for a group to point at.`,
  tags: ['stations'],
});

let app;
let alice;
let bob;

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

/** POSTs `count` entities as `who` and returns their ids. */
async function entities(who, ...titles) {
  const ids = [];
  for (const title of titles) {
    const res = await who.agent.post('/entities').send(entityBody(`${title} ${Math.random().toString(36).slice(2, 7)}`));
    assert.equal(res.status, 201, `POST /entities as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
    log('light', `created entity ${res.body._id} "${res.body.title}" (source: POST /entities as ${who.email})`);
    ids.push(String(res.body._id));
  }
  return ids;
}

/** POSTs a group over `entityIds` as `who` and returns the created document. */
async function createGroup(who, label, entityIds) {
  const res = await who.agent.post('/relationship-groups').send({
    label,
    members: entityIds.map(entityId => ({ entityId })),
  });
  assert.equal(res.status, 201, `POST /relationship-groups as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  log('light', `created group ${res.body._id} "${label}" over ${entityIds.length} entity(ies) (source: POST /relationship-groups as ${who.email})`);
  return res.body;
}

/** Links `childId` under `parentId` as a sub-group, asserted. */
async function linkSubGroup(who, parentId, childId, label = null) {
  const res = await who.agent.post(`/relationship-groups/${parentId}/subgroups`).send({ groupId: childId, label });
  assert.equal(res.status, 201, `POST /relationship-groups/${parentId}/subgroups answered ${res.status}: ${JSON.stringify(res.body)}`);
  log('light', `linked group ${childId} under ${parentId} (source: POST /relationship-groups/${parentId}/subgroups as ${who.email})`);
  return res.body;
}

before(async () => {
  await db.connect();

  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('rg-sse-alice@example.test');
  bob = await registerUser('rg-sse-bob@example.test');
  assert.notEqual(alice.workspaceId, bob.workspaceId, 'two registrations must yield two distinct workspaces');
});

after(async () => {
  await db.disconnect();
});

/** Every client registered by the current test, dropped in afterEach. */
let connected = [];
let clientCounter = 0;

afterEach(() => {
  for (const clientId of connected) removeClient(clientId);
  connected = [];
});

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
    named: (event) => received.filter((f) => f.event === event),
    // The `group:*` traffic alone. The fixtures these tests build are entities,
    // and an entity create broadcasts its own frame from a fire-and-forget
    // `logCreate` that can land at any point after — so "received nothing" has
    // to mean "received no group frame", not "received no frame".
    groups: () => {
      const frames = received.filter((f) => (f.event ?? '').startsWith('group:'));
      for (const frame of frames) log('verbose', `${clientId} received ${frame.event}: ${JSON.stringify(frame.data)}`);
      return frames;
    },
  };
}

/**
 * Runs one write under three listeners — the writing tab, a second tab in the
 * same workspace, and a tab in another workspace — and asserts the three
 * invariants every one of the nine writes shares: the other tab gets exactly
 * one frame of `expected`, the writer gets none (it echoed its own client id),
 * and the other workspace gets none.
 *
 * @param {(clientId: string) => Promise<import('supertest').Response>} run
 * @returns {Promise<{res: object, frame: object}>} the response and the frame's payload
 */
async function writeUnderListeners(expected, run, { status = null } = {}) {
  const writer = listen('alice/writing-tab', alice);
  const other = listen('alice/other-tab', alice);
  const stranger = listen('bob/tab', bob);

  const res = await run(writer.clientId);
  if (status !== null) {
    assert.equal(res.status, status, `the write answered ${res.status}: ${JSON.stringify(res.body)}`);
  }
  log('normal', `write → ${res.status} (expecting one ${expected})`);

  const frames = other.named(expected);
  assert.equal(frames.length, 1,
    `the other tab should have received exactly one ${expected}; it received ${JSON.stringify(other.groups())}`);
  assert.equal(other.groups().length, 1,
    `the write should emit one group frame and no others: ${JSON.stringify(other.groups())}`);
  assert.deepEqual(writer.groups(), [], 'the tab that did the write received its own echo');
  assert.deepEqual(stranger.groups(), [], "another workspace's tab received this workspace's write");

  return { res, frame: frames[0].data };
}

/** The frame's `entityIds`, asserted to be bare strings, as a sorted array. */
function entityIdsOf(frame) {
  assert.ok(Array.isArray(frame.entityIds), `the frame carried no entityIds: ${JSON.stringify(frame)}`);
  for (const id of frame.entityIds) {
    assert.equal(typeof id, 'string',
      `entityIds must be plain string ids, never a populated document: ${JSON.stringify(frame.entityIds)}`);
  }
  return [...frame.entityIds].sort();
}

const sorted = (ids) => [...ids].sort();

/**
 * Runs `run` with `RELATIONSHIP_SSE_LOG_LEVEL` at `level`, collecting the lines
 * the module logged. The level is read per call inside the module, so setting
 * it here really does take effect for this one write; the previous value is put
 * back whatever happens.
 */
async function capturingLogs(level, run) {
  const previous = process.env.RELATIONSHIP_SSE_LOG_LEVEL;
  process.env.RELATIONSHIP_SSE_LOG_LEVEL = level;
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => { lines.push(args.map(String).join(' ')); };
  try {
    const result = await run();
    return { result, lines };
  } finally {
    console.log = realLog;
    if (previous === undefined) delete process.env.RELATIONSHIP_SSE_LOG_LEVEL;
    else process.env.RELATIONSHIP_SSE_LOG_LEVEL = previous;
  }
}

/**
 * Builds `levels` groups in `who`'s workspace, each holding the previous one as
 * a sub-group plus one entity member of its own, and returns them bottom-up
 * with that entity id alongside.
 *
 * Written straight to the collection rather than through the route: the route
 * refuses a group with fewer than two entity members, and what is under test is
 * the walk's bound, not the nesting rules. The entity ids are bare ObjectIds —
 * `entityIds` is read off the members and never populated.
 */
async function ancestorChain(who, bottomGroupId, levels) {
  const chain = [];
  let childId = bottomGroupId;
  for (let i = 0; i < levels; i += 1) {
    const entityId = new mongoose.Types.ObjectId();
    const created = await RelationshipGroup.create({
      workspaceId: who.workspaceId,
      label: `Ancestor ${i + 1}`,
      members: [
        { refId: entityId, refModel: 'Entity', label: null, notes: null },
        { refId: childId, refModel: 'RelationshipGroup', label: 'Within', notes: null },
      ],
    });
    log('light', `created ancestor ${i + 1} ${created._id} over group ${childId} (source: RelationshipGroup.create)`);
    chain.push({ groupId: String(created._id), entityId: String(entityId) });
    childId = created._id;
  }
  return chain;
}

describe('the frame each of the nine writes broadcasts', () => {
  test('POST /relationship-groups sends one group:created, carrying the group and its members', async () => {
    const [a, b] = await entities(alice, 'Alder Street', 'Boiler Room');

    const { res, frame } = await writeUnderListeners('group:created', (clientId) =>
      alice.agent
        .post('/relationship-groups')
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Runs through', members: [{ entityId: a }, { entityId: b }] }),
    { status: 201 });

    assert.equal(frame.group._id, String(res.body._id));
    assert.equal(frame.group.label, 'Runs through');
    // The row as a panel renders it: the members, with each one's populated ref.
    assert.deepEqual(frame.group.members.map(m => m.refId), [a, b]);
    assert.deepEqual(frame.group.members.map(m => m.refModel), ['Entity', 'Entity']);
    assert.ok(frame.group.members.every(m => typeof m.ref?.title === 'string'),
      `each member should carry its populated ref: ${JSON.stringify(frame.group.members)}`);
    assert.deepEqual(entityIdsOf(frame), sorted([a, b]));
  });

  test('PATCH /relationship-groups/:id sends one group:updated with the new label', async () => {
    const [a, b] = await entities(alice, 'Coupling Yard', 'Depot');
    const group = await createGroup(alice, 'Old label', [a, b]);

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${group._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'New label' }),
    { status: 200 });

    assert.equal(frame.group._id, String(group._id));
    assert.equal(frame.group.label, 'New label', 'the frame carried the label as it was before the write');
    assert.deepEqual(entityIdsOf(frame), sorted([a, b]));
  });

  test('POST /relationship-groups/:id/members sends one group:updated naming the new member', async () => {
    const [a, b, c] = await entities(alice, 'Engine Shed', 'Firebox', 'Gantry');
    const group = await createGroup(alice, 'Runs through', [a, b]);

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .post(`/relationship-groups/${group._id}/members`)
        .set('X-SSE-Client-Id', clientId)
        .send({ members: [{ entityId: c, label: 'Added' }] }),
    { status: 201 });

    assert.deepEqual(frame.group.members.map(m => m.refId), [a, b, c]);
    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c]));
  });

  test('PATCH /relationship-groups/:id/members/reorder sends one group:updated in the new order', async () => {
    const [a, b, c] = await entities(alice, 'Halt', 'Inspection Pit', 'Junction');
    const group = await createGroup(alice, 'Runs through', [a, b, c]);

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${group._id}/members/reorder`)
        .set('X-SSE-Client-Id', clientId)
        .send({ orderedMembers: [c, a, b].map(refId => ({ refModel: 'Entity', refId })) }),
    { status: 200 });

    // Array position is the display order, so the order is the change.
    assert.deepEqual(frame.group.members.map(m => m.refId), [c, a, b]);
    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c]));
  });

  test("PATCH /relationship-groups/:id/members/:entityId sends one group:updated with the member's new label", async () => {
    const [a, b] = await entities(alice, 'Kiosk', 'Level Crossing');
    const group = await createGroup(alice, 'Runs through', [a, b]);

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${group._id}/members/${b}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Signalled by' }),
    { status: 200 });

    assert.equal(frame.group.members.find(m => m.refId === b).label, 'Signalled by');
    assert.deepEqual(entityIdsOf(frame), sorted([a, b]));
  });

  test('DELETE /relationship-groups/:id/members/:entityId sends one group:updated that still names the member that left', async () => {
    const [a, b, c] = await entities(alice, 'Mess Room', 'Night Run', 'Oil Store');
    const group = await createGroup(alice, 'Runs through', [a, b, c]);

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .delete(`/relationship-groups/${group._id}/members/${a}`)
        .set('X-SSE-Client-Id', clientId),
    { status: 204 });

    assert.deepEqual(frame.group.members.map(m => m.refId), [b, c], 'the row should be the group as it is now');
    // The removed entity's panel is as affected as the two that stayed, and it
    // is no longer in the row — so the frame has to name it anyway.
    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c]));
  });

  test('a removal that orphans the group sends group:deleted, not group:updated', async () => {
    // Fewer than two entity members left: the route deletes the group, so a
    // listener has edges to drop rather than a row to re-read.
    const [a, b] = await entities(alice, 'Platform', 'Quarry Siding');
    const group = await createGroup(alice, 'Runs through', [a, b]);

    const { frame } = await writeUnderListeners('group:deleted', (clientId) =>
      alice.agent
        .delete(`/relationship-groups/${group._id}/members/${a}`)
        .set('X-SSE-Client-Id', clientId),
    { status: 204 });

    assert.equal(frame.groupId, String(group._id));
    assert.equal(frame.group._id, String(group._id));
    assert.deepEqual(entityIdsOf(frame), sorted([a, b]),
      'both the member that left and the one that was stranded have a panel to refresh');
    assert.equal(await RelationshipGroup.findById(group._id), null, 'premise: the group really was deleted');
  });

  test('POST /relationship-groups/:id/subgroups sends one group:updated reaching into the sub-group', async () => {
    const [a, b, c, d] = await entities(alice, 'Rail Head', 'Signal Box', 'Turntable', 'Underpass');
    const parent = await createGroup(alice, 'Parent', [a, b]);
    const child = await createGroup(alice, 'Child', [c, d]);

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .post(`/relationship-groups/${parent._id}/subgroups`)
        .set('X-SSE-Client-Id', clientId)
        .send({ groupId: child._id, label: 'Within' }),
    { status: 201 });

    assert.equal(frame.group._id, String(parent._id));
    // The parent's own row holds the child's *id* and nothing else …
    const link = frame.group.members.find(m => m.refModel === 'RelationshipGroup');
    assert.equal(link.refId, String(child._id));
    assert.equal(link.ref.label, 'Child');
    // … so the child's entities can only come from the walk, and they are what
    // the parent's new edges are drawn between.
    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c, d]));
  });

  test('DELETE /relationship-groups/:id/subgroups/:subGroupId sends one group:updated', async () => {
    const [a, b, c, d] = await entities(alice, 'Viaduct', 'Water Tower', 'Xing Keeper', 'Yard Office');
    const parent = await createGroup(alice, 'Parent', [a, b]);
    const child = await createGroup(alice, 'Child', [c, d]);
    await linkSubGroup(alice, parent._id, child._id, 'Within');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .delete(`/relationship-groups/${parent._id}/subgroups/${child._id}`)
        .set('X-SSE-Client-Id', clientId),
    { status: 204 });

    assert.equal(frame.group._id, String(parent._id));
    assert.ok(!frame.group.members.some(m => m.refModel === 'RelationshipGroup'), 'the link should be gone');
    // The unlink promotes the sub-group's entity members into the parent, so
    // the same four entities are reachable — directly now.
    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c, d]));
  });

  test('DELETE /relationship-groups/:id sends one group:deleted naming the entities it held', async () => {
    const [a, b, c] = await entities(alice, 'Zig Zag', 'Ash Pit', 'Brake Van');
    const group = await createGroup(alice, 'Runs through', [a, b, c]);

    const { frame } = await writeUnderListeners('group:deleted', (clientId) =>
      alice.agent
        .delete(`/relationship-groups/${group._id}`)
        .set('X-SSE-Client-Id', clientId),
    { status: 204 });

    // The id at the top level, because that is all a listener needs to drop its
    // edges, and the row behind it so a toast can name what is gone — a 204
    // carries nothing and this collection keeps no snapshot anywhere else.
    assert.equal(frame.groupId, String(group._id));
    assert.equal(frame.group.label, 'Runs through');
    assert.deepEqual(frame.group.members.map(m => m.refId), [a, b, c]);
    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c]),
      'a listener has nothing else to tell it which entities just changed');
  });
});

describe('what entityIds carries', () => {
  test('it flattens a sub-group nested two deep, and never a populated document', async () => {
    // P ⊃ { a, b, C }, C ⊃ { c, d, D }, D ⊃ { e, f } — so a write to P must
    // name all six, or a tab showing `e` goes on drawing an edge P removed.
    const [a, b, c, d, e, f] = await entities(alice, 'P1', 'P2', 'C1', 'C2', 'D1', 'D2');
    const deepest = await createGroup(alice, 'Deepest', [e, f]);
    const middle = await createGroup(alice, 'Middle', [c, d]);
    const top = await createGroup(alice, 'Top', [a, b]);
    await linkSubGroup(alice, middle._id, deepest._id, 'Within');
    await linkSubGroup(alice, top._id, middle._id, 'Within');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${top._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Top, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c, d, e, f]),
      'the walk did not reach every nested member');
    // Plain strings throughout, whatever the route's own response happens to
    // carry: `entityIdsOf` asserts the type, and this asserts the shape is not
    // a populated row that merely stringifies.
    assert.ok(frame.entityIds.every(id => /^[a-f0-9]{24}$/.test(id)),
      `entityIds should be bare ObjectId strings: ${JSON.stringify(frame.entityIds)}`);
  });

  test("a sub-group in another workspace contributes nothing", async () => {
    // The walk is workspace-scoped, like every other read on this route: a
    // frame must not carry another tenant's entity ids even by accident.
    const [a, b] = await entities(alice, 'Mine', 'Also mine');
    const [x, y] = await entities(bob, 'Theirs', 'Also theirs');
    const parent = await createGroup(alice, 'Parent', [a, b]);
    const foreign = await createGroup(bob, 'Foreign', [x, y]);

    // The route refuses to *link* it, so the dangling reference is written
    // straight into the document — which is the state the walk has to survive.
    await RelationshipGroup.updateOne(
      { _id: parent._id },
      { $push: { members: { refId: foreign._id, refModel: 'RelationshipGroup', label: null, notes: null } } },
    );

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${parent._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Parent, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([a, b]),
      `a foreign workspace's entities reached the frame: ${JSON.stringify(frame.entityIds)}`);
  });

  test('a cycle between two groups terminates', async () => {
    // The route refuses a group as its own direct sub-group and nothing refuses
    // A → B → A, so the walk has to survive one.
    const [a, b, c, d] = await entities(alice, 'Loop A1', 'Loop A2', 'Loop B1', 'Loop B2');
    const first = await createGroup(alice, 'First', [a, b]);
    const second = await createGroup(alice, 'Second', [c, d]);
    await linkSubGroup(alice, first._id, second._id, 'Within');
    await linkSubGroup(alice, second._id, first._id, 'Within');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${first._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'First, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c, d]));
  });
});

describe('what entityIds carries upward (KOL-161)', () => {
  /**
   * The walk used to go downward only, and `entityIds`' contract is the
   * entities whose panels the write changes — which is not only the ones below
   * it. `resolveGroupLabels` traverses upward: an entity that is a direct
   * member of a parent group P is shown P's labeled sub-group S *expanded
   * inline*, members and all (`processGroup`'s `expandedSubGroups`). So a write
   * to S changes what P's own members see, and a downward-only frame named S's
   * members and never theirs — while the client matches the frame's group id
   * against the top-level groups the panel holds, which are P and not S. The
   * panel went on rendering S's old member list under P with nothing on screen
   * to say so.
   *
   * Falsification: delete the upward walk from `lib/relationshipEvents.js` and
   * the first two cases and the depth-bound case fail on a short `entityIds`
   * (the other three are the guards — they must hold with the walk and without
   * it); drop its `workspaceId` filter and the cross-workspace case leaks
   * another tenant's ids; start the walk from every group the downward one
   * passed through and the parentless case picks up the other parent's members;
   * drop the shared `visited` set and the cycle case runs to the depth bound
   * and reports a short frame; drop the `MAX_SUBGROUP_DEPTH` check and the last
   * case never returns.
   */
  test("a write to a sub-group names the parent group's own entity members", async () => {
    // P ⊃ { p1, p2, S }, S ⊃ { s1, s2 }. p1 and p2 are shown S expanded
    // inline, so the member added to S is a change to their panels too.
    const [p1, p2, s1, s2, s3] = await entities(alice, 'Parent 1', 'Parent 2', 'Sub 1', 'Sub 2', 'Sub 3');
    const sub = await createGroup(alice, 'Crew of', [s1, s2]);
    const parent = await createGroup(alice, 'Parent', [p1, p2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Crewed by');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .post(`/relationship-groups/${sub._id}/members`)
        .set('X-SSE-Client-Id', clientId)
        .send({ members: [{ entityId: s3 }] }),
    { status: 201 });

    assert.equal(frame.group._id, String(sub._id), 'the frame is about the group that was written');
    assert.deepEqual(entityIdsOf(frame), sorted([s1, s2, s3, p1, p2]),
      "the parent's own members render this sub-group, so the frame has to name them");
  });

  test('it reaches two levels up, to a grandparent group', async () => {
    // G ⊃ { g1, g2, P }, P ⊃ { p1, p2, S }, S ⊃ { s1, s2 }: nesting is
    // unbounded in the model, so one level up would be an arbitrary stop.
    const [g1, g2, p1, p2, s1, s2] = await entities(alice, 'Grand 1', 'Grand 2', 'Parent 1', 'Parent 2', 'Sub 1', 'Sub 2');
    const sub = await createGroup(alice, 'Sub', [s1, s2]);
    const parent = await createGroup(alice, 'Parent', [p1, p2]);
    const grand = await createGroup(alice, 'Grandparent', [g1, g2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Within');
    await linkSubGroup(alice, grand._id, parent._id, 'Within');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${sub._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Sub, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([s1, s2, p1, p2, g1, g2]),
      'the walk upward stopped before the grandparent');
  });

  test('a cycle P → S → P terminates, with each entity named once', async () => {
    // The route refuses a group as its own direct sub-group and nothing refuses
    // this, so both walks share one visited set: whichever direction reaches a
    // group first is the one that counts its members.
    const [p1, p2, s1, s2] = await entities(alice, 'Cycle P1', 'Cycle P2', 'Cycle S1', 'Cycle S2');
    const parent = await createGroup(alice, 'Cycle parent', [p1, p2]);
    const sub = await createGroup(alice, 'Cycle sub', [s1, s2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Within');
    await linkSubGroup(alice, sub._id, parent._id, 'Within');

    const { result: { frame }, lines } = await capturingLogs('light', () =>
      writeUnderListeners('group:updated', (clientId) =>
        alice.agent
          .patch(`/relationship-groups/${sub._id}`)
          .set('X-SSE-Client-Id', clientId)
          .send({ label: 'Cycle sub, renamed' }),
      { status: 200 }));

    assert.deepEqual(entityIdsOf(frame), sorted([p1, p2, s1, s2]));
    assert.equal(frame.entityIds.length, new Set(frame.entityIds).size,
      `an entity reachable both up and down was named twice: ${JSON.stringify(frame.entityIds)}`);
    // Terminated by the guard, not by the bound: a walk that went round the
    // cycle until MAX_SUBGROUP_DEPTH would reach the same set and say nothing
    // about it except this one line, which is the only way to tell from outside.
    assert.ok(
      !lines.some((line) => line.includes('stopped at depth')),
      `a two-group cycle ran to the depth bound instead of stopping at the visited set: ${JSON.stringify(lines)}`,
    );
  });

  test('a parent group in another workspace contributes nothing', async () => {
    // The upward walk is workspace-scoped for the reason the downward one is: a
    // frame must not carry another tenant's entity ids even by accident.
    const [a, b] = await entities(alice, 'Mine', 'Also mine');
    const [x, y] = await entities(bob, 'Theirs', 'Also theirs');
    const mine = await createGroup(alice, 'Mine', [a, b]);
    const foreign = await createGroup(bob, 'Foreign', [x, y]);

    // The route refuses to link across workspaces, so the dangling reference is
    // written straight in — which is the state the walk has to survive.
    await RelationshipGroup.updateOne(
      { _id: foreign._id },
      { $push: { members: { refId: mine._id, refModel: 'RelationshipGroup', label: 'Within', notes: null } } },
    );

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${mine._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Mine, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([a, b]),
      `a foreign workspace's entities reached the frame through a parent: ${JSON.stringify(frame.entityIds)}`);
  });

  test('a group with no parents carries exactly what it reaches downward', async () => {
    // P ⊃ { a, b, S }, S ⊃ { c, d } — and O ⊃ S too, so O is a parent of the
    // *sub-group* and not of P. A write to P does not change what O's members
    // see, and the walk goes up from the group that was written, never from
    // every group it passed through on the way down.
    const [a, b, c, d, o1, o2] = await entities(alice, 'Top 1', 'Top 2', 'Nested 1', 'Nested 2', 'Other 1', 'Other 2');
    const sub = await createGroup(alice, 'Shared sub', [c, d]);
    const parent = await createGroup(alice, 'Parent', [a, b]);
    const other = await createGroup(alice, 'Other parent', [o1, o2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Within');
    await linkSubGroup(alice, other._id, sub._id, 'Within');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${parent._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Parent, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([a, b, c, d]),
      `the downward set is what a parentless group carried before and should carry now: ${JSON.stringify(frame.entityIds)}`);
  });

  test('the depth bound stops the upward walk and says the frame is short', async () => {
    // Nesting is unbounded in the model, so the bound is what keeps one write
    // off the single event loop every tenant shares — and a short `entityIds`
    // is indistinguishable from a complete one from the other tab, which is why
    // the light tier has to name it.
    const [a, b] = await entities(alice, 'Bottom 1', 'Bottom 2');
    const bottom = await createGroup(alice, 'Bottom', [a, b]);
    const chain = await ancestorChain(alice, bottom._id, MAX_SUBGROUP_DEPTH + 2);

    const { result: { frame }, lines } = await capturingLogs('light', () =>
      writeUnderListeners('group:updated', (clientId) =>
        alice.agent
          .patch(`/relationship-groups/${bottom._id}`)
          .set('X-SSE-Client-Id', clientId)
          .send({ label: 'Bottom, renamed' }),
      { status: 200 }));

    const ids = entityIdsOf(frame);
    assert.ok(ids.includes(a) && ids.includes(b), "the group's own members are always named");
    chain.slice(0, MAX_SUBGROUP_DEPTH).forEach((level, i) => {
      assert.ok(ids.includes(level.entityId),
        `ancestor ${i + 1} is within the bound and should be named: ${JSON.stringify(ids)}`);
    });
    chain.slice(MAX_SUBGROUP_DEPTH).forEach((level, i) => {
      assert.ok(!ids.includes(level.entityId),
        `ancestor ${MAX_SUBGROUP_DEPTH + i + 1} is past the bound and should not be named`);
    });

    assert.ok(
      lines.some((line) => line.includes(`parent walk stopped at depth ${MAX_SUBGROUP_DEPTH}`)
        && line.includes(String(bottom._id))),
      `the light tier should say the walk stopped short, naming the group it started from: ${JSON.stringify(lines)}`,
    );
  });
});

describe('what entityIds carries sideways (KOL-193)', () => {
  /**
   * KOL-161 walked upward and took each ancestor's **own** entity members from
   * the row it read, and stopped there — so the hole it closed stayed open one
   * hop over. A parent group P expands *every* labeled subgroup it holds, not
   * only the one a walk came up through: an entity that is a member of a
   * sibling subgroup G reaches P by the same parent lookup
   * (`resolveGroupLabels`) and is shown the subgroup S expanded inline under it,
   * members and all (`processGroup`'s `expandedSubGroups`, which
   * `RelationshipsSection.vue` renders). A write to S fanned out to S's members
   * and P's own, and that entity was in neither — its panel went on rendering
   * S's old member list with nothing on screen to say it was stale, which is
   * exactly the case the frame exists for.
   *
   * So each ancestor is descended from as well, and `entityIds` is the entities
   * of every group nested under any group the written one is nested in. The
   * client needs nothing new for it: `groupTouchesPanel` already refetches on
   * any frame whose `entityIds` names the open entity.
   *
   * Falsification (measured, not assumed): drop the descent from the ancestors
   * in `lib/relationshipEvents.js` and every case below fails on a short
   * `entityIds` except the cross-workspace one, which is the guard — it must
   * hold with the descent and without it. Stop filtering that descent's
   * frontier by the shared `visited` set and the cycle case runs round the
   * cycle to the depth bound and reports a short frame; drop its `workspaceId`
   * filter and the cross-workspace case leaks another tenant's ids sideways;
   * drop the `MAX_SUBGROUP_DEPTH` check and the last case names the whole chain
   * and logs nothing about it.
   */
  test("a write to a sub-group names a sibling sub-group's entity members", async () => {
    // P ⊃ { p1, p2, G, S }, G ⊃ { g1, g2 }, S ⊃ { s1, s2 }. g1 and g2 are not
    // members of P or of S, and their panels show S expanded under P all the
    // same — so the write to S is a change to them.
    const [p1, p2, g1, g2, s1, s2] = await entities(alice, 'Par 1', 'Par 2', 'Sib 1', 'Sib 2', 'Sub 1', 'Sub 2');
    const sub = await createGroup(alice, 'Sub', [s1, s2]);
    const sibling = await createGroup(alice, 'Sibling', [g1, g2]);
    const parent = await createGroup(alice, 'Parent', [p1, p2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Crewed by');
    await linkSubGroup(alice, parent._id, sibling._id, 'Driven by');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${sub._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Sub, renamed' }),
    { status: 200 });

    assert.equal(frame.group._id, String(sub._id), 'the frame is about the group that was written');
    assert.deepEqual(entityIdsOf(frame), sorted([s1, s2, p1, p2, g1, g2]),
      "the sibling sub-group's members render this group through their parent, so the frame has to name them");
  });

  test('it reaches a cousin two levels over, through a three-level nest', async () => {
    // R ⊃ { r1, r2, A, B }, A ⊃ { a1, a2, S }, B ⊃ { b1, b2, C }, C ⊃ { c1, c2 }
    // and S ⊃ { s1, s2 }: the reach is the component, not a path through it, so
    // a write to S names c1 and c2 as well — they are up two and down two.
    const [r1, r2, a1, a2, b1, b2, c1, c2, s1, s2] = await entities(
      alice, 'Root 1', 'Root 2', 'A 1', 'A 2', 'B 1', 'B 2', 'C 1', 'C 2', 'Cousin sub 1', 'Cousin sub 2');
    const sub = await createGroup(alice, 'Sub', [s1, s2]);
    const cousin = await createGroup(alice, 'Cousin', [c1, c2]);
    const branchA = await createGroup(alice, 'Branch A', [a1, a2]);
    const branchB = await createGroup(alice, 'Branch B', [b1, b2]);
    const root = await createGroup(alice, 'Root', [r1, r2]);
    await linkSubGroup(alice, branchA._id, sub._id, 'Within');
    await linkSubGroup(alice, branchB._id, cousin._id, 'Within');
    await linkSubGroup(alice, root._id, branchA._id, 'Within');
    await linkSubGroup(alice, root._id, branchB._id, 'Within');

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${sub._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Sub, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([s1, s2, a1, a2, r1, r2, b1, b2, c1, c2]),
      `the descent from the ancestors stopped before the far branch: ${JSON.stringify(frame.entityIds)}`);
  });

  test('a diamond — two parents holding the same two sub-groups — names each entity once', async () => {
    // P1 and P2 both hold S and G, so the sibling is reached twice and the
    // written group is reached as a parent's member twice. One `visited` set
    // across every pass is what makes that one read and one count apiece.
    const [p1, p2, q1, q2, g1, g2, s1, s2] = await entities(
      alice, 'First parent 1', 'First parent 2', 'Second parent 1', 'Second parent 2',
      'Diamond sib 1', 'Diamond sib 2', 'Diamond sub 1', 'Diamond sub 2');
    const sub = await createGroup(alice, 'Diamond sub', [s1, s2]);
    const sibling = await createGroup(alice, 'Diamond sibling', [g1, g2]);
    const first = await createGroup(alice, 'First parent', [p1, p2]);
    const second = await createGroup(alice, 'Second parent', [q1, q2]);
    for (const parent of [first, second]) {
      await linkSubGroup(alice, parent._id, sub._id, 'Within');
      await linkSubGroup(alice, parent._id, sibling._id, 'Beside');
    }

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${sub._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'Diamond sub, renamed' }),
    { status: 200 });

    const ids = entityIdsOf(frame);
    assert.deepEqual(ids, sorted([s1, s2, p1, p2, q1, q2, g1, g2]));
    assert.equal(frame.entityIds.length, new Set(frame.entityIds).size,
      `an entity reachable through both parents was named twice: ${JSON.stringify(frame.entityIds)}`);
  });

  test('a cycle under a sibling sub-group terminates at the visited set', async () => {
    // P ⊃ { p1, p2, S, G }, G ⊃ { g1, g2, H }, H ⊃ { h1, h2, G }: the descent
    // from the ancestors runs into the cycle the model permits, and shares the
    // guard that stops it with the two walks before it.
    const [p1, p2, g1, g2, h1, h2, s1, s2] = await entities(
      alice, 'Cyc par 1', 'Cyc par 2', 'Cyc G1', 'Cyc G2', 'Cyc H1', 'Cyc H2', 'Cyc sub 1', 'Cyc sub 2');
    const sub = await createGroup(alice, 'Cycle sub', [s1, s2]);
    const outer = await createGroup(alice, 'Cycle outer', [g1, g2]);
    const inner = await createGroup(alice, 'Cycle inner', [h1, h2]);
    const parent = await createGroup(alice, 'Cycle parent', [p1, p2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Within');
    await linkSubGroup(alice, parent._id, outer._id, 'Beside');
    await linkSubGroup(alice, outer._id, inner._id, 'Within');
    await linkSubGroup(alice, inner._id, outer._id, 'Within');

    const { result: { frame }, lines } = await capturingLogs('light', () =>
      writeUnderListeners('group:updated', (clientId) =>
        alice.agent
          .patch(`/relationship-groups/${sub._id}`)
          .set('X-SSE-Client-Id', clientId)
          .send({ label: 'Cycle sub, renamed' }),
      { status: 200 }));

    assert.deepEqual(entityIdsOf(frame), sorted([s1, s2, p1, p2, g1, g2, h1, h2]));
    assert.equal(frame.entityIds.length, new Set(frame.entityIds).size,
      `an entity in the cycle was named twice: ${JSON.stringify(frame.entityIds)}`);
    // Terminated by the guard, not by the bound: a descent that went round the
    // cycle until MAX_SUBGROUP_DEPTH would reach the same set and say nothing
    // about it except this one line, which is the only way to tell from outside.
    assert.ok(
      !lines.some((line) => line.includes('stopped at depth')),
      `a two-group cycle ran to the depth bound instead of stopping at the visited set: ${JSON.stringify(lines)}`,
    );
  });

  test("a sibling sub-group in another workspace contributes nothing", async () => {
    // The descent from the ancestors is workspace-scoped for the reason the
    // other two passes are. Bob's workspace holds the same shape — a parent
    // over two sub-groups — and his parent's link to alice's group, plus
    // alice's parent's link to his sibling, are both written straight in: the
    // route refuses to link across workspaces, and a dangling reference is the
    // state the walk has to survive.
    const [p1, p2, s1, s2] = await entities(alice, 'Mine 1', 'Mine 2', 'My sub 1', 'My sub 2');
    const [x1, x2, y1, y2] = await entities(bob, 'Theirs 1', 'Theirs 2', 'Their sub 1', 'Their sub 2');
    const sub = await createGroup(alice, 'My sub', [s1, s2]);
    const parent = await createGroup(alice, 'My parent', [p1, p2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Within');

    const foreignSibling = await createGroup(bob, 'Their sibling', [y1, y2]);
    const foreignParent = await createGroup(bob, 'Their parent', [x1, x2]);
    await linkSubGroup(bob, foreignParent._id, foreignSibling._id, 'Beside');

    const link = (id) => ({ refId: id, refModel: 'RelationshipGroup', label: 'Beside', notes: null });
    await RelationshipGroup.updateOne({ _id: parent._id }, { $push: { members: link(foreignSibling._id) } });
    await RelationshipGroup.updateOne({ _id: foreignParent._id }, { $push: { members: link(sub._id) } });

    const { frame } = await writeUnderListeners('group:updated', (clientId) =>
      alice.agent
        .patch(`/relationship-groups/${sub._id}`)
        .set('X-SSE-Client-Id', clientId)
        .send({ label: 'My sub, renamed' }),
    { status: 200 });

    assert.deepEqual(entityIdsOf(frame), sorted([s1, s2, p1, p2]),
      `a foreign workspace's entities reached the frame sideways: ${JSON.stringify(frame.entityIds)}`);
  });

  test('the depth bound stops the descent into a sibling and says the frame is short', async () => {
    // The sibling is the top of a chain MAX_SUBGROUP_DEPTH + 2 deep, so the
    // descent from the parent runs out of budget inside it — and a short
    // `entityIds` is indistinguishable from a complete one from the other tab,
    // which is why the light tier has to name the pass that went short.
    const [p1, p2, s1, s2, d1, d2] = await entities(
      alice, 'Deep par 1', 'Deep par 2', 'Deep sub 1', 'Deep sub 2', 'Deepest 1', 'Deepest 2');
    const sub = await createGroup(alice, 'Deep sub', [s1, s2]);
    const bottom = await createGroup(alice, 'Deepest', [d1, d2]);
    // Bottom-up, so the last entry is the top of the chain: level 1 of the
    // descent from the parent, with `bottom` MAX_SUBGROUP_DEPTH + 2 levels on.
    const chain = await ancestorChain(alice, bottom._id, MAX_SUBGROUP_DEPTH + 2);
    const fromTop = [...chain].reverse();
    const parent = await createGroup(alice, 'Deep parent', [p1, p2]);
    await linkSubGroup(alice, parent._id, sub._id, 'Within');
    await linkSubGroup(alice, parent._id, fromTop[0].groupId, 'Beside');

    const { result: { frame }, lines } = await capturingLogs('light', () =>
      writeUnderListeners('group:updated', (clientId) =>
        alice.agent
          .patch(`/relationship-groups/${sub._id}`)
          .set('X-SSE-Client-Id', clientId)
          .send({ label: 'Deep sub, renamed' }),
      { status: 200 }));

    const ids = entityIdsOf(frame);
    assert.ok(ids.includes(s1) && ids.includes(s2), "the group's own members are always named");
    assert.ok(ids.includes(p1) && ids.includes(p2), "the parent's own members are always named");
    fromTop.slice(0, MAX_SUBGROUP_DEPTH).forEach((level, i) => {
      assert.ok(ids.includes(level.entityId),
        `sibling level ${i + 1} is within the bound and should be named: ${JSON.stringify(ids)}`);
    });
    fromTop.slice(MAX_SUBGROUP_DEPTH).forEach((level, i) => {
      assert.ok(!ids.includes(level.entityId),
        `sibling level ${MAX_SUBGROUP_DEPTH + i + 1} is past the bound and should not be named`);
    });
    assert.ok(!ids.includes(d1) && !ids.includes(d2), 'the foot of the chain is two levels past the bound');

    assert.ok(
      lines.some((line) => line.includes(`sibling subgroup walk stopped at depth ${MAX_SUBGROUP_DEPTH}`)
        && line.includes(String(sub._id))),
      `the light tier should say which pass stopped short, naming the write it was for: ${JSON.stringify(lines)}`,
    );
  });
});
describe('what does not broadcast', () => {
  test('a refused write broadcasts nothing', async () => {
    // The frame follows the write, not the request: a 400 left nothing to tell
    // another tab about, and a frame for it would have every listener redraw a
    // graph that did not change.
    const [a] = await entities(alice, 'Only one member');
    const other = listen('alice/other-tab', alice);

    const res = await alice.agent.post('/relationship-groups').send({ label: 'Too small', members: [{ entityId: a }] });
    assert.equal(res.status, 400, `POST answered ${res.status}: ${JSON.stringify(res.body)}`);

    assert.deepEqual(other.groups(), [], `a refused write still broadcast: ${JSON.stringify(other.groups())}`);
  });

  test("a write on another workspace's group is a 404 and broadcasts nothing", async () => {
    const [a, b] = await entities(alice, 'Hers 1', 'Hers 2');
    const hers = await createGroup(alice, 'Hers', [a, b]);
    const herTab = listen('alice/tab', alice);
    const hisTab = listen('bob/tab', bob);

    for (const res of [
      await bob.agent.patch(`/relationship-groups/${hers._id}`).send({ label: 'Mine now' }),
      await bob.agent.delete(`/relationship-groups/${hers._id}`),
    ]) {
      assert.equal(res.status, 404, `a foreign group answered ${res.status}: ${JSON.stringify(res.body)}`);
    }

    assert.deepEqual(herTab.groups(), [], 'a refused foreign write reached her tab');
    assert.deepEqual(hisTab.groups(), [], 'a refused foreign write reached his own tab');
  });

  test('a write with no X-SSE-Client-Id reaches every tab in the workspace', async () => {
    // The MCP tools and curl have no stream to exclude; nor does a browser
    // whose stream has not come back yet.
    const [a, b] = await entities(alice, 'No header 1', 'No header 2');
    const first = listen('alice/tab-1', alice);
    const second = listen('alice/tab-2', alice);

    const res = await alice.agent.post('/relationship-groups')
      .send({ label: 'Who asked, though?', members: [{ entityId: a }, { entityId: b }] });
    assert.equal(res.status, 201, `POST answered ${res.status}: ${JSON.stringify(res.body)}`);

    assert.equal(first.named('group:created').length, 1, `tab 1 received ${JSON.stringify(first.groups())}`);
    assert.equal(second.named('group:created').length, 1, `tab 2 received ${JSON.stringify(second.groups())}`);
  });
});
