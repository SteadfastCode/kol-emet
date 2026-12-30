import { Router } from 'express';
import mongoose from 'mongoose';
import Entity, { BLOCK_TYPES, blockDataError } from '../models/Entity.js';
import RelationshipGroup from '../models/RelationshipGroup.js';
import { requireActor } from '../middleware/auth.js';
import { logCreate, logUpdate, logDelete } from '../lib/changeLogger.js';
import { resolveGroupLabels } from '../lib/relationshipResolver.js';
import { openQuestionsIn } from '../lib/scopedPopulate.js';
import { searchTerm, keywordFilter, boundedInteger, enumFilter, updatedCursor } from '../lib/searchFilter.js';
import { objectIdParam } from '../middleware/objectId.js';
import { isRegisteredCategory } from '../lib/entityTypeRegistry.js';

const router = Router();

// A malformed id is 400 INVALID_ID, not a CastError the catch turns into a 500.
// Registered here rather than per handler so a later route inherits it.
router.param('id', objectIdParam('id'));

/**
 * ─── Tiered debug logging ───────────────────────────────────────────────────
 * ENTITY_LIST_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — every page of `GET /entities`: the sort, limit and cursor it ran
 *             with, how many rows came back, the total, the cursor it hands out
 *             next, and the query string all of that was read from. A page
 *             boundary that drops or repeats a row leaves no other trace — the
 *             client concatenates pages and shows a list, so a missing entity
 *             looks like a missing entity. Also every refused cursor, naming
 *             the sort it was refused under: since KOL-198 a cursor's shape
 *             follows the sort, and a client that mixes the two is refused for
 *             a reason the cursor alone does not show.
 *   normal  — light, plus the unpaged (bare array) reads, with their row count
 *             and the sort they came back in
 *   verbose — normal, plus the first and last *position* on each page — the
 *             title pair or the `updatedAt` pair, whichever the sort pages on,
 *             which is what a boundary bug is visible in
 */
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so it can't depend on import order.
  const active = LEVELS[process.env.ENTITY_LIST_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[entities:${level}] ${msg}`);
}

/**
 * ─── Tiered debug logging, the bulk write's own ─────────────────────────────
 * ENTITY_BULK_LOG_LEVEL = off | light | normal | verbose (default light)
 *
 * Its own variable rather than `ENTITY_LIST_LOG_LEVEL` above: that one narrates
 * a page boundary, which is a read, and turning it up to follow a re-type would
 * bury the re-type under every list the session loaded.
 *
 *   off     — nothing
 *   light   — every `POST /entities/bulk-category`: who asked, the category
 *             asked for, how many of the named entities moved, how many were
 *             already there and how many were not in the workspace; every
 *             `POST /entities/bulk-delete` the same way (who asked, how many
 *             went and how many were not in the workspace); and every refusal
 *             of either with its reason
 *   normal  — light, plus the per-entity changelog pass and its failures
 *   verbose — normal, plus the per-entity decision — each id, its title, the
 *             category it was on, and why an unchanged one was left alone; and
 *             for a delete, each entity as it goes, plus any that was gone
 *             before the request reached it
 */
function bulkLog(level, msg) {
  // Resolved per call, not at module load, so a test can change it.
  const active = LEVELS[process.env.ENTITY_BULK_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[entities:bulk:${level}] ${msg}`);
}

/**
 * How many entities one `POST /entities/bulk-category` or
 * `POST /entities/bulk-delete` may name — one cap for this router's bulk
 * writes, since both bound the same thing: a burst of per-entity changelog
 * documents and SSE frames written before the response. The same number as
 * `MAX_BULK_IDS` in routes/tags.js and for the same reason — past it
 * the route would write an unbounded burst of changelog documents and SSE
 * frames — but its own constant, because it bounds this route's batch and not
 * that one's, and because importing a cap across two routers would make either
 * one's bound impossible to change without moving the other.
 */
export const MAX_BULK_IDS = 200;

/**
 * Writes one `ChangeLog` entry — and with it one `entity:updated` broadcast —
 * per entity the bulk write changed, pairing each before-state with the state
 * it is now in. `logUpdate` is the same call a single edit goes through, so a
 * bulk re-type rolls back one entity at a time through the existing history
 * route rather than needing a rollback of its own. `routes/tags.js` writes the
 * trail of its own bulk write exactly this way.
 *
 * Awaited rather than fired and forgotten, so the response is only sent once
 * the trail exists — which is what `MAX_BULK_IDS` bounds the cost of.
 *
 * A failed entry is reported and skipped: the entity has already moved, and a
 * missing history row must not turn a write that landed into a 500.
 *
 * Returns the after-state by id, which is also what the response is built from.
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
      bulkLog('normal', `changelog failed for entity ${doc._id} (source: ${what}): ${err.message}`);
    }
  }
  bulkLog('normal', `${logged}/${before.length} changelog entries written, each with its own entity:updated (source: ${what})`);
  return afterById;
}

/**
 * Everything a delete does *after* the document itself is gone: the
 * relationship-group prune, then the `ChangeLog` row and the `entity:deleted`
 * frame `logDelete` writes together.
 *
 * Extracted from `DELETE /entities/:id` so that `POST /entities/bulk-delete`
 * (KOL-202) deletes fifty entities by running this fifty times, rather than
 * carrying a second delete path of its own. A second path is how the two drift:
 * a group pruned by one and not the other leaves a dangling back-reference, and
 * an entity deleted without a row of its own is an entity Recently deleted
 * (`GET /deleted`, KOL-060) cannot put back — which is the whole of what makes
 * a bulk delete safe to offer.
 *
 * Awaited by both callers, and the changelog write is awaited *inside* the
 * try/catch rather than fired and forgotten, which is the one thing that
 * changed for the single delete: its 204 now waits for one insert. That is the
 * same promise `logEach` makes for the bulk category write and for the same
 * reason — the response may not claim a delete whose trail has not been
 * written, since the trail is the only way back. A failed row is reported and
 * swallowed exactly as before: the entity is already gone, and a missing
 * history row must not turn a delete that landed into a 500.
 *
 * @param {import('mongoose').Document} entity the document `findOneAndDelete` returned
 * @param {object} req the request it was deleted for — `workspaceId`, `actor` and the SSE client id
 */
async function afterEntityDeleted(entity, req) {
  // Clean up relationship groups: query dynamically so we catch all groups regardless of back-reference state
  const groups = await RelationshipGroup.find({
    workspaceId: req.workspaceId,
    members: { $elemMatch: { refId: entity._id, refModel: 'Entity' } },
  });
  for (const group of groups) {
    group.members = group.members.filter(
      m => !(m.refModel === 'Entity' && String(m.refId) === String(entity._id))
    );
    const entityMembers = group.members.filter(m => m.refModel === 'Entity');
    if (entityMembers.length < 2) {
      await Entity.updateMany(
        { _id: { $in: entityMembers.map(m => m.refId) } },
        { $pull: { relationships: group._id } }
      );
      await RelationshipGroup.findByIdAndDelete(group._id);
    } else {
      await group.save();
    }
  }

  const clientId = req.headers['x-sse-client-id'] ?? null;
  try {
    await logDelete(entity.toObject(), req.actor, clientId);
  } catch (err) {
    console.error('[changelog] logDelete failed:', err);
  }
}

function validateBlocks(blocks) {
  if (!Array.isArray(blocks)) return 'blocks must be an array';
  for (const block of blocks) {
    if (!BLOCK_TYPES.includes(block.type)) return `Invalid block type: ${block.type}`;
    if (typeof block.order !== 'number') return 'Each block must have a numeric order';
    if (!block.data || typeof block.data !== 'object') return 'Each block must have a data object';
    // Per-type shape rules live with the type list (models/Entity.js). Until
    // KOL-142 this loop was the whole of it, so a gallery block could carry
    // anything at all — including a `javascript:` image URL.
    const dataError = blockDataError(block);
    if (dataError) return dataError;
  }
  return null;
}

function normalizeBlockOrder(blocks) {
  return [...blocks]
    .sort((a, b) => a.order - b.order)
    .map((block, i) => ({ ...block, order: i }));
}

/**
 * Strips any client-supplied tenancy key. Without this a caller could set
 * workspaceId in the request body and write into someone else's workspace —
 * the workspace is the server's to decide, never the client's.
 *
 * `open_questions` and `relationships` go too: both are back-references the
 * server maintains (open-question and relationship-group routes, the draft
 * applier, the seeder), and a client-written array is how another workspace's
 * id would get planted in one.
 */
function stripTenancy(body) {
  const { workspaceId, open_questions, relationships, ...rest } = body;
  return rest;
}

/**
 * The fields `GET /entities` sends for a list — `blocks` deliberately absent.
 *
 * This is the first request a new workspace makes and the one every reload,
 * second tab and SSE reconnect repeats, and nothing on the list path reads
 * block content: the sidebar card shows a title, a category badge and a
 * summary, the client's filters narrow the list by category and tag only, and
 * the detail panel and the editor both re-read the entity through
 * `GET /entities/:id` (which does its own `.lean()` read). Sending every block
 * of every entity here put the entire text of the wiki — megabytes for a
 * workspace of a few hundred real entities — on the one request that decides
 * how long a workspace takes to open, for nothing that gets rendered.
 *
 * `?include=blocks` asks for the old, unprojected shape, so a caller outside
 * this repo is not cut off by the change.
 *
 * `?q=` is unaffected. Its third clause matches `blocks.data.markdown` in the
 * *query* (lib/searchFilter.js), and a projection changes what comes back, not
 * what is searched — `tests/http/entityList.test.js` pins that. The client's
 * search box relies on exactly that split since KOL-068: it sends the keyword
 * here because the block text it needs searched is not in the list it holds,
 * and it works out which rows matched out of sight from the fact that the
 * response still carries no blocks.
 */
const LIST_FIELDS = 'title category summary tags open_questions relationships createdAt updatedAt';

/**
 * The page sizes this route will serve. Below the minimum is no page size at
 * all (see `boundedInteger`); above the maximum is clamped to it.
 *
 * 200 is a page the client can render in one frame and a response that
 * serializes in well under a millisecond, which is the whole point of the cap:
 * the work this route does lands on the single event loop every tenant of this
 * API shares, so an unbounded `JSON.stringify` of one workspace's entire row
 * set is time nobody else's request can run in. A caller who wants the whole
 * workspace still gets it — by asking for pages, not by asking for one.
 */
export const LIST_LIMIT_MIN = 1;
export const LIST_LIMIT_MAX = 200;

/**
 * Reads `?after=` **for the alphabetical sort** — the keyset cursor, the `title`
 * and `_id` of the previous page's last row, exactly as that page's `nextAfter`
 * handed it over. Sent as `?after[title]=…&after[_id]=…`, which the extended
 * query parser (the one `searchTerm` exists to defend the filters against)
 * delivers as the object the response shape already describes.
 *
 * `?sort=updated` pages on a different position and therefore reads its cursor
 * with a different reader — `updatedCursor` in lib/searchFilter.js. See
 * `ENTITY_SORTS` below: a cursor's shape follows the sort it was issued under,
 * and one that does not match the sort it arrives with is refused.
 *
 * Keyset and not `skip`: pages of a collection that is being written to while
 * it is read are the common case here, and `skip` answers them wrongly — an
 * entity created before page 2 shifts every later row forward one place, so a
 * row that was page 2's first is served twice and the one the shift pushed past
 * the boundary is never served at all. A cursor names a position in the sort
 * rather than a count of rows, so an insert anywhere does not move it.
 *
 * Titles are not unique (nothing in the schema says they are, and "Chapter 1"
 * in two workspaces' worth of real content says they are not), so `title`
 * alone is not a position: the two rows sharing a title would straddle the
 * boundary and one of them would be lost. The cursor therefore carries `_id`
 * as the tie-break and the sort carries it too.
 *
 * A present-but-unusable cursor is refused rather than ignored. Dropping it
 * would answer page 1 to a request for page 2 — and a client that pages until
 * `nextAfter` is null would then never stop, since page 1 always has a next.
 * Loud and once is better than silent and forever. (An empty `?after=` is the
 * exception: that is a client that built a query string around a value it does
 * not have, which is no cursor.)
 *
 * @returns {{ after: {title: string, _id: string}|null } | { error: string }}
 */
function listCursor(raw) {
  if (raw === undefined || raw === '') return { after: null };

  const error = {
    error: "after must be the previous page's nextAfter, as after[title]=<title>&after[_id]=<id>",
  };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return error;

  // Not through `searchTerm`: a cursor's title has to be the row's title
  // byte for byte, and trimming or capping it would move the boundary.
  const { title, _id: id } = raw;
  if (typeof title !== 'string' || !title) return error;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) return error;

  return { after: { title, _id: id } };
}

/**
 * ─── `?sort=` (KOL-198) ─────────────────────────────────────────────────────
 *
 * The orders this route will serve, each with everything that follows from the
 * choice: the Mongo sort, the reader for the cursor it issues, the boundary
 * clause that cursor becomes, and the `nextAfter` the last row of a page is
 * turned into. They are one object per sort rather than four parallel
 * `if (sortName === …)` branches because they are not independent — a sort
 * whose cursor, boundary and `nextAfter` disagree by one field drops or
 * repeats rows at a page boundary, which is the one bug this route's pagination
 * exists to not have.
 *
 * **Why there is a second order at all.** `title` was the only one, so the
 * sidebar — the single list of a whole workspace — could only be read
 * alphabetically. For a graph that is *maintained* rather than written once,
 * "what did I touch last" is the ordinary question, and it had no surface:
 * `/activity` is a 30-day trail of changelog rows, not a list of entities, and
 * it narrows by neither category nor tag. `updatedAt` is already on every row
 * and already in `LIST_FIELDS` — only the order was missing.
 *
 * **`title` is the default**, so every caller that does not ask — the MCP
 * tools, the chat tool, the graph view, `/export` — is untouched.
 *
 * **A cursor's shape follows its sort.** The two cursors are different
 * positions in different orders, so each sort reads `?after=` with its own
 * reader: a `{ title, _id }` cursor arriving with `?sort=updated` fails
 * `updatedCursor` and is the 400 this route already answers an unusable cursor
 * with, and an `{ updatedAt, _id }` cursor arriving under the default fails
 * `listCursor` the same way. That is deliberate and is the loud half of the
 * contract — silently reading a mismatched cursor as *no cursor* would answer
 * page 1 to a request for page 2, and a client that pages until `nextAfter` is
 * null would then never stop.
 *
 * **`updated` is unindexed**, as `/conversations`' identical sort has been
 * since KOL-185. A `{ workspaceId: 1, updatedAt: -1 }` index is the right next
 * step and is an index build on a live collection, which is not a thing a list
 * route's query parameter gets to schedule.
 */
export const ENTITY_SORTS = {
  title: {
    // `_id` joins the sort unconditionally: it is the cursor's tie-break, and
    // an unpaged read is no worse for having a defined order among equal
    // titles instead of whatever order the storage engine happened to answer.
    order: { title: 1, _id: 1 },
    cursor: listCursor,
    // `$gt`: the sort ascends, so the next page is the rows *above* the cursor.
    boundary: (after) => ({
      $or: [{ title: { $gt: after.title } }, { title: after.title, _id: { $gt: after._id } }],
    }),
    nextAfter: (row) => ({ title: row.title, _id: String(row._id) }),
    describe: (c) => `${JSON.stringify(c.title)}/${c._id}`,
  },
  updated: {
    order: { updatedAt: -1, _id: -1 },
    cursor: updatedCursor,
    // `$lt`: the sort descends, so the next page is the rows *below* the cursor.
    boundary: (after) => ({
      $or: [
        { updatedAt: { $lt: after.updatedAt } },
        { updatedAt: after.updatedAt, _id: { $lt: after._id } },
      ],
    }),
    // The ISO instant `res.json` would have serialized the `Date` as anyway,
    // written out here so the value the client sends back is the value this
    // route handed over, byte for byte.
    nextAfter: (row) => ({ updatedAt: new Date(row.updatedAt).toISOString(), _id: String(row._id) }),
    describe: (c) => `${new Date(c.updatedAt).toISOString()}/${c._id}`,
  },
};

/** The order a caller who does not ask for one gets — the one this route always had. */
export const DEFAULT_SORT = 'title';

// GET /entities
router.get('/', async (req, res, next) => {
  try {
    const filter = { workspaceId: req.workspaceId };
    // Every filter value goes through searchTerm: the extended query parser
    // turns `?category[$ne]=Characters` into an object and `?q=a&q=b` into an
    // array, and a non-string must be no filter rather than a filter the caller
    // wrote. The keyword is escaped before it is compiled. See lib/searchFilter.js.
    const category = searchTerm(req.query.category);
    const tag = searchTerm(req.query.tag);
    const q = searchTerm(req.query.q);
    if (category) filter.category = category;
    if (tag) filter.tags = tag;
    if (q) Object.assign(filter, keywordFilter(q));

    // `include` is typed through searchTerm for the same reason the filters
    // above are: an operator object or a repeated parameter must be no opt-in
    // rather than one the caller never wrote. Comma-separated so a later
    // projection opt-in joins it instead of adding a second parameter.
    const include = (searchTerm(req.query.include) ?? '').split(',').map(part => part.trim());

    // `?limit=` goes through searchFilter's integer counterpart for the reason
    // the filters go through `searchTerm`: `?limit[$gt]=1` arrives as an object
    // and `?limit=1&limit=2` as an array, and either one reaching `.limit()`
    // is a 500 rather than a page. Absent, unusable, or below the minimum all
    // mean *no limit* — today's unpaged bare array, unchanged.
    const limit = boundedInteger(req.query.limit, { min: LIST_LIMIT_MIN, max: LIST_LIMIT_MAX });

    // `?sort=` through the same typing rule as `?status=` on /open-questions
    // (KOL-195): a name the route does not serve, an operator object, or a
    // repeated parameter is *no sort* — which means the alphabetical default,
    // not a refusal. A list's order is a facet a client builds from something
    // it is looking at, and a stale one should show the caller the list rather
    // than an error. See `ENTITY_SORTS`.
    const sortName = enumFilter(req.query.sort, Object.keys(ENTITY_SORTS)) ?? DEFAULT_SORT;
    const sort = ENTITY_SORTS[sortName];

    const source = req.originalUrl.includes('?') ? `?${req.originalUrl.split('?').slice(1).join('?')}` : '(no query string)';
    // Each sort reads `?after=` with its own reader, so a cursor whose shape
    // belongs to the other one is refused rather than read as no cursor.
    const cursor = sort.cursor(req.query.after);
    if (cursor.error) {
      log('light', `refused 400 under sort "${sortName}" — ${cursor.error} (source: ${source}, after=${JSON.stringify(req.query.after)})`);
      return res.status(400).json({ error: cursor.error });
    }
    const after = cursor.after;

    // The cursor clause goes under `$and` rather than beside the filter's own
    // keys, because `?q=` has already put an `$or` there (keywordFilter) and an
    // object has one `$or`: assigning a second would silently drop whichever
    // was written first — the keyword clause, or the page boundary.
    //
    // Which clause it is follows the sort, not this line: `ENTITY_SORTS` owns
    // the boundary beside the cursor reader that produced `after`.
    const pageFilter = after
      ? {
        ...filter,
        $and: [...(filter.$and ?? []), sort.boundary(after)],
      }
      : filter;

    const query = Entity.find(pageFilter).sort(sort.order);
    if (!include.includes('blocks')) query.select(LIST_FIELDS);
    // One row past the page. Whether a next page exists is then a fact about
    // what came back, rather than something inferred from `total` — which
    // counts the unpaged filter and can change between the two queries.
    if (limit) query.limit(limit + 1);

    const rows = await query
      .populate(openQuestionsIn(req.workspaceId))
      .lean();

    // No `limit` is no envelope: the response stays the bare array it has
    // always been, so the MCP tools, the chat tool, the graph view and any
    // script outside this repo are untouched by this change. The envelope —
    // the breaking part — is what asking for a page opts into.
    if (!limit) {
      log('normal', `unpaged list → ${rows.length} row(s) sorted by ${sortName}, bare array (source: ${source})`);
      return res.json(rows);
    }

    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    // Shaped by the sort, so the cursor a client sends back is the position in
    // the order it was reading — see `ENTITY_SORTS`.
    const nextAfter = rows.length > limit && last ? sort.nextAfter(last) : null;
    // `filter`, not `pageFilter`: the total is the size of the set being paged
    // through, which is what a "page 2 of 7" is counted against. Counting the
    // rows after the cursor instead would shrink it with every page.
    const total = await Entity.countDocuments(filter);

    const describe = (c) => (c ? sort.describe(c) : '(none)');
    log('light', `page → sort ${sortName}, limit ${limit}, after ${describe(after)}, ${items.length} row(s) of ${total} total, next ${describe(nextAfter)} (source: ${source})`);
    log('verbose', `page positions: ${items.length ? `${sort.describe(items[0])} … ${sort.describe(last)}` : '(empty)'}`);

    res.json({ items, nextAfter, total });
  } catch (err) {
    next(err);
  }
});

// POST /entities/bulk-category — move a named set of entities onto one entity
// type. Body: { entityIds, category }.
//
// The other half of what a selection in the sidebar can do (KOL-196).
// `POST /tags/bulk` (routes/tags.js) tags a chosen set in one request; this is
// that shape one field over, and it is the one Phase 6 made unavoidable: entity
// types are per-workspace now, so adding a type to a workspace that already
// holds three hundred entities leaves every one of them on the type it was
// created with, and the only way to move them was to open each detail panel and
// change its category one at a time.
//
// Modelled on `POST /tags/bulk`, property for property:
//
//   **Refusals are 400, and happen before anything is written.** A non-array
//   `entityIds`, an empty one, one past the cap, a member that is not an entity
//   id, and a `category` that is not a string are each the caller's own
//   mistake. The cap's refusal names the cap *and* the count, so a client can
//   tell the reader how many to deselect. (400 and not a 413: a 413 is for a
//   batch sized by what the *workspace* holds, which the caller could not have
//   known; this one is sized by the list the caller itself sent.)
//
//   **The category is checked against the workspace's registry**
//   (`isRegisteredCategory`, lib/entityTypeRegistry.js) — the same gate
//   `Entity.category`'s validator applies to a single `POST`/`PUT`, so a bulk
//   write cannot do what a single write refuses. It is checked once, for the
//   whole batch, rather than once per entity.
//
//   **Tenancy, as everywhere else here.** The one read filters on
//   `req.workspaceId`, so an id belonging to another tenant matches nothing and
//   comes back in `notFound` — never written, and never confirmed to exist. A
//   malformed id is 400 `INVALID_ID` rather than the 500 a `CastError` inside
//   `$in` would be, the same rule `middleware/objectId.js` applies to a `:id`.
//
//   **An entity already on that category writes nothing.** The `updateMany` is
//   scoped to the entities that will actually change, so an unchanged one gets
//   no `updatedAt` bump, no `ChangeLog` row and no `entity:updated` frame — it
//   is reported `unchanged` instead. That is what makes the action idempotent
//   and a re-press free.
//
//   **Each changed entity gets its own `ChangeLog` row and its own frame**, so
//   a bulk re-type is rollback-able one entity at a time exactly as twenty
//   single edits are, rather than needing a rollback of its own.
//
// One write for the whole batch. It skips the schema validators (`updateMany`
// does not run them unless asked) on purpose and not by accident: the category
// has already been checked against the registry above, which is the only thing
// `categoryValidator` would check, and running it would re-read the registry
// once per document. `routes/entityTypes.js` skips them in its rename cascade
// for the same reason.
//
// Registered ahead of the `:id` routes so the path can never be read as an
// entity id. There is no `POST /entities/:id` today; this keeps it true if one
// is ever added.
router.post('/bulk-category', requireActor, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const named = body.entityIds;

    if (!Array.isArray(named)) {
      bulkLog('light', `refused 400 — \`entityIds\` was ${named === undefined ? 'absent' : typeof named} (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`entityIds` must be an array of entity ids' });
    }
    if (!named.length) {
      bulkLog('light', `refused 400 — \`entityIds\` named no entity (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`entityIds` must name at least one entity' });
    }
    if (named.length > MAX_BULK_IDS) {
      bulkLog('light', `refused 400 — ${named.length} ids named, limit ${MAX_BULK_IDS} (source: ${req.actor.label})`);
      return res.status(400).json({
        error: `${named.length} entities named; one bulk category write may change at most ${MAX_BULK_IDS}.`,
        named: named.length,
        limit: MAX_BULK_IDS,
      });
    }
    if (!named.every(id => typeof id === 'string' && mongoose.isValidObjectId(id))) {
      bulkLog('light', `refused 400 INVALID_ID — \`entityIds\` holds something that is not an entity id (source: ${req.actor.label})`);
      return res.status(400).json({ error: 'INVALID_ID', param: 'entityIds' });
    }

    // Trimmed, as `to` is on `PUT /tags/:tag`, and nothing else: the registry
    // holds names exactly as they were typed and `Entity.category` stores them
    // the same way, so case folding here would accept a name no entity could
    // be written to.
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    if (!category) {
      bulkLog('light', `refused 400 — \`category\` was ${body.category === undefined ? 'absent' : JSON.stringify(body.category)} (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`category` must be the name of an entity type in this workspace' });
    }
    if (!await isRegisteredCategory(req.workspaceId, category, `POST /entities/bulk-category as ${req.actor.label}`)) {
      bulkLog('light', `refused 400 — "${category}" is not an entity type in workspace ${req.workspaceId} (source: ${req.actor.label})`);
      return res.status(400).json({ error: `"${category}" is not an entity type in this workspace`, category });
    }

    // De-duplicated, so an id sent twice is one entity and one changelog row.
    const ids = [...new Set(named)];

    const docs = await Entity.find({ _id: { $in: ids }, workspaceId: req.workspaceId }).lean();
    const byId = new Map(docs.map(d => [String(d._id), d]));
    const notFound = ids.filter(id => !byId.has(id));

    const changed = [];
    const unchanged = [];
    for (const id of ids) {
      const doc = byId.get(id);
      if (!doc) continue;
      const moves = doc.category !== category;
      bulkLog('verbose', `${id} "${doc.title}" is on "${doc.category}"${moves ? ` → "${category}"` : ' already, so nothing is written for it'}`);
      if (moves) changed.push(doc);
      else unchanged.push(id);
    }

    if (changed.length) {
      await Entity.updateMany(
        { _id: { $in: changed.map(d => d._id) }, workspaceId: req.workspaceId },
        { $set: { category } },
      );
    }

    const what = `bulk category → "${category}"`;
    const afterById = changed.length ? await logEach(req, changed, what) : new Map();

    bulkLog('light', `${what} on ${ids.length} named ${ids.length === 1 ? 'entity' : 'entities'} in workspace ${req.workspaceId}: ${changed.length} moved, ${unchanged.length} already there, ${notFound.length} not in this workspace (source: ${req.actor.label})`);

    res.json({
      category,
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

// POST /entities/bulk-delete — delete a named set of entities. Body: { entityIds }.
//
// The verb the selection bar was missing (KOL-202). `POST /tags/bulk` tags a
// ticked set and `POST /entities/bulk-category` re-types one; the fifty
// entities a bad import left behind could still only be removed by opening and
// deleting each one — the same "no way to fix it short of opening every entity"
// KOL-053, KOL-192 and KOL-196 were each filed against, one verb over.
//
// Modelled on `POST /entities/bulk-category` above, property for property: the
// same `requireActor`, the same `MAX_BULK_IDS` cap refused 400 naming both the
// count and the cap, the same 400s for a non-array, an empty array and a member
// that is not an entity id, the same de-duplication so an id sent twice is one
// entity and one changelog row, and the same tenancy rule — the one read filters
// on `req.workspaceId`, so another tenant's id matches nothing, comes back in
// `notFound`, and is never deleted or confirmed to exist.
//
// What is particular to the delete:
//
//   **There is no `unchanged`.** A re-type over an entity already on that type
//   is a no-op worth reporting; a delete of an entity that is already gone is
//   `notFound`, which the same read already produces. So the answer is
//   `{ deleted, notFound }` — two id arrays, which is the shape the bar renders
//   from and the shape the browser drops its rows by.
//
//   **Each entity goes through `afterEntityDeleted`** — the body
//   `DELETE /entities/:id` runs — rather than one batched `deleteMany`. A
//   `deleteMany` would be one round trip instead of N, and would skip both the
//   relationship-group prune (leaving groups whose members point at documents
//   that no longer exist) and the per-entity `ChangeLog` row. That row is not
//   bookkeeping here: it carries the snapshot Recently deleted
//   (`GET /deleted`, KOL-060) restores from, so without one per entity a bulk
//   delete would be the one unrecoverable write in the product. Deleting fifty
//   entities is therefore fifty deletes and fifty rows, and each one comes back
//   on its own exactly as a single delete does.
//
//   **Deleted one at a time, and `deleted` names what actually went.** Each id
//   is removed with its own scoped `findOneAndDelete`, so an entity another tab
//   deleted between the read above and the write is skipped rather than
//   double-logged, and the response counts deletes that happened.
//
// Registered ahead of the `:id` routes so the path can never be read as an
// entity id, as `bulk-category` is.
router.post('/bulk-delete', requireActor, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const named = body.entityIds;

    if (!Array.isArray(named)) {
      bulkLog('light', `refused 400 — \`entityIds\` was ${named === undefined ? 'absent' : typeof named} (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`entityIds` must be an array of entity ids' });
    }
    if (!named.length) {
      bulkLog('light', `refused 400 — \`entityIds\` named no entity (source: ${req.actor.label})`);
      return res.status(400).json({ error: '`entityIds` must name at least one entity' });
    }
    if (named.length > MAX_BULK_IDS) {
      bulkLog('light', `refused 400 — ${named.length} ids named, limit ${MAX_BULK_IDS} (source: ${req.actor.label})`);
      return res.status(400).json({
        error: `${named.length} entities named; one bulk delete may remove at most ${MAX_BULK_IDS}.`,
        named: named.length,
        limit: MAX_BULK_IDS,
      });
    }
    if (!named.every(id => typeof id === 'string' && mongoose.isValidObjectId(id))) {
      bulkLog('light', `refused 400 INVALID_ID — \`entityIds\` holds something that is not an entity id (source: ${req.actor.label})`);
      return res.status(400).json({ error: 'INVALID_ID', param: 'entityIds' });
    }

    // De-duplicated, so an id sent twice is one entity and one changelog row.
    const ids = [...new Set(named)];

    const docs = await Entity.find({ _id: { $in: ids }, workspaceId: req.workspaceId }).select('_id title').lean();
    const found = new Set(docs.map(d => String(d._id)));
    const notFound = ids.filter(id => !found.has(id));

    const deleted = [];
    for (const id of ids) {
      if (!found.has(id)) continue;
      // Scoped to the workspace on the write as well as on the read above: the
      // read is not a lock, and a tenancy check that only happened there would
      // be one request's worth of time out of date.
      const entity = await Entity.findOneAndDelete({ _id: id, workspaceId: req.workspaceId });
      if (!entity) {
        bulkLog('verbose', `${id} was gone before this request reached it — another client deleted it, so nothing is written for it (source: ${req.actor.label})`);
        notFound.push(id);
        continue;
      }
      bulkLog('verbose', `${id} "${entity.title}" deleted, with its own changelog row and entity:deleted frame (source: ${req.actor.label})`);
      await afterEntityDeleted(entity, req);
      deleted.push(id);
    }

    bulkLog('light', `bulk delete of ${ids.length} named ${ids.length === 1 ? 'entity' : 'entities'} in workspace ${req.workspaceId}: ${deleted.length} deleted, ${notFound.length} not in this workspace (source: ${req.actor.label})`);

    // Ids and not documents: the entities are gone, so there is nothing to
    // repaint — the browser drops the rows these name, and finds each one again
    // under Settings → Recently deleted if it has to.
    res.json({ deleted, notFound });
  } catch (err) {
    next(err);
  }
});

// GET /entities/:id
router.get('/:id', async (req, res, next) => {
  try {
    const entity = await Entity.findOne({ _id: req.params.id, workspaceId: req.workspaceId })
      .populate(openQuestionsIn(req.workspaceId))
      .lean();
    // 404 rather than 403 for a foreign id — don't confirm it exists elsewhere.
    if (!entity) return res.status(404).json({ error: 'Not found' });

    // Query groups dynamically — source of truth is the group's members array, not the back-reference on Entity
    const rawGroups = await RelationshipGroup.find({
      workspaceId: req.workspaceId,
      members: { $elemMatch: { refId: req.params.id, refModel: 'Entity' } },
    }).lean();

    const relationships = await resolveGroupLabels(rawGroups, req.params.id, req.workspaceId);

    res.json({ ...entity, relationships });
  } catch (err) {
    next(err);
  }
});

// POST /entities
router.post('/', requireActor, async (req, res, next) => {
  try {
    const data = stripTenancy(req.body);

    if (data.blocks) {
      const err = validateBlocks(data.blocks);
      if (err) return res.status(400).json({ error: err });
      data.blocks = normalizeBlockOrder(data.blocks);
    }

    const entity = await Entity.create({ ...data, workspaceId: req.workspaceId });
    const clientId = req.headers['x-sse-client-id'] ?? null;
    logCreate(entity.toObject(), req.actor, clientId).catch(err => console.error('[changelog] logCreate failed:', err));
    res.status(201).json(entity);
  } catch (err) {
    next(err);
  }
});

// PUT /entities/:id
router.put('/:id', requireActor, async (req, res, next) => {
  try {
    const data = stripTenancy(req.body);

    if (data.blocks) {
      const err = validateBlocks(data.blocks);
      if (err) return res.status(400).json({ error: err });
      data.blocks = normalizeBlockOrder(data.blocks);
    }

    const scope = { _id: req.params.id, workspaceId: req.workspaceId };

    const before = await Entity.findOne(scope).lean();
    if (!before) return res.status(404).json({ error: 'Not found' });

    const after = await Entity.findOneAndUpdate(scope, data, {
      new: true,
      runValidators: true,
    }).populate(openQuestionsIn(req.workspaceId));
    if (!after) return res.status(404).json({ error: 'Not found' });

    const clientId = req.headers['x-sse-client-id'] ?? null;
    logUpdate(before, after.toObject(), req.actor, clientId).catch(err => console.error('[changelog] logUpdate failed:', err));
    res.json(after);
  } catch (err) {
    next(err);
  }
});

// DELETE /entities/:id
router.delete('/:id', requireActor, async (req, res, next) => {
  try {
    const entity = await Entity.findOneAndDelete({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    });
    if (!entity) return res.status(404).json({ error: 'Not found' });

    await afterEntityDeleted(entity, req);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
