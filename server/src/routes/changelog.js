/**
 * Change history, rollback, and putting a deleted entity back.
 *
 * ─── How long any of it lasts (KOL-019) ─────────────────────────────────────
 *
 * Every row this file reads expires on its own `expiresAt`, stamped from its
 * workspace's `historyRetentionDays` — 30 days by default, or never for a
 * workspace that has lifted it. The comments below that say "the ChangeLog
 * TTL's 30 days" mean that default; see models/ChangeLog.js and
 * lib/historyRetention.js.
 *
 * ─── Snapshots hold the category name as it was spelled then ────────────────
 *
 * `Entity.category` names an entity type by name, and renaming a type cascades
 * to everything that used it (routes/entityTypes.js): every snapshot taken
 * before the rename still holds the old name, and the registry no longer has
 * it. That is deliberate — a snapshot is the audit trail, and rewriting history
 * so a restore succeeds is the wrong trade (see the KOL-059 Decision Log entry)
 * — so the restore is what has to cope.
 *
 * Since KOL-151 that cascade writes its own `ChangeLog` entry per moved entity,
 * which does not change the rule above so much as make it routine: the rename's
 * own entry is a snapshot holding the name the rename just retired, so it
 * arrives flagged by the history route below and its rollback asks for a
 * category the way any other stale snapshot's does.
 *
 * It does so by asking rather than failing. `POST .../rollback/:logId` checks
 * the snapshot's category against the registry before the write: a name that is
 * gone is a **409** naming it and the workspace's current types, and the caller
 * restores that version by sending back `{ category: '<one of them>' }`, which
 * is the only field of a snapshot a rollback will override. Before this the
 * validator refused the write and the catch turned it into a 500 — a permanent,
 * unfixable failure reported as a server fault, with no way to get the version
 * back at all.
 *
 * `GET .../history` marks the same condition ahead of the click:
 * `snapshotCategoryMissing: true` on each entry whose snapshot names a type the
 * workspace no longer has, from ONE registry read for the whole page.
 *
 * ─── A delete is recoverable for as long as its snapshot lives (KOL-060) ────
 *
 * `logDelete` (lib/changeLogger.js) keeps the whole document in the `deleted`
 * entry's snapshot for as long as that workspace keeps history, and the delete broadcast
 * carries it so another open tab can open a read-only `[DELETED]` panel. But
 * the rollback read the live entity first and answered 404 when it was gone, so
 * that snapshot could be looked at and never put back — and once the toast was
 * dismissed nothing in the client could reach it at all.
 *
 * So a `deleted` entry whose entity is gone **recreates** it: the snapshot's
 * fields at the original `_id`, under `req.workspaceId` — never the snapshot's
 * own `workspaceId`, which is null for one taken before tenancy — with a
 * `created` entry attributed to the caller and an `entity:created` broadcast.
 * **409** when that id is live again, so a restore never silently overwrites
 * one. A stale snapshot category is refused exactly as above, and the same
 * `{ category }` resolves it.
 *
 * `relationships` comes back empty. The delete pruned the groups this entity
 * was in (routes/entities.js), so the ids the snapshot holds name groups that
 * are gone or that no longer list it; re-deriving those edges is drift
 * detection, not a restore, and the UI says so.
 *
 * `GET /deleted` is the way back in that outlives the toast: this workspace's
 * `deleted` entries, newest first, skipping ids that are live again — what the
 * "Recently deleted" group in Settings lists.
 *
 * ─── The workspace's whole trail, not one entity at a time (KOL-163) ───────
 *
 * Invites shipped (KOL-124), so a workspace holds an owner, editors and viewers
 * — and until `GET /activity` the only history any of them could read was one
 * entity at a time (the history route above) plus the restorable-deletions list
 * (`GET /deleted`). Every entity write already recorded who made it and how:
 * `actorId`, `actorType`, `actorLabel`, the fields and blocks that changed, and
 * an `origin` naming the draft, item and producer a generated write came from.
 * None of it was readable across a workspace, so "what happened here since
 * Tuesday" meant opening entities one at a time and guessing which ones.
 *
 * `GET /activity` is that read: this workspace's entries, newest first, paged on
 * the bare `_id` cursor `idCursor` reads for the other two paged routes
 * (lib/searchFilter.js, KOL-092), with `?actorType=` and `?changeType=` typed at
 * the same edge — a value the enum does not have is *no filter* rather than a
 * filter the caller wrote.
 *
 * Two things about its shape are deliberate:
 *
 *   **No `snapshot` on any row.** A snapshot is a whole entity, blocks and all,
 *   and a page of 50 would carry 50 of them — which is why `GET /deleted` above
 *   already projects. The projection here is positive (the fields a row *is*)
 *   rather than `-snapshot`, so a field added to the model later cannot leak
 *   into a feed by default.
 *
 *   **It always answers a page.** The two routes KOL-092 capped answer a bare
 *   array without `?limit=` because that is the shape they had always answered;
 *   this route has no such history, and the trail of a busy workspace — which
 *   since KOL-019 may never expire at all — is not something to serve unbounded. No usable `?limit=` means
 *   `ACTIVITY_LIMIT_DEFAULT`, not everything. `?after=` keeps `idCursor`'s own
 *   contract: a present-but-unusable cursor is 400, because dropping it would
 *   answer page 1 to a request for page 2 and a client that pages until
 *   `nextAfter` is null would never stop.
 *
 * It is a **GET**, so it needs nothing beyond the mount's `requireAuth` +
 * `resolveWorkspace` — a viewer reads it, because reading is what a viewer is
 * for. The note on the rollback route below is about a *write* added here.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * CHANGELOG_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — every rollback refused for a stale snapshot category, every one
 *             that restored under a category the caller chose, and every
 *             deleted entity recreated or refused — each naming where the
 *             decision came from
 *   normal  — light, plus each rollback that needed no choice, each history page
 *             that flagged an entry, and each GET /deleted
 *   verbose — normal, plus every history page read, and the ids an activity page
 *             came back with
 *
 * An activity page logs at **light** rather than normal: unlike a history read
 * it is the one route whose answer depends on values the caller supplied and
 * the route may have discarded, so every line names where each filter came from
 * — the query string, or the default the route fell back to.
 */

import { Router } from 'express';
import ChangeLog from '../models/ChangeLog.js';
import Entity from '../models/Entity.js';
import { requireActor } from '../middleware/auth.js';
import { requireWriteRole } from '../middleware/workspace.js';
import { logCreate, logUpdate } from '../lib/changeLogger.js';
import { openQuestionsIn } from '../lib/scopedPopulate.js';
import { registeredCategories } from '../lib/entityTypeRegistry.js';
import { objectIdParam } from '../middleware/objectId.js';
import { boundedInteger, idCursor } from '../lib/searchFilter.js';
import { DEFAULT_HISTORY_RETENTION_DAYS, retentionDaysFor } from '../lib/historyRetention.js';

const router = Router({ mergeParams: true });

// A malformed id is 400 INVALID_ID, not a CastError the catch turns into a 500.
// Registered here rather than per handler so a later route inherits it.
router.param('id', objectIdParam('id'));
router.param('logId', objectIdParam('logId'));

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so a test can change it.
  const active = LEVELS[process.env.CHANGELOG_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[changelog:${level}] ${msg}`);
}

/** How many deleted entities `GET /deleted` offers at once. */
const DELETED_LIMIT = 50;

/**
 * The page `GET /activity` serves when the caller named no usable `?limit=`,
 * and the most it will serve for one that asks for more. Both are this route's
 * own, not `DELETED_LIMIT`'s: that one is a whole list in a settings group,
 * this one is a page of a feed the caller walks.
 */
export const ACTIVITY_LIMIT_DEFAULT = 50;
export const ACTIVITY_LIMIT_MIN = 1;
export const ACTIVITY_LIMIT_MAX = 200;

/**
 * How far back the feed can possibly reach when a workspace has said nothing,
 * for the client to state rather than leave to be discovered: an entry older
 * than this is gone, not hidden.
 *
 * Since KOL-019 the horizon is a property of the *workspace*, not of the
 * collection — `Workspace.historyRetentionDays`, which may be null for a
 * workspace that keeps its history forever — so `GET /activity` publishes the
 * caller's own rather than this constant, and this is the default that applies
 * to a workspace that has never set one. It is read off
 * `lib/historyRetention.js` rather than typed again here, which is what the
 * comment this replaces claimed and the old literal `30` did not do.
 */
export const ACTIVITY_HORIZON_DAYS = DEFAULT_HISTORY_RETENTION_DAYS;

/**
 * The two filters, read off the model rather than retyped, so a value the enum
 * gains later is accepted here without a second edit — the same derivation
 * `SCOPES` uses in routes/relationshipTypes.js.
 */
export const ACTOR_TYPES = ChangeLog.schema.path('actorType').enumValues;
export const CHANGE_TYPES = ChangeLog.schema.path('changeType').enumValues;

/**
 * A caller-supplied query-string value normalized into one of `allowed`, on the
 * typing rule `searchTerm` and `boundedInteger` apply (lib/searchFilter.js,
 * KOL-044/KOL-067): the extended query parser hands `?actorType[$ne]=user` to
 * the route as an object and `?actorType=user&actorType=mcp` as an array, and
 * either reaching the filter is a query the caller wrote rather than the one
 * the route meant. Anything that is not one of `allowed` answers null, and null
 * means *no filter* — the unfiltered feed the caller would have got without the
 * parameter, not a refusal and not a filter nobody asked for.
 *
 * Refusing it with a 400 was the alternative and is the wrong one here: these
 * are a feed's facets, a client builds them from a row it is looking at, and a
 * stale one should show the caller everything rather than an error.
 */
export function enumFilter(raw, allowed) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return allowed.includes(trimmed) ? trimmed : null;
}

/**
 * The fields a feed row *is* — positive, so `snapshot` (and anything added to
 * the model later) cannot ride along. `changes` and `origin` are what make a
 * row readable: what moved, and for a generated write, which draft and producer
 * it came from.
 */
const ACTIVITY_FIELDS = 'entityId entityTitle changeType actorId actorType actorLabel origin changes createdAt';

// GET /entities/:id/history — list change log for an entity, newest first
router.get('/entities/:id/history', async (req, res, next) => {
  try {
    const logs = await ChangeLog.find({
      entityId: req.params.id,
      workspaceId: req.workspaceId,
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    // One read for the page, not one per entry: a 50-entry history would
    // otherwise be 50 identical registry queries.
    const available = await registeredCategories(req.workspaceId, `GET /entities/${req.params.id}/history`);
    let flagged = 0;
    for (const entry of logs) {
      // Only an entry that HAS a snapshot can be restored, so only one of
      // those can be blocked by a stale name. A 'created' entry has none.
      const category = entry.snapshot?.category;
      if (category && !available.includes(category)) {
        entry.snapshotCategoryMissing = true;
        flagged++;
      }
    }

    log(flagged ? 'normal' : 'verbose', `GET /entities/${req.params.id}/history → ${logs.length} entr${logs.length === 1 ? 'y' : 'ies'}, ${flagged} with a snapshot category the workspace no longer has (source: registry read for workspace ${req.workspaceId})`);
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

// GET /deleted — the deleted entities this workspace can still put back
router.get('/deleted', async (req, res, next) => {
  try {
    const entries = await ChangeLog.find({
      workspaceId: req.workspaceId,
      changeType: 'deleted',
      snapshot: { $ne: null },
    })
      .sort({ createdAt: -1 })
      .limit(DELETED_LIMIT)
      // The snapshot is a whole entity, blocks and all; only its category is
      // read here, and projecting keeps a page of 50 from carrying 50 of them.
      .select('entityId entityTitle actorLabel actorType createdAt snapshot.category')
      .lean();

    // One query for the page: an id that is live again cannot be restored
    // (the rollback answers 409 rather than overwrite it), so it is not offered.
    const live = new Set(
      (await Entity.find({
        _id: { $in: entries.map(e => e.entityId) },
        workspaceId: req.workspaceId,
      }).select('_id').lean()).map(e => String(e._id))
    );

    // One registry read for the page, as the history route does.
    const available = await registeredCategories(req.workspaceId, 'GET /deleted');

    const seen = new Set();
    const deleted = [];
    for (const entry of entries) {
      const entityId = String(entry.entityId);
      if (live.has(entityId)) continue;
      // Deleted, restored and deleted again: every entry restores to the same
      // `_id`, so only the newest can succeed and only it is listed.
      if (seen.has(entityId)) continue;
      seen.add(entityId);

      const category = entry.snapshot?.category ?? null;
      deleted.push({
        _id: String(entry._id),
        entityId,
        entityTitle: entry.entityTitle,
        actorLabel: entry.actorLabel,
        actorType: entry.actorType,
        createdAt: entry.createdAt,
        category,
        // As on a history entry: the type it was saved under is gone, so the
        // restore needs a category chosen before the click, not a 409 after it.
        ...(category && !available.includes(category) ? { snapshotCategoryMissing: true } : {}),
      });
    }

    log('normal', `GET /deleted → ${deleted.length} restorable of ${entries.length} deleted entr${entries.length === 1 ? 'y' : 'ies'} in workspace ${req.workspaceId} (source: ${live.size} id(s) live again, ${deleted.filter(d => d.snapshotCategoryMissing).length} with a snapshot category the workspace no longer has)`);
    res.json(deleted);
  } catch (err) {
    next(err);
  }
});

// GET /activity — this workspace's whole change trail, newest first, a page at
// a time. See the header: no snapshots, always a page, and a read every role
// can make.
router.get('/activity', async (req, res, next) => {
  try {
    const source = req.originalUrl.includes('?')
      ? `?${req.originalUrl.split('?').slice(1).join('?')}`
      : '(no query string)';

    const cursor = idCursor(req.query.after);
    if (cursor.error) {
      log('light', `GET /activity refused 400 — ${cursor.error} (source: ${source}, after=${JSON.stringify(req.query.after)})`);
      return res.status(400).json({ error: cursor.error });
    }
    const after = cursor.after;

    // Null from either of these is *no limit* to `boundedInteger`'s callers;
    // here it is the default page, because this route always answers a page.
    const asked = boundedInteger(req.query.limit, { min: ACTIVITY_LIMIT_MIN, max: ACTIVITY_LIMIT_MAX });
    const limit = asked ?? ACTIVITY_LIMIT_DEFAULT;

    const actorType = enumFilter(req.query.actorType, ACTOR_TYPES);
    const changeType = enumFilter(req.query.changeType, CHANGE_TYPES);

    const filter = { workspaceId: req.workspaceId };
    if (actorType) filter.actorType = actorType;
    if (changeType) filter.changeType = changeType;
    // `$lt`, not `$gt`: the sort is descending, so the next page is the rows
    // *below* the cursor. An ObjectId leads with its creation timestamp, so
    // descending `_id` is descending creation order — and unlike `createdAt` it
    // is unique, so two writes in the same millisecond cannot straddle a page
    // boundary and lose one of themselves.
    if (after) filter._id = { $lt: after };

    const rows = await ChangeLog.find(filter)
      .sort({ _id: -1 })
      // One row past the page, so whether a next page exists is a fact about
      // what came back rather than a second count query.
      .limit(limit + 1)
      .select(ACTIVITY_FIELDS)
      .lean();

    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const nextAfter = rows.length > limit && last ? String(last._id) : null;

    // The caller's own horizon, not the collection's: a workspace that lifted
    // its retention (KOL-019) gets null here, and a client that printed "the
    // trail reaches back 30 days" at it would be stating the opposite of what
    // the workspace paid for.
    const horizonDays = await retentionDaysFor(req.workspaceId, 'GET /activity');

    log('light', `GET /activity → ${items.length} entr${items.length === 1 ? 'y' : 'ies'} in workspace ${req.workspaceId}, next ${nextAfter ?? '(none)'} (source: ${source}; limit ${limit} from ${asked === null ? `the default, the caller named none usable` : 'the query string'}, actorType ${actorType ?? '(any)'} ${actorType ? 'from the query string' : 'because the caller named none usable'}, changeType ${changeType ?? '(any)'} ${changeType ? 'from the query string' : 'because the caller named none usable'}, after ${after ?? '(none)'}; horizon ${horizonDays === null ? 'forever' : `${horizonDays}d`} from the workspace's retention)`);
    log('verbose', `GET /activity page ids: ${items.length ? `${items[0]._id} … ${last._id}` : '(empty)'}`);

    res.json({ items, nextAfter, horizonDays });
  } catch (err) {
    next(err);
  }
});

// POST /entities/:id/rollback/:logId — restore entity from a snapshot
//
// requireWriteRole here on the route, and not beside resolveWorkspace in
// app.js the way every other content router carries it (KOL-103): this router
// is mounted at '/', which matches every path, so a gate at that mount would
// also judge requests destined for the mounts declared after it. A write added
// to this router later has to repeat it — the derived sweep in
// tests/http/writeRole.test.js is what catches one that does not.
router.post('/entities/:id/rollback/:logId', requireWriteRole, requireActor, async (req, res, next) => {
  try {
    const entry = await ChangeLog.findOne({
      _id: req.params.logId,
      workspaceId: req.workspaceId,
    }).lean();
    if (!entry || String(entry.entityId) !== req.params.id) {
      return res.status(404).json({ error: 'Change log entry not found' });
    }
    if (!entry.snapshot) {
      return res.status(400).json({ error: 'No snapshot available for this log entry' });
    }

    const scope = { _id: req.params.id, workspaceId: req.workspaceId };
    const source = `POST /entities/${req.params.id}/rollback/${req.params.logId} by ${req.actor.label}`;

    const before = await Entity.findOne(scope).lean();
    // A 'deleted' entry is the one kind with nothing to update: its snapshot is
    // the whole document, and restoring it means writing that document back.
    const restoring = entry.changeType === 'deleted';

    if (restoring && before) {
      // Deleted, then an entity created at the same id again — restoring would
      // replace whatever is there now, so it is refused rather than silent.
      log('light', `refused restore: entity ${req.params.id} is live again as "${before.title}", so putting the deleted version back would overwrite it (source: ${source})`);
      return res.status(409).json({
        error: 'This entity exists again, so restoring the deleted version would overwrite it. Open it and roll it back from its own history instead.',
        entityId: req.params.id,
      });
    }
    if (!restoring && !before) {
      // An 'updated' entry's snapshot is one version of a live entity, not the
      // delete's record of the whole document. A deleted entity comes back
      // through its own 'deleted' entry — the one GET /deleted offers.
      return res.status(404).json({ error: 'Entity not found' });
    }

    // workspaceId is stripped along with the immutable fields: snapshots taken
    // before tenancy carry workspaceId null, and restoring that would orphan
    // the entity out of every workspace.
    const { _id, __v, createdAt, updatedAt, workspaceId, ...snapshotData } = entry.snapshot;

    const snapshotCategory = snapshotData.category;
    const chosen = req.body?.category;

    // `category` is the one field of a snapshot a rollback will override, and
    // only with a name the workspace has: the caller's decision about a type
    // that was renamed or deleted since the snapshot was taken. Everything
    // else restores exactly as recorded.
    if (chosen !== undefined) {
      if (typeof chosen !== 'string' || !chosen.trim()) {
        return res.status(400).json({ error: 'category must be a non-empty string' });
      }
      const available = await registeredCategories(req.workspaceId, source);
      if (!available.includes(chosen)) {
        log('light', `refused rollback: the caller chose "${chosen}", which is not an entity type in workspace ${req.workspaceId} (source: ${source}; snapshot holds "${snapshotCategory}")`);
        return res.status(400).json({
          error: `"${chosen}" is not an entity type in this workspace`,
          snapshotCategory,
          availableCategories: available,
        });
      }
      snapshotData.category = chosen;
      log('light', `restoring under "${chosen}" (source: request body; the snapshot holds "${snapshotCategory}") for ${source}`);
    } else if (snapshotCategory !== undefined) {
      const available = await registeredCategories(req.workspaceId, source);
      if (!available.includes(snapshotCategory)) {
        // Unfixable by retrying, so it is the caller's decision to make, not a
        // server fault: 409 names the stale type and what is there instead.
        log('light', `refused rollback: the snapshot holds "${snapshotCategory}", which workspace ${req.workspaceId} no longer has — renamed or deleted since (source: ${source}; resend with { category } to choose)`);
        return res.status(409).json({
          error: `This version was saved under "${snapshotCategory}", which is no longer an entity type in this workspace. Resend with { "category": "<one of availableCategories>" } to restore it under a type that exists.`,
          snapshotCategory,
          availableCategories: available,
        });
      }
      log('normal', `rollback needs no choice: "${snapshotCategory}" is still an entity type in workspace ${req.workspaceId} (source: ${source})`);
    }

    const clientId = req.headers['x-sse-client-id'] ?? null;

    if (restoring) {
      const restored = await Entity.create({
        ...snapshotData,
        // The original id, so every reference anything else still holds — an
        // open question's entry_ids, a bookmarked URL — resolves again.
        _id: entry.entityId,
        // The caller's workspace, never the snapshot's: see above.
        workspaceId: req.workspaceId,
        // The delete pruned the relationship groups this entity was in, so the
        // snapshot's ids name groups that are gone or that no longer list it.
        // An empty cache is honest; rebuilding the edges is a different job.
        relationships: [],
      });
      await restored.populate(openQuestionsIn(req.workspaceId));

      // Awaited, unlike the entity routes' fire-and-forget logging: this is
      // both the audit trail for the restore and the entity:created broadcast
      // that puts the entity back in every other open tab's list.
      await logCreate(restored.toObject(), req.actor, clientId);

      log('light', `restored entity ${req.params.id} "${restored.title}" into workspace ${req.workspaceId} from deleted entry ${req.params.logId} (source: ${source}; category "${restored.category}" from ${chosen !== undefined ? 'the request body' : 'the snapshot'}; relationships NOT rebuilt)`);
      return res.status(201).json(restored);
    }

    const after = await Entity.findOneAndUpdate(scope, snapshotData, {
      new: true,
      runValidators: true,
    }).populate(openQuestionsIn(req.workspaceId));

    if (!after) return res.status(404).json({ error: 'Entity not found' });

    logUpdate(before, after.toObject(), req.actor).catch(err =>
      console.error('[changelog] logUpdate (rollback) failed:', err)
    );

    res.json(after);
  } catch (err) {
    // The unique `_id` is the real guard behind the live-again check above: two
    // restores of the same entry racing each other land here.
    if (err?.code === 11000) {
      log('light', `refused restore: entity ${req.params.id} was created by something else between the check and the write (source: duplicate key on Entity._id)`);
      return res.status(409).json({
        error: 'This entity exists again, so restoring the deleted version would overwrite it. Open it and roll it back from its own history instead.',
        entityId: req.params.id,
      });
    }
    next(err);
  }
});

export default router;
