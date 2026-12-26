/**
 * Per-workspace change-log retention over the real stack (KOL-019).
 *
 * The 30-day `ChangeLog` TTL used to be a property of the collection: one
 * index, one schedule, every tenant. The Decision Log's git-native entry says
 * history cannot expire once versioning is the product, so expiry is now a
 * property of the row (`expiresAt`) stamped from a property of the workspace
 * (`historyRetentionDays`). This file pins the parts of that which can be
 * asserted without waiting for MongoDB's TTL monitor — the dates and the
 * index, not the deletion.
 *
 * What it pins:
 *
 *   - the collection carries **one TTL index, on `expiresAt`, with
 *     `expireAfterSeconds: 0`**, and **no TTL on `createdAt`** — the one
 *     assertion that fails if the old collection-wide index is declared again,
 *     and the reason the migration script exists for deployments that still
 *     have it;
 *   - a row written in a workspace that has said nothing is stamped
 *     **`createdAt` + 30 days**, so deploying this changes no one's retention;
 *   - a workspace whose document predates the field (no `historyRetentionDays`
 *     at all) reads as the **default**, not as "forever" — reading an absence
 *     as forever would silently lift the TTL for the whole product;
 *   - an owner setting **null** gets history kept forever: the response, the
 *     stored document, the rows **already written** (re-stamped) and the rows
 *     written afterwards all say so;
 *   - setting a **number** again re-stamps every row to `createdAt + n days`,
 *     so the lift is reversible rather than one-way;
 *   - an **editor** is 403 `NOT_WORKSPACE_OWNER` and nothing moves;
 *   - `0`, `-1`, `1.5`, `"30"`, an operator object and 3651 are each **400
 *     `INVALID_HISTORY_RETENTION`** that writes nothing — the KOL-044 typing
 *     rule, applied to a body value this time;
 *   - `PATCH {}` is still **400 `INVALID_WORKSPACE_NAME`**, a rename does not
 *     reset retention and a retention change does not rename;
 *   - the change is **scoped**: lifting alice's retention leaves bob's rows
 *     stamped, which is the assertion a missing `workspaceId` on the re-stamp
 *     would fail;
 *   - `GET /activity` publishes **this workspace's** horizon — 30 by default,
 *     null when it keeps everything.
 *
 * Falsification checks: drop the `restampWorkspaceHistory` call from
 * `PATCH /workspace` and the "rows already written" cases must fail; give
 * `expiresAt` a `default: null` in models/ChangeLog.js and the stamping cases
 * must fail; read an absent `historyRetentionDays` as null in
 * `lib/historyRetention.js` and the legacy-workspace case must fail.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_HISTORY_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture, naming what created it
 *   normal  — light, plus every request, its status and body
 *   verbose — normal, plus the stored expiry of every row read back
 */

import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import bcrypt from 'bcrypt';
import session from 'express-session';
import mongoose from 'mongoose';

import { CLIENT_ORIGIN, originAgent } from '../helpers/origin.js';
import * as db from '../helpers/db.js';
import { SUITE_AUTH_LIMITS } from '../helpers/suiteLimits.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import ChangeLog from '../../src/models/ChangeLog.js';

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.CLIENT_ORIGIN = CLIENT_ORIGIN;
process.env.ORIGIN_GUARD_LOG_LEVEL ??= 'off';
delete process.env.BEARER_TOKEN;
process.env.SEED_LOG_LEVEL ??= 'off';
process.env.WORKSPACE_LOG_LEVEL ??= 'off';
process.env.HISTORY_LOG_LEVEL ??= 'off';
process.env.CHANGELOG_LOG_LEVEL ??= 'off';

const { createApp } = await import('../../src/app.js');
const {
  DEFAULT_HISTORY_RETENTION_DAYS,
  MAX_HISTORY_RETENTION_DAYS,
} = await import('../../src/lib/historyRetention.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  const active = LEVELS[process.env.TEST_HISTORY_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/history:${level}] ${msg}`);
}

const PASSWORD = 'correct-horse-battery-staple';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

let app;
let alice;
let bob;
let editor;

async function registerUser(email, workspaceName) {
  const agent = originAgent(app);
  const res = await agent.post('/auth/register').send({ email, password: PASSWORD, workspaceName });
  assert.equal(res.status, 201, `POST /auth/register (${email}) failed: ${res.status} ${JSON.stringify(res.body)}`);

  const user = await User.findOne({ email }).select('_id').lean();
  const workspace = await Workspace.findOne({ 'members.userId': user._id }).select('_id name').lean();
  log('light', `registered ${email} (source: POST /auth/register) → workspace ${workspace._id} "${workspace.name}"`);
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
  log('light', `added ${email} to workspace ${workspaceId} as ${role} (source: direct User.create + $push)`);
  return { agent, email, userId: String(user._id), workspaceId: String(workspaceId), role };
}

/**
 * One audit row, written through the model so the stamping hook runs — the
 * same path `lib/changeLogger.js` takes. `createdAt` is settable so a row can
 * be older than the test run.
 */
async function writeRow(workspaceId, { createdAt = new Date(), title = 'A row' } = {}) {
  const row = await ChangeLog.create({
    workspaceId,
    entityId: new mongoose.Types.ObjectId(),
    entityTitle: title,
    changeType: 'updated',
    actorType: 'user',
    actorLabel: 'tests',
    createdAt,
  });
  log('verbose', `wrote row ${row._id} in workspace ${workspaceId} createdAt ${createdAt.toISOString()} → expiresAt ${row.expiresAt?.toISOString() ?? 'null'}`);
  return row;
}

/** Every row of a workspace, straight from the database. */
async function rowsOf(workspaceId) {
  const rows = await ChangeLog.find({ workspaceId }).select('createdAt expiresAt').lean();
  log('verbose', `workspace ${workspaceId} rows: ${rows.map(r => `${r.createdAt.toISOString()} → ${r.expiresAt === null ? 'never' : r.expiresAt?.toISOString() ?? 'absent'}`).join(', ') || '(none)'}`);
  return rows;
}

/** The stored retention, straight from the database (undefined when absent). */
async function storedRetention(workspaceId) {
  const doc = await Workspace.findById(workspaceId).select('historyRetentionDays').lean();
  return Object.hasOwn(doc ?? {}, 'historyRetentionDays') ? doc.historyRetentionDays : undefined;
}

async function patchAs(who, body, label) {
  const res = await who.agent.patch('/workspace').send(body);
  log('normal', `${label} → ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/** Asserts a row expires `days` after it was written, to the second. */
function assertExpiry(row, days, label) {
  if (days === null) {
    assert.equal(row.expiresAt, null, `${label}: expected no expiry, got ${row.expiresAt}`);
    return;
  }
  assert.ok(row.expiresAt instanceof Date, `${label}: expected a date, got ${row.expiresAt}`);
  const expected = row.createdAt.getTime() + days * MS_PER_DAY;
  assert.ok(
    Math.abs(row.expiresAt.getTime() - expected) < 1000,
    `${label}: expected ${new Date(expected).toISOString()} (createdAt + ${days}d), got ${row.expiresAt.toISOString()}`,
  );
}

before(async () => {
  await db.connect();
  app = createApp({ sessionStore: new session.MemoryStore(), authLimits: SUITE_AUTH_LIMITS });

  alice = await registerUser('alice@example.test', "Alice's Bible");
  bob = await registerUser('bob@example.test', "Bob's Compendium");
  assert.notEqual(alice.workspaceId, bob.workspaceId);
  editor = await addMember('editor@example.test', alice.workspaceId, 'editor');
});

after(async () => { await db.disconnect(); });

// Each test starts from the default, and from a change log holding only what
// the test itself writes.
beforeEach(async () => {
  await ChangeLog.deleteMany({});
  await Workspace.updateMany({}, { $set: { historyRetentionDays: DEFAULT_HISTORY_RETENTION_DAYS } });
});

describe('the TTL index', () => {
  test('is per document, on expiresAt, and no longer on createdAt', async () => {
    const indexes = await ChangeLog.collection.indexes();
    const ttl = indexes.filter(ix => ix.expireAfterSeconds !== undefined);
    log('normal', `changelogs TTL indexes: ${JSON.stringify(ttl)}`);

    assert.equal(ttl.length, 1, `expected exactly one TTL index, got ${JSON.stringify(ttl.map(ix => ix.name))}`);
    assert.deepEqual(ttl[0].key, { expiresAt: 1 });
    assert.equal(ttl[0].expireAfterSeconds, 0, 'the stored date must BE the deadline, not an offset from it');
    assert.ok(
      !indexes.some(ix => ix.expireAfterSeconds !== undefined && Object.hasOwn(ix.key ?? {}, 'createdAt')),
      'the collection-wide createdAt TTL must be gone — it cannot exempt a workspace',
    );
  });
});

describe('stamping a new row', () => {
  test('uses the 30-day default when the workspace has said nothing', async () => {
    const row = await writeRow(alice.workspaceId);
    assertExpiry(row, DEFAULT_HISTORY_RETENTION_DAYS, 'default workspace');
  });

  test('reads a workspace that predates the field as the default, not as forever', async () => {
    await Workspace.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(alice.workspaceId) },
      { $unset: { historyRetentionDays: '' } },
    );
    assert.equal(await storedRetention(alice.workspaceId), undefined, 'the field should now be absent');

    const row = await writeRow(alice.workspaceId);
    assertExpiry(row, DEFAULT_HISTORY_RETENTION_DAYS, 'pre-KOL-019 workspace');

    const res = await alice.agent.get('/workspace');
    assert.equal(res.status, 200);
    assert.equal(res.body.historyRetentionDays, DEFAULT_HISTORY_RETENTION_DAYS,
      'an absent field must be reported as the default rather than as null');
  });

  test('keeps an expiry the caller set explicitly', async () => {
    const row = await ChangeLog.create({
      workspaceId: alice.workspaceId,
      entityId: new mongoose.Types.ObjectId(),
      entityTitle: 'Set by the caller',
      changeType: 'created',
      actorType: 'user',
      actorLabel: 'tests',
      expiresAt: null,
    });
    assert.equal(row.expiresAt, null, 'an explicit null is a caller saying "keep this forever"');
  });
});

describe('PATCH /workspace { historyRetentionDays }', () => {
  test('null keeps history forever: the response, the document, the old rows and the new ones', async () => {
    const old = await writeRow(alice.workspaceId, { createdAt: new Date(Date.now() - 20 * MS_PER_DAY), title: 'Written before the change' });
    assertExpiry(old, DEFAULT_HISTORY_RETENTION_DAYS, 'before the change');

    const res = await patchAs(alice, { historyRetentionDays: null }, 'alice lifts retention');
    assert.equal(res.status, 200);
    assert.equal(res.body.historyRetentionDays, null);
    assert.equal(await storedRetention(alice.workspaceId), null);

    const [stored] = await rowsOf(alice.workspaceId);
    assert.equal(stored.expiresAt, null, 'a row written before the lift must be re-stamped, or it expires anyway');

    const fresh = await writeRow(alice.workspaceId, { title: 'Written after the change' });
    assert.equal(fresh.expiresAt, null);
  });

  test('a number re-stamps every row from its own createdAt, so the lift is reversible', async () => {
    const createdAt = new Date(Date.now() - 3 * MS_PER_DAY);
    await writeRow(alice.workspaceId, { createdAt });
    await patchAs(alice, { historyRetentionDays: null }, 'alice lifts retention');

    const res = await patchAs(alice, { historyRetentionDays: 7 }, 'alice sets 7 days');
    assert.equal(res.status, 200);
    assert.equal(res.body.historyRetentionDays, 7);

    const rows = await rowsOf(alice.workspaceId);
    assert.equal(rows.length, 1);
    assertExpiry(rows[0], 7, 'after setting 7 days');
  });

  test('is scoped: lifting one workspace leaves every other one stamped', async () => {
    await writeRow(alice.workspaceId, { title: "alice's row" });
    const bobRow = await writeRow(bob.workspaceId, { title: "bob's row" });

    await patchAs(alice, { historyRetentionDays: null }, 'alice lifts retention');

    const [aliceStored] = await rowsOf(alice.workspaceId);
    const [bobStored] = await rowsOf(bob.workspaceId);
    assert.equal(aliceStored.expiresAt, null);
    assertExpiry(bobStored, DEFAULT_HISTORY_RETENTION_DAYS, "bob's row after alice's change");
    assert.equal(bobStored.expiresAt.getTime(), bobRow.expiresAt.getTime(), "bob's row must not have been touched");
    assert.equal(await storedRetention(bob.workspaceId), DEFAULT_HISTORY_RETENTION_DAYS);
  });

  test('an editor is refused and nothing moves', async () => {
    const row = await writeRow(alice.workspaceId);

    const res = await patchAs(editor, { historyRetentionDays: null }, 'editor tries to lift retention');
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'NOT_WORKSPACE_OWNER');

    assert.equal(await storedRetention(alice.workspaceId), DEFAULT_HISTORY_RETENTION_DAYS);
    const [stored] = await rowsOf(alice.workspaceId);
    assert.equal(stored.expiresAt.getTime(), row.expiresAt.getTime());
  });

  test('an unauthenticated call is 401', async () => {
    const res = await originAgent(app).patch('/workspace').send({ historyRetentionDays: null });
    assert.equal(res.status, 401);
  });

  for (const [label, value] of [
    ['zero days', 0],
    ['a negative number', -1],
    ['a fraction of a day', 1.5],
    ['a numeric string', '30'],
    ['an operator object', { $gt: 0 }],
    ['past the maximum', MAX_HISTORY_RETENTION_DAYS + 1],
    ['a boolean', true],
  ]) {
    test(`refuses ${label} with 400 INVALID_HISTORY_RETENTION and writes nothing`, async () => {
      const row = await writeRow(alice.workspaceId);

      const res = await patchAs(alice, { historyRetentionDays: value }, `alice sends ${JSON.stringify(value)}`);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'INVALID_HISTORY_RETENTION');

      assert.equal(await storedRetention(alice.workspaceId), DEFAULT_HISTORY_RETENTION_DAYS);
      const [stored] = await rowsOf(alice.workspaceId);
      assert.equal(stored.expiresAt.getTime(), row.expiresAt.getTime(), 'a refused change must not re-stamp');
    });
  }

  test('accepts the maximum', async () => {
    const res = await patchAs(alice, { historyRetentionDays: MAX_HISTORY_RETENTION_DAYS }, 'alice sends the maximum');
    assert.equal(res.status, 200);
    assert.equal(res.body.historyRetentionDays, MAX_HISTORY_RETENTION_DAYS);
  });
});

describe('PATCH /workspace with the two fields together', () => {
  test('a body naming neither is still the invalid name it always was', async () => {
    const res = await patchAs(alice, {}, 'alice sends an empty body');
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'INVALID_WORKSPACE_NAME');
  });

  test('a rename does not reset retention', async () => {
    await patchAs(alice, { historyRetentionDays: null }, 'alice lifts retention');
    const res = await patchAs(alice, { name: 'Renamed' }, 'alice renames');

    assert.equal(res.status, 200);
    assert.equal(res.body.name, 'Renamed');
    assert.equal(res.body.historyRetentionDays, null);
    assert.equal(await storedRetention(alice.workspaceId), null);
  });

  test('a retention change does not require a name, and does not rename', async () => {
    const before = (await alice.agent.get('/workspace')).body.name;
    const res = await patchAs(alice, { historyRetentionDays: 90 }, 'alice sets 90 days');

    assert.equal(res.status, 200);
    assert.equal(res.body.name, before);
    assert.equal(res.body.historyRetentionDays, 90);
  });

  test('both at once, and an invalid name refuses the whole body', async () => {
    const ok = await patchAs(alice, { name: 'Both', historyRetentionDays: 14 }, 'alice sends both');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.name, 'Both');
    assert.equal(ok.body.historyRetentionDays, 14);

    const bad = await patchAs(alice, { name: '   ', historyRetentionDays: null }, 'alice sends a blank name with a valid retention');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'INVALID_WORKSPACE_NAME');
    assert.equal(await storedRetention(alice.workspaceId), 14, 'a refused name must not let the retention through');
  });
});

describe('GET /activity', () => {
  test("publishes this workspace's horizon, not the product's", async () => {
    const asDefault = await alice.agent.get('/activity');
    assert.equal(asDefault.status, 200);
    assert.equal(asDefault.body.horizonDays, DEFAULT_HISTORY_RETENTION_DAYS);

    await patchAs(alice, { historyRetentionDays: null }, 'alice lifts retention');

    const lifted = await alice.agent.get('/activity');
    assert.equal(lifted.status, 200);
    assert.equal(lifted.body.horizonDays, null, 'a workspace that keeps everything must not be told it reaches back 30 days');

    const other = await bob.agent.get('/activity');
    assert.equal(other.body.horizonDays, DEFAULT_HISTORY_RETENTION_DAYS, "alice's change must not move bob's horizon");
  });
});
