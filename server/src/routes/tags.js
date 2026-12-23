import { Router } from 'express';
import mongoose from 'mongoose';
import Entity from '../models/Entity.js';
import { requireActor } from '../middleware/auth.js';
import { logUpdate } from '../lib/changeLogger.js';

/**
 * Workspace-wide tag operations (KOL-053).
 *
 * Tags live nowhere but the `tags` array on each entity, so until now the only
 * way to fix a workspace holding `train`, `Train` and `trains` was to open
 * every entity and edit its comma-separated field. These two routes do it in
 * one request:
 *
 *   PUT /tags/:tag { to }  — rename, merging into `to` when an entity already
 *                            carries it. `$addToSet` then `$pull`, in that
 *                            order and as two writes (Mongo refuses both
 *                            operators on one field in one update), so an
 *                            entity that held both ends up with exactly one
 *                            copy and never with none.
 *   DELETE /tags/:tag      — remove it from every entity that carries it.
 *
 * Both of those are *tag-first*: they address a tag by name and rewrite it
 * wherever it already is. Neither can put a tag on a chosen set of entities,
 * which is the other half of the same problem and was the half KOL-053 left
 * open — tagging twenty entities meant opening twenty editors and typing the
 * same word twenty times. That is this router's third write:
 *
 *   POST /tags/bulk { entityIds, add, remove }
 *                          — add and/or remove tags on the named entities, in
 *                            one request. Entity-first, so it is the exact
 *                            complement of the two above and not a variant of
 *                            them; see the block over the route itself.
 *
 * All three are writes, so all three take `requireActor` per route the way the
 * write routes in routes/entities.js do — the mount gives this router only
 * `requireAuth` + `resolveWorkspace`, which is all a GET needs.
 *
 * Every changed entity gets its own `logUpdate`: a bulk rename is then exactly
 * as reversible as the single edit it replaces (each entity rolls back from its
 * own snapshot through the existing history route), and each one broadcasts
 * `entity:updated` so open clients follow without a refetch. That is also why
 * the batch is bounded — `MAX_AFFECTED` entities, 413 past it, naming the
 * count. An unbounded rename across a large workspace would write an unbounded
 * burst of changelog documents and SSE frames, the same reasoning that bounded
 * the compose import in KOL-045.
 *
 * Every query carries `workspaceId`, so an identically-named tag in another
 * workspace is a different tag and is never touched.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TAG_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — every rename, removal and bulk write: who asked, which tag (or
 *             which tags, on how many named entities), how many entities it
 *             changed, and every refusal with the reason
 *   normal  — light, plus the per-entity changelog pass and its failures
 *   verbose — normal, plus each entity id and title the operation touched, and
 *             for a bulk write the per-entity decision — what each one gains,
 *             what it loses, and why an unchanged one was left alone
 */

const router = Router();

/**
 * How many entities one tag operation may change. Past this the route refuses
 * rather than writing a changelog entry and an SSE frame per entity.
 */
export const MAX_AFFECTED = 200;

/**
 * How many entities one `POST /tags/bulk` may name. Deliberately the same
 * number as `MAX_AFFECTED` and for the same reason — past it the route would
 * write an unbounded burst of changelog documents and SSE frames — but it is
 * its own constant because it bounds a different thing: what the *caller*
 * named, rather than what the workspace happens to hold under a tag.
 */
export const MAX_BULK_IDS = MAX_AFFECTED;

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so a test can change it.
  const active = LEVELS[process.env.TAG_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tags:${level}] ${msg}`);
}

/**
 * The entities in the caller's workspace carrying `tag`, or a ready-made
 * refusal. Returns `{ docs }` or `{ status, body }`.
 */
async function affectedBy(req, tag, action) {
  const docs = await Entity.find({ workspaceId: req.workspaceId, tags: tag }).lean();

  if (!docs.length) {
    log('light', `${action} "${tag}" refused 404 — no entity in workspace ${req.workspaceId} carries it (source: ${req.actor.label})`);
    return { status: 404, body: { error: `No entity is tagged "${tag}"` } };
  }

  if (docs.length > MAX_AFFECTED) {
    log('light', `${action} "${tag}" refused 413 — ${docs.length} entities, limit ${MAX_AFFECTED} (source: ${req.actor.label})`);
    return {
      status: 413,
      body: {
        error: `"${tag}" is on ${docs.length} entities; one tag operation may change at most ${MAX_AFFECTED}.`,
        affected: docs.length,
        limit: MAX_AFFECTED,
      },
    };
  }

  log('verbose', `${action} "${tag}" will touch: ${docs.map(d => `${d._id} "${d.title}"`).join(', ')}`);
  return { docs };
}

/**
 * Writes one ChangeLog entry (and one `entity:updated` broadcast) per entity,
 * pairing each before-state with the state it is now in. Awaited rather than
 * fired and forgotten, so the response is only sent once the trail exists —
 * which is what `MAX_AFFECTED` bounds the cost of.
 */
async function logEach(req, before, what) {
  const after = await Entity
    .find({ _id: { $in: before.map(d => d._id) }, workspaceId: req.workspaceId })
    .lean();
  const afterById = new Map(after.map(d => [String(d._id), d]));
  const clientId = req.headers['x-sse-client-id'] ?? null;

  let logged = 0;
  for (const doc of before) {
    const now = afterById.get(String(doc._id));
    if (!now) continue;   // deleted between the write and here; nothing to log
    try {
      await logUpdate(doc, now, req.actor, clientId);
      logged++;
    } catch (err) {
      // A missing history entry must not fail a write that already landed.
      log('normal', `changelog failed for entity ${doc._id} (source: ${what}): ${err.message}`);
    }
  }
  log('normal', `${logged}/${before.length} changelog entries written (source: ${what})`);
  return { logged, afterById };
}

// GET /tags — all unique tags across entries
router.get('/', async (req, res, next) => {
  try {
    const tags = await Entity.distinct('tags', { workspaceId: req.workspaceId });
    res.json(tags.sort());
  } catch (err) {
    next(err);
  }
});

/**
 * A list of trimmed, de-duplicated tag names from `raw`, or a refusal.
 * Returns `{ tags }` or `{ status, body }`.
 *
 * The normalization is `PUT /tags/:tag`'s: `.trim()`, and nothing else. No case
 * folding — `Train` and `train` are two tags in this product, which is the
 * whole reason the rename route exists — and no silent dropping of a blank
 * entry: `["train", ""]` is a caller that built its array wrong, and answering
 * it 200 would report a write it did not ask for as the one it did.
 */
function tagList(raw, field) {
  if (raw === undefined || raw === null) return { tags: [] };
  if (!Array.isArray(raw)) {
    return { status: 400, body: { error: `\`${field}\` must be an array of tag names` } };
  }
  const tags = [];
  for (const entry of raw) {
    if (typeof entry !== 'string' || !entry.trim()) {
      return { status: 400, body: { error: `every \`${field}\` entry must be a non-empty string` } };
    }
    const tag = entry.trim();
    if (!tags.includes(tag)) tags.push(tag);
  }
  return { tags };
}

// POST /tags/bulk — add and/or remove tags on a named set of entities.
// Body: { entityIds, add, remove }.
//
// The entity-first half of tag editing (KOL-192). `PUT /tags/:tag` and
// `DELETE /tags/:tag` above address a tag and rewrite it wherever it already
// is; neither can *add* a tag to a set the reader chose, so until this route
// existed tagging twenty entities meant opening twenty editors.
//
// Four properties, in the order they are enforced below:
//
//   **Refusals are 400, never a coin toss.** Over the cap, a non-array body, a
//   blank tag name and a tag named in both `add` and `remove` are all the
//   caller's mistake and are answered as one, before anything is written. The
//   overlap case is the interesting one: "add X and remove X" has no correct
//   answer — whichever of the two writes below ran last would decide it — so it
//   is refused rather than silently resolved. The cap's refusal names the cap
//   *and* the count, so a client can tell the reader how many to deselect.
//   (400 and not the 413 the two routes above answer with: those are refused by
//   what the *workspace* holds, which the caller could not have known; this one
//   is refused by the size of the list the caller itself sent.)
//
//   **Tenancy, as everywhere else here.** The one read filters on
//   `req.workspaceId`, so an id belonging to another tenant matches nothing and
//   comes back in `notFound` — never touched, and never confirmed to exist.
//   A malformed id is 400 `INVALID_ID` rather than the 500 a `CastError` inside
//   `$in` would be, the same rule `middleware/objectId.js` applies to a `:id`.
//
//   **An entity that already carries every tag writes nothing.** The two
//   `updateMany`s are scoped to the entities that will actually change, so an
//   unchanged one gets no `updatedAt` bump, no `ChangeLog` row and no
//   `entity:updated` frame — it is reported `unchanged` instead. That is what
//   makes the action idempotent and a re-press free.
//
//   **Each changed entity gets its own `ChangeLog` row and its own frame**, the
//   same ones a single-entity edit writes, so a bulk write rolls back exactly
//   as twenty single edits do rather than needing a rollback of its own.
//
// Two writes total, not two per entity: Mongo refuses `$addToSet` and `$pull`
// on one field in one update (the reason `PUT /tags/:tag` is two writes), so
// the gainers are updated together and the losers are updated together.
router.post('/bulk', requireActor, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const named = body.entityIds;

    if (!Array.isArray(named)) {
      log('light', `bulk refused 400 — \`entityIds\` was ${named === undefined ? 'absent' : typeof named} (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`entityIds` must be an array of entity ids' });
    }
    if (!named.length) {
      log('light', `bulk refused 400 — \`entityIds\` named no entity (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`entityIds` must name at least one entity' });
    }
    if (named.length > MAX_BULK_IDS) {
      log('light', `bulk refused 400 — ${named.length} ids named, limit ${MAX_BULK_IDS} (source: ${req.actor.label})`);
      return res.status(400).json({
        error: `${named.length} entities named; one bulk tag write may change at most ${MAX_BULK_IDS}.`,
        named: named.length,
        limit: MAX_BULK_IDS,
      });
    }
    if (!named.every(id => typeof id === 'string' && mongoose.isValidObjectId(id))) {
      log('light', `bulk refused 400 INVALID_ID — \`entityIds\` holds something that is not an entity id (source: ${req.actor.label})`);
      return res.status(400).json({ error: 'INVALID_ID', param: 'entityIds' });
    }

    const parsedAdd = tagList(body.add, 'add');
    if (!parsedAdd.tags) {
      log('light', `bulk refused 400 — ${parsedAdd.body.error} (source: ${req.actor.label})`);
      return res.status(parsedAdd.status).json(parsedAdd.body);
    }
    const parsedRemove = tagList(body.remove, 'remove');
    if (!parsedRemove.tags) {
      log('light', `bulk refused 400 — ${parsedRemove.body.error} (source: ${req.actor.label})`);
      return res.status(parsedRemove.status).json(parsedRemove.body);
    }
    const add = parsedAdd.tags;
    const remove = parsedRemove.tags;

    if (!add.length && !remove.length) {
      log('light', `bulk refused 400 — neither \`add\` nor \`remove\` named a tag (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`add` or `remove` must name at least one tag' });
    }

    const both = add.filter(tag => remove.includes(tag));
    if (both.length) {
      log('light', `bulk refused 400 — ${both.map(t => `"${t}"`).join(', ')} named in both add and remove (source: ${req.actor.label})`);
      return res.status(400).json({
        error: `${both.map(t => `"${t}"`).join(', ')} ${both.length === 1 ? 'is' : 'are'} named in both \`add\` and \`remove\`; a tag cannot be both.`,
        conflicting: both,
      });
    }

    // De-duplicated, so an id sent twice is one entity and one changelog row.
    const ids = [...new Set(named)];

    const docs = await Entity.find({ _id: { $in: ids }, workspaceId: req.workspaceId }).lean();
    const byId = new Map(docs.map(d => [String(d._id), d]));
    const notFound = ids.filter(id => !byId.has(id));

    const changed = [];
    const unchanged = [];
    const gainers = [];
    const losers = [];
    for (const id of ids) {
      const doc = byId.get(id);
      if (!doc) continue;
      const held = doc.tags ?? [];
      const gains = add.filter(tag => !held.includes(tag));
      const loses = remove.filter(tag => held.includes(tag));
      log('verbose', `bulk: ${id} "${doc.title}" holds [${held}] → gains [${gains}], loses [${loses}]${gains.length || loses.length ? '' : ' (unchanged, so nothing is written for it)'}`);
      if (!gains.length && !loses.length) {
        unchanged.push(id);
        continue;
      }
      changed.push(doc);
      if (gains.length) gainers.push(doc._id);
      if (loses.length) losers.push(doc._id);
    }

    if (gainers.length) {
      await Entity.updateMany(
        { _id: { $in: gainers }, workspaceId: req.workspaceId },
        { $addToSet: { tags: { $each: add } } },
      );
    }
    if (losers.length) {
      await Entity.updateMany(
        { _id: { $in: losers }, workspaceId: req.workspaceId },
        { $pull: { tags: { $in: remove } } },
      );
    }

    const what = `bulk tag ${[...add.map(t => `+${t}`), ...remove.map(t => `-${t}`)].join(' ')}`;
    const { afterById } = changed.length
      ? await logEach(req, changed, what)
      : { afterById: new Map() };

    log('light', `${what} on ${changed.length} of ${ids.length} named ${ids.length === 1 ? 'entity' : 'entities'} in workspace ${req.workspaceId}: ${changed.length} changed, ${unchanged.length} already as asked, ${notFound.length} not in this workspace (source: ${req.actor.label})`);

    res.json({
      add,
      remove,
      // The entities as they now are, so the caller can repaint the rows it
      // selected without a refetch — it is excluded from its own SSE frames.
      updated: changed.map(d => afterById.get(String(d._id))).filter(Boolean),
      unchanged,
      notFound,
    });
  } catch (err) {
    next(err);
  }
});

// PUT /tags/:tag — rename a tag everywhere in the workspace, merging into an
// existing one. Body: { to }.
router.put('/:tag', requireActor, async (req, res, next) => {
  try {
    const from = req.params.tag;
    const raw = req.body?.to;

    if (typeof raw !== 'string' || !raw.trim()) {
      log('light', `rename "${from}" refused 400 — \`to\` was ${typeof raw === 'string' ? 'blank' : typeof raw} (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`to` must be a non-empty string' });
    }
    const to = raw.trim();

    // A rename to itself changes nothing, so it is a no-op rather than a
    // changelog entry per entity — and it must not reach the $pull below,
    // which with from === to would strip the tag it just added.
    if (to === from) {
      log('light', `rename "${from}" → itself is a no-op (source: ${req.actor.label})`);
      return res.json({ renamed: 0, from, to });
    }

    const { docs, status, body } = await affectedBy(req, from, 'rename');
    if (!docs) return res.status(status).json(body);

    const ids = docs.map(d => d._id);
    const scope = { _id: { $in: ids }, workspaceId: req.workspaceId };
    // Add before removing: an entity already carrying `to` is unchanged by the
    // first write and loses only `from` in the second, so it keeps one copy.
    await Entity.updateMany(scope, { $addToSet: { tags: to } });
    await Entity.updateMany(scope, { $pull: { tags: from } });

    await logEach(req, docs, `rename "${from}"`);

    log('light', `renamed "${from}" → "${to}" on ${docs.length} ${docs.length === 1 ? 'entity' : 'entities'} in workspace ${req.workspaceId} (source: ${req.actor.label})`);
    res.json({ renamed: docs.length, from, to });
  } catch (err) {
    next(err);
  }
});

// DELETE /tags/:tag — remove a tag from every entity in the workspace.
router.delete('/:tag', requireActor, async (req, res, next) => {
  try {
    const tag = req.params.tag;

    const { docs, status, body } = await affectedBy(req, tag, 'remove');
    if (!docs) return res.status(status).json(body);

    await Entity.updateMany(
      { _id: { $in: docs.map(d => d._id) }, workspaceId: req.workspaceId },
      { $pull: { tags: tag } },
    );

    await logEach(req, docs, `remove "${tag}"`);

    log('light', `removed "${tag}" from ${docs.length} ${docs.length === 1 ? 'entity' : 'entities'} in workspace ${req.workspaceId} (source: ${req.actor.label})`);
    res.json({ removed: docs.length, tag });
  } catch (err) {
    next(err);
  }
});

export default router;
