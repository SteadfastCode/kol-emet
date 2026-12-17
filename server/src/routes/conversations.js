/**
 * Saved AI chats: the asker's own rows, inside one workspace.
 *
 * A conversation belongs to a user *and* to the workspace it was held in
 * (KOL-091). Until that item every query here filtered on `userId` alone, even
 * though the router is mounted behind `resolveWorkspace` and `POST /chat`
 * answers out of `req.workspaceId` — so a chat about one wiki was listed,
 * readable and continuable from another, its graph tools reading the wrong
 * workspace and its spend billed there. Nothing showed while every user had one
 * workspace; KOL-090's switcher is what made two of them ordinary.
 *
 * Every lookup below therefore goes through `personalScope` (lib/personalScope.js),
 * which returns both halves of the filter in one call — the forgotten half was
 * the bug — and which reads a pre-KOL-091 `workspaceId: null` as the caller's
 * current workspace, so nobody loses their history.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * CONVERSATION_LOG_LEVEL = off | light | normal | verbose (default light)
 * The visible change KOL-091 made is a 404 where there used to be a 200, and
 * afterwards a 404 says nothing about *why* — a chat missing from the sidebar
 * after a workspace switch looks identical to one that was deleted. So the light
 * tier names the source of every miss: whether the row exists at all, and which
 * workspace it is in versus the one the request acted in. Ids and counts only,
 * never message content — these logs outlive the chat.
 *
 * KOL-185's page boundary is logged at the same tier and for the same reason: a
 * page that drops or repeats a chat leaves no other trace, because the sidebar
 * concatenates pages and shows a list, so a missing conversation looks like a
 * missing conversation.
 *   off     — nothing, and no extra query on a miss
 *   light   — every by-id miss, saying whether the row exists elsewhere and in
 *             which workspace; every legacy (`workspaceId: null`) row read
 *             as the current workspace's; every page of the list, with the
 *             limit and cursor it ran with and the query string they were read
 *             from; and every refused cursor
 *   normal  — light, plus one line per unpaged list and per resolved lookup
 *   verbose — normal, plus the filter each query ran with, and the first and
 *             last position on each page — what a boundary bug is visible in
 */

import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth } from '../middleware/auth.js';
import Conversation from '../models/Conversation.js';
import { PROVIDERS, makeClient } from '../lib/aiProviders.js';
import { personalScope } from '../lib/personalScope.js';
import { boundedInteger } from '../lib/searchFilter.js';
import { objectIdParam } from '../middleware/objectId.js';

const router = Router();

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

/** Resolved per call, not at module load, so it can't depend on import order. */
function active() {
  return LEVELS[process.env.CONVERSATION_LOG_LEVEL] ?? LEVELS.light;
}

function log(level, msg) {
  if (active() >= LEVELS[level]) console.log(`[conversations:${level}] ${msg}`);
}

// A malformed id is 400 INVALID_ID, not a CastError the catch turns into a 500.
// Registered here rather than per handler so a later route inherits it.
router.param('id', objectIdParam('id'));

// All routes require a session user (not bearer-token / MCP).
function sessionUserId(req, res) {
  const id = req.session?.userId;
  if (!id) { res.status(401).json({ error: 'Unauthorized' }); return null; }
  return id;
}

/**
 * The filter every by-id route here runs, logged.
 *
 * One helper rather than five call sites, so a route added later inherits the
 * workspace half of the filter instead of having to remember it.
 */
function scopeById(req, userId) {
  const filter = { _id: req.params.id, ...personalScope(userId, req.workspaceId) };
  log('verbose', `${req.method} ${req.originalUrl} filter: ${JSON.stringify(filter)}`);
  return filter;
}

/**
 * Reports what a by-id lookup found, and — on a miss — where the row actually
 * is, which is the one thing a 404 cannot say for itself.
 *
 * The extra query runs only when it will be logged, so `off` costs nothing and
 * every other tier pays for it on a miss only.
 *
 * @param {object} req
 * @param {object|null} conv the document the route found, or null
 */
async function logLookup(req, userId, conv) {
  if (conv) {
    if (conv.workspaceId == null) {
      log('light', `${req.method} ${req.originalUrl} resolved conversation ${conv._id}, which carries no workspace (written before KOL-091) and is read as the caller's current workspace ${req.workspaceId} (source: lib/personalScope.js)`);
    } else {
      log('normal', `${req.method} ${req.originalUrl} resolved conversation ${conv._id} in workspace ${conv.workspaceId}`);
    }
    return;
  }
  if (active() < LEVELS.light) return;

  // Deliberately unscoped, and deliberately only reaching the ids: this is the
  // diagnostic for a 404, and nothing it reads leaves the process.
  const row = await Conversation.findById(req.params.id).select('_id userId workspaceId').lean().catch(() => null);
  if (!row) {
    log('light', `${req.method} ${req.originalUrl} → 404: no conversation ${req.params.id} exists at all (source: deleted, or never created)`);
  } else if (String(row.userId) !== String(userId)) {
    log('light', `${req.method} ${req.originalUrl} → 404: conversation ${req.params.id} belongs to another user (source: userId half of the scope)`);
  } else {
    log('light', `${req.method} ${req.originalUrl} → 404: conversation ${req.params.id} is the caller's own but lives in workspace ${row.workspaceId}, and the request acted in ${req.workspaceId} (source: workspaceId half of the scope — a chat is reachable only from the workspace it was created in)`);
  }
}

// ─── GET /conversations ───────────────────────────────────────────────────────

/**
 * The page sizes this route will serve. Below the minimum is no page size at
 * all (see `boundedInteger`); above the maximum is clamped to it.
 *
 * 200 is the number `/entities`, `/open-questions` and `/relationship-groups`
 * serve, kept the same here rather than tuned: a row is a title, a provider, a
 * model and two dates — `messages` is projected away — so the cap is about the
 * response this route will serialize on the single event loop every tenant of
 * this API shares, not about what a sidebar can paint.
 *
 * Until KOL-185 there was no cap at all. A saved chat is created by every
 * conversation the assistant holds and nothing ages one out, so the unpaged
 * read grew for the life of an account.
 */
export const CONVERSATION_LIMIT_MIN = 1;
export const CONVERSATION_LIMIT_MAX = 200;

/**
 * The exact instant `res.json` hands a `Date` over as — `Date.prototype.toJSON`,
 * which is `toISOString`. Milliseconds are optional only so that a client which
 * re-serialized the value through something coarser still has a usable cursor;
 * the value this route issues always carries them.
 */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * Reads `?after=` — the keyset cursor, the `updatedAt` and `_id` of the previous
 * page's last row, exactly as that page's `nextAfter` handed it over. Sent as
 * `?after[updatedAt]=<iso>&after[_id]=<id>`, which the extended query parser
 * delivers as the object the response shape already describes.
 *
 * **Compound, where `/open-questions` and `/drafts` are a bare id.** Those two
 * sort by `_id` alone, so `idCursor` (lib/searchFilter.js) is the whole position
 * for them. This list is newest-*updated* first — a chat that was just continued
 * or renamed belongs at the top, which is the whole point of it — and
 * `updatedAt` is not unique: two chats written in the same millisecond, or
 * (more ordinarily) two rows a single `updateMany` touched, share one. A cursor
 * on `updatedAt` alone would let them straddle a page boundary and lose one of
 * themselves, so `_id` rides along as the tie-break and the sort carries it too.
 * Same shape as `listCursor` in routes/entities.js, whose sort is by a
 * non-unique `title`, and for the same reason.
 *
 * Keyset and not `skip`: a chat continued mid-walk is the common case here — the
 * sidebar is open while the assistant is answering — and under `skip` a row
 * whose `updatedAt` moved to the head shifts every later row down one place, so
 * the row at the boundary comes back twice and the one the shift pushed past it
 * is never served. A cursor names a position in the sort, so a write anywhere
 * does not move it.
 *
 * A present-but-unusable cursor is refused rather than ignored, as on every
 * other paged route here: dropping it would answer page 1 to a request for page
 * 2, and a client that pages until `nextAfter` is null would then never stop.
 * (An empty `?after=` is the exception — a client that built a query string
 * around a value it does not have, which is no cursor.)
 *
 * @param {unknown} raw whatever the caller sent
 * @returns {{ after: { updatedAt: Date, _id: string }|null } | { error: string }}
 */
function updatedCursor(raw) {
  if (raw === undefined || raw === '') return { after: null };

  const error = {
    error: "after must be the previous page's nextAfter, as after[updatedAt]=<iso>&after[_id]=<id>",
  };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return error;

  const { updatedAt, _id: id } = raw;
  if (typeof updatedAt !== 'string' || !ISO_INSTANT.test(updatedAt)) return error;
  // The shape above still admits 2026-13-45T99:99:99Z, which is not an instant.
  const at = Date.parse(updatedAt);
  if (!Number.isFinite(at)) return error;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) return error;

  return { after: { updatedAt: new Date(at), _id: id } };
}

/**
 * GET /conversations — the caller's own chats in the acting workspace, newest
 * *updated* first, a page at a time when a page is asked for.
 *
 * The contract is the one `/open-questions` (KOL-092) and `/drafts` (KOL-172)
 * publish, with the compound cursor above: `?limit=` opts into
 * `{ items, nextAfter }`, no `?limit=` is the bare array this route has always
 * answered, and an unusable `?after=` is 400 with nothing read.
 */
router.get('/', requireAuth, async (req, res, next) => {
  const userId = sessionUserId(req, res);
  if (!userId) return;
  try {
    const source = req.originalUrl.includes('?')
      ? `?${req.originalUrl.split('?').slice(1).join('?')}`
      : '(no query string)';

    // `?limit=` through the typing rule every caller-supplied query-string value
    // that becomes a query goes through: `?limit[$gt]=1` arrives as an object
    // and `?limit=1&limit=2` as an array, and either one reaching `.limit()` is
    // a 500 rather than a page. Absent, unusable, or below the minimum all mean
    // *no limit*: the bare array this route has always answered, unchanged.
    const limit = boundedInteger(req.query.limit, { min: CONVERSATION_LIMIT_MIN, max: CONVERSATION_LIMIT_MAX });

    const cursor = updatedCursor(req.query.after);
    if (cursor.error) {
      log('light', `GET /conversations refused 400 — ${cursor.error} (source: ${source}, after=${JSON.stringify(req.query.after)})`);
      return res.status(400).json({ error: cursor.error });
    }
    const after = cursor.after;

    const filter = personalScope(userId, req.workspaceId);
    // The cursor clause goes under `$and` rather than beside the filter's own
    // keys: an object has one `$or`, so a `?q=` or any later clause putting one
    // there would silently drop whichever was written first — the filter's, or
    // the page boundary.
    //
    // `$lt`, not `$gt`: the sort is descending, so the next page is the rows
    // *below* the cursor.
    const pageFilter = after
      ? {
        ...filter,
        $and: [
          ...(filter.$and ?? []),
          {
            $or: [
              { updatedAt: { $lt: after.updatedAt } },
              { updatedAt: after.updatedAt, _id: { $lt: after._id } },
            ],
          },
        ],
      }
      : filter;
    log('verbose', `GET /conversations filter: ${JSON.stringify(pageFilter)}`);

    // `_id` joins the sort unconditionally: it is the cursor's tie-break, and an
    // unpaged read is no worse for having a defined order among chats sharing
    // an `updatedAt` instead of whatever order the storage engine answered.
    const query = Conversation.find(pageFilter)
      .sort({ updatedAt: -1, _id: -1 })
      .select('_id title autoTitle provider model workspaceId createdAt updatedAt');
    // One row past the page, so whether a next page exists is a fact about what
    // came back rather than something inferred from a second count query.
    if (limit) query.limit(limit + 1);

    const rows = await query.lean();

    const legacy = rows.filter(c => c.workspaceId == null).length;
    if (legacy) log('light', `GET /conversations included ${legacy} chat(s) with no workspace (written before KOL-091), read as workspace ${req.workspaceId}'s (source: lib/personalScope.js)`);

    // `workspaceId` is selected for the log above and then dropped: every row is
    // the caller's current workspace by construction, so carrying the id would
    // tell a client nothing it can use.
    const shaped = rows.map(({ workspaceId, ...c }) => c);

    // No `limit` is no envelope: the response stays the bare array it has always
    // been, so `tests/http/conversationScope.test.js`, any script outside this
    // repo and a browser on an older build are untouched. The envelope — the
    // breaking part — is what asking for a page opts into.
    if (!limit) {
      log('normal', `GET /conversations listed ${shaped.length} chat(s) for user ${userId} in workspace ${req.workspaceId}, bare array (source: ${source})`);
      return res.json(shaped);
    }

    const items = shaped.slice(0, limit);
    const last = items[items.length - 1];
    const nextAfter = rows.length > limit && last
      ? { updatedAt: new Date(last.updatedAt).toISOString(), _id: String(last._id) }
      : null;

    const describe = (c) => (c ? `${new Date(c.updatedAt).toISOString()}/${c._id}` : '(none)');
    log('light', `GET /conversations page → limit ${limit}, after ${describe(after)}, ${items.length} chat(s) for user ${userId} in workspace ${req.workspaceId}, next ${describe(nextAfter)} (source: ${source})`);
    log('verbose', `page positions: ${items.length ? `${describe(items[0])} … ${describe(last)}` : '(empty)'}`);

    res.json({ items, nextAfter });
  } catch (err) {
    next(err);
  }
});

// ─── POST /conversations ──────────────────────────────────────────────────────

router.post('/', requireAuth, async (req, res, next) => {
  const userId = sessionUserId(req, res);
  if (!userId) return;
  const { provider, model } = req.body;
  if (!provider || !model) return res.status(400).json({ error: 'provider and model are required' });
  if (!PROVIDERS[provider]) return res.status(400).json({ error: `Unknown provider: ${provider}` });
  try {
    // The workspace stamped here is the one every route above and `POST /chat`
    // then filter on, so a chat is reachable only from where it was created.
    const conv = await Conversation.create({ userId, provider, model, workspaceId: req.workspaceId });
    log('normal', `POST /conversations created ${conv._id} in workspace ${conv.workspaceId} for user ${userId}`);
    res.status(201).json(conv);
  } catch (err) {
    next(err);
  }
});

// ─── GET /conversations/:id ───────────────────────────────────────────────────

router.get('/:id', requireAuth, async (req, res, next) => {
  const userId = sessionUserId(req, res);
  if (!userId) return;
  try {
    const conv = await Conversation.findOne(scopeById(req, userId)).lean();
    await logLookup(req, userId, conv);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    res.json(conv);
  } catch (err) {
    next(err);
  }
});

// ─── PATCH /conversations/:id ─────────────────────────────────────────────────
// Allows renaming. Setting title manually locks autoTitle = false.

router.patch('/:id', requireAuth, async (req, res, next) => {
  const userId = sessionUserId(req, res);
  if (!userId) return;
  const { title } = req.body;
  if (typeof title !== 'string') return res.status(400).json({ error: 'title is required' });
  try {
    const conv = await Conversation.findOneAndUpdate(
      scopeById(req, userId),
      { title: title.trim(), autoTitle: false },
      { new: true }
    ).lean();
    await logLookup(req, userId, conv);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    res.json({ _id: conv._id, title: conv.title, autoTitle: conv.autoTitle });
  } catch (err) {
    next(err);
  }
});

// ─── DELETE /conversations/:id ────────────────────────────────────────────────

router.delete('/:id', requireAuth, async (req, res, next) => {
  const userId = sessionUserId(req, res);
  if (!userId) return;
  try {
    const conv = await Conversation.findOneAndDelete(scopeById(req, userId));
    await logLookup(req, userId, conv);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ─── POST /conversations/:id/title ───────────────────────────────────────────
// Ask the AI to generate (or refresh) a short title from the conversation history.
// No-ops if the user has manually renamed (autoTitle === false).

// Prompt used when there is no title yet — generate unconditionally.
const TITLE_INITIAL_PROMPT =
  'Generate a short title (3–7 words, no quotes, no trailing punctuation) that ' +
  'captures the topic of this conversation. Respond with ONLY the title.';

// Prompt used when a title already exists (10+ messages) — only update if the
// topic has shifted significantly; otherwise respond with the sentinel "KEEP".
function titleRefreshPrompt(existingTitle) {
  return (
    `This conversation is currently titled: "${existingTitle}". ` +
    'Only suggest a new title if the conversation has meaningfully changed topic since then. ' +
    'If the current title still fits, respond with exactly: KEEP\n' +
    'Otherwise generate a short title (3–7 words, no quotes, no trailing punctuation). ' +
    'Respond with ONLY the new title or KEEP.'
  );
}

router.post('/:id/title', requireAuth, async (req, res, next) => {
  const userId = sessionUserId(req, res);
  if (!userId) return;
  try {
    const conv = await Conversation.findOne(scopeById(req, userId));
    await logLookup(req, userId, conv);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });

    // If the user manually renamed, honour that.
    if (!conv.autoTitle) return res.json({ title: conv.title });

    // Need at least one exchange to generate a meaningful title.
    if (conv.messages.length < 2) return res.json({ title: conv.title });

    const hasTitle  = !!conv.title;
    const msgCount  = conv.messages.length;

    // If the conversation already has a title, only reconsider after 10+ messages.
    if (hasTitle && msgCount < 10) return res.json({ title: conv.title });

    const systemPrompt = hasTitle
      ? titleRefreshPrompt(conv.title)
      : TITLE_INITIAL_PROMPT;

    // Build a trimmed history (avoid sending huge conversations for a title)
    const history = conv.messages.slice(0, 20).map(m => ({
      role: m.role, content: m.content,
    }));

    let title = conv.title;
    try {
      const client = makeClient(conv.provider);
      const response = await client.chat.completions.create({
        model:    conv.model,
        messages: [
          { role: 'system', content: systemPrompt },
          ...history,
        ],
        max_tokens: 30,
        stream:     false,
      });
      const raw = (response.choices?.[0]?.message?.content?.trim() ?? '').replace(/^["']|["']$/g, '').trim();
      if (raw && raw.toUpperCase() !== 'KEEP') title = raw;
    } catch {
      // If the AI call fails, keep the existing title — don't surface the error.
    }

    if (title !== conv.title) {
      conv.title = title;
      await conv.save();
    }

    res.json({ title: conv.title });
  } catch (err) {
    next(err);
  }
});

export default router;
