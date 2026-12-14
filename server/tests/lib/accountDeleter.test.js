/**
 * Account deletion against a real (in-memory) mongod.
 *
 * deleteAccount() is irreversible and spans every collection, so the central
 * assertion here is a whole-database diff rather than a per-model spot check:
 * after deleting tenant A, the database must equal the database before, minus
 * exactly A's documents. That one comparison proves both halves of the
 * contract — A is gone from every collection, and B is untouched down to the
 * field — and it keeps holding when a model is added, which a list of
 * per-model assertions would not.
 *
 * It is only as strong as the fixture, so the fixture puts a document for each
 * tenant in every collection a tenant can own, and a guard test fails if
 * WORKSPACE_SCOPED_MODELS stops matching the models that carry workspaceId.
 *
 * `deleteScopedContent` is exported from the same module and shared with
 * `DELETE /workspaces/:id` (KOL-133), so there is a group for it below: what it
 * sweeps is this file's model list, and what it leaves alone is the `Workspace`
 * row and every other tenant. The route's own behaviour lives in
 * tests/http/workspaceDelete.test.js.
 *
 * Deletion logs at 'light' by default; silenced here unless
 * ACCOUNT_DELETE_LOG_LEVEL is set, for when a failure needs the trail.
 */

import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

import mongoose from 'mongoose';

import * as db from '../helpers/db.js';
import { deleteAccount, deleteScopedContent, WORKSPACE_SCOPED_MODELS } from '../../src/lib/accountDeleter.js';
import { OwnerGoneError } from '../../src/lib/ownerGuard.js';
import User from '../../src/models/User.js';
import Workspace from '../../src/models/Workspace.js';
import UserMemory from '../../src/models/UserMemory.js';
import Settings from '../../src/models/Settings.js';
import Entity from '../../src/models/Entity.js';
import RelationshipGroup from '../../src/models/RelationshipGroup.js';
import RelationshipType from '../../src/models/RelationshipType.js';
import EntityType from '../../src/models/EntityType.js';
import OpenQuestion from '../../src/models/OpenQuestion.js';
import Draft from '../../src/models/Draft.js';
import Conversation from '../../src/models/Conversation.js';
import ChangeLog from '../../src/models/ChangeLog.js';
import BridgeMessage from '../../src/models/BridgeMessage.js';
import BridgePresence from '../../src/models/BridgePresence.js';
import RoutineRepo from '../../src/models/RoutineRepo.js';
import RoutineItem from '../../src/models/RoutineItem.js';
import RoutineLive from '../../src/models/RoutineLive.js';
import WorkspaceInvite from '../../src/models/WorkspaceInvite.js';

process.env.ACCOUNT_DELETE_LOG_LEVEL ??= 'off';

/**
 * A tenant with a document in every collection it can own: its User and
 * Workspace, one row in each workspace-scoped model, and — reachable only
 * through userId — a pre-tenancy Conversation and a pre-KOL-091 UserMemory,
 * both carrying workspaceId: null.
 */
async function seedTenant(label) {
  const user = await User.create({ email: `${label}@example.test`, passwordHash: 'not-a-real-hash' });
  const workspace = await Workspace.create({
    name: `${label}'s workspace`,
    ownerId: user._id,
    members: [{ userId: user._id, role: 'owner' }],
  });
  const workspaceId = workspace._id;

  // The type first, so the entity's category is registered in its workspace.
  await EntityType.create({ name: 'Worlds', workspaceId });
  const entity = await Entity.create({ title: `${label} entity`, category: 'Worlds', summary: 'fixture', workspaceId });
  await RelationshipGroup.create({ workspaceId, members: [{ refId: entity._id, refModel: 'Entity' }] });
  await RelationshipType.create({ name: `${label} ally`, workspaceId });
  await OpenQuestion.create({ question: `Who is ${label}?`, entry_ids: [entity._id], workspaceId });
  await Draft.create({ workspaceId, createdBy: user._id, title: `${label} draft` });
  await Conversation.create({ workspaceId, userId: user._id, provider: 'test', model: 'test' });
  await ChangeLog.create({
    workspaceId,
    entityId: entity._id,
    entityTitle: entity.title,
    changeType: 'created',
    actorId: user._id,
    actorType: 'user',
    actorLabel: label,
  });
  await BridgeMessage.create({ workspaceId, to: 'box', session: label, text: `${label} says hi` });
  await BridgePresence.create({ workspaceId, host: `${label}-box`, sessions: [{ name: `${label}-1` }] });
  await RoutineRepo.create({ workspaceId, repo: `${label}-repo`, syncedAt: new Date() });
  await RoutineItem.create({ workspaceId, repo: `${label}-repo`, itemId: 'X-001', title: `${label} item`, state: 'pending', syncedAt: new Date() });
  await RoutineLive.create({ workspaceId, host: `${label}-host`, syncedAt: new Date() });

  await UserMemory.create({ workspaceId, userId: user._id, fact: `${label} rides the night train` });

  // A collaborator invite this tenant issued (KOL-124), addressed to someone
  // who is nobody's account here — so it is reachable only through its
  // workspace, which is the pass that has to sweep it.
  await WorkspaceInvite.create({ workspaceId, email: `${label}-invitee@example.test`, role: 'editor', invitedBy: user._id });

  // The rows that predate the column on their model: a chat from before
  // tenancy, and a memory from before KOL-091 gave UserMemory a workspace.
  // Only the userId pass can reach either.
  await UserMemory.create({ workspaceId: null, userId: user._id, fact: `${label} remembers the old line` });
  await Conversation.create({ workspaceId: null, userId: user._id, provider: 'test', model: 'test' });

  return { user, workspace };
}

/** Every document in every collection, as plain JSON so ObjectIds and Dates compare by value. */
async function snapshot() {
  const out = {};
  for (const collection of await mongoose.connection.db.collections()) {
    const docs = await collection.find().sort({ _id: 1 }).toArray();
    out[collection.collectionName] = JSON.parse(JSON.stringify(docs));
  }
  return out;
}

/** `snap` with every document belonging to `tenant` removed — by its own id, workspace or user. */
function without(snap, tenant) {
  const ids = new Set([String(tenant.user._id), String(tenant.workspace._id)]);
  return Object.fromEntries(
    Object.entries(snap).map(([name, docs]) => [
      name,
      docs.filter((d) => ![d._id, d.workspaceId, d.userId].some((v) => ids.has(v))),
    ])
  );
}

before(async () => { await db.connect(); });
beforeEach(async () => { await db.clear(); });
after(async () => { await db.disconnect(); });

test('WORKSPACE_SCOPED_MODELS lists every model that carries workspaceId', async () => {
  const dir = fileURLToPath(new URL('../../src/models/', import.meta.url));
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    await import(pathToFileURL(join(dir, file)).href);
  }
  const carrying = mongoose.modelNames().filter((name) => mongoose.model(name).schema.path('workspaceId'));

  assert.deepEqual(
    WORKSPACE_SCOPED_MODELS.map((m) => m.modelName).sort(),
    carrying.sort(),
    'a model with a workspaceId path is missing from (or extra in) the deletion list'
  );
});

describe('deleting a sole owner', () => {
  let a, b, before, result;

  beforeEach(async () => {
    a = await seedTenant('a');
    b = await seedTenant('b');
    // The connector authorized as the surviving tenant: must not be touched.
    await Settings.create({ _id: 'global', mcpUserId: b.user._id });
    before = await snapshot();
    result = await deleteAccount(a.user._id, { source: 'accountDeleter.test' });
  });

  test('empties every workspace-scoped collection for the deleted tenant', async () => {
    assert.equal(result.ok, true);
    assert.deepEqual(result.workspaceIds, [String(a.workspace._id)]);

    for (const model of WORKSPACE_SCOPED_MODELS) {
      const hadBefore = before[model.collection.collectionName]
        .filter((d) => d.workspaceId === String(a.workspace._id)).length;
      assert.ok(hadBefore > 0, `fixture gap: tenant A had no ${model.modelName} to delete`);
      assert.equal(await model.countDocuments({ workspaceId: a.workspace._id }), 0, `${model.modelName} left behind`);
      assert.equal(await model.countDocuments({ workspaceId: b.workspace._id }), 1, `${model.modelName} of tenant B changed`);
    }
  });

  test('removes the user, their workspace, their memories and their pre-tenancy chats', async () => {
    assert.equal(await User.exists({ _id: a.user._id }), null);
    assert.equal(await Workspace.exists({ _id: a.workspace._id }), null);
    assert.equal(await UserMemory.countDocuments({ userId: a.user._id }), 0);
    assert.equal(await Conversation.countDocuments({ userId: a.user._id }), 0, 'including the workspaceId: null one');
    assert.equal(result.deleted.User, 1);
    assert.equal(result.deleted.Workspace, 1);
    assert.equal(result.deleted.Conversation, 2);
    assert.equal(result.deleted.UserMemory, 2, 'the workspace-scoped memory and the pre-KOL-091 one');
    assert.equal(result.mcpUserCleared, false);
  });

  test('changes nothing else: the database equals the one before, minus tenant A', async () => {
    assert.deepEqual(await snapshot(), without(before, a));
  });
});

test('clears Settings.mcpUserId when the connector was authorized as the deleted user', async () => {
  const a = await seedTenant('a');
  await Settings.create({ _id: 'global', mcpUserId: a.user._id });

  const result = await deleteAccount(a.user._id);

  assert.equal(result.mcpUserCleared, true);
  assert.equal((await Settings.findById('global').lean()).mcpUserId, null);
});

test('deletes a solely-owned workspace even when others are members of it', async () => {
  const a = await seedTenant('a');
  const b = await seedTenant('b');
  await Workspace.updateOne({ _id: a.workspace._id }, { $push: { members: { userId: b.user._id, role: 'editor' } } });
  const before = await snapshot();

  const result = await deleteAccount(a.user._id);

  assert.equal(result.ok, true);
  assert.deepEqual(await snapshot(), without(before, a), 'B keeps their account and workspace');
});

test('sweeps pending invites addressed to the deleted account, wherever they are', async () => {
  const a = await seedTenant('a');
  const b = await seedTenant('b');
  // B invited A's address into B's workspace (KOL-124). A is not a member of
  // it, so A's deletion is not refused — and the invite must not survive to be
  // offered to whoever next registers that address, which would tell a stranger
  // who had invited it where.
  await WorkspaceInvite.create({
    workspaceId: b.workspace._id,
    email: 'a@example.test',
    role: 'editor',
    invitedBy: b.user._id,
  });

  const result = await deleteAccount(a.user._id);

  assert.equal(result.ok, true);
  assert.equal(await WorkspaceInvite.countDocuments({ email: 'a@example.test' }), 0, 'an invite to the deleted address survived');
  assert.equal(result.deleted.WorkspaceInvite, 2, 'the one A issued in its own workspace, and the one addressed to A in B\'s');
  // B keeps the invite it issued to a third party.
  assert.equal(await WorkspaceInvite.countDocuments({ workspaceId: b.workspace._id }), 1, "B's own invite was swept with A's");
});

describe('refusing', () => {
  const described = { editor: 'an editor', viewer: 'a viewer', owner: 'a co-owner' };

  for (const role of ['editor', 'viewer', 'owner']) {
    test(`refuses, deleting nothing, when the user is ${described[role]} of someone else's workspace`, async () => {
      const a = await seedTenant('a');
      const b = await seedTenant('b');
      await Workspace.updateOne({ _id: b.workspace._id }, { $push: { members: { userId: a.user._id, role } } });
      const before = await snapshot();

      const result = await deleteAccount(a.user._id);

      assert.deepEqual(result, {
        ok: false,
        reason: 'member-elsewhere',
        memberships: [{ workspaceId: String(b.workspace._id), name: "b's workspace", role }],
      });
      assert.deepEqual(await snapshot(), before);
    });
  }

  test('refuses, deleting nothing, when someone else co-owns the user\'s own workspace', async () => {
    const a = await seedTenant('a');
    const b = await seedTenant('b');
    await Workspace.updateOne({ _id: a.workspace._id }, { $push: { members: { userId: b.user._id, role: 'owner' } } });
    const before = await snapshot();

    const result = await deleteAccount(a.user._id);

    assert.deepEqual(result.memberships, [{ workspaceId: String(a.workspace._id), name: "a's workspace", role: 'owner' }]);
    assert.deepEqual(await snapshot(), before);
  });

  test('reports user-not-found, deleting nothing, for an unknown or malformed id', async () => {
    await seedTenant('b');
    const before = await snapshot();

    for (const id of [new mongoose.Types.ObjectId(), 'not-an-id', null, undefined]) {
      assert.deepEqual(await deleteAccount(id), { ok: false, reason: 'user-not-found' }, `id ${id}`);
    }
    assert.deepEqual(await snapshot(), before);
  });
});

test('a failure part-way leaves the account in place, and a re-run finishes the job', async (t) => {
  const a = await seedTenant('a');
  await seedTenant('b');
  const before = await snapshot();

  // ChangeLog is last in the scoped list, so the first run fails with the other
  // seven models already emptied — the worst partial state the ordering allows.
  const failing = t.mock.method(ChangeLog, 'deleteMany');
  failing.mock.mockImplementationOnce(async () => { throw new Error('simulated outage'); });

  await assert.rejects(deleteAccount(a.user._id), /simulated outage/);
  assert.ok(await User.exists({ _id: a.user._id }), 'the user survives a failed run');
  assert.ok(await Workspace.exists({ _id: a.workspace._id }), 'so does the workspace, so a re-run can find it');

  assert.equal((await deleteAccount(a.user._id)).ok, true);
  assert.deepEqual(await snapshot(), without(before, a));
});

describe('user-keyed writes that race the deletion', () => {
  // The inserts memoryExtractor.js and chat.js's save_memory tool make, and the
  // one POST /conversations makes.
  const lateWrites = (userId) => [
    () => UserMemory.insertMany([{ userId, fact: 'rode the last night train' }]),
    () => UserMemory.create({ userId, fact: 'asked to be remembered' }),
    () => Conversation.create({ workspaceId: null, userId, provider: 'test', model: 'test' }),
  ];

  test('an insert that lands after the account is gone deletes itself', async () => {
    const a = await seedTenant('a');
    const b = await seedTenant('b');
    assert.equal((await deleteAccount(a.user._id)).ok, true);
    const deletedState = await snapshot();

    for (const write of lateWrites(a.user._id)) {
      await assert.rejects(write(), OwnerGoneError);
    }
    assert.deepEqual(await snapshot(), deletedState, 'nothing of A was left behind');

    // A live owner's inserts stand.
    for (const write of lateWrites(b.user._id)) await write();
    assert.equal(await UserMemory.countDocuments({ userId: b.user._id }), 4);
    assert.equal(await Conversation.countDocuments({ userId: b.user._id }), 3);
  });

  test('an insert that passes its check just before the user goes is caught by the final sweep', async (t) => {
    const a = await seedTenant('a');
    await seedTenant('b');
    const before = await snapshot();

    // The inserts land after the user's rows were first deleted but while the
    // User still exists, so the guard's own check passes. That is the window
    // the final sweep has to cover.
    const deleteUser = User.deleteOne.bind(User);
    t.mock.method(User, 'deleteOne', async (...args) => {
      for (const write of lateWrites(a.user._id)) await write();
      return deleteUser(...args);
    });

    const result = await deleteAccount(a.user._id);

    assert.equal(result.deleted.UserMemory, 4, 'both seeded memories and both late ones');
    assert.equal(result.deleted.Conversation, 3, 'both seeded chats and the late one');
    assert.deepEqual(await snapshot(), without(before, a));
  });
});

describe('workspace-scoped writes that race the deletion', () => {
  /**
   * A valid document for each workspace-scoped model, as a request that
   * resolved `workspaceId` before the deletion goes on to write it. `writerId`
   * is the member making the write.
   */
  const lateContent = {
    Entity: (workspaceId) => ({ title: 'late entity', category: 'Worlds', summary: 'late', workspaceId }),
    RelationshipGroup: (workspaceId) => ({ workspaceId, members: [] }),
    RelationshipType: (workspaceId) => ({ name: 'late ally', workspaceId }),
    EntityType: (workspaceId) => ({ name: 'Timeline', workspaceId }),
    OpenQuestion: (workspaceId) => ({ question: 'Who wrote this late?', workspaceId }),
    Draft: (workspaceId, writerId) => ({ workspaceId, createdBy: writerId, title: 'late draft' }),
    Conversation: (workspaceId, writerId) => ({ workspaceId, userId: writerId, provider: 'test', model: 'test' }),
    UserMemory: (workspaceId, writerId) => ({ workspaceId, userId: writerId, fact: 'late fact about the night train' }),
    ChangeLog: (workspaceId, writerId) => ({
      workspaceId,
      entityId: new mongoose.Types.ObjectId(),
      entityTitle: 'late entity',
      changeType: 'created',
      actorId: writerId,
      actorType: 'user',
      actorLabel: 'late',
    }),
    BridgeMessage: (workspaceId) => ({ workspaceId, to: 'chat', text: 'late message' }),
    BridgePresence: (workspaceId) => ({ workspaceId, host: 'late-host', sessions: [] }),
    RoutineRepo: (workspaceId) => ({ workspaceId, repo: 'late-repo', syncedAt: new Date() }),
    RoutineItem: (workspaceId) => ({ workspaceId, repo: 'late-repo', itemId: 'L-001', title: 'late item', state: 'pending', syncedAt: new Date() }),
    RoutineLive: (workspaceId) => ({ workspaceId, host: 'late-host', syncedAt: new Date() }),
    WorkspaceInvite: (workspaceId, writerId) => ({ workspaceId, email: 'late-invitee@example.test', role: 'viewer', invitedBy: writerId }),
  };

  function lateDoc(model, a, b) {
    const make = lateContent[model.modelName];
    assert.ok(make, `fixture gap: no late ${model.modelName} to write`);
    return make(a.workspace._id, b.user._id);
  }

  /**
   * How the product actually inserts a model, where that is neither `create`
   * nor `insertMany`.
   *
   * The guard is a schema plugin so that it does not matter which code path
   * writes — but a hook that misses the one shape a route uses is a guard over
   * nothing, and that is exactly what KOL-135 found: ownerGuard hooked `save`
   * and `insertMany`, and the only path that creates a WorkspaceInvite uses
   * neither. Driving the generic shapes alone let that pass. So each model's
   * real write is a case of its own, and a model missing from this map is
   * asserting that `create`/`insertMany` *is* its production shape.
   */
  const PRODUCTION_INSERT = {
    // POST /workspace/invites upserts on (workspaceId, email) — the pair the
    // unique index covers — so a re-invite updates the waiting row instead of
    // writing a second one (routes/workspace.js). Nothing calls
    // WorkspaceInvite.create outside this suite.
    WorkspaceInvite: (model, doc) => model.findOneAndUpdate(
      { workspaceId: doc.workspaceId, email: doc.email },
      { $set: { role: doc.role, invitedBy: doc.invitedBy } },
      { new: false, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    ),
  };

  /**
   * Every write shape the race is run against for `model`: the two generic
   * inserts, plus its production insert when that is a third shape. Each
   * carries the driver method the shape bottoms out in, which is what the
   * test mocks to slip the whole deletion between validation and insert.
   */
  function writeShapes(model) {
    const shapes = [
      { how: 'create', driverMethod: 'insertOne', write: (doc) => model.create(doc) },
      { how: 'insertMany', driverMethod: 'insertMany', write: (doc) => model.insertMany([doc]) },
    ];
    const production = PRODUCTION_INSERT[model.modelName];
    if (production) shapes.push({ how: 'upsert', driverMethod: 'findOneAndUpdate', write: (doc) => production(model, doc) });
    return shapes;
  }

  /** Insert `doc` the way the product would — the shape the routes use. */
  const insertAsProduction = (model, doc) =>
    (PRODUCTION_INSERT[model.modelName] ?? ((m, d) => m.create(d)))(model, doc);

  /**
   * Tenant A about to be deleted, with tenant B editing in A's workspace. B's
   * account survives A's deletion, so a write B makes there can only be caught
   * by its workspace, never by its user.
   */
  async function seedSharedWorkspace() {
    const a = await seedTenant('a');
    const b = await seedTenant('b');
    await Workspace.updateOne({ _id: a.workspace._id }, { $push: { members: { userId: b.user._id, role: 'editor' } } });
    return { a, b, before: await snapshot() };
  }

  for (const model of WORKSPACE_SCOPED_MODELS) {
    for (const { how, driverMethod, write } of writeShapes(model)) {
      test(`${model.modelName}.${how} landing after its workspace is gone deletes itself`, async (t) => {
        const { a, b, before } = await seedSharedWorkspace();

        // The write validates while the workspace still exists, then the whole
        // deletion runs before the insert reaches the database. That is the
        // ordering the final sweep cannot see.
        const { collection } = model;
        const insert = collection[driverMethod].bind(collection);
        let deleted = false;
        t.mock.method(collection, driverMethod, async (...args) => {
          if (!deleted) {
            deleted = true;
            assert.equal((await deleteAccount(a.user._id)).ok, true);
          }
          return insert(...args);
        });

        await assert.rejects(write(lateDoc(model, a, b)), OwnerGoneError);
        assert.ok(deleted, 'the deletion ran between validation and insert');
        assert.deepEqual(await snapshot(), without(before, a), 'nothing written into A\'s workspace was left behind');
      });
    }
  }

  test('inserts that pass their check just before the workspace goes are caught by the sweep', async (t) => {
    const { a, b, before } = await seedSharedWorkspace();

    // The inserts land after the content pass but while the workspace still
    // exists, so each guard's check passes. That is the window the sweep covers.
    const deleteWorkspaces = Workspace.deleteMany.bind(Workspace);
    t.mock.method(Workspace, 'deleteMany', async (...args) => {
      for (const model of WORKSPACE_SCOPED_MODELS) await insertAsProduction(model, lateDoc(model, a, b));
      return deleteWorkspaces(...args);
    });

    const result = await deleteAccount(a.user._id);

    assert.equal(result.ok, true);
    for (const model of WORKSPACE_SCOPED_MODELS) {
      assert.equal(await model.countDocuments({ workspaceId: a.workspace._id }), 0, `late ${model.modelName} left behind`);
    }
    assert.deepEqual(await snapshot(), without(before, a));
  });

  test("a live workspace's inserts stand", async () => {
    const { a, b } = await seedSharedWorkspace();

    for (const model of WORKSPACE_SCOPED_MODELS) {
      await insertAsProduction(model, lateDoc(model, a, b));
      assert.equal(await model.countDocuments({ workspaceId: a.workspace._id }), 2, `${model.modelName}: the seeded row and the new one`);
    }
  });
});

/**
 * The sweep both deletion paths share (KOL-133).
 *
 * `deleteAccount` above runs it twice over an account's workspaces; `DELETE
 * /workspaces/:id` runs it twice over one. Lifted to an export rather than
 * copied into the route because `WORKSPACE_SCOPED_MODELS` is asserted complete
 * in this file, and a second copy of the loop is the one that would be
 * forgotten when a model is added.
 */
describe('deleteScopedContent, the sweep the route shares', () => {
  let a, b, before;

  beforeEach(async () => {
    a = await seedTenant('scoped-a');
    b = await seedTenant('scoped-b');
    before = await snapshot();
  });

  test('removes one workspace\'s content in every scoped model, and nobody else\'s', async () => {
    const deleted = {};
    const total = await deleteScopedContent([a.workspace._id], deleted, 'content');

    assert.ok(total > 0, 'the fixture put nothing in the workspace being swept');
    for (const model of WORKSPACE_SCOPED_MODELS) {
      assert.equal(await model.countDocuments({ workspaceId: a.workspace._id }), 0, `${model.modelName} left behind`);
      assert.ok(await model.countDocuments({ workspaceId: b.workspace._id }) > 0, `${model.modelName} of the other tenant was swept`);
      assert.ok(deleted[model.modelName] >= 1, `${model.modelName} is missing from the per-model counts`);
    }
  });

  test('leaves the Workspace row, the User and the user-keyed rows to its caller', async () => {
    await deleteScopedContent([a.workspace._id]);

    assert.equal(await Workspace.countDocuments({ _id: a.workspace._id }), 1,
      'the Workspace row is the caller\'s to delete: what counts as "the owner\'s workspaces" differs between the two paths');
    assert.equal(await User.countDocuments({ _id: a.user._id }), 1);
    // The pre-tenancy rows carry workspaceId: null, so a workspace sweep
    // cannot reach them — only deleteAccount's userId pass can.
    assert.equal(await UserMemory.countDocuments({ userId: a.user._id, workspaceId: null }), 1);
    assert.equal(await Conversation.countDocuments({ userId: a.user._id, workspaceId: null }), 1);
  });

  test('an empty list deletes nothing at all', async () => {
    const deleted = {};
    assert.equal(await deleteScopedContent([], deleted), 0);
    assert.deepEqual(await snapshot(), before);
  });
});
