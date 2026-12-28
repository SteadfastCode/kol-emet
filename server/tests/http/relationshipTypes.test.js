/**
 * The relationship-label vocabulary (`/relationship-types`) across real accounts.
 *
 * Same harness and reasoning as tenancy.test.js and entityTypes.test.js:
 * `createApp()` over supertest, real `POST /auth/register` — so the seeded
 * vocabulary arrives through the real `seedWorkspace` — and real mongod. The
 * vocabulary is tenant content like any other: a foreign id is 404, never 403,
 * and every type the fixture creates is checked for its owner's workspace id.
 * That write-side check is what goes red if the mount loses `resolveWorkspace`
 * (reads fail closed; creates would stamp null).
 *
 * What this file defends is the gap KOL-159 closed. `scope` has been on the
 * model since the discriminator was added — 'group' for a label on the whole
 * relationship ("Marriage", "Depends on"), 'member' for a label on one end of
 * it ("Wife", "Dependency") — and the generator has split the two to name its
 * edges ever since (`lib/generator.js`). Both writes ignored it: `POST`
 * destructured `{ name, sourceCategory, targetCategory }` and `PUT` the same
 * three, so **every type any client created took the model's 'member' default
 * whatever it sent**, and a `group`-scoped type was reachable only by seeding.
 * With the vocabulary now offered on every label field in
 * `client/src/components/RelationshipsSection.vue`, a type in the wrong scope
 * is a type offered in the wrong place.
 *
 * KOL-165 then closed the half of that gap the same diff opened: `PUT` had
 * **no exact-name check at all**, so the new settings screen's Rename could put
 * a second "owned by" into a workspace that already had one — the `owns`/`Owns`
 * drift the vocabulary exists to prevent, arriving through the one screen built
 * to manage it, while `POST` refused the same name with a 409 and `docs/api.md`
 * claimed `PUT` applied the "same checks as `POST`".
 *
 * KOL-170 then closed the half of that parity KOL-165's own documentation had
 * already claimed. `POST` kept `if (!name?.trim())`, which is null-safe and
 * nothing more: `{ name: 42 }` reached `.trim()`, threw a `TypeError`, and
 * `errorHandler` answered **500 `INTERNAL`** — a server fault published for a
 * caller's mistake, the one shape KOL-075's single envelope exists to stop —
 * while the route's own header and both of `docs/api.md`'s rows said it was
 * the same 400 `PUT` gives.
 *
 * KOL-195 is that defect once more, in the one verb KOL-170 never covered:
 * `GET`'s `?q=` was `req.query.q.toLowerCase()`, and Express's extended query
 * parser hands `?q[a]=b` to a route as an object and `?q=a&q=b` as an array —
 * neither has a `.toLowerCase`, so a caller's query string was a `TypeError`
 * and a 500 `INTERNAL`, where the entity-type registry's identical route one
 * file over answers 200.
 *
 * Ten properties:
 *
 *   - `POST` **stores** the scope it was given, in the response *and* in the
 *     collection, and a body with no scope still gets the 'member' default.
 *   - A scope outside the enum is **400 and writes nothing at all** — not the
 *     type on a create, and on an update not the scope, the name or a category
 *     sent in the same body. Checked before the query rather than left to
 *     `runValidators`, which would answer 500 for a caller's mistake.
 *   - `PUT` **moves a type between scopes**, which is the write that repairs
 *     everything created before KOL-159.
 *   - The two rules KOL-159 deliberately left alone still hold: the exact-name
 *     409 is **across scopes** (a workspace cannot hold "Owner" as both a group
 *     label and a member role) and carries `existing`, and a near-duplicate
 *     name still **creates** with a `warning` beside it.
 *   - A **rename** is refused by that same exact-name 409 (KOL-165), across
 *     scopes and case-insensitively, writing nothing — not the name, and not a
 *     scope sent in the same body. It excludes the row being renamed, so a
 *     change of case alone on its own name still saves; it is exact, so a
 *     near-duplicate rename still saves; a blank or non-string name is the same
 *     `400 Name is required` `POST` gives; and a foreign id is still 404 even
 *     when the name sent with it clashes in the caller's *own* workspace.
 *   - `POST` answers that same **`400 Name is required`** for a name that is
 *     not a name — 42, `null`, `{}`, or no `name` at all — and writes nothing,
 *     while a blank, a whitespace-only and a valid create are all exactly as
 *     they were (KOL-170). Asserted on the sentence and not on the status
 *     alone, because an `INTERNAL` body is the old 500 whatever number
 *     precedes it.
 *   - And, as a sweep over the source rather than over responses, that **no
 *     required string field under `src/routes/` is guarded with `?.trim()`** —
 *     so the shape cannot come back one route at a time, which is how this one
 *     outlived the two documents that described it as already fixed.
 *   - Another workspace's type is **404 on PUT and on DELETE**, and is still
 *     there afterwards.
 *   - And, since KOL-184, **all three writes broadcast**: one
 *     `relationship-type:created`, `:updated` or `:deleted` per write, carrying
 *     the whole row, delivered to the workspace and to no other, and never to
 *     the tab that asked — it has the response. A rename carries **both names**,
 *     because the old one is what another tab has on screen. And every refusal
 *     — the two 400s, the exact-name 409 — broadcasts nothing at all, which is
 *     what putting each frame after its write buys.
 *   - `GET`'s **`?q=` is a search term or it is no narrowing** (KOL-195): an
 *     operator object, a repeated parameter, an empty or a whitespace-only
 *     value each answer **200 with the whole vocabulary**, sorted by name as
 *     the bare list is, and never a 500; a usable term still ranks, is matched
 *     without regard to case, is trimmed, and is cut to `searchTerm`'s cap
 *     rather than refused.
 *
 * Falsification: drop `readScope` from `POST` and the first group fails with
 * every type on 'member'; drop it from `PUT` and the scope never moves; return
 * the 400 after the write and the "nothing written" assertions fail; make the
 * 409 per-scope and the cross-scope cases fail; drop the clash check from `PUT`
 * and the whole KOL-165 group answers 200; compare the whole workspace instead
 * of excluding the row being renamed and the case-only rename fails; use
 * `findSimilar` for it and the near-duplicate rename fails; read the row after
 * the clash check instead of before and the foreign-id case answers 409; put
 * `!name?.trim()` back on `POST` and the KOL-170 group gets a 500 for 42 while
 * the sweep names the line that did it; drop any of the three broadcasts and
 * its frame case fails with no frame at all; move one above its write and the
 * refusal cases see a frame for something that never happened; drop
 * `excludeClientId` and the writing tab receives its own write; drop
 * `workspaceId` and every frame case fails, since `lib/broadcaster.js` then
 * delivers to nobody; read `req.query.q.toLowerCase()` raw again and the
 * KOL-195 group's operator-object and repeated-parameter cases answer 500,
 * while `String(req.query.q)` in its place answers them an *empty* list — a
 * search for `[object Object]` — rather than the vocabulary.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_RELATIONSHIP_TYPES_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture document: the request that created it, the
 *             scope it landed with and the workspace it landed in
 *   normal  — light, plus each cross-tenant probe and refused write, with the
 *             status it got back
 *   verbose — normal, plus the names and scopes returned by every list read
 */

import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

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
import RelationshipType from '../../src/models/RelationshipType.js';

// Environment before src/app.js is imported, for the reasons in tenancy.test.js.
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.CHANGELOG_LOG_LEVEL ??= 'off';
process.env.SSE_LOG_LEVEL ??= 'off';
// The route logs every write and refusal at the light tier by default (KOL-159);
// what is asserted here is the collection, not the console.
process.env.RELATIONSHIP_TYPE_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
const { SCOPES } = await import('../../src/routes/relationshipTypes.js');
// The same module instance the app broadcasts through — one process, one client
// map — so a listener registered here receives what a route sends (KOL-184).
const { addClient, removeClient } = await import('../../src/lib/broadcaster.js');
// The route's own scorer and the cap its `?q=` is read under (KOL-195), so the
// ranking and cap cases cannot drift from either.
const { similarity } = await import('../../src/lib/similarity.js');
const { MAX_TERM_LENGTH } = await import('../../src/lib/searchFilter.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.TEST_RELATIONSHIP_TYPES_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/relationshipTypes:${level}] ${msg}`);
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

  log('light', `registered ${email} (source: POST /auth/register, template ${template ? `"${template}"` : 'not named'}) → workspace ${workspace._id}`);
  return { agent, email, workspaceId: String(workspace._id) };
}

/** POSTs a type as `who`, asserts it landed in their workspace, returns it. */
async function createType(who, body) {
  const res = await who.agent.post('/relationship-types').send(body);
  assert.equal(res.status, 201, `POST /relationship-types as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(String(res.body.workspaceId), who.workspaceId, `${who.email}'s type must land in their own workspace`);
  log('light', `created relationship type ${res.body._id} "${res.body.name}" scope ${res.body.scope} (source: POST /relationship-types as ${who.email}) in workspace ${res.body.workspaceId}`);
  return res.body;
}

/** GETs `who`'s vocabulary, logging the names and scopes at the 'verbose' tier. */
async function listTypes(who, query = {}) {
  const res = await who.agent.get('/relationship-types').query(query);
  assert.equal(res.status, 200, `GET /relationship-types as ${who.email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  assert.ok(Array.isArray(res.body), 'GET /relationship-types should return an array');
  log('verbose', `GET /relationship-types${query.q ? `?q=${query.q}` : ''} as ${who.email} → ${res.body.map(t => `${t.name} (${t.scope})`).join(', ') || '(none)'}`);
  return res.body;
}

async function typeNamed(who, name) {
  const type = (await listTypes(who)).find(t => t.name === name);
  assert.ok(type, `${who.email} should have a "${name}" type`);
  return type;
}

/** The stored row, straight from the collection — never the route's answer. */
async function stored(id) {
  return RelationshipType.findById(id).lean();
}

/** Logs a probe or refused write and its answer at the 'normal' tier. */
function probed(who, what, res) {
  log('normal', `${who.email} ${what} → ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/**
 * ─── Listening to the fan-out (KOL-184) ─────────────────────────────────────
 * `tests/http/entityTypes.test.js`' helper, one collection over: the frame
 * group at the bottom asks the same question of the same broadcaster — which
 * clients received the frame, and which did not.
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
 * keep-alive sweep writes a ping to every held response, and a fixture written
 * through another route can broadcast at any point after.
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

// Every listener any test opened. Harmless for the groups that open none.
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

  aliceSecret = await createType(alice, { name: 'Sworn enemy of', scope: 'member' });
});

after(async () => { await db.disconnect(); });

describe('scope on the way in', () => {
  test('the enum the route validates against is the model\'s own', () => {
    assert.deepEqual([...SCOPES].sort(), ['group', 'member'], 'the two label positions, and no third');
  });

  test('POST stores a group scope, in the response and in the collection', async () => {
    const created = await createType(alice, { name: '  Chain of command  ', scope: 'group' });

    assert.equal(created.name, 'Chain of command', 'the name is trimmed');
    assert.equal(created.scope, 'group', 'the scope the body asked for is the scope answered');
    assert.equal((await stored(created._id)).scope, 'group', 'and the scope stored');

    // The half of the vocabulary that was unreachable from any client before
    // KOL-159 — a group label — is now in the list the suggestions read.
    const listed = await typeNamed(alice, 'Chain of command');
    assert.equal(listed.scope, 'group');
  });

  test('POST with no scope still takes the model\'s member default', async () => {
    const created = await createType(alice, { name: 'Quartermaster of' });

    assert.equal(created.scope, 'member', "'member' is the larger vocabulary and the default");
    assert.equal((await stored(created._id)).scope, 'member');
  });

  test('a scope outside the enum is 400, and writes nothing', async () => {
    const before = await RelationshipType.countDocuments({ workspaceId: alice.workspaceId });

    const refused = probed(alice, 'POST /relationship-types scope "entity"',
      await alice.agent.post('/relationship-types').send({ name: 'Flagship of', scope: 'entity' }));

    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /scope must be one of: group, member/);
    assert.equal(await RelationshipType.countDocuments({ workspaceId: alice.workspaceId }), before,
      'a refused create writes no type at all');
    assert.ok(!(await listTypes(alice)).some(t => t.name === 'Flagship of'), 'and nothing is listed');
  });

  test('a scope outside the enum on PUT is 400, and the name in the same body is not written either', async () => {
    const type = await createType(alice, { name: 'Harbourmaster of', scope: 'member' });

    const refused = probed(alice, `PUT /relationship-types/${type._id} scope null, name "Harbour authority"`,
      await alice.agent.put(`/relationship-types/${type._id}`).send({ name: 'Harbour authority', scope: null }));

    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /scope must be one of: group, member/);
    const after = await stored(type._id);
    assert.equal(after.name, 'Harbourmaster of', 'the name in the refused body is not written');
    assert.equal(after.scope, 'member', 'nor the scope');
  });

  test('PUT moves a type between scopes, and the move is what repairs a pre-KOL-159 row', async () => {
    // The shape every create made before the route read `scope`: a group label
    // that the model's default filed as a member role.
    const wrong = await RelationshipType.create({ name: 'Blood feud', workspaceId: alice.workspaceId });
    assert.equal(wrong.scope, 'member', 'the default is what put it in the wrong vocabulary');

    const moved = probed(alice, `PUT /relationship-types/${wrong._id} scope group`,
      await alice.agent.put(`/relationship-types/${wrong._id}`).send({ scope: 'group' }));

    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.scope, 'group');
    assert.equal(moved.body.name, 'Blood feud', 'a scope-only patch leaves the name alone');
    assert.equal((await stored(wrong._id)).scope, 'group');

    // And back again, with a rename in the same body.
    const back = await alice.agent.put(`/relationship-types/${wrong._id}`).send({ name: 'Feuding with', scope: 'member' });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual([back.body.name, back.body.scope], ['Feuding with', 'member']);
  });
});

describe('what KOL-159 left exactly as it was', () => {
  test('an exact name is 409 across scopes, and carries the type that holds it', async () => {
    const member = await createType(alice, { name: 'Shipwright of', scope: 'member' });

    // Not a per-scope check: one workspace cannot hold the name twice, in
    // either position. The settings screen's only account of a refused rename
    // is this sentence, so the body has to name the row that holds the name.
    const dup = probed(alice, 'POST /relationship-types "shipwright of" as a group label',
      await alice.agent.post('/relationship-types').send({ name: 'shipwright of', scope: 'group' }));

    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'Relationship type already exists');
    assert.equal(dup.body.existing.name, 'Shipwright of');
    assert.equal(String(dup.body.existing._id), String(member._id));
    assert.equal((await stored(member._id)).scope, 'member', 'the refused create did not move the existing row');
  });

  test('a near-duplicate name still creates, with a warning beside it', async () => {
    await createType(alice, { name: 'Navigator of', scope: 'member' });

    const near = await alice.agent.post('/relationship-types').send({ name: 'Navigater of', scope: 'group' });
    assert.equal(near.status, 201, JSON.stringify(near.body));
    log('normal', `near-duplicate create → ${near.status} warning ${JSON.stringify(near.body.warning)}`);

    assert.match(near.body.warning, /Similar types exist: .*Navigator of/);
    assert.equal(near.body.scope, 'group', 'the warning does not cost it the scope it asked for');
    assert.ok(await stored(near.body._id), 'the type was created — the warning is a warning');
  });
});

describe('a rename into a name the workspace already holds (KOL-165)', () => {
  test('is 409 with the row that holds it, and writes nothing', async () => {
    const held = await createType(alice, { name: 'Cartographer of', scope: 'member' });
    const renaming = await createType(alice, { name: 'Dockmaster of', scope: 'member' });

    // Case-insensitive, like POST's: "owns" and "Owns" are the same word to a
    // vocabulary whose whole job is to stop a workspace collecting both.
    const refused = probed(alice, `PUT /relationship-types/${renaming._id} name "cartographer of"`,
      await alice.agent.put(`/relationship-types/${renaming._id}`).send({ name: 'cartographer of' }));

    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'Relationship type already exists');
    assert.equal(refused.body.existing.name, 'Cartographer of', 'the 409 names the row that holds the name');
    assert.equal(String(refused.body.existing._id), String(held._id));

    const after = await stored(renaming._id);
    assert.equal(after.name, 'Dockmaster of', 'the refused rename is not written');
    assert.equal((await stored(held._id)).name, 'Cartographer of', 'and the row that holds the name is untouched');
  });

  test('is across scopes, and the scope in the same body is not written either', async () => {
    await createType(alice, { name: 'Guild charter', scope: 'group' });
    const member = await createType(alice, { name: 'Cooper of', scope: 'member' });

    // One workspace cannot hold a name as both a group label and a member role,
    // so a rename cannot reach a name by changing scope in the same breath.
    const refused = probed(alice, `PUT /relationship-types/${member._id} name "guild charter" scope group`,
      await alice.agent.put(`/relationship-types/${member._id}`).send({ name: 'guild charter', scope: 'group' }));

    assert.equal(refused.status, 409);
    assert.equal(refused.body.existing.scope, 'group');

    const after = await stored(member._id);
    assert.deepEqual([after.name, after.scope], ['Cooper of', 'member'],
      'a refused rename writes neither the name nor the scope sent with it');
  });

  test('excludes the row being renamed, so a change of case alone on its own name saves', async () => {
    const own = await createType(alice, { name: 'Lamplighter of', scope: 'member' });

    const saved = probed(alice, `PUT /relationship-types/${own._id} name "lamplighter OF"`,
      await alice.agent.put(`/relationship-types/${own._id}`).send({ name: 'lamplighter OF' }));

    assert.equal(saved.status, 200, 'a row may not clash with itself');
    assert.equal(saved.body.name, 'lamplighter OF');
    assert.equal((await stored(own._id)).name, 'lamplighter OF');
  });

  test('is exact, so a near-duplicate rename still saves', async () => {
    await createType(alice, { name: 'Beekeeper of', scope: 'member' });
    const renaming = await createType(alice, { name: 'Apiarist of', scope: 'member' });

    // The near-duplicate rule is a warning on POST and the check here is the
    // exact one: a vocabulary that refused every similar rename could not be
    // corrected a letter at a time.
    const saved = await alice.agent.put(`/relationship-types/${renaming._id}`).send({ name: 'Beekeper of' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await stored(renaming._id)).name, 'Beekeper of');
  });

  test('a blank or non-string name is 400, and writes nothing', async () => {
    const type = await createType(alice, { name: 'Ropemaker of', scope: 'group' });

    for (const name of ['   ', '', null, 42]) {
      const refused = probed(alice, `PUT /relationship-types/${type._id} name ${JSON.stringify(name)}`,
        await alice.agent.put(`/relationship-types/${type._id}`).send({ name, scope: 'member' }));

      assert.equal(refused.status, 400, `name ${JSON.stringify(name)} must be a 400, never a 500`);
      assert.equal(refused.body.error, 'Name is required');
      const after = await stored(type._id);
      assert.deepEqual([after.name, after.scope], ['Ropemaker of', 'group'],
        'the refused body writes neither the name nor the scope sent with it');
    }
  });

  test("a foreign id is still 404, even when the name clashes in the caller's own workspace", async () => {
    // The row is read before any name is compared: a 409 for an id bob does not
    // own would answer a rename of a row that is not there to rename.
    await createType(bob, { name: 'Shared word', scope: 'member' });

    const refused = probed(bob, `PUT /relationship-types/${aliceSecret._id} name "Shared word"`,
      await bob.agent.put(`/relationship-types/${aliceSecret._id}`).send({ name: 'Shared word' }));

    assert.equal(refused.status, 404);
    assert.equal(refused.body.error, 'Not found');
    assert.equal((await stored(aliceSecret._id)).name, 'Sworn enemy of');
  });
});

/**
 * Comments blanked rather than removed, so a line number still points at its
 * line: this suite's header and the route's both quote `!name?.trim()` in
 * prose, and a sweep that read prose would fail on the sentence describing the
 * fix. Otherwise `errorShape.test.js`'s helper, which sweeps the same tree for
 * a caught message in a response body.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Every `.js` file under `src/routes/`, subdirectories included. */
function routeSources() {
  const root = path.resolve(import.meta.dirname, '../..');
  const files = [];
  const stack = ['src/routes'];
  while (stack.length) {
    const relDir = stack.pop();
    for (const entry of readdirSync(path.join(root, relDir), { withFileTypes: true })) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) { stack.push(rel); continue; }
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      files.push({ rel, source: stripComments(readFileSync(path.join(root, rel), 'utf8')) });
    }
  }
  return files;
}

/**
 * The guard shape, not every `?.trim()`. A bare `grep -n '?\.trim()'
 * server/src/routes/*.js` has one legitimate hit — `conversations.js` trims a
 * title out of a provider's answer that may not be there — and a sweep that
 * failed on that would be deleted the first time somebody read a model's reply.
 * What is refused is the *negation*: `!x?.trim()` reads as a required-field
 * refusal and is only null-safe, so it throws on the one input a typed guard
 * refuses. The typed `typeof x !== 'string' || !x.trim()` that every other
 * route uses matches neither pattern.
 */
const GUARD_SHAPES = [
  // `!name?.trim()`, `!(name?.trim())`, `&& !name?.trim()`, …
  /![\s(]*[A-Za-z_$][\w$]*\s*\?\.\s*trim\s*\(\s*\)/,
  // and an optional trim anywhere inside a single-line condition.
  /\bif\s*\([^)]*\?\.\s*trim\s*\(\s*\)/,
];

describe('a name that is not a name, on POST (KOL-170)', () => {
  test('a non-string name is 400 Name is required, never a 500, and writes nothing', async () => {
    const before = await RelationshipType.countDocuments({ workspaceId: alice.workspaceId });

    for (const name of [42, 0, null, {}, true, ['Flagship of']]) {
      const refused = probed(alice, `POST /relationship-types name ${JSON.stringify(name)}`,
        await alice.agent.post('/relationship-types').send({ name, scope: 'group' }));

      assert.equal(refused.status, 400, `name ${JSON.stringify(name)} must be a 400, never a 500`);
      // The sentence, not the status alone: `{ error: 'INTERNAL', ref }` is the
      // fault reported in the wrong place whatever number arrives with it.
      assert.equal(refused.body.error, 'Name is required');
      assert.equal(refused.body.ref, undefined, 'a refusal the route chose carries no 500 ref');
    }

    assert.equal(await RelationshipType.countDocuments({ workspaceId: alice.workspaceId }), before,
      'a refused create writes no type at all');
  });

  test('a missing, blank or whitespace-only name is the same 400, exactly as before', async () => {
    const before = await RelationshipType.countDocuments({ workspaceId: alice.workspaceId });

    // `{}` is the missing-name case: the body really arrives without the key.
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: '\t\n' }]) {
      const refused = probed(alice, `POST /relationship-types ${JSON.stringify(body)}`,
        await alice.agent.post('/relationship-types').send({ ...body, scope: 'member' }));

      assert.equal(refused.status, 400);
      assert.equal(refused.body.error, 'Name is required');
    }

    assert.equal(await RelationshipType.countDocuments({ workspaceId: alice.workspaceId }), before,
      'and none of those wrote a type either');
  });

  test('a valid create is untouched: 201, trimmed, and in the scope it asked for', async () => {
    const created = await createType(alice, { name: '  Standard-bearer of  ', scope: 'group' });

    assert.deepEqual([created.name, created.scope], ['Standard-bearer of', 'group']);
    assert.equal((await stored(created._id)).name, 'Standard-bearer of');
  });

  test('no required string field under src/routes is guarded with `?.trim()`', () => {
    const offenders = [];
    for (const { rel, source } of routeSources()) {
      source.split('\n').forEach((line, i) => {
        if (GUARD_SHAPES.some(shape => shape.test(line))) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }

    assert.deepEqual(offenders, [],
      '`!x?.trim()` reads as a required-field refusal but throws on a non-string, which ' +
      "errorHandler publishes as 500 INTERNAL for a caller's mistake. Use the typed guard every " +
      "other route uses — `typeof x !== 'string' || !x.trim()`:\n" + offenders.join('\n'));
  });

  test('the sweep matches the guard it is looking for, and not its replacement', () => {
    // Without this, the sweep above is a list that is empty either because the
    // routes are clean or because the patterns stopped matching anything.
    const removed = "    if (!name?.trim()) return res.status(400).json({ error: 'Name is required' });";
    const shipped = "    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Name is required' });";
    const provider = "      const raw = (response.choices?.[0]?.message?.content?.trim() ?? '').replace(/^[\"']|[\"']$/g, '').trim();";

    assert.ok(GUARD_SHAPES.some(shape => shape.test(removed)), 'the line KOL-170 removed must still be recognised');
    assert.ok(GUARD_SHAPES.every(shape => !shape.test(shipped)), 'and the typed guard that replaced it must not be');
    assert.ok(GUARD_SHAPES.every(shape => !shape.test(provider)),
      "nor conversations.js's read of a provider's answer, which is not a guard at all");
  });
});

/**
 * `?q=` through the real query parser (KOL-195).
 *
 * The queries are written as they travel — percent-encoded, in the URL — rather
 * than handed to superagent's `.query()`, because what is under test is what
 * Express's extended parser builds out of the string: `q[a]=b` an object,
 * `q=a&q=b` an array. Carol is registered for this group alone, so the
 * vocabulary it ranks over is the default template's plus the three names
 * below and nothing another group renamed or deleted on the way here.
 */
describe('?q= on the list is a search term or no narrowing (KOL-195)', () => {
  let carol;
  /** Carol's whole vocabulary as the bare list answers it: sorted by name. */
  let whole;

  /** GETs `/relationship-types<query>` as carol, raw, and returns the response. */
  async function search(query) {
    const res = await carol.agent.get(`/relationship-types${query}`);
    log('normal', `GET /relationship-types${query} as ${carol.email} → ${res.status}, ${Array.isArray(res.body) ? `${res.body.length} row(s)` : JSON.stringify(res.body)}`);
    return res;
  }

  const names = (rows) => rows.map(t => t.name);

  before(async () => {
    carol = await registerUser('carol@example.test');
    // One exact match, one that only contains the term, and one that shares a
    // single trigram with it and so must be left out.
    await createType(carol, { name: 'owns', scope: 'member' });
    await createType(carol, { name: 'Co-owns', scope: 'group' });
    await createType(carol, { name: 'Owner of', scope: 'member' });
    whole = await listTypes(carol);
    assert.ok(whole.length > 3, `premise: carol's vocabulary is the seeded one plus three, has ${whole.length}`);
  });

  test('a value that is not a string answers 200 with the whole vocabulary, never a 500', async () => {
    const queries = [
      ['?q%5Ba%5D=b', 'q[a]=b — an object'],
      ['?q=a&q=b', 'a repeated parameter, which arrives as an array'],
      ['?q%5B%5D=owns', 'q[]=owns — an array of one'],
      ['?q%5B%24regex%5D=.', 'q[$regex]=. — an operator object'],
      ['?q%5B%24ne%5D=owns', 'q[$ne]=owns — another'],
    ];

    for (const [query, what] of queries) {
      const res = await search(query);
      assert.equal(res.status, 200, `${what} (${query}) answered ${res.status} ${JSON.stringify(res.body)}`);
      assert.deepEqual(res.body, whole, `${what} (${query}) should be the whole vocabulary, in the bare list's order`);
    }
  });

  test('an empty or whitespace-only q is no narrowing either', async () => {
    for (const query of ['?q=', '?q=%20%20', '?q=%09']) {
      const res = await search(query);
      assert.equal(res.status, 200, `${query} answered ${res.status}`);
      assert.deepEqual(res.body, whole, `${query} should be the whole vocabulary`);
    }
  });

  test('a usable q still ranks: the exact name first, then what contains it, and nothing else', async () => {
    const res = await search('?q=owns');
    assert.equal(res.status, 200);

    assert.deepEqual(names(res.body), ['owns', 'Co-owns'], `?q=owns answered ${names(res.body).join(', ')}`);
    assert.ok(res.body.length < whole.length, 'a usable term narrows the list');

    // Best match first, by the route's own scorer.
    const scores = res.body.map(t => similarity('owns', t.name));
    assert.equal(scores[0], 1, 'the exact name scores 1');
    for (let i = 1; i < scores.length; i++) {
      assert.ok(scores[i] <= scores[i - 1], `the ranking is not descending: ${scores.join(', ')}`);
    }
    // Every row is carol's own, exactly as it is on the bare list.
    for (const row of res.body) assert.equal(String(row.workspaceId), carol.workspaceId);
  });

  test('it is matched without regard to case, and trimmed', async () => {
    const lower = (await search('?q=owns')).body;

    for (const query of ['?q=OWNS', '?q=Owns', '?q=%20%20owns%20']) {
      const res = await search(query);
      assert.equal(res.status, 200, `${query} answered ${res.status}`);
      assert.deepEqual(res.body, lower, `${query} should answer what ?q=owns answers`);
    }
  });

  test('a q with nothing like it in the vocabulary is an empty list, not the whole one', async () => {
    // "No narrowing" is for a value nobody could have meant as a term. A term
    // that simply matches nothing is still a search, and its answer is nothing.
    const res = await search('?q=zzzzqqqq');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  });

  test("a q past searchTerm's cap is cut to it, not refused", async () => {
    // The term, then padding out past the cap, then a tail: cut at the cap and
    // trimmed again, what is left is the term. Uncapped, the whole string is
    // the term and matches nothing.
    const padded = `owns${' '.repeat(MAX_TERM_LENGTH + 100)}zzz`;
    const res = await search(`?q=${encodeURIComponent(padded)}`);

    assert.equal(res.status, 200, `a long q answered ${res.status}`);
    assert.deepEqual(names(res.body), ['owns', 'Co-owns'], `the capped term answered ${names(res.body).join(', ')}`);
  });

  test("an unusable q answers the caller's own vocabulary and nobody else's", async () => {
    // "No narrowing" drops the search, never the workspace clause.
    const res = await search('?q%5Ba%5D=b');
    assert.equal(res.status, 200);

    for (const row of res.body) assert.equal(String(row.workspaceId), carol.workspaceId);
    assert.ok(!res.body.some(t => String(t._id) === String(aliceSecret._id)), "alice's type is not in carol's list");
  });
});

describe('another workspace', () => {
  test("alice's type is 404 on PUT and on DELETE for bob, and is still there afterwards", async () => {
    const put = probed(bob, `PUT /relationship-types/${aliceSecret._id}`,
      await bob.agent.put(`/relationship-types/${aliceSecret._id}`).send({ name: 'Taken over', scope: 'group' }));
    assert.equal(put.status, 404, 'a foreign id is 404, never 403: nothing may confirm it exists elsewhere');
    assert.equal(put.body.error, 'Not found');

    const del = probed(bob, `DELETE /relationship-types/${aliceSecret._id}`,
      await bob.agent.delete(`/relationship-types/${aliceSecret._id}`));
    assert.equal(del.status, 404);

    const survivor = await stored(aliceSecret._id);
    assert.ok(survivor, "alice's type survived both");
    assert.deepEqual([survivor.name, survivor.scope], ['Sworn enemy of', 'member']);
    assert.ok(!(await listTypes(bob)).some(t => String(t._id) === String(aliceSecret._id)),
      "and never appears in bob's vocabulary");
  });

  test("bob's own create lands in bob's workspace, not alice's", async () => {
    const mine = await createType(bob, { name: 'Rival of', scope: 'group' });
    assert.equal(String((await stored(mine._id)).workspaceId), bob.workspaceId);
    assert.ok(!(await listTypes(alice)).some(t => String(t._id) === String(mine._id)));
  });
});

/**
 * The three frames (KOL-184).
 *
 * This route never imported `broadcast` at all: its create, rename and delete
 * were the last registry writes in the product that went out silently, while
 * `client/src/components/RelationshipsSection.vue` loads the label vocabulary
 * exactly once, in `onMounted`, into the list behind every label field in the
 * section. So a tab that heard none of them offered a word that is gone and
 * missed the one just added — the `owns`/`Owns` drift this vocabulary exists to
 * prevent, arriving through the one screen built to manage it.
 *
 * Asserted on `entityTypes.test.js`' terms, since it is the same question one
 * collection over: the whole row, delivered to the workspace and to no other,
 * and never to the tab that asked. Plus the half that is easy to get wrong in
 * the other direction — **a refused write sends nothing at all**, which is what
 * putting each broadcast after its write buys, and which matters here because
 * every refusal this route gives is one a person hits while tidying a
 * vocabulary.
 */
describe("every write's frame (KOL-184)", () => {
  let writer;
  let outsider;

  before(async () => {
    writer = await withUserId(await registerUser('rtype-writer@example.test'));
    outsider = await withUserId(await registerUser('rtype-outsider@example.test'));
    assert.notEqual(writer.workspaceId, outsider.workspaceId);
  });

  /** POSTs a type as `writer`, optionally echoing a client id. */
  function create(body, clientId = null) {
    const req = writer.agent.post('/relationship-types');
    if (clientId) req.set('X-SSE-Client-Id', clientId);
    return req.send(body);
  }

  /** PUTs one of `writer`'s types, optionally echoing a client id. */
  function edit(typeId, body, clientId = null) {
    const req = writer.agent.put(`/relationship-types/${typeId}`);
    if (clientId) req.set('X-SSE-Client-Id', clientId);
    return req.send(body);
  }

  /** DELETEs one of `writer`'s types, optionally echoing a client id. */
  function destroy(typeId, clientId = null) {
    const req = writer.agent.delete(`/relationship-types/${typeId}`);
    if (clientId) req.set('X-SSE-Client-Id', clientId);
    return req.send();
  }

  test('a create sends one relationship-type:created, scoped to the workspace and never to the writer', async () => {
    const writing = listen('rtype-writer/writing-tab', writer);
    const other = listen('rtype-writer/other-tab', writer);
    const outside = listen('rtype-outsider/tab', outsider);

    const res = probed(writer, 'POST /relationship-types "Crewed by"',
      await create({ name: 'Crewed by', scope: 'group' }, writing.clientId));
    assert.equal(res.status, 201, JSON.stringify(res.body));

    const frames = other.named('relationship-type:created');
    assert.equal(frames.length, 1, 'exactly one frame for the new type');
    // The whole row: `scope` is what decides which label field offers the word,
    // and the two categories are what the settings row renders beside the name.
    assert.deepEqual(frames[0].data.relationshipType, {
      _id: String(res.body._id),
      name: 'Crewed by',
      scope: 'group',
      sourceCategory: null,
      targetCategory: null,
    }, 'the whole row, so a tab patches its suggestions without a refetch');

    assert.equal(writing.named('relationship-type:created').length, 0, 'the writing tab has the response');
    assert.equal(outside.named('relationship-type:created').length, 0, 'another workspace sees nothing');
  });

  test('a rename sends one relationship-type:updated carrying both names', async () => {
    const type = await createType(writer, { name: 'Serves aboard', scope: 'member' });
    const writing = listen('rtype-writer/writing-tab', writer);
    const other = listen('rtype-writer/other-tab', writer);
    const outside = listen('rtype-outsider/tab', outsider);

    const res = probed(writer, `PUT /relationship-types/${type._id} name "Crew of"`,
      await edit(type._id, { name: 'Crew of' }, writing.clientId));
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const frames = other.named('relationship-type:updated');
    assert.equal(frames.length, 1, 'exactly one frame for the renamed type');
    assert.equal(frames[0].data.relationshipType.name, 'Crew of', 'the row as it stands now');
    assert.equal(frames[0].data.relationshipType.scope, 'member');
    // Both names: the old one is the word the other tab has in its suggestions.
    assert.equal(frames[0].data.from, 'Serves aboard');
    assert.equal(frames[0].data.to, 'Crew of');

    assert.equal(writing.named('relationship-type:updated').length, 0, 'the writing tab has the response');
    assert.equal(outside.named('relationship-type:updated').length, 0, 'another workspace sees nothing');
  });

  test('a scope move sends the same frame, with the name on both sides', async () => {
    // One frame covers every PUT that landed, rather than a second vocabulary of
    // "which field moved": a scope move changes which label field offers the
    // word, which is as much a repaint as a rename.
    const type = await createType(writer, { name: 'Flagship of', scope: 'member' });
    const other = listen('rtype-writer/other-tab', writer);

    const res = await edit(type._id, { scope: 'group' });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const frames = other.named('relationship-type:updated');
    assert.equal(frames.length, 1);
    assert.equal(frames[0].data.relationshipType.scope, 'group', 'the half of the vocabulary it moved to');
    assert.deepEqual([frames[0].data.from, frames[0].data.to], ['Flagship of', 'Flagship of']);
  });

  test('a delete sends one relationship-type:deleted, naming the id that is gone', async () => {
    const type = await createType(writer, { name: 'Quartered with', scope: 'member' });
    const writing = listen('rtype-writer/writing-tab', writer);
    const other = listen('rtype-writer/other-tab', writer);
    const outside = listen('rtype-outsider/tab', outsider);

    const res = await destroy(type._id, writing.clientId);
    assert.equal(res.status, 204, JSON.stringify(res.body));

    const frames = other.named('relationship-type:deleted');
    assert.equal(frames.length, 1, 'exactly one frame for the type that went');
    // The id is what a listener drops; the row is what it can say went.
    assert.equal(frames[0].data.relationshipTypeId, String(type._id));
    assert.equal(frames[0].data.relationshipType.name, 'Quartered with');
    assert.equal(frames[0].data.relationshipType.scope, 'member');

    assert.equal(writing.named('relationship-type:deleted').length, 0, 'the writing tab has the response');
    assert.equal(outside.named('relationship-type:deleted').length, 0, 'another workspace sees nothing');
  });

  test('a create refused as a duplicate name sends no frame', async () => {
    await createType(writer, { name: 'Bonded to', scope: 'member' });
    const other = listen('rtype-writer/other-tab', writer);

    // Case-insensitively, and across scopes — the 409 this route has always given.
    const res = probed(writer, 'POST /relationship-types "bonded to" as a group label',
      await create({ name: 'bonded to', scope: 'group' }));
    assert.equal(res.status, 409);

    assert.equal(other.named('relationship-type:created').length, 0, 'nothing was created, so nothing is announced');
  });

  test('a create refused for a name that is not a name sends no frame', async () => {
    const other = listen('rtype-writer/other-tab', writer);

    assert.equal((await create({ name: 42 })).status, 400);
    assert.equal((await create({ name: '   ' })).status, 400);
    assert.equal((await create({ name: 'Signalled by', scope: 'entity' })).status, 400);

    assert.equal(other.named('relationship-type:created').length, 0, 'three refusals, three silences');
  });

  test('a rename refused as a duplicate name sends no frame, and nor does a refused scope', async () => {
    const held = await createType(writer, { name: 'Pilot of', scope: 'member' });
    const renaming = await createType(writer, { name: 'Navigator of', scope: 'member' });
    const other = listen('rtype-writer/other-tab', writer);

    assert.equal((await edit(renaming._id, { name: 'pilot of' })).status, 409);
    assert.equal((await edit(renaming._id, { name: 'Helmsman of', scope: null })).status, 400);

    assert.equal(other.named('relationship-type:updated').length, 0, 'neither write landed, so neither is announced');
    assert.equal((await stored(renaming._id)).name, 'Navigator of', 'and the row still holds its own name');
    assert.equal((await stored(held._id)).name, 'Pilot of');
  });

  test('a write refused as a foreign id sends no frame to either workspace', async () => {
    const theirs = await createType(outsider, { name: 'Interloper of', scope: 'member' });
    const other = listen('rtype-writer/other-tab', writer);
    const theirTab = listen('rtype-outsider/tab', outsider);

    assert.equal((await edit(theirs._id, { name: 'Taken over' })).status, 404);
    assert.equal((await destroy(theirs._id)).status, 404);

    assert.equal(other.named('relationship-type:updated').length, 0);
    assert.equal(theirTab.named('relationship-type:updated').length, 0);
    assert.equal(theirTab.named('relationship-type:deleted').length, 0, 'nothing may even hint the id exists elsewhere');
    assert.ok(await stored(theirs._id), 'and the type is still there');
  });
});
