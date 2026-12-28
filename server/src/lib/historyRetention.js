/**
 * How long a workspace's change history lives (KOL-019).
 *
 * ─── The decision ───────────────────────────────────────────────────────────
 *
 * `ChangeLog` used to carry a collection-wide TTL — `{ createdAt: 1 }` with
 * `expireAfterSeconds` = 30 days — so every row in every workspace died on the
 * same schedule and no tenant could be exempted without a second collection.
 * The Decision Log's git-native entry (2026-09-03) says that cannot stand:
 * once versioning is the product, history IS the product and must not expire.
 *
 * The shape chosen is **per-document expiry**, not a per-workspace index:
 *
 *   - every `ChangeLog` row carries `expiresAt`, a Date or null;
 *   - the collection has ONE TTL index, `{ expiresAt: 1 }` with
 *     `expireAfterSeconds: 0`, which deletes a row when its own `expiresAt`
 *     passes and **ignores a row whose `expiresAt` is null** (MongoDB's TTL
 *     monitor skips a document whose indexed field is not a date);
 *   - a workspace says how long its rows live through
 *     `Workspace.historyRetentionDays`: an integer number of days, or **null
 *     for "never expires"**.
 *
 * Why this and not the two alternatives the item named:
 *
 *   - **A partial TTL index** (`partialFilterExpression: { expires: true }`)
 *     works, but it can only ever express one retention period. The moment a
 *     plan keeps history for a year rather than forever, it needs a second
 *     index — i.e. another Atlas index change, the very thing this design is
 *     trying never to need again. With a per-document date, every future
 *     retention decision is a field write.
 *   - **An archive collection** doubles the read path: `GET /activity`,
 *     `GET /deleted` and the rollback would each have to union two collections
 *     and page across them, and the mover would be a background job this
 *     product does not have. It buys nothing the TTL index does not.
 *
 * The cost of the choice is one index swap on the live deployment, which is
 * NOT done automatically: see `scripts/migrate-changelog-retention.js` and
 * `inspectChangeLogTtl` below. Until it is run, the legacy index is still
 * there and still expiring rows at 30 days — the boot check says so loudly
 * rather than letting a lifted workspace quietly keep losing its history.
 *
 * ─── Tiered debug logging ───────────────────────────────────────────────────
 * HISTORY_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — every retention change (the old value, the new one, who asked and
 *             how many rows were re-stamped), every fallback to the default and
 *             what made it fall back, and the boot index check
 *   normal  — light, plus the retention each new row was stamped from
 *   verbose — normal, plus the date computed for each row and the raw index list
 */

import mongoose from 'mongoose';

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

export function historyLog(level, msg) {
  // Resolved per call, not at module load, so a test can change it.
  const active = LEVELS[process.env.HISTORY_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[history:${level}] ${msg}`);
}

/**
 * What a workspace keeps when it has said nothing — the 30 days the collection
 * TTL used to impose on everyone. Lifting it is a per-workspace decision now,
 * so this is a default rather than a law, but it stays 30 so that nothing
 * already in the product silently changes retention the day this ships.
 */
export const DEFAULT_HISTORY_RETENTION_DAYS = 30;

/**
 * The longest finite retention a workspace may name. Ten years is past any
 * plausible "keep it a while" and anything beyond it is the `null` case
 * (never expires), which is a real option rather than an approximation.
 */
export const MAX_HISTORY_RETENTION_DAYS = 3650;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The name MongoDB gave the collection-wide TTL index this design replaces. */
export const LEGACY_TTL_INDEX_NAME = 'createdAt_1';

/** The name of the per-document TTL index that replaces it. */
export const RETENTION_TTL_INDEX_NAME = 'expiresAt_ttl';

/**
 * A stored `historyRetentionDays` read into the two values the rest of the code
 * works with: a positive integer of days, or null for "never expires".
 *
 * An **absent** field is the default and an explicit **null** is forever —
 * which is the one subtlety of the schema and the reason this is a function
 * rather than a property read. Every workspace created before KOL-019 has no
 * such field, and reading that as "never expires" would lift the TTL for the
 * whole product on deploy day; it reads as the default instead. A stored value
 * that is not usable (someone wrote a string into the collection by hand) also
 * reads as the default, because the alternative is a row that never expires
 * because of a typo.
 */
export function readRetentionDays(workspaceDoc) {
  const raw = workspaceDoc?.historyRetentionDays;
  if (raw === null) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= MAX_HISTORY_RETENTION_DAYS) {
    return raw;
  }
  return DEFAULT_HISTORY_RETENTION_DAYS;
}

/**
 * A caller-supplied retention normalized, on the typing rule the rest of the
 * API applies to anything from a body or a query string (KOL-044): the value
 * must be exactly `null` or an integer in range, and anything else is refused
 * rather than coerced. `"30"` is not 30 here, and `{ $gt: 0 }` is not a number.
 *
 * @returns {{ ok: true, days: number|null } | { ok: false, reason: string }}
 */
export function normalizeRetentionDays(raw) {
  if (raw === null) return { ok: true, days: null };
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return { ok: false, reason: `expected null or a whole number of days, got ${raw === undefined ? 'nothing' : `a ${typeof raw}`}` };
  }
  if (!Number.isInteger(raw)) return { ok: false, reason: `${raw} is not a whole number of days` };
  if (raw < 1 || raw > MAX_HISTORY_RETENTION_DAYS) {
    return { ok: false, reason: `${raw} is outside 1–${MAX_HISTORY_RETENTION_DAYS} days (send null to keep history forever)` };
  }
  return { ok: true, days: raw };
}

/** The instant a row created at `createdAt` expires, or null when it never does. */
export function expiresAtFrom(createdAt, days) {
  if (days === null) return null;
  const from = createdAt instanceof Date ? createdAt : new Date(createdAt ?? Date.now());
  const at = new Date(from.getTime() + days * MS_PER_DAY);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * The retention of one workspace, by id.
 *
 * One projected read by `_id` per call, deliberately uncached: a cache would
 * have to be invalidated by `PATCH /workspace` across every API process, and a
 * stale entry means history quietly expiring under a workspace that paid for it
 * to stop. An entity write already costs several round trips; this is one more
 * on the audit row that follows it.
 *
 * A workspace id that resolves to nothing — a row written for a workspace
 * deleted mid-request, or the null `workspaceId` of a pre-tenancy row — gets
 * the default, so an orphan expires rather than accumulating forever.
 */
export async function retentionDaysFor(workspaceId, source = 'unnamed caller') {
  if (!workspaceId) {
    historyLog('light', `no workspace on the row → retention ${DEFAULT_HISTORY_RETENTION_DAYS}d (source: ${source}; workspaceId is ${workspaceId === null ? 'null' : String(workspaceId)})`);
    return DEFAULT_HISTORY_RETENTION_DAYS;
  }
  // Both models are reached through the mongoose registry rather than
  // imported: `models/Workspace.js` reads the constants above for its default
  // and `models/ChangeLog.js` imports the stamping hook, so an import either
  // way would be a cycle — and a cycle resolved in the wrong order would read
  // `DEFAULT_HISTORY_RETENTION_DAYS` before it is initialised. This module
  // stays a leaf; everything that reaches these functions has already
  // registered both models.
  const Workspace = mongoose.model('Workspace');
  const doc = await Workspace.findById(workspaceId).select('historyRetentionDays').lean();
  if (!doc) {
    historyLog('light', `workspace ${workspaceId} not found → retention ${DEFAULT_HISTORY_RETENTION_DAYS}d (source: ${source}; the workspace was deleted or never existed)`);
    return DEFAULT_HISTORY_RETENTION_DAYS;
  }
  const days = readRetentionDays(doc);
  historyLog('normal', `workspace ${workspaceId} retention ${days === null ? 'forever' : `${days}d`} (source: ${source}; stored value ${JSON.stringify(doc.historyRetentionDays ?? null)}${Object.hasOwn(doc, 'historyRetentionDays') ? '' : ', field absent → default'})`);
  return days;
}

/**
 * Re-stamps every existing `ChangeLog` row of one workspace to a new retention.
 *
 * Without this a retention change would only reach rows written after it: an
 * owner who lifts the TTL would watch the history they lifted it for expire
 * anyway, and one who shortens it would keep rows they asked to be rid of.
 *
 * `updateMany` with a pipeline, so each row's date is computed from its own
 * `createdAt` in the server rather than read, added and written back here.
 * `$add` on a date and a number of milliseconds is the 4.2-era form, chosen
 * over `$dateAdd` so the statement does not carry a server-version floor of
 * its own.
 *
 * The model is fetched through the mongoose registry rather than imported:
 * `models/ChangeLog.js` imports this module for the stamping hook, and an
 * import back would be a cycle.
 */
export async function restampWorkspaceHistory(workspaceId, days, source = 'unnamed caller') {
  const ChangeLog = mongoose.model('ChangeLog'); // see retentionDaysFor on why
  const update = days === null
    ? { $set: { expiresAt: null } }
    : [{ $set: { expiresAt: { $add: ['$createdAt', days * MS_PER_DAY] } } }];

  const res = await ChangeLog.updateMany({ workspaceId }, update);
  const matched = res.matchedCount ?? res.n ?? 0;
  historyLog('light', `re-stamped ${matched} change-log row(s) of workspace ${workspaceId} to ${days === null ? 'never expire' : `expire ${days} day(s) after each was written`} (source: ${source})`);
  return matched;
}

/**
 * What the `changelogs` collection's indexes actually say about expiry, for the
 * boot check in `src/index.js` and for the migration script.
 *
 * The point of reading them is the gap this design cannot close in code: a
 * deployment that has run before already has `{ createdAt: 1 }` with
 * `expireAfterSeconds: 2592000` on it, mongoose's `autoIndex` will NOT drop an
 * index the schema stopped declaring, and while it is there every row older
 * than 30 days is still deleted — including a workspace that has lifted its
 * retention. So the un-migrated state is reported rather than assumed away.
 *
 * Never throws: a check that can take the API down at boot is worse than the
 * thing it is checking for.
 */
export async function inspectChangeLogTtl(connection = mongoose.connection) {
  try {
    const indexes = await connection.db.collection('changelogs').indexes();
    historyLog('verbose', `changelogs indexes: ${JSON.stringify(indexes)}`);

    const legacy = indexes.find(ix =>
      ix.expireAfterSeconds !== undefined && Object.keys(ix.key ?? {}).join() === 'createdAt');
    const perDocument = indexes.find(ix =>
      ix.expireAfterSeconds !== undefined && Object.keys(ix.key ?? {}).join() === 'expiresAt');

    return { ok: true, legacy: legacy ?? null, perDocument: perDocument ?? null, indexes };
  } catch (err) {
    return { ok: false, error: err, legacy: null, perDocument: null, indexes: [] };
  }
}

/**
 * The boot check: one line saying which TTL the database is actually enforcing,
 * and a warning when it is still the collection-wide one. Called from
 * `src/index.js` after the connection opens; a failure is logged, never thrown.
 */
export async function reportChangeLogTtl(connection = mongoose.connection) {
  const state = await inspectChangeLogTtl(connection);
  if (!state.ok) {
    historyLog('light', `could not read the changelogs indexes (source: boot check): ${state.error.message}`);
    return state;
  }

  if (state.legacy) {
    console.warn(
      `[history:light] the collection-wide 30-day TTL index "${state.legacy.name}" is STILL on changelogs ` +
      `(expireAfterSeconds ${state.legacy.expireAfterSeconds}) — every workspace's history is still being deleted on that schedule, ` +
      `including any that lifted its retention. Run: node --env-file=.env scripts/migrate-changelog-retention.js --apply`
    );
  } else {
    historyLog('light', `change-log expiry is per-document (source: boot check; ${state.perDocument ? `index "${state.perDocument.name}" present` : 'no TTL index found — autoIndex builds it on first use'}, legacy ${LEGACY_TTL_INDEX_NAME} absent)`);
  }
  return state;
}
