import { Router } from 'express';
import Workspace from '../models/Workspace.js';
import WorkspaceInvite from '../models/WorkspaceInvite.js';
import User from '../models/User.js';
import { objectIdParam } from '../middleware/objectId.js';
import { hasTemplate } from '../config/templates.js';
import { createWorkspace } from '../lib/workspaceSeeder.js';
import { MOVE_OWNER_ID_TO_AN_OWNER, notTheLastOwner } from '../lib/ownerFloor.js';
// The deletion machinery, shared with DELETE /auth/account rather than copied:
// one list of the collections a tenant can own, swept the same way (KOL-133).
import { deleteScopedContent } from '../lib/accountDeleter.js';
import { closeStreamsForWorkspace } from '../lib/broadcaster.js';
import {
  MAX_HISTORY_RETENTION_DAYS,
  normalizeRetentionDays,
  readRetentionDays,
  restampWorkspaceHistory,
} from '../lib/historyRetention.js';
import {
  WORKSPACE_NAME_MAX,
  defaultWorkspace,
  isRole,
  memberEmail,
  membershipOf,
  requireWorkspaceRole,
  resolveUserId,
  workspaceLog as log,
  workspaceName,
  workspacesForUser,
} from '../middleware/workspace.js';

/**
 * The workspace itself as a resource (KOL-071).
 *
 * Registration has always created a workspace named "My Workspace" and nothing
 * ever read it back: no route returned or changed the name and no component
 * showed one, so every tenant's workspace was anonymous and indistinguishable
 * from every other. For a product whose next commercial step is collaborator
 * invites, that is a gap in the shape of the product.
 *
 *   - **`GET /workspace`** answers `{ _id, name, role, createdAt }` for the
 *     caller's own workspace. `role` is the caller's own membership role, read
 *     by `resolveWorkspace` from the `members` array and never from a request,
 *     so the client can hide what an editor or a viewer may not do.
 *   - **`PATCH /workspace`** sets `name` — trimmed, 1–80 characters — and
 *     `historyRetentionDays` (KOL-019: how long the change log is kept, or
 *     null to keep it forever), and only for an owner. The role check is
 *     `requireWorkspaceRole('owner')` from middleware/workspace.js rather than
 *     an `if` in here, because invites, member removal and billing will each
 *     need exactly it.
 *
 * Scope comes from the mount, as everywhere else: `requireAuth` +
 * `resolveWorkspace` in app.js, so the workspace read or renamed is the
 * caller's own and there is no parameter with which to name another. Only
 * `name` and `historyRetentionDays` are ever read from a body, so a forged
 * `_id`, `members`, `ownerId` or `aiBudget` there is ignored.
 *
 * Logging is `WORKSPACE_LOG_LEVEL` — see middleware/workspace.js. A rename and
 * a retention change are the two writes here, and each destroys what it
 * replaced (the old name is gone; the old expiry dates are overwritten on
 * every row), so the light tier records the old value, the new one, who asked
 * and — for retention — how many rows moved.
 *
 * ─── Which workspace, as a resource (KOL-090) ────────────────────────────────
 * `workspacesRouter` below is the second half, mounted at `/workspaces` rather
 * than `/workspace` because it is about the *set*:
 *
 *   - **`GET /workspaces`** — every workspace the caller is a member of, in the
 *     same body shape, oldest first. Without it a client cannot show the choice,
 *     let alone change it.
 *   - **`POST /workspaces/:id/select`** — makes one of them the workspace this
 *     session acts in, by writing `req.session.workspaceId`.
 *   - **`POST /workspaces`** (KOL-123) — a second workspace, seeded from a
 *     template or left empty. Until it existed, `POST /auth/register` was the
 *     only thing in the product that had ever created one, so the list and the
 *     choice above were a switcher with nothing to switch between.
 *   - **`DELETE /workspaces/:id`** (KOL-133) — a hard delete of one workspace
 *     and everything in it, owner-only. The counterpart to the create: without
 *     it a workspace made by a mis-click was permanent, and counted against
 *     the cap for the life of the account.
 *
 * It deliberately does *not* sit behind `resolveWorkspace`: a membership list is
 * not content inside one workspace, the choice must not be gated on the role the
 * caller happens to hold in the workspace they are leaving, and a create is not
 * something the caller does *inside* a workspace at all — they are not acting in
 * the new one yet, and will not be until they select it.
 */

const router = Router();

/**
 * The response shape, from a workspace document plus the caller's own role.
 *
 * `historyRetentionDays` is normalized rather than echoed: the stored field is
 * absent on every workspace created before KOL-019 and the client must not
 * have to know that absence means 30 (lib/historyRetention.js). A number is
 * days; null is "kept forever".
 */
const workspaceBody = (doc, role) => ({
  _id: doc._id,
  name: doc.name,
  role,
  createdAt: doc.createdAt,
  historyRetentionDays: readRetentionDays(doc),
});

/** How a refused name is described in a log line, without printing a whole object. */
const describeName = (value) =>
  typeof value === 'string' ? `a ${[...value].length}-character string` : `a ${value === null ? 'null' : typeof value}`;

// GET /workspace — the caller's workspace, and their role in it.
router.get('/', async (req, res, next) => {
  try {
    const workspace = await Workspace.findById(req.workspaceId)
      .select('_id name createdAt historyRetentionDays')
      .lean();

    // resolveWorkspace found it a moment ago, so this is a workspace deleted
    // mid-request rather than someone else's id — there is no id to pass here.
    if (!workspace) return res.status(404).json({ error: 'Not found' });

    log('normal', `read workspace ${workspace._id} "${workspace.name}" as ${req.workspaceRole} (source: GET /workspace by user ${req.actingUserId})`);
    res.json(workspaceBody(workspace, req.workspaceRole));
  } catch (err) {
    log('light', `failed to read workspace ${req.workspaceId} (source: GET /workspace by user ${req.actingUserId}): ${err.message}`);
    next(err);
  }
});

/*
 * PATCH /workspace — rename it, and set how long its history is kept. Owners
 * only, both of them.
 *
 * **`historyRetentionDays` is the per-workspace lift of the `ChangeLog` TTL
 * (KOL-019).** A whole number of days, or `null` to keep history forever. It
 * is a workspace setting rather than a plan flag or an environment variable
 * because the Decision Log's git-native entry makes it a property of the
 * *graph* — a workspace whose history is versioned cannot lose it, and a
 * workspace that is a scratch pad should not pay to keep every edit.
 *
 * Two things about the write are deliberate:
 *
 *   **A field that is absent is not touched.** A rename does not reset
 *   retention and a retention change does not require re-sending the name, so
 *   a client that knows about one field cannot clobber the other. Only a body
 *   naming *neither* is refused, and it is refused as the invalid name it has
 *   always been, so the existing contract for `PATCH {}` is unchanged.
 *
 *   **Changing retention re-stamps the rows already written.** The TTL is per
 *   document now (models/ChangeLog.js), so without this an owner who lifts the
 *   limit would watch everything written before the click expire anyway —
 *   which is precisely the history they lifted it to keep. The re-stamp is
 *   awaited, so the 200 means the trail really is safe.
 */
router.patch('/', requireWorkspaceRole('owner'), async (req, res, next) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const wantsRetention = Object.hasOwn(body, 'historyRetentionDays');
  const wantsName = Object.hasOwn(body, 'name') || !wantsRetention;

  const name = wantsName ? workspaceName(body.name) : null;
  if (wantsName && !name) {
    log('light', `refused rename of workspace ${req.workspaceId} (source: PATCH /workspace by user ${req.actingUserId}, role ${req.workspaceRole}): ${describeName(body.name)} is not a name of 1–${WORKSPACE_NAME_MAX} characters`);
    return res.status(400).json({ error: 'INVALID_WORKSPACE_NAME' });
  }

  let retention = null;
  if (wantsRetention) {
    retention = normalizeRetentionDays(body.historyRetentionDays);
    if (!retention.ok) {
      log('light', `refused history retention change on workspace ${req.workspaceId} (source: PATCH /workspace by user ${req.actingUserId}, role ${req.workspaceRole}): ${retention.reason}`);
      return res.status(400).json({
        error: 'INVALID_HISTORY_RETENTION',
        detail: `historyRetentionDays must be null (keep forever) or a whole number of days in 1–${MAX_HISTORY_RETENTION_DAYS}`,
      });
    }
  }

  const update = {
    ...(name ? { name } : {}),
    ...(retention ? { historyRetentionDays: retention.days } : {}),
  };

  try {
    // `new: false`, so the document that comes back is the one *before* the
    // write: one round trip that both writes and yields the old values the log
    // lines below need. The new ones are in hand already.
    const before = await Workspace.findByIdAndUpdate(
      req.workspaceId,
      update,
      { new: false, runValidators: true },
    ).select('_id name createdAt historyRetentionDays').lean();

    if (!before) return res.status(404).json({ error: 'Not found' });

    if (name) {
      log('light', `renamed workspace ${before._id} from "${before.name}" to "${name}" (source: PATCH /workspace by user ${req.actingUserId}, role ${req.workspaceRole})`);
    }
    if (retention) {
      const was = readRetentionDays(before);
      const rows = await restampWorkspaceHistory(
        req.workspaceId,
        retention.days,
        `PATCH /workspace by user ${req.actingUserId}, role ${req.workspaceRole}`,
      );
      log('light', `workspace ${before._id} history retention ${was === null ? 'forever' : `${was}d`} → ${retention.days === null ? 'forever' : `${retention.days}d`}, ${rows} existing row(s) re-stamped (source: PATCH /workspace by user ${req.actingUserId}, role ${req.workspaceRole}; stored value was ${JSON.stringify(before.historyRetentionDays ?? null)})`);
    }

    res.json(workspaceBody({
      ...before,
      ...(name ? { name } : {}),
      ...(retention ? { historyRetentionDays: retention.days } : {}),
    }, req.workspaceRole));
  } catch (err) {
    log('light', `failed to update workspace ${req.workspaceId} (source: PATCH /workspace by user ${req.actingUserId}, fields ${Object.keys(update).join(', ') || 'none'}): ${err.message}`);
    next(err);
  }
});

/* ─── Collaborators (KOL-124) ───────────────────────────────────────────────
 *
 * The routes that can finally produce a member who is not the owner. Roles
 * have been in the schema since KOL-071 and gated on since KOL-103, but
 * registration wrote the single owner and nothing added, re-roled or removed a
 * membership — so `editor` and `viewer` were unreachable outside the tests.
 *
 * **An invite names an email address and delivers nothing** (see
 * models/WorkspaceInvite.js for why, and what follows from it).
 *
 *   - `POST   /workspace/invites`             — owner: invite an address
 *   - `GET    /workspace/invites`             — any member: who is pending
 *   - `DELETE /workspace/invites/:inviteId`   — owner: withdraw one
 *   - `GET    /workspace/members`             — any member: who is here
 *   - `PATCH  /workspace/members/:userId`     — owner: change a role
 *   - `DELETE /workspace/members/:userId`     — owner: remove a membership
 *
 * The two reads are **role-blind on purpose**: knowing who else is in a
 * workspace, and who has been asked to join it, is part of working in one, and
 * every read on a content route is already open to a viewer (KOL-103). Every
 * *write* here is `requireWorkspaceRole('owner')` — on the route rather than at
 * the mount, because the two reads beside them must stay open.
 *
 * **The workspace always keeps one owner.** The last owner cannot be demoted or
 * removed (409 `LAST_OWNER`) — the mirror of KOL-025's "an account keeps one
 * way in": a workspace with no owner could never be renamed, invited into or
 * deleted again, by anyone. `Workspace.ownerId` is kept pointing at a member
 * who holds the role: when the holder is demoted or removed it moves to another
 * owner, so `lib/accountDeleter.js` — which reads `ownerId` to decide whether a
 * workspace is solely owned — cannot be left refusing to delete the account of
 * someone who is no longer a member at all.
 *
 * An invite to someone who is already a member is 409 `ALREADY_A_MEMBER`;
 * re-inviting an address that is already pending updates that invite's role
 * rather than leaving two rows that disagree.
 */

// A malformed id is 400 INVALID_ID before the route runs, as on every other
// router that takes one (middleware/objectId.js). A *well-formed* id that is
// not an invite of this workspace, or not a member of it, stays 404 below.
router.param('inviteId', objectIdParam('inviteId'));
router.param('userId', objectIdParam('userId'));

/** The response shape for an invite as the *workspace* sees it. */
const inviteBody = (doc) => ({
  _id: doc._id,
  email: doc.email,
  role: doc.role,
  invitedBy: doc.invitedBy,
  createdAt: doc.createdAt,
});

/** The members array of the resolved workspace, or null if it is gone. */
async function membersOf(workspaceId) {
  const workspace = await Workspace.findById(workspaceId).select('_id name ownerId members createdAt').lean();
  return workspace ?? null;
}

/**
 * Those members holding `owner`, as the request's own read saw them.
 *
 * Not the floor — that is `notTheLastOwner` in lib/ownerFloor.js, and it lives
 * in the write. This is what the refusal's log line reports: the count the read
 * a moment earlier showed, next to the write that refused anyway — the whole
 * shape of the race in one line.
 */
const ownersOf = (workspace) => (workspace.members ?? []).filter(m => m.role === 'owner');

/**
 * Which refusal a guarded member write's no-match was (KOL-141).
 *
 * A member write is matched on three things at once — the workspace, the
 * membership, and the floor in lib/ownerFloor.js — so no match is one of: the
 * workspace is gone, the membership this request read is no longer there, or
 * this member is the last owner. The write has already refused itself either
 * way; **nothing was written and nothing will be**, so all that is left to
 * choose is the status code, and a re-read is safe here in a way it would never
 * be in front of the write: a stale answer can mislabel a refusal, never cause
 * one.
 *
 * It cannot be taken from the read the route already holds, which is the item
 * itself: a member read as an editor and promoted to owner while the request
 * was in flight is refused by the floor, and answering 404 "not a member" there
 * would be a lie about a member who is very much still there. So the cause is
 * re-read rather than inferred, and `because` says which of the three it was.
 */
async function refusalFor(workspaceId, memberId) {
  const workspace = await membersOf(workspaceId);
  if (!workspace) {
    return { status: 404, error: 'Not found', because: `workspace ${workspaceId} is no longer there` };
  }
  if (!membershipOf(workspace, memberId)) {
    return { status: 404, error: 'Not found', because: `user ${memberId} is no longer a member of workspace ${workspaceId}` };
  }

  const owners = ownersOf(workspace);
  const isTheLastOwner = owners.length === 1 && String(owners[0].userId) === String(memberId);
  return {
    status: 409,
    error: 'LAST_OWNER',
    because: isTheLastOwner
      ? `user ${memberId} holds the only owner role in workspace ${workspaceId}, which has to keep one`
      : `the floor refused the write, though a re-read a moment later already sees ${owners.length} owner(s) in workspace ${workspaceId} — the membership changed again underneath`,
  };
}

// POST /workspace/invites — invite an address to this workspace. Owners only.
router.post('/invites', requireWorkspaceRole('owner'), async (req, res, next) => {
  const email = memberEmail(req.body?.email);
  const role = req.body?.role === undefined ? 'editor' : req.body.role;

  if (!email) {
    log('light', `refused POST /workspace/invites in workspace ${req.workspaceId} and wrote nothing (source: user ${req.actingUserId}, role ${req.workspaceRole}): email is ${typeof req.body?.email === 'string' ? 'blank' : `a ${req.body?.email === null ? 'null' : typeof req.body?.email}`}, not an address`);
    return res.status(400).json({ error: 'INVALID_EMAIL' });
  }
  if (!isRole(role)) {
    log('light', `refused POST /workspace/invites in workspace ${req.workspaceId} and wrote nothing (source: user ${req.actingUserId}): role ${JSON.stringify(role)} is not owner, editor or viewer`);
    return res.status(400).json({ error: 'INVALID_ROLE' });
  }

  try {
    const workspace = await membersOf(req.workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Not found' });

    // Already a member? The one thing an invite form *does* reveal about an
    // address, and only to someone who can read the member list anyway.
    const member = await User.findOne({ email }).select('_id').lean();
    if (member && membershipOf(workspace, member._id)) {
      log('light', `refused POST /workspace/invites in workspace ${req.workspaceId} with 409 and wrote nothing (source: user ${req.actingUserId}): that address is already a ${membershipOf(workspace, member._id).role} here`);
      return res.status(409).json({ error: 'ALREADY_A_MEMBER' });
    }

    // Upsert on (workspaceId, email), the pair the unique index covers: a
    // second invite to the same address is the same invitation with a possibly
    // different role, not a second row. `invitedBy` moves with it, so the
    // invitee is told who asked most recently.
    const before = await WorkspaceInvite.findOneAndUpdate(
      { workspaceId: req.workspaceId, email },
      { $set: { role, invitedBy: req.actingUserId } },
      { new: false, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    ).lean();

    const invite = await WorkspaceInvite.findOne({ workspaceId: req.workspaceId, email }).lean();
    // Nothing here says whether that address has an account: the body is the
    // same either way, which is what keeps the form from being a way to ask
    // who has registered.
    log('light', `${before ? `re-invited ${email} to workspace ${req.workspaceId} as ${role}, replacing the pending ${before.role} invite` : `invited ${email} to workspace ${req.workspaceId} as ${role}`}; no mail was sent and no link was minted (source: POST /workspace/invites by user ${req.actingUserId}, role ${req.workspaceRole})`);
    res.status(before ? 200 : 201).json(inviteBody(invite));
  } catch (err) {
    log('light', `failed to invite ${email} to workspace ${req.workspaceId} (source: POST /workspace/invites by user ${req.actingUserId}): ${err.message}`);
    next(err);
  }
});

// GET /workspace/invites — the addresses waiting on this workspace. Any member.
router.get('/invites', async (req, res, next) => {
  try {
    const invites = await WorkspaceInvite.find({ workspaceId: req.workspaceId })
      .sort({ createdAt: 1, _id: 1 })
      .lean();

    log('normal', `listed ${invites.length} pending invite(s) in workspace ${req.workspaceId} (source: GET /workspace/invites by user ${req.actingUserId}, role ${req.workspaceRole})`);
    res.json(invites.map(inviteBody));
  } catch (err) {
    next(err);
  }
});

// DELETE /workspace/invites/:inviteId — withdraw one. Owners only.
router.delete('/invites/:inviteId', requireWorkspaceRole('owner'), async (req, res, next) => {
  try {
    // Scoped to the resolved workspace, so an invite id from another tenant is
    // a 404 and this cannot be used to withdraw someone else's invitation.
    const invite = await WorkspaceInvite.findOneAndDelete({
      _id: req.params.inviteId,
      workspaceId: req.workspaceId,
    }).lean();

    if (!invite) {
      log('light', `withdrew nothing for invite ${req.params.inviteId}: no such invite in workspace ${req.workspaceId} (source: DELETE /workspace/invites/:inviteId by user ${req.actingUserId})`);
      return res.status(404).json({ error: 'Not found' });
    }

    log('light', `withdrew the ${invite.role} invite for ${invite.email} in workspace ${req.workspaceId} (source: DELETE /workspace/invites/:inviteId by user ${req.actingUserId}, role ${req.workspaceRole})`);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// GET /workspace/members — who is in this workspace, and as what. Any member.
router.get('/members', async (req, res, next) => {
  try {
    const workspace = await membersOf(req.workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Not found' });

    // One query for every member's address, rather than one per member.
    const users = await User.find({ _id: { $in: workspace.members.map(m => m.userId) } })
      .select('_id email').lean();
    const emailOf = new Map(users.map(u => [String(u._id), u.email]));

    const body = workspace.members.map(m => ({
      userId: m.userId,
      // Null for a member whose account is gone — a row the product should not
      // be able to produce, reported rather than hidden.
      email: emailOf.get(String(m.userId)) ?? null,
      role: m.role ?? null,
      isOwner: String(m.userId) === String(workspace.ownerId),
    }));

    log('normal', `listed ${body.length} member(s) of workspace ${req.workspaceId} (source: GET /workspace/members by user ${req.actingUserId}, role ${req.workspaceRole})`);
    log('verbose', JSON.stringify(body));
    res.json(body);
  } catch (err) {
    next(err);
  }
});

// PATCH /workspace/members/:userId — change a member's role. Owners only.
router.patch('/members/:userId', requireWorkspaceRole('owner'), async (req, res, next) => {
  const role = req.body?.role;
  if (!isRole(role)) {
    log('light', `refused PATCH /workspace/members/${req.params.userId} in workspace ${req.workspaceId} and wrote nothing (source: user ${req.actingUserId}): role ${JSON.stringify(role)} is not owner, editor or viewer`);
    return res.status(400).json({ error: 'INVALID_ROLE' });
  }

  try {
    const workspace = await membersOf(req.workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Not found' });

    const member = membershipOf(workspace, req.params.userId);
    if (!member) {
      log('light', `refused PATCH /workspace/members/${req.params.userId} with 404 and wrote nothing: not a member of workspace ${req.workspaceId} (source: user ${req.actingUserId})`);
      return res.status(404).json({ error: 'Not found' });
    }

    if (member.role === role) {
      // A request that changes nothing is still a write (KOL-154).
      //
      // This branch used to answer `200 { role }` straight off the read above,
      // which left it the one membership answer in the product that came from a
      // read-derived branch — the exact shape KOL-134 and KOL-141 moved the
      // floor into the write to remove. Two owners, one browser demoting this
      // member to `editor` while another promotes the same member to `owner`:
      // the promotion reads `owner`, finds nothing to do, writes nothing, and
      // answers `200 { role: 'owner' }` over a member who is now an editor. No
      // invariant is lost, because nothing is written — but on a product where
      // the answer is what the UI shows, a 200 naming a state the database does
      // not hold is a lie with a stale read behind it.
      //
      // So it is a write like any other, and the role it reports is the one
      // that write matched. The filter names the workspace, the member, and
      // **the role they must still hold** — the equality this request read a
      // moment ago, re-asserted by MongoDB at the moment of the write instead
      // of trusted from the read. The update sets that same role back on that
      // same member: nothing moves, which is the point, and `timestamps: false`
      // keeps a request that changed nothing from restamping the document (the
      // write below is an update pipeline, which Mongoose does not stamp
      // either, so both paths touch exactly what they mean to).
      //
      // The floor goes in on precisely KOL-141's terms — the role the body asks
      // for decides, never the one a read saw. It cannot fire on this path: the
      // filter already pins the member to a non-owner role wherever the floor
      // is in it, and a member who does not hold `owner` is never the last one
      // who does. It is in the filter rather than reasoned away, because the
      // next write to touch `members` should find the floor on every one of
      // them, and because the pin is what makes the reasoning hold.
      const { matchedCount } = await Workspace.updateOne(
        {
          _id: req.workspaceId,
          members: { $elemMatch: { userId: member.userId, role } },
          ...(role === 'owner' ? {} : notTheLastOwner(member.userId)),
        },
        { $set: { 'members.$[m].role': role } },
        { arrayFilters: [{ 'm.userId': member.userId }], timestamps: false },
      );

      if (!matchedCount) {
        // No match, so nothing was written and the equality this request read is
        // gone: the member holds some other role now, or the membership — or the
        // workspace — is no longer there. The role as it now stands is the only
        // honest answer, so it is re-read, never echoed back off the body.
        //
        // `refusalFor` is deliberately not reused here. Its third outcome is the
        // floor, which cannot be what refused this write, and answering 409
        // `LAST_OWNER` about a role that merely moved would be a different lie
        // in the same place. The two 404s it would have reported are the two
        // this path reports itself, on the same terms as the read above.
        const after = await membersOf(req.workspaceId);
        const now = after ? membershipOf(after, member.userId) : null;

        if (!now) {
          log('light', `refused PATCH /workspace/members/${req.params.userId} to ${role} with 404 and wrote nothing: ${after ? `user ${req.params.userId} is no longer a member of workspace ${req.workspaceId}` : `workspace ${req.workspaceId} is no longer there`} (source: a re-read after the unchanged-role write matched nothing; this request's own read saw them as ${member.role ?? 'no role'})`);
          return res.status(404).json({ error: 'Not found' });
        }

        log('light', `PATCH /workspace/members/${req.params.userId} changed nothing in workspace ${req.workspaceId} and wrote nothing: they are ${now.role ?? 'no role'}, not the ${role} this request read on them, so that is the role the answer carries (source: a re-read after the write's own filter matched nothing, user ${req.actingUserId})`);
        return res.json({ userId: member.userId, role: now.role ?? null });
      }

      log('light', `PATCH /workspace/members/${req.params.userId} changed nothing in workspace ${req.workspaceId}: still ${role} (source: the write's own filter matched at the moment of the write, not this request's read; user ${req.actingUserId}, role ${req.workspaceRole})`);
      return res.json({ userId: member.userId, role });
    }

    // The floor — a workspace keeps at least one owner, or nobody could ever
    // rename it, invite into it or manage it again — is the filter this write
    // is matched on rather than a check in front of it, so two concurrent
    // demotions cannot both pass it and both land. See lib/ownerFloor.js.
    // An update pipeline, so the member's role and `ownerId` are both derived
    // from the array as the write finds it; `$mergeObjects` keeps whatever else
    // a membership row carries. Nothing here is cast or validated by Mongoose
    // (a pipeline never is), so `role` arrives already checked by isRole and
    // the only ids in it are stored ObjectIds.
    //
    // What the member holds *now* is not what decides whether the floor is in
    // the filter (KOL-141): that decision came from this request's own read,
    // which put the stale count back in front of the write it had just been
    // moved out of. A member read as an editor, promoted to owner by a
    // concurrent request, then demoted here by a write carrying no floor, is
    // the ownerless workspace all over again. Only the role the body *asks
    // for* decides, because that one cannot go stale: a promotion to `owner`
    // adds an owner and can never reduce their number, so it alone is
    // unguarded. Every other target role carries the floor and lets the write
    // itself judge who holds `owner`.
    const after = await Workspace.findOneAndUpdate(
      {
        _id: req.workspaceId,
        'members.userId': member.userId,
        ...(role === 'owner' ? {} : notTheLastOwner(member.userId)),
      },
      [
        {
          $set: {
            members: {
              $map: {
                input: { $ifNull: ['$members', []] },
                as: 'm',
                in: {
                  $cond: [
                    { $eq: ['$$m.userId', member.userId] },
                    { $mergeObjects: ['$$m', { role }] },
                    '$$m',
                  ],
                },
              },
            },
          },
        },
        MOVE_OWNER_ID_TO_AN_OWNER,
      ],
      { new: true },
    ).select('_id ownerId members').lean();

    if (!after) {
      // No match, so nothing was written. Which refusal it was is re-read
      // rather than taken from the read above, for the reasons on refusalFor.
      const refusal = await refusalFor(req.workspaceId, member.userId);
      log('light', `refused PATCH /workspace/members/${req.params.userId} to ${role} with ${refusal.status} ${refusal.error} and wrote nothing: ${refusal.because} (source: user ${req.actingUserId}; this request's own read saw them as ${member.role ?? 'no role'} alongside ${ownersOf(workspace).length} owner(s), which is why the floor is the write's filter and not a check in front of it)`);
      return res.status(refusal.status).json({ error: refusal.error });
    }

    const ownerIdMoved = String(after.ownerId) !== String(workspace.ownerId);
    log('light', `member ${req.params.userId} of workspace ${req.workspaceId} is now ${role}, was ${member.role}${ownerIdMoved ? `; ownerId moved from ${workspace.ownerId} to ${after.ownerId}, the demoted owner no longer holds the role` : ''} (source: PATCH /workspace/members/:userId by user ${req.actingUserId}, role ${req.workspaceRole})`);
    log('verbose', `workspace ${req.workspaceId} members after the write: ${JSON.stringify(after.members)}, ownerId ${after.ownerId}`);
    res.json({ userId: member.userId, role });
  } catch (err) {
    log('light', `failed to re-role member ${req.params.userId} of workspace ${req.workspaceId} (source: PATCH /workspace/members/:userId by user ${req.actingUserId}): ${err.message}`);
    next(err);
  }
});

// DELETE /workspace/members/:userId — remove a membership. Owners only.
router.delete('/members/:userId', requireWorkspaceRole('owner'), async (req, res, next) => {
  try {
    const workspace = await membersOf(req.workspaceId);
    if (!workspace) return res.status(404).json({ error: 'Not found' });

    const member = membershipOf(workspace, req.params.userId);
    if (!member) {
      log('light', `refused DELETE /workspace/members/${req.params.userId} with 404 and wrote nothing: not a member of workspace ${req.workspaceId} (source: user ${req.actingUserId})`);
      return res.status(404).json({ error: 'Not found' });
    }

    // The same floor as the demotion above, in the same place: the filter this
    // write is matched on, so two concurrent removals cannot both pass a count
    // and both land. `members.userId` is in the filter too, so a membership
    // another request removed first is a 404 rather than a silent 204.
    //
    // Unconditional here (KOL-141), with no `removingAnOwner` read in front of
    // it: a removal takes the membership away whatever role it turns out to
    // hold, so there is no shape of this request that cannot reduce the number
    // of owners, and the role this request read is exactly the thing a
    // concurrent promotion makes wrong. The filter itself reads who holds
    // `owner` at the moment of the write.
    const after = await Workspace.findOneAndUpdate(
      {
        _id: req.workspaceId,
        'members.userId': member.userId,
        ...notTheLastOwner(member.userId),
      },
      [
        {
          $set: {
            members: {
              $filter: {
                input: { $ifNull: ['$members', []] },
                as: 'm',
                cond: { $ne: ['$$m.userId', member.userId] },
              },
            },
          },
        },
        MOVE_OWNER_ID_TO_AN_OWNER,
      ],
      { new: true },
    ).select('_id ownerId members').lean();

    if (!after) {
      const refusal = await refusalFor(req.workspaceId, member.userId);
      log('light', `refused DELETE /workspace/members/${req.params.userId} with ${refusal.status} ${refusal.error} and wrote nothing: ${refusal.because} (source: user ${req.actingUserId}; this request's own read saw them as ${member.role ?? 'no role'} alongside ${ownersOf(workspace).length} owner(s), which is why the floor is the write's filter and not a check in front of it)`);
      return res.status(refusal.status).json({ error: refusal.error });
    }

    const ownerIdMoved = String(after.ownerId) !== String(workspace.ownerId);

    // Nothing is cleared from the removed member's session: resolveWorkspace
    // re-reads the membership list on every request, so a selection of this
    // workspace stops resolving on their very next one and falls back to a
    // workspace they are still in (middleware/workspace.js). Their content
    // stays — it belongs to the workspace, not to them.
    log('light', `removed member ${req.params.userId} (${member.role}) from workspace ${req.workspaceId}${ownerIdMoved ? `; ownerId moved from ${workspace.ownerId} to ${after.ownerId}` : ''}; their next request resolves elsewhere (source: DELETE /workspace/members/:userId by user ${req.actingUserId}, role ${req.workspaceRole})`);
    log('verbose', `workspace ${req.workspaceId} members after the write: ${JSON.stringify(after.members)}, ownerId ${after.ownerId}`);
    res.status(204).end();
  } catch (err) {
    log('light', `failed to remove member ${req.params.userId} from workspace ${req.workspaceId} (source: DELETE /workspace/members/:userId by user ${req.actingUserId}): ${err.message}`);
    next(err);
  }
});

/**
 * `/workspaces` — the set, and the choice. See the file comment above.
 *
 * Its own router rather than routes on the one above, because the two want
 * different mounts: `/workspace` carries `resolveWorkspace` (the workspace it
 * reads and renames is the resolved one) and this must not, or listing the
 * memberships of a user who has none would 403 instead of answering that they
 * have none.
 */
export const workspacesRouter = Router();

// A malformed :id is 400 INVALID_ID before the route runs, as on every other
// router that takes an id — see middleware/objectId.js. A *well-formed* id the
// caller is not a member of stays 404 below, so the API never confirms another
// tenant's workspace exists.
workspacesRouter.param('id', objectIdParam('id'));

// GET /workspaces — every workspace the caller is a member of, oldest first.
workspacesRouter.get('/', async (req, res, next) => {
  try {
    // Resolved here rather than by middleware because this route serves both
    // auth paths: a session user, and the bearer identity /mcp authorizes.
    const userId = await resolveUserId(req);
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const workspaces = await workspacesForUser(userId);
    const body = workspaces.map(w => workspaceBody(w, membershipOf(w, userId)?.role ?? null));

    const chosenId = req.session?.workspaceId ?? null;
    const acting = body.find(w => String(w._id) === String(chosenId))
      ?? defaultWorkspace(workspaces, userId).workspace;
    log('normal', `listed ${body.length} workspace(s) for user ${userId}; this session acts in ${acting?._id ?? 'none'} (source: GET /workspaces, ${chosenId ? `session selection ${chosenId}` : 'no session selection — the default'})`);
    log('verbose', JSON.stringify(body));
    res.json(body);
  } catch (err) {
    log('light', `failed to list workspaces (source: GET /workspaces): ${err.message}`);
    next(err);
  }
});

/**
 * POST /workspaces/:id/select — make this the workspace the session acts in.
 *
 * Session only. The choice *is* session state (see resolveWorkspace), and a
 * bearer connector carries no session to hold one in — it takes the same
 * default instead, in lib/mcpWorkspace.js — so a bearer caller here is 401
 * rather than a selection written into a session nobody will send back.
 *
 * 404, not 403, for an id the caller is not a member of: the same rule the
 * content routes follow, so this route cannot be used to discover that another
 * tenant's workspace exists. It writes nothing in that case.
 *
 * The session is saved before the response, so the very next request — which a
 * client will send the moment it sees this answer — resolves the new workspace
 * rather than racing the store write.
 */
workspacesRouter.post('/:id/select', async (req, res, next) => {
  const userId = req.session?.userId;
  if (!userId) {
    log('light', `refused POST /workspaces/${req.params.id}/select with 401 (source: a caller with no login session; a selection is session state, and a bearer connector takes the default instead)`);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    // The membership is the authorization: one query that both finds the
    // workspace and proves the caller is in it.
    const workspace = await Workspace.findOne({ _id: req.params.id, 'members.userId': userId })
      .select('_id name members createdAt')
      .lean();

    if (!workspace) {
      log('light', `refused selection of workspace ${req.params.id} with 404 and wrote nothing (source: POST /workspaces/:id/select by user ${userId}, which is not a membership of theirs)`);
      return res.status(404).json({ error: 'Not found' });
    }

    const role = membershipOf(workspace, userId)?.role ?? null;
    const previous = req.session.workspaceId ?? null;
    req.session.workspaceId = String(workspace._id);
    await new Promise((resolve, reject) => {
      req.session.save(err => (err ? reject(err) : resolve()));
    });

    log('light', `session ${req.sessionID} now acts in workspace ${workspace._id} "${workspace.name}" as ${role ?? 'no role'}, replacing ${previous ?? 'the default (no previous selection)'} (source: POST /workspaces/:id/select by user ${userId})`);
    res.json(workspaceBody(workspace, role));
  } catch (err) {
    log('light', `failed to select workspace ${req.params.id} (source: POST /workspaces/:id/select by user ${userId}): ${err.message}`);
    next(err);
  }
});

/**
 * The ceiling on how many workspaces one account may **own**, overridable per
 * deployment with `WORKSPACE_MAX_PER_OWNER`.
 *
 * `POST /workspaces` is an authenticated create loop on an open-registration
 * product, and each create writes a `Workspace` plus a whole template seed —
 * 38 relationship types and starter content (lib/workspaceSeeder.js). The
 * signup ceiling is the precedent (KOL-050, KOL-081): a refusal with its own
 * error code is far cheaper to run than a quota somebody has to administer,
 * and this is a number, not a policy.
 *
 * **What it bounds is storage, not spend.** It used to bound both by accident
 * and neither on purpose: while the AI allowance was a schema default on
 * `Workspace`, every create here minted a fresh $3.50 of real provider money,
 * so this number was also the multiplier on an account's paid-provider
 * exposure — ten cheap `template: null` creates, ten allowances. That is fixed
 * where it belongs rather than here (KOL-132: the pot is on the owner's
 * `User` and every workspace meters against it, see lib/usageMeter.js), which
 * is why raising this number is a disk-space decision and safe to treat as one.
 *
 * Owned rather than joined, because a membership can arrive unasked once
 * invites land (KOL-124) and being invited into other people's workspaces must
 * not be able to use up a user's own allowance. Read per call rather than at
 * module load, like every log level here, so a test can set it.
 */
export const WORKSPACE_MAX_PER_OWNER = 10;

function ownedLimit() {
  const configured = Number(process.env.WORKSPACE_MAX_PER_OWNER);
  return Number.isInteger(configured) && configured > 0 ? configured : WORKSPACE_MAX_PER_OWNER;
}

/** How many workspaces `userId` is an `owner` of — the thing the cap counts. */
function countOwned(userId) {
  // $elemMatch, not two dotted paths: `{'members.userId': u, 'members.role':
  // 'owner'}` matches a document where *some* member is this user and *some*
  // member is an owner, which is any workspace they are a viewer in.
  return Workspace.countDocuments({ members: { $elemMatch: { userId, role: 'owner' } } });
}

/**
 * POST /workspaces — a second workspace, seeded from a template or left empty.
 *
 * Session only, like `/:id/select` above and for the same reason: the bearer
 * identity `requireAuth` also admits is one shared secret mapped to a single
 * wiki user (lib/mcpUserStore.js), so a workspace created through it would be
 * owned by that user rather than by whoever is talking to the connector — and
 * with no session to hold a selection in, nothing could ever act in it.
 *
 * What it reads from the body is `name` and `template`, and nothing else: a
 * forged `members`, `ownerId`, `aiBudget` or `_id` is ignored, as on
 * `PATCH /workspace` — `aiBudget` now doubly so, since a `Workspace` has no
 * such field to forge (KOL-132).
 *
 *   - **`name`** goes through `workspaceName()`, the one rule `PATCH /workspace`
 *     and registration's optional `workspaceName` already share, so the three
 *     cannot drift apart: trimmed, 1–`WORKSPACE_NAME_MAX` code points, and
 *     anything else is 400 `INVALID_WORKSPACE_NAME`. Deliberately **not**
 *     unique: two workspaces of one name are a user's business, and a uniqueness
 *     rule would be a second thing to explain in a refusal.
 *   - **`template`** names what it is seeded with. Absent is the default, the
 *     same as registration; a key that names no template is refused in
 *     registration's words (`Unknown template`, KOL-031) rather than quietly
 *     seeding the default into a workspace nobody asked for that; and **`null`
 *     seeds nothing**, which is the shape registration has no use for — an
 *     empty workspace is where `POST /import` can land, since it refuses a
 *     non-empty one (409 `WORKSPACE_NOT_EMPTY`) and the one workspace an
 *     account used to have was seeded at signup.
 *   - **The creator is its `owner`** — the role, in `members`, which is what
 *     every gate judges, not merely `ownerId`.
 *
 * **It does not select the new workspace.** The client calls
 * `POST /workspaces/:id/select` afterwards, so that route stays the only writer
 * of `req.session.workspaceId` — a create that also selected would be a second
 * writer of the one piece of state KOL-090 exists to make unambiguous, and the
 * tab that asked for it has to reload either way.
 *
 * **201**, with the new workspace in the `workspaceBody` shape every other
 * route here answers in, so a client can put it straight into the list it is
 * holding.
 */
workspacesRouter.post('/', async (req, res, next) => {
  const userId = req.session?.userId;
  if (!userId) {
    log('light', `refused POST /workspaces with 401 (source: a caller with no login session; a workspace is created for a person, and the bearer identity is one shared secret mapped to a single user)`);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const name = workspaceName(req.body?.name);
  if (!name) {
    log('light', `refused POST /workspaces for user ${userId} and wrote nothing: ${describeName(req.body?.name)} is not a name of 1–${WORKSPACE_NAME_MAX} characters`);
    return res.status(400).json({ error: 'INVALID_WORKSPACE_NAME' });
  }

  // `null` is the one non-string this accepts, and it means "seed nothing".
  const { template } = req.body ?? {};
  if (template !== undefined && template !== null && !hasTemplate(template)) {
    log('light', `refused POST /workspaces for user ${userId} and wrote nothing: template ${String(JSON.stringify(template)).slice(0, 80)} names no template`);
    return res.status(400).json({ error: 'Unknown template' });
  }

  try {
    // Before the writes, so a refused create costs no seed — the expensive half.
    //
    // Honest limit: this is a count read before the write rather than a
    // reservation taken atomically with it, so N creates that arrive together
    // can all read the same count and pass. Unlike the signup window KOL-081
    // closed, the overshoot here is one-shot and bounded by the caller's own
    // concurrency: every later request sees the higher count and is refused,
    // so an account cannot mint another burst per window. Closing it properly
    // needs either a transaction (the deployment is a single mongod — see
    // routes/import.js) or an owned-count field on `User` kept in step with
    // reality by every create, delete and future membership change, which is a
    // second source of truth for a number the workspaces themselves already
    // state.
    const limit = ownedLimit();
    const owned = await countOwned(userId);
    if (owned >= limit) {
      log('light', `refused POST /workspaces for user ${userId} with 409 and wrote nothing: they already own ${owned} workspace(s), at the cap of ${limit} (source: WORKSPACE_MAX_PER_OWNER)`);
      return res.status(409).json({ error: 'WORKSPACE_LIMIT_REACHED', limit });
    }

    const { workspace, templateKey, seed } = await createWorkspace({
      name,
      ownerId: userId,
      template,
      source: `POST /workspaces by user ${userId}`,
    });

    log('light', `user ${userId} owns ${owned + 1} of ${limit} workspace(s) after creating ${workspace._id} "${workspace.name}" from ${templateKey ? `template "${templateKey}"` : 'no template (empty)'}${seed.ok ? '' : ' — seeding failed, the workspace is usable but bare'}; this session still acts in ${req.session.workspaceId ?? 'the default'}, since only POST /workspaces/:id/select changes that (source: POST /workspaces)`);
    log('verbose', `seed counts: ${JSON.stringify(seed.counts ?? {})}`);
    res.status(201).json(workspaceBody(workspace, 'owner'));
  } catch (err) {
    log('light', `failed to create workspace "${name}" for user ${userId} (source: POST /workspaces): ${err.message}`);
    next(err);
  }
});

/**
 * DELETE /workspaces/:id — the workspace, and everything inside it (KOL-133).
 *
 * The one tenancy verb the product had never had. A workspace made by a
 * mis-click, from the wrong template, or for an import that was abandoned was
 * permanent: it counted against `WORKSPACE_MAX_PER_OWNER` for the life of the
 * account, and nothing could remove what was in it short of deleting the whole
 * account. **Hard**, like account deletion and for the same reason — there is
 * no soft-delete machinery to carry an undo (the `ChangeLog` TTL cannot, KOL-019)
 * — so what goes, goes.
 *
 * What it removes is `WORKSPACE_SCOPED_MODELS` plus the `Workspace` row:
 * entities, types, relationships, open questions, drafts, conversations,
 * memories, changelog rows, pending invites. That list and the sweep over it
 * are `lib/accountDeleter.js`'s, imported rather than copied, because a model
 * added to the product has to reach both paths or one of them starts leaving
 * rows behind — and that file's test is what asserts the list is every
 * collection carrying a `workspaceId`. The members' *memberships* go with the
 * row they live in, so a collaborator loses access on their next request and
 * keeps their own workspaces; their `User` is untouched, and so is the
 * account's AI allowance, which since KOL-132 is the owner's and not the
 * workspace's.
 *
 * The two passes either side of the row delete are `deleteAccount`'s shape,
 * for the guarantee described there: content, then the workspace, then a sweep.
 * Every scoped model looks its workspace up after each insert
 * (`lib/ownerGuard.js`), so a write that resolved this workspace before it was
 * deleted is either caught by the sweep or deletes itself. Not transactional,
 * for the reason in that file — the deployment is a single mongod — and ordered
 * so that a failure part-way leaves a workspace a re-run can finish.
 *
 * **Three refusals, each with its own code, and each writing nothing:**
 *
 *   - **403 `NOT_WORKSPACE_OWNER`** for a member who is not an owner *of this
 *     workspace*. The role is read from the named workspace's own `members`
 *     array and **not** from `resolveWorkspace`: the id is a parameter here, so
 *     the role that matters is the caller's role in *it*, not in whatever
 *     workspace their session happens to be acting in. That is also why this
 *     route cannot use `requireWorkspaceRole('owner')`, which judges the
 *     resolved workspace — an owner of A could otherwise delete B.
 *   - **404** for a well-formed id the caller is not a member of — never 403,
 *     which would confirm it exists. The same rule `POST /:id/select` follows,
 *     enforced the same way: the membership *is* the lookup, so there is no
 *     code path on which another tenant's workspace is read at all.
 *   - **409 `LAST_WORKSPACE`** for the caller's only membership.
 *     `resolveWorkspace` answers `403 No workspace for this user` to an account
 *     with none (middleware/workspace.js), so deleting the last one would lock
 *     its owner out of the product's entire content surface. Counted over
 *     memberships rather than owned workspaces, because a membership of
 *     someone else's workspace is something `resolveWorkspace` can fall back
 *     to. The owner check comes first: a non-owner's only workspace is refused
 *     for the reason that is true whatever else is the case.
 *
 * Like the create's cap, the floor is a count read before the write rather than
 * a reservation taken with it, so two deletions that arrive together can both
 * pass it. The overshoot is bounded by the caller's own concurrency and is not
 * a lock-out: `GET /workspaces` and `POST /workspaces` are mounted without
 * `resolveWorkspace` precisely so an account with no workspace can list and
 * create one, which is what the client tells them to do.
 *
 * **Session only**, like `POST /workspaces` and `POST /:id/select`: the bearer
 * identity `requireAuth` also admits is one shared secret mapped to a single
 * wiki user (lib/mcpUserStore.js), and an irreversible delete of a whole
 * tenancy is not something a shared credential gets to do on a person's behalf.
 *
 * **`req.session.workspaceId` is left exactly as it was**, deliberately.
 * `resolveWorkspace` documents the fallback for this case ("revoked, or the
 * workspace deleted") and `POST /:id/select` is the only writer of that field,
 * so a session whose selection was the deleted workspace resolves its default
 * on the next request instead of being refused — including sessions of other
 * members, which this request could not reach anyway.
 *
 * What it does reach is their **live `/events` streams**: every stream watching
 * this workspace is closed, in this process, with `workspace-deleted` rather
 * than `session-ended` — see `closeStreamsForWorkspace` for why the distinction
 * is load-bearing. Nothing else would have closed them: a stream is tagged with
 * its workspace when it connects, and the keep-alive sweep only asks after
 * sessions, which are all still alive.
 *
 * **204**, with no body: there is nothing left to describe. The counts go to
 * the log, under `ACCOUNT_DELETE_LOG_LEVEL` for the sweep and
 * `WORKSPACE_LOG_LEVEL` for this route's own lines.
 */
workspacesRouter.delete('/:id', async (req, res, next) => {
  const userId = req.session?.userId;
  if (!userId) {
    log('light', `refused DELETE /workspaces/${req.params.id} with 401 (source: a caller with no login session; deleting a tenancy is a person's decision, and the bearer identity is one shared secret mapped to a single user)`);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    // One query that both finds the workspace and proves the caller is in it,
    // as on `POST /:id/select`: an id belonging to someone else is never read.
    const workspace = await Workspace.findOne({ _id: req.params.id, 'members.userId': userId })
      .select('_id name ownerId members')
      .lean();

    if (!workspace) {
      log('light', `refused DELETE /workspaces/${req.params.id} with 404 and deleted nothing (source: user ${userId}, which is not a membership of theirs; a 403 here would confirm another tenant's workspace exists)`);
      return res.status(404).json({ error: 'Not found' });
    }

    // From *this* workspace's members, not from req.workspaceRole: the id is a
    // parameter, and the role that authorizes is the caller's role in it.
    const role = membershipOf(workspace, userId)?.role ?? null;
    if (role !== 'owner') {
      log('light', `refused DELETE /workspaces/${workspace._id} "${workspace.name}" with 403 NOT_WORKSPACE_OWNER and deleted nothing (source: user ${userId}, whose role in that workspace's own members array is ${role ?? 'none'})`);
      return res.status(403).json({ error: 'NOT_WORKSPACE_OWNER' });
    }

    // Memberships, not owned workspaces: a membership of someone else's
    // workspace is something resolveWorkspace can fall back to.
    const memberships = await Workspace.countDocuments({ 'members.userId': userId });
    if (memberships <= 1) {
      log('light', `refused DELETE /workspaces/${workspace._id} "${workspace.name}" with 409 LAST_WORKSPACE and deleted nothing (source: user ${userId}, a member of ${memberships} workspace(s); resolveWorkspace answers 403 to an account with none, so this would lock its owner out)`);
      return res.status(409).json({ error: 'LAST_WORKSPACE' });
    }

    const others = workspace.members.filter(m => String(m.userId) !== String(userId));
    const deleted = {};
    const content = await deleteScopedContent([workspace._id], deleted, 'content');
    deleted.Workspace = (await Workspace.deleteOne({ _id: workspace._id })).deletedCount;
    const swept = await deleteScopedContent([workspace._id], deleted, 'sweep');
    if (swept) log('light', `DELETE /workspaces/${workspace._id}: the sweep removed ${swept} document(s) written while the deletion ran (source: lib/accountDeleter.js deleteScopedContent, second pass)`);

    const closedStreams = closeStreamsForWorkspace(workspace._id, `DELETE /workspaces/${workspace._id}`);

    log('light', `deleted workspace ${workspace._id} "${workspace.name}" and ${content + swept} document(s) in it, plus ${others.length} other membership(s)${closedStreams ? `, and closed ${closedStreams} live /events stream(s) watching it` : ''}; no session's selection was changed, so a session that was acting in it falls back on its next request (source: DELETE /workspaces/:id by user ${userId}, its owner)`);
    log('normal', `  per model: ${JSON.stringify(deleted)}`);
    log('verbose', `members whose membership went with it: ${others.map(m => `${m.userId} (${m.role})`).join(', ') || '(none)'}`);
    res.status(204).end();
  } catch (err) {
    log('light', `failed to delete workspace ${req.params.id} (source: DELETE /workspaces/:id by user ${userId}): ${err.message}`);
    next(err);
  }
});

/**
 * `/invites` — the invitee's side (KOL-124).
 *
 * Its own router, mounted at `/invites` with `requireAuth` and **no**
 * `resolveWorkspace`, for the reason `/workspaces` is mounted that way: an
 * invitation is not content inside the workspace the caller is acting in — it
 * is about one they are *not yet a member of*, so there is no role in it to
 * gate on and nothing to scope to.
 *
 *   - `GET  /invites`             — the caller's own pending invites
 *   - `POST /invites/:id/accept`  — writes the membership, drops the invite
 *   - `POST /invites/:id/decline` — drops the invite
 *
 * **An invite is matched to the caller by the address their account is keyed
 * by**, lowercased on both sides (`User.email`'s schema and
 * models/WorkspaceInvite.js), so there is no token to hold and no id to guess:
 * an invite addressed to someone else is a **404** on both verbs — never a 403,
 * which would confirm it exists — and nothing is written.
 *
 * `GET` resolves the caller through `resolveUserId`, like `GET /workspaces`, so
 * the bearer identity can read. The two writes are **session only**: accepting
 * an invitation is a person's decision about their own account, and the bearer
 * identity is one shared secret mapped to a single wiki user
 * (lib/mcpUserStore.js) — a connector accepting on that user's behalf would
 * join a workspace nobody asked to join.
 *
 * Accept does **not** select the new workspace: `POST /workspaces/:id/select`
 * stays the only writer of which workspace a session acts in (KOL-090).
 */
export const invitesRouter = Router();

invitesRouter.param('id', objectIdParam('id'));

/** The caller's own email, as invites are keyed by it, or null. */
async function callerEmail(userId) {
  const user = await User.findById(userId).select('email').lean();
  return user?.email ?? null;
}

/** The response shape for an invite as its *invitee* sees it. */
const myInviteBody = (invite, workspace, inviterEmail) => ({
  _id: invite._id,
  workspaceId: invite.workspaceId,
  // The name is the only thing that makes an invitation legible, and it is
  // already being offered to this address — so it comes with the invite rather
  // than needing a read of a workspace they are not in yet.
  workspaceName: workspace?.name ?? null,
  role: invite.role,
  // Who asked. Their own address, which they disclosed by inviting.
  invitedByEmail: inviterEmail ?? null,
  createdAt: invite.createdAt,
});

// GET /invites — every workspace waiting for this account to join it.
invitesRouter.get('/', async (req, res, next) => {
  try {
    const userId = await resolveUserId(req);
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const email = await callerEmail(userId);
    if (!email) return res.status(401).json({ error: 'Unauthorized' });

    const invites = await WorkspaceInvite.find({ email }).sort({ createdAt: 1, _id: 1 }).lean();
    const workspaces = await Workspace.find({ _id: { $in: invites.map(i => i.workspaceId) } })
      .select('_id name').lean();
    const inviters = await User.find({ _id: { $in: invites.map(i => i.invitedBy) } })
      .select('_id email').lean();
    const nameOf = new Map(workspaces.map(w => [String(w._id), w]));
    const emailOf = new Map(inviters.map(u => [String(u._id), u.email]));

    const body = invites.map(invite => myInviteBody(
      invite,
      nameOf.get(String(invite.workspaceId)),
      emailOf.get(String(invite.invitedBy)),
    ));

    log('normal', `listed ${body.length} invite(s) for user ${userId} (source: GET /invites, matched on their account address)`);
    log('verbose', JSON.stringify(body));
    res.json(body);
  } catch (err) {
    log('light', `failed to list invites (source: GET /invites): ${err.message}`);
    next(err);
  }
});

/**
 * The invite `:id` if it is addressed to this session's own account, else null.
 * One query, so the ownership test *is* the lookup: an id belonging to someone
 * else cannot be read, let alone acted on.
 */
async function ownInvite(req) {
  const email = await callerEmail(req.session.userId);
  if (!email) return null;
  return await WorkspaceInvite.findOne({ _id: req.params.id, email }).lean();
}

// POST /invites/:id/accept — join the workspace, as the role the invite names.
invitesRouter.post('/:id/accept', async (req, res, next) => {
  const userId = req.session?.userId;
  if (!userId) {
    log('light', `refused POST /invites/${req.params.id}/accept with 401 (source: a caller with no login session; joining a workspace is a person's decision, and the bearer identity is one shared secret)`);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const invite = await ownInvite(req);
    if (!invite) {
      log('light', `refused POST /invites/${req.params.id}/accept with 404 and wrote nothing (source: user ${userId}; no invite with that id is addressed to their account)`);
      return res.status(404).json({ error: 'Not found' });
    }

    // The membership first, the invite second: a crash between the two leaves a
    // stale invite whose accept is idempotent (below), never a dropped invite
    // with no membership to show for it.
    const joined = await Workspace.findOneAndUpdate(
      { _id: invite.workspaceId, 'members.userId': { $ne: userId } },
      { $push: { members: { userId, role: invite.role } } },
      { new: true },
    ).select('_id name members createdAt').lean();

    const workspace = joined ?? await Workspace.findById(invite.workspaceId)
      .select('_id name members createdAt').lean();

    if (!workspace) {
      // The workspace was deleted while the invite waited. Drop the invite:
      // there is nothing left to join, and it would otherwise be a permanent
      // offer of a workspace that no longer exists.
      await WorkspaceInvite.deleteOne({ _id: invite._id });
      log('light', `dropped invite ${invite._id} on accept: workspace ${invite.workspaceId} no longer exists (source: POST /invites/:id/accept by user ${userId})`);
      return res.status(404).json({ error: 'Not found' });
    }

    await WorkspaceInvite.deleteOne({ _id: invite._id });

    const role = membershipOf(workspace, userId)?.role ?? null;
    log('light', `user ${userId} ${joined ? `joined workspace ${workspace._id} "${workspace.name}" as ${invite.role}` : `was already a ${role} of workspace ${workspace._id} "${workspace.name}", so the invite was dropped and no membership written`}; this session still acts where it did, since only POST /workspaces/:id/select changes that (source: POST /invites/:id/accept, invite ${invite._id} from user ${invite.invitedBy})`);
    res.json(workspaceBody(workspace, role));
  } catch (err) {
    log('light', `failed to accept invite ${req.params.id} for user ${userId} (source: POST /invites/:id/accept): ${err.message}`);
    next(err);
  }
});

// POST /invites/:id/decline — drop it. Nothing tells the inviter.
invitesRouter.post('/:id/decline', async (req, res, next) => {
  const userId = req.session?.userId;
  if (!userId) {
    log('light', `refused POST /invites/${req.params.id}/decline with 401 (source: a caller with no login session)`);
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const invite = await ownInvite(req);
    if (!invite) {
      log('light', `refused POST /invites/${req.params.id}/decline with 404 and wrote nothing (source: user ${userId}; no invite with that id is addressed to their account)`);
      return res.status(404).json({ error: 'Not found' });
    }

    await WorkspaceInvite.deleteOne({ _id: invite._id });
    log('light', `user ${userId} declined the ${invite.role} invite to workspace ${invite.workspaceId} from user ${invite.invitedBy}; the invite is gone and the inviter is not told (source: POST /invites/:id/decline)`);
    res.status(204).end();
  } catch (err) {
    log('light', `failed to decline invite ${req.params.id} for user ${userId} (source: POST /invites/:id/decline): ${err.message}`);
    next(err);
  }
});

export default router;
