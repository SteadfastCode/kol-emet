import { Router } from 'express';
import RelationshipType from '../models/RelationshipType.js';
import { similarity, findSimilar } from '../lib/similarity.js';
import { searchTerm } from '../lib/searchFilter.js';
import { broadcast } from '../lib/broadcaster.js';

/**
 * The relationship-label vocabulary — see models/RelationshipType.js.
 *
 * `scope` is the field that makes this collection usable: a relationship
 * carries labels in two places and they are different vocabularies — the GROUP
 * has a label ("Marriage", "Depends on") and each MEMBER of it has its own
 * ("Wife", "Dependency"). The generator has split the two to name its edges
 * since the field was added (`lib/generator.js`), and `lib/workspaceSeeder.js`
 * seeds both halves into every new workspace.
 *
 * **Both writes read `scope` from the body (KOL-159).** Until then `POST`
 * destructured only `{ name, sourceCategory, targetCategory }` and `PUT` the
 * same three, so every type any client created took the model's `member`
 * default and no client could create or change a `group`-scoped one at all:
 * the half of the vocabulary that names a *group* was reachable only by
 * seeding. A `scope` outside the enum is **400 with nothing written**, checked
 * before the create or the update rather than left to `runValidators` — the
 * enum is the whole contract here, and a mongoose ValidationError would answer
 * 500 for what is a caller's mistake.
 *
 * The exact-name 409 is **across scopes**, so one workspace cannot hold "Owner"
 * as both a group label and a member role; and the near-duplicate `findSimilar`
 * warning still creates the type. Both are what `routes/entityTypes.js` does
 * one route over.
 *
 * **`PUT` runs that same exact-name check (KOL-165).** Until then only `POST`
 * did: `PUT` built an `update` and called `findOneAndUpdate`, so a rename could
 * put a second "owned by" into a workspace that already had one — the
 * `owns`/`Owns` drift this vocabulary exists to prevent, arriving through the
 * one screen built to manage it, and leaving two rows offering the same word
 * with no way to tell which of them the next rename moves. Three details, each
 * matching `routes/entityTypes.js` one route over:
 *   - the row is read **before** any name is compared, so a foreign or unknown
 *     id is 404 and a 409 is never the answer for a row the caller does not own;
 *   - the clash candidates **exclude the row being renamed**, so a change of
 *     case alone on its own name is a rename and not a clash;
 *   - a blank or non-string `name` is the same `400 Name is required` `POST`
 *     gives, rather than a `ValidationError` the error handler turns into a 400
 *     (or, for a non-string, a `TypeError` and a 500) — a parity `POST` only
 *     actually carried from KOL-170 below.
 * There is still **no unique index** behind either check — the model's compound
 * index is deliberately non-unique, unlike `EntityType`'s — so two concurrent
 * renames can both pass it. See the KOL-165 Decision Log entry.
 *
 * **`POST`'s name guard is typed too (KOL-170).** It was `if (!name?.trim())`,
 * which is null-safe and nothing more: `{ name: 42 }` reached `.trim()`, threw
 * a `TypeError`, and `errorHandler` answered 500 `INTERNAL` — a server fault
 * reported for a caller's mistake, which is the one shape KOL-075 built the
 * single error envelope to stop, and it was the opposite of what three places
 * said (the bullet above, and `docs/api.md`'s `POST` and `PUT` rows).
 * `typeof name !== 'string' || !name.trim()` is what `routes/entityTypes.js`
 * has carried on both of its verbs all along, and
 * `tests/http/relationshipTypes.test.js` now sweeps `src/routes/` for the
 * `?.trim()` guard shape so no required string field drifts back to it.
 *
 * **`GET`'s `?q=` is typed as well (KOL-195)** — KOL-170's defect in the one
 * verb that item never covered. It was `req.query.q.toLowerCase()`, and the
 * extended query parser hands `?q[a]=b` to a route as an object and `?q=a&q=b`
 * as an array: neither has a `.toLowerCase`, so each threw a `TypeError` and
 * `errorHandler` answered 500 `INTERNAL` for a caller's query string.
 * `searchTerm` (lib/searchFilter.js) reads it now, on the rule `GET /entities`
 * reads every one of its filters by: a non-string, an empty or a
 * whitespace-only `q` is **no narrowing** — the whole vocabulary, sorted by
 * name, exactly what the route answers with no `?q=` at all — and a usable one
 * is trimmed and capped before it is scored against every name. Not a 400:
 * that is the call `searchTerm` and `enumFilter` already record for a list.
 *
 * A foreign or malformed id is 404, never 403 or 400, as everywhere else:
 * nothing may confirm that an id exists in another workspace.
 *
 * **All three writes broadcast (KOL-184).** Until then this file never imported
 * `broadcast` at all, and its create, rename and delete were the last registry
 * writes in the product that went out silently. The argument is
 * `routes/entityTypes.js`' word for word, one collection over: a tab that heard
 * none of them would offer a label field missing the word another tab just
 * added and go on suggesting one that is gone — the `owns`/`Owns` drift this
 * vocabulary exists to prevent (KOL-159, KOL-165) — because
 * `client/src/components/RelationshipsSection.vue` loads the list exactly once,
 * in `onMounted`. So: `relationship-type:created`, `:updated` and `:deleted`,
 * each carrying the whole row so a listener patches rather than refetches, the
 * rename carrying **both names** because the old one is what a tab has on
 * screen, and the delete carrying the id beside the row the way
 * `entity:deleted` and `group:deleted` do. Each is workspace-scoped and
 * excludes the writing client by the `X-SSE-Client-Id` it echoed.
 *
 * Each is sent **after** its write, so every refusal above it — the two 400s,
 * the exact-name 409, the 404 — broadcasts nothing at all.
 *
 * No `actor` rides along, unlike the `entity-type:*` three: this router is
 * mounted without `requireActor` (see `src/app.js`) and nothing on these frames
 * is rendered as "who did it" — they repair a suggestion list, not a toast.
 * Adding one is a middleware change on three writes and is left until something
 * needs the name.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * RELATIONSHIP_TYPE_LOG_LEVEL = off | light | normal | verbose (default light),
 * the same key `client/src/components/RelationshipTypeSettings.vue` reads, so
 * one setting narrates a write from the settings row to the collection.
 *   off     — nothing
 *   light   — every write and how it ended, naming the source of the change:
 *             the scope a create or an update actually stored (the quiet
 *             failure here is a type silently taking the `member` default),
 *             every refusal with its status, and every frame that went out
 *             with the write that caused it (KOL-184)
 *   normal  — light, plus each read and how many rows it answered, and a
 *             `?q=` that was sent and not used, with the value it arrived as
 *             (KOL-195) — a dropped search answers the whole list with a 200
 *   verbose — normal, plus the names and scopes those rows carry
 */

const router = Router();

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  // Resolved per call, not at module load, so a test can change it.
  const active = LEVELS[process.env.RELATIONSHIP_TYPE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[relationshipTypes:${level}] ${msg}`);
}

/**
 * The `scope` values the model allows, read off the schema so this route cannot
 * drift from the enum it is validating against.
 */
export const SCOPES = RelationshipType.schema.path('scope').enumValues;

/**
 * ─── The three frames (KOL-184) ──────────────────────────────────────────────
 *
 * `routes/entityTypes.js` one route over, for the same reason and on the same
 * terms. The row a listener needs is the whole row: `RelationshipsSection.vue`
 * splits the vocabulary by `scope` to decide which field a word is offered in,
 * so a frame carrying only a name could not tell a group label from a member
 * role, and `sourceCategory`/`targetCategory` are what the settings row renders
 * beside the name.
 *
 * Stringified ids, like `typeRow` in `routes/entityTypes.js`: a frame is JSON
 * on a wire and a client compares these against ids it already holds as
 * strings.
 */
function typeRow(type) {
  return {
    _id: String(type._id),
    name: type.name,
    scope: type.scope ?? 'member',
    sourceCategory: type.sourceCategory ?? null,
    targetCategory: type.targetCategory ?? null,
  };
}

/**
 * Workspace-scoped, like every broadcast (`lib/broadcaster.js` delivers to
 * nobody rather than to everybody when a caller forgets), and excluding the tab
 * that asked — it has the response, and since KOL-184 the *settings screen* in
 * that tab hands the change to the section behind it directly.
 */
function sendFrame(name, data, { workspaceId, excludeClientId, subject, source }) {
  broadcast(name, data, { workspaceId, excludeClientId });
  log('light', `${name} ${subject} → workspace ${workspaceId}${excludeClientId ? `, excluding client ${excludeClientId}` : ' (no client excluded)'} (source: ${source})`);
}

/** The client id a browser echoed on this write, or null. */
const writingClient = (req) => req.headers['x-sse-client-id'] ?? null;

/**
 * `scope` as the body gave it: `{ ok: true, scope }` when it is absent (the
 * model's default stands) or one of the enum, `{ ok: false, error }` otherwise.
 */
function readScope(body) {
  const { scope } = body ?? {};
  if (scope === undefined) return { ok: true, scope: undefined };
  if (!SCOPES.includes(scope)) {
    return { ok: false, error: `scope must be one of: ${SCOPES.join(', ')}` };
  }
  return { ok: true, scope };
}

// GET /relationship-types
router.get('/', async (req, res, next) => {
  try {
    const filter = { workspaceId: req.workspaceId };
    const types = await RelationshipType.find(filter).sort({ name: 1 });

    // `?q=` through `searchTerm`, never read raw: `?q[a]=b` arrives as an object
    // and `?q=a&q=b` as an array, and `.toLowerCase()` on either was a TypeError
    // and a 500. Null — a non-string, or nothing searchable — is no narrowing:
    // the whole vocabulary below, as if no `?q=` had been sent (KOL-195).
    const term = searchTerm(req.query.q);

    // If a usable ?q= was provided, fuzzy-filter the results
    if (term) {
      const q = term.toLowerCase();
      const scored = types
        .map(t => ({ t, score: similarity(q, t.name) }))
        .filter(({ score, t }) =>
          score >= 0.3 || t.name.toLowerCase().includes(q)
        )
        .sort((a, b) => b.score - a.score);
      log('normal', `GET /relationship-types?q=${term} -> ${scored.length} of ${types.length} row(s)`);
      log('verbose', `matched: ${scored.map(({ t }) => `${t.name} (${t.scope})`).join(', ') || '(none)'}`);
      return res.json(scored.map(({ t }) => t));
    }

    if (req.query.q !== undefined && req.query.q !== '') {
      log('normal', `GET /relationship-types: ?q= not applied — not a searchable string, so this answers the whole vocabulary (source: the request's query string, q=${JSON.stringify(req.query.q)})`);
    }
    log('normal', `GET /relationship-types -> ${types.length} row(s)`);
    log('verbose', `rows: ${types.map(t => `${t.name} (${t.scope})`).join(', ') || '(none)'}`);
    res.json(types);
  } catch (err) {
    next(err);
  }
});

// POST /relationship-types
router.post('/', async (req, res, next) => {
  try {
    const { name, sourceCategory = null, targetCategory = null } = req.body;

    // Typed, for the reason the scope 400 below is answered here rather than
    // left to the model: `!name?.trim()` is only null-safe, so `{ name: 42 }`
    // reached `.trim()`, threw a TypeError and left `errorHandler` to answer
    // 500 INTERNAL — a server fault reported for a caller's mistake, the one
    // shape KOL-075's single envelope exists to stop. The same check, message
    // and refusal line as `PUT`'s below (KOL-170).
    if (typeof name !== 'string' || !name.trim()) {
      log('light', `POST /relationship-types refused 400: Name is required (source: the request body's name, ${JSON.stringify(name)})`);
      return res.status(400).json({ error: 'Name is required' });
    }

    // Before the create, so a bad scope writes nothing at all (KOL-159).
    const scope = readScope(req.body);
    if (!scope.ok) {
      log('light', `POST /relationship-types "${name}" refused 400: ${scope.error} (source: the request body's scope)`);
      return res.status(400).json({ error: scope.error });
    }

    const trimmed = name.trim();
    const existing = await RelationshipType.find({ workspaceId: req.workspaceId });

    // Exact match check — across scopes, as it always has been.
    const exact = existing.find(t => t.name.toLowerCase() === trimmed.toLowerCase());
    if (exact) {
      log('light', `POST /relationship-types "${trimmed}" refused 409: "${exact.name}" (${exact.scope}) already exists`);
      return res.status(409).json({ error: 'Relationship type already exists', existing: exact });
    }

    // Near-duplicate warning (still creates, but warns)
    const similar = findSimilar(trimmed, existing);
    const type = await RelationshipType.create({
      name: trimmed,
      // Absent leaves the model's default ('member') to stand, which is what
      // every pre-KOL-159 create got whatever the caller sent.
      ...(scope.scope !== undefined && { scope: scope.scope }),
      sourceCategory,
      targetCategory,
      workspaceId: req.workspaceId,
    });

    const response = { ...type.toObject() };
    if (similar.length) response.warning = `Similar types exist: ${similar.join(', ')}`;
    log('light', `created "${type.name}" scope ${type.scope} (source: POST /relationship-types, scope ${scope.scope === undefined ? 'not in the body — the model default stands' : `"${scope.scope}" from the body`})${similar.length ? ` with a near-duplicate warning: ${similar.join(', ')}` : ''}`);

    // After the write, so the 400s and the exact-name 409 above announce
    // nothing. The near-duplicate warning is for the caller that chose the
    // name, not for another tab: the row it warns about is in the frame either
    // way, which is why `response` carries it and the frame does not.
    sendFrame('relationship-type:created', { relationshipType: typeRow(type) }, {
      workspaceId: req.workspaceId,
      excludeClientId: writingClient(req),
      subject: String(type._id),
      source: `POST /relationship-types in workspace ${req.workspaceId}`,
    });

    res.status(201).json(response);
  } catch (err) {
    next(err);
  }
});

// PUT /relationship-types/:id
router.put('/:id', async (req, res, next) => {
  try {
    const { name, sourceCategory, targetCategory } = req.body ?? {};

    // Before the update, so a bad scope writes nothing at all — not the scope,
    // and not a name or a category sent in the same body (KOL-159).
    const scope = readScope(req.body);
    if (!scope.ok) {
      log('light', `PUT /relationship-types/${req.params.id} refused 400: ${scope.error} (source: the request body's scope)`);
      return res.status(400).json({ error: scope.error });
    }

    const update = {};
    if (scope.scope !== undefined) update.scope = scope.scope;
    if (sourceCategory !== undefined) update.sourceCategory = sourceCategory;
    if (targetCategory !== undefined) update.targetCategory = targetCategory;

    // The same 400 POST gives for a name that is not a name, and for the same
    // reason the scope 400 is here: `.trim()` on a non-string is a 500 for what
    // is a caller's mistake, and a blank one is a ValidationError reported as
    // the driver's rather than as the route's (KOL-165).
    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        log('light', `PUT /relationship-types/${req.params.id} refused 400: Name is required (source: the request body's name, ${JSON.stringify(name)})`);
        return res.status(400).json({ error: 'Name is required' });
      }
      update.name = name.trim();
    }

    // The row as it stands, read before anything is written: a foreign or
    // unknown id is 404 before any name is compared, so the exact-name 409
    // below can never be the answer for a row the caller does not own. A
    // malformed id still casts here exactly as it did on the update it replaces.
    const current = await RelationshipType.findOne({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    });
    if (!current) {
      log('light', `PUT /relationship-types/${req.params.id} refused 404: no such type in workspace ${req.workspaceId}`);
      return res.status(404).json({ error: 'Not found' });
    }

    // Exact match check — across scopes, as on POST, and excluding the row
    // being renamed so that a change of case alone on its own name is a rename
    // and not a clash with itself (KOL-165).
    if (update.name !== undefined) {
      const others = await RelationshipType.find({
        workspaceId: req.workspaceId,
        _id: { $ne: current._id },
      });
      const clash = others.find(t => t.name.toLowerCase() === update.name.toLowerCase());
      if (clash) {
        log('light', `PUT /relationship-types/${current._id} "${current.name}" → "${update.name}" refused 409: "${clash.name}" (${clash.scope}) already holds the name (source: the request body's name)`);
        return res.status(409).json({ error: 'Relationship type already exists', existing: clash });
      }
    }

    // runValidators so a category the workspace has no type for is refused
    // here as it is on create.
    const type = await RelationshipType.findOneAndUpdate(
      { _id: current._id, workspaceId: req.workspaceId },
      update,
      { new: true, runValidators: true }
    );
    if (!type) {
      // Deleted between the read above and this write.
      log('light', `PUT /relationship-types/${req.params.id} refused 404: no such type in workspace ${req.workspaceId}`);
      return res.status(404).json({ error: 'Not found' });
    }
    log('light', `updated "${type.name}" scope ${type.scope} (source: PUT /relationship-types, patch ${JSON.stringify(update)})`);

    // `from` is the name as it stood before this write and `to` the name as it
    // stands now — both, because the old one is what a listening tab has on
    // screen. A patch that renames nothing (a scope move, a category) sends the
    // same two and they are equal: one frame covers every `PUT` that landed,
    // rather than a second vocabulary of "which field moved".
    sendFrame('relationship-type:updated', {
      relationshipType: typeRow(type),
      from: current.name,
      to: type.name,
    }, {
      workspaceId: req.workspaceId,
      excludeClientId: writingClient(req),
      subject: String(type._id),
      source: `PUT /relationship-types/${type._id} in workspace ${req.workspaceId}`,
    });

    res.json(type);
  } catch (err) {
    next(err);
  }
});

// DELETE /relationship-types/:id
router.delete('/:id', async (req, res, next) => {
  try {
    const type = await RelationshipType.findOneAndDelete({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    });
    if (!type) {
      log('light', `DELETE /relationship-types/${req.params.id} refused 404: no such type in workspace ${req.workspaceId}`);
      return res.status(404).json({ error: 'Not found' });
    }
    log('light', `deleted "${type.name}" scope ${type.scope} (source: DELETE /relationship-types)`);

    // The id is what a listener drops, the row is what it can say went — the
    // shape `entity:deleted`, `group:deleted` and `entity-type:deleted` carry.
    sendFrame('relationship-type:deleted', {
      relationshipTypeId: String(type._id),
      relationshipType: typeRow(type),
    }, {
      workspaceId: req.workspaceId,
      excludeClientId: writingClient(req),
      subject: String(type._id),
      source: `DELETE /relationship-types/${type._id} in workspace ${req.workspaceId}`,
    });

    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
