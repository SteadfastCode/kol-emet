/**
 * Account deletion: a hard delete of a user and everything their tenancy holds.
 *
 * `WORKSPACE_SCOPED_MODELS` and `deleteScopedContent` below are shared with
 * `DELETE /workspaces/:id` (KOL-133), which deletes one workspace rather than
 * an account's: the list of collections a tenant can own, and the sweep over
 * it, are the same thing in both paths and are deliberately written once.
 * `deleteAccount` itself is not reused there — what it refuses, re-reads and
 * sweeps by `userId` is about an *account* going away.
 *
 * Daniel decided 2026-09-05 that deleting an account hard-deletes, drafts
 * included. `Draft` is otherwise permanent — it is the training corpus, and
 * DELETE /drafts/:id is a soft discard — so this is the only code path that
 * removes one. Its one caller is DELETE /auth/account (routes/auth.js), which
 * re-checks the password or a passkey, and the typed email, before calling it.
 *
 * What goes:
 *   - every Workspace the user SOLELY owns — they are its ownerId and no other
 *     member holds the owner role — even if editors or viewers share it;
 *   - every document in those workspaces, in every model that carries
 *     workspaceId (WORKSPACE_SCOPED_MODELS; the test fails if a model with a
 *     workspaceId path is missing from the list);
 *   - the user's own rows by userId as well — UserMemory and Conversation —
 *     which catches two things the workspace pass cannot: an editor's chat or
 *     memory in a workspace someone else owns, and rows written before each
 *     model carried a workspace (chats before tenancy, memories before
 *     KOL-091) that still hold workspaceId: null;
 *   - Settings.mcpUserId, if the MCP connector was authorized as this user;
 *   - every pending collaborator invite addressed to the account's own email
 *     (KOL-124), which the workspace pass cannot reach: such a row lives in
 *     *someone else's* workspace, and an invite is keyed by address rather than
 *     by user id, so one left behind would be offered to whoever next
 *     registered that address — telling a stranger who had invited it where;
 *   - the User, last.
 *
 * What refuses: membership of any workspace the user does not solely own, as
 * editor, viewer or co-owner. Deleting would leave that workspace pointing at a
 * user who no longer exists, and whether their content there stays, goes or
 * changes hands is a product decision nobody has made yet. A refusal deletes
 * nothing and reports the memberships, so a caller can show them.
 *
 * Not transactional: transactions need a replica set, the test mongod is a
 * standalone server, and an Atlas-only code path would ship untested. Order
 * carries the guarantee instead — content, then workspaces, then the user — so
 * a failure part-way leaves the user and their workspaces in place and a re-run
 * finishes the job.
 *
 * Writes that race the deletion: each owner is deleted before its data gets a
 * final sweep. Content is swept once the workspaces are gone, and the
 * user-keyed rows of UserMemory and Conversation once the User is gone. That closes the window because every one
 * of those models looks up its owner after each insert (lib/ownerGuard.js):
 * content its workspace, UserMemory and Conversation their user. An insert
 * before the final sweep gets swept. One after it finds no owner and deletes
 * itself. So a request that resolved the workspace before it was deleted
 * cannot leave a row behind, whenever its insert lands.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * ACCOUNT_DELETE_LOG_LEVEL = off | light | normal | verbose (default light)
 * Deletion is irreversible and nobody watches it happen, so the default tier
 * leaves an audit trail. Lines carry ids, never the email: logs outlive the
 * account, and a hard delete that left the address in them would not be one.
 *   off     — nothing
 *   light   — per call: who asked (the caller's `source`), the outcome and the
 *             totals, plus anything either final sweep had to catch
 *   normal  — light, plus per-model counts for each pass
 *   verbose — normal, plus the workspace ids and every blocking membership
 */

import mongoose from 'mongoose';

import User from '../models/User.js';
import Workspace from '../models/Workspace.js';
import UserMemory from '../models/UserMemory.js';
import Settings from '../models/Settings.js';
import Entity from '../models/Entity.js';
import RelationshipGroup from '../models/RelationshipGroup.js';
import RelationshipType from '../models/RelationshipType.js';
import EntityType from '../models/EntityType.js';
import OpenQuestion from '../models/OpenQuestion.js';
import Draft from '../models/Draft.js';
import Conversation from '../models/Conversation.js';
import ChangeLog from '../models/ChangeLog.js';
import BridgeMessage from '../models/BridgeMessage.js';
import BridgePresence from '../models/BridgePresence.js';
import RoutineRepo from '../models/RoutineRepo.js';
import RoutineItem from '../models/RoutineItem.js';
import RoutineLive from '../models/RoutineLive.js';
import WorkspaceInvite from '../models/WorkspaceInvite.js';
import { revokeGrantsForUser } from './mcpGrants.js';

/**
 * Every model whose documents carry workspaceId. A new one must be added here,
 * and must carry ownerGuard on workspaceId (the tests check both).
 */
export const WORKSPACE_SCOPED_MODELS = [
  Entity,
  RelationshipGroup,
  RelationshipType,
  EntityType,
  OpenQuestion,
  Draft,
  Conversation,
  // Workspace-scoped since KOL-091: a remembered fact is about one workspace's
  // chats, so it goes with that workspace. It is still swept by userId below as
  // well, for rows written before the field existed.
  UserMemory,
  ChangeLog,
  BridgeMessage,
  BridgePresence,
  RoutineRepo,
  RoutineItem,
  RoutineLive,
  // A pending collaborator invite belongs to the workspace that issued it
  // (KOL-124), so it goes when that workspace does. Invites addressed *to* the
  // deleted account, in workspaces it does not own, are swept by address below.
  WorkspaceInvite,
];

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.ACCOUNT_DELETE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[accountDeleter:${level}] ${msg}`);
}

function isSolelyOwnedBy(workspace, userId) {
  if (String(workspace.ownerId) !== userId) return false;
  return workspace.members.every((m) => m.role !== 'owner' || String(m.userId) === userId);
}

function roleIn(workspace, userId) {
  // A workspace can match on ownerId alone, with no member row for the user.
  return workspace.members.find((m) => String(m.userId) === userId)?.role ?? 'owner';
}

/**
 * One `deleteMany` per workspace-scoped model: everything inside these
 * workspaces, in every collection that carries a `workspaceId`.
 *
 * Exported because `DELETE /workspaces/:id` sweeps exactly this list (KOL-133)
 * and a second copy of it would be the one that gets forgotten when a model is
 * added. `WORKSPACE_SCOPED_MODELS` is asserted complete by
 * tests/lib/accountDeleter.test.js, so both callers inherit that guarantee —
 * which is the whole reason this is a shared helper and not a loop in each
 * route. It deletes content only: the `Workspace` rows themselves are each
 * caller's own business, because what counts as "the owner's workspaces"
 * differs between deleting an account and deleting one workspace.
 *
 * Callers run it **twice**, either side of removing the `Workspace` row — see
 * `deleteAccount` below and the route — which with `lib/ownerGuard.js` is what
 * closes the window on a write that raced the deletion.
 *
 * @param {Array<import('mongoose').Types.ObjectId|string>} workspaceIds
 * @param {Record<string, number>} [deleted] accumulator, added to per model
 * @param {string} [pass] which pass this is, for the `normal` log tier
 * @returns {Promise<number>} how many documents this pass removed
 */
export async function deleteScopedContent(workspaceIds, deleted = {}, pass = 'content') {
  let total = 0;
  for (const model of WORKSPACE_SCOPED_MODELS) {
    const { deletedCount } = await model.deleteMany({ workspaceId: { $in: workspaceIds } });
    deleted[model.modelName] = (deleted[model.modelName] ?? 0) + deletedCount;
    total += deletedCount;
    log('normal', `${pass} pass: ${model.modelName} -${deletedCount}`);
  }
  return total;
}

/**
 * Hard-deletes an account. See the module comment for what goes and why.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {{ source?: string }} [opts] — who is asking, for the audit line
 *   (e.g. 'DELETE /auth/account').
 * @returns {Promise<
 *   | { ok: true, workspaceIds: string[], deleted: Record<string, number>, mcpUserCleared: boolean }
 *   | { ok: false, reason: 'user-not-found' }
 *   | { ok: false, reason: 'member-elsewhere', memberships: { workspaceId: string, name: string, role: string }[] }
 * >}
 */
export async function deleteAccount(userId, { source = 'unspecified caller' } = {}) {
  const id = String(userId);
  log('light', `deleteAccount(${id}) requested by ${source}`);

  // The address is read here, while the account exists, because the invite
  // sweep below is keyed by it and not by this id.
  const account = mongoose.isValidObjectId(id)
    ? await User.findById(id).select('_id email').lean()
    : null;
  if (!account) {
    log('light', `deleteAccount(${id}) refused: user-not-found; nothing deleted (source: ${source})`);
    return { ok: false, reason: 'user-not-found' };
  }

  const workspaces = await Workspace.find({ $or: [{ ownerId: id }, { 'members.userId': id }] })
    .select('_id name ownerId members')
    .lean();

  const blocking = workspaces.filter((w) => !isSolelyOwnedBy(w, id));
  if (blocking.length) {
    const memberships = blocking.map((w) => ({ workspaceId: String(w._id), name: w.name, role: roleIn(w, id) }));
    log('light', `deleteAccount(${id}) refused: member-elsewhere, ${memberships.length} workspace(s) not solely owned; nothing deleted (source: ${source})`);
    for (const m of memberships) log('verbose', `  blocking membership: workspace ${m.workspaceId} as ${m.role}`);
    return { ok: false, reason: 'member-elsewhere', memberships };
  }

  const workspaceIds = workspaces.map((w) => w._id);
  log('verbose', `solely-owned workspaces: ${workspaceIds.join(', ') || '(none)'}`);
  const deleted = {};

  await deleteScopedContent(workspaceIds, deleted, 'content');
  // ownerId re-checked so a workspace that changed hands since the read survives.
  deleted.Workspace = (await Workspace.deleteMany({ _id: { $in: workspaceIds }, ownerId: id })).deletedCount;
  const swept = await deleteScopedContent(workspaceIds, deleted, 'sweep');
  if (swept) log('light', `deleteAccount(${id}): sweep removed ${swept} document(s) written during deletion (source: ${source})`);

  // `+=`, not `=`: both of these are in WORKSPACE_SCOPED_MODELS, so the two
  // passes above already counted the rows that carried a workspace, and this
  // adds the ones reachable only by user.
  deleted.UserMemory += (await UserMemory.deleteMany({ userId: id })).deletedCount;
  deleted.Conversation += (await Conversation.deleteMany({ userId: id })).deletedCount;
  // Invites *to* this address, wherever they are: an invite is keyed by email,
  // so one in a workspace this account does not own survives every pass above.
  // `+=` because the workspace passes already counted the ones it issued.
  if (account.email) {
    const orphaned = (await WorkspaceInvite.deleteMany({ email: account.email })).deletedCount;
    deleted.WorkspaceInvite += orphaned;
    if (orphaned) log('light', `deleteAccount(${id}): dropped ${orphaned} pending invite(s) addressed to this account in workspaces it does not own (source: ${source})`);
  }
  // Every connector this account authorized stops at once (KOL-014). Revoked
  // rather than deleted, and before the User row goes, so "this account was
  // deleted and its connectors cut off, when" survives in the record.
  const grantsRevoked = await revokeGrantsForUser(id, { source: `deleteAccount(${id}) — ${source}` });
  if (grantsRevoked) log('light', `deleteAccount(${id}): revoked ${grantsRevoked} connector grant(s) held by this account (source: ${source})`);

  const mcpUserCleared = (
    await Settings.updateOne({ _id: 'global', mcpUserId: id }, { $set: { mcpUserId: null } })
  ).modifiedCount > 0;
  deleted.User = (await User.deleteOne({ _id: id })).deletedCount;

  // Must come after the User delete. This read, together with ownerGuard's
  // lookup after each insert, is what closes the window for user-keyed rows.
  let late = 0;
  for (const model of [UserMemory, Conversation]) {
    const { deletedCount } = await model.deleteMany({ userId: id });
    deleted[model.modelName] += deletedCount;
    late += deletedCount;
    log('normal', `user sweep: ${model.modelName} -${deletedCount}`);
  }
  if (late) log('light', `deleteAccount(${id}): user sweep removed ${late} document(s) written after the first delete of the user's rows (source: ${source})`);

  const total = Object.values(deleted).reduce((sum, n) => sum + n, 0);
  log('light', `deleteAccount(${id}) done: ${total} document(s) across ${workspaceIds.length} workspace(s)${mcpUserCleared ? ', MCP connector user cleared' : ''} (source: ${source})`);
  log('normal', `  per model: ${JSON.stringify(deleted)}`);
  return { ok: true, workspaceIds: workspaceIds.map(String), deleted, mcpUserCleared };
}
