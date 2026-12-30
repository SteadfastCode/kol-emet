import { sseClientId } from '../composables/useEvents.js';

const BASE_URL = import.meta.env.VITE_API_URL ?? '';

async function req(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (sseClientId && options.method && options.method !== 'GET') {
    headers['X-SSE-Client-Id'] = sseClientId;
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers,
  });
  if (res.status === 401) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  if (!res.ok) {
    // Some refusals carry what the caller needs to recover and are worth
    // showing as written — a 409 from a rollback names the entity type the
    // snapshot was saved under and the ones the workspace has now — so the
    // body is read for a message and rides along on the error, as in
    // api/tags.js. Status and body both, since the body is what a picker reads.
    const body = await res.json().catch(() => null);
    throw Object.assign(
      new Error(body?.error ?? `${res.status} ${res.statusText}`),
      { status: res.status, body },
    );
  }
  return res.status === 204 ? null : res.json();
}

/**
 * Every entity in the workspace, in one unbounded response — the shape this
 * route has always had, kept for the callers that want the whole graph at once
 * (the graph view builds its node set from it). Prefer `getEntityPage` for
 * anything a person is waiting on.
 */
export const getEntities = () => req('/entities');

/** The page size `loadEntities` walks the workspace in; the server's own cap. */
export const ENTITY_PAGE_SIZE = 200;

/**
 * The orders `GET /entities` serves (KOL-198) — `ENTITY_SORTS` in
 * server/src/routes/entities.js. `title` is alphabetical and is the server's
 * own default for a request that names no sort; `updated` is newest-updated
 * first, which is the "what did I touch last" reading of a workspace.
 *
 * The names are the wire values, so the control that picks one and the request
 * that sends it cannot drift apart from each other. The server is the gate
 * either way: a name it does not serve is the alphabetical default there, not
 * a refusal.
 */
export const ENTITY_SORT_TITLE = 'title';
export const ENTITY_SORT_UPDATED = 'updated';
export const ENTITY_SORTS = [ENTITY_SORT_TITLE, ENTITY_SORT_UPDATED];
export const ENTITY_SORT_DEFAULT = ENTITY_SORT_TITLE;

/**
 * One page of entities: the paged variant (KOL-067), in the order `sort` asks
 * for (KOL-198).
 *
 * `?limit=` is what opts into the envelope — `{ items, nextAfter, total }`
 * instead of a bare array — so this function and `getEntities` above hit the
 * same route and get different shapes on purpose.
 *
 * `after` is the previous page's `nextAfter` **verbatim**, and is sent back
 * field by field without this function knowing which fields those are. That is
 * deliberate: a cursor's shape follows its sort — `{ title, _id }`
 * alphabetically, `{ updatedAt, _id }` by recency — and a client that built the
 * query string from a shape it had hard-coded would send the wrong cursor the
 * moment the sort changed. The server refuses a cursor whose shape does not
 * match the sort it arrives with (400), rather than answering a silent first
 * page, so a walk that mixed them would stop loudly; sending the server's own
 * value back is how a walk does not have to.
 *
 * @param {{ limit?: number, after?: object|null, sort?: string }} opts
 * @returns {Promise<{ items: object[], nextAfter: object|null, total: number }>}
 */
export const getEntityPage = ({ limit = ENTITY_PAGE_SIZE, after = null, sort = ENTITY_SORT_DEFAULT } = {}) => {
  const params = new URLSearchParams({ limit: String(limit), sort });
  if (after) {
    for (const [field, value] of Object.entries(after)) params.set(`after[${field}]`, String(value));
  }
  return req(`/entities?${params}`);
};

/**
 * The most matches one search will ask for. The same number as
 * `ENTITY_PAGE_SIZE` — both are `LIST_LIMIT_MAX`, the most rows the route
 * serves in one response — but named apart from it, because a page size is a
 * step through a list and this is the whole answer a reader gets.
 */
export const SEARCH_RESULT_LIMIT = 200;

/**
 * The workspace's entities matching a keyword, as `GET /entities?q=` matches it
 * (KOL-068): case-insensitively, literally, against a title, a summary, **or
 * any block's markdown**.
 *
 * That last clause is the whole reason this function exists. The browser does
 * not have block content — the list route projects it away (`LIST_FIELDS` in
 * server/src/routes/entities.js) — so a word that lives only in an entity's
 * text could not be searched in the browser at all, however the loaded list was
 * filtered. Asking the server is the only place that word is known.
 *
 * Capped, not paged (KOL-082). This used to send no `?limit=` at all, on the
 * reasoning that a result set is a search's whole answer and `useFilters`
 * narrows it with the pills in the browser, so a page boundary would let a pill
 * hide rows that exist. True, and beside a worse problem: no `?limit=` is the
 * unbounded bare array, so a typed `a` — which matches nearly every entity in a
 * workspace — serialized the workspace's entire row set on the single event
 * loop every tenant of this API shares, every 250ms-debounced word. That is the
 * exact read `KOL-067` took off the initial load (`LIST_LIMIT_MAX`'s comment in
 * server/src/routes/entities.js), reachable from the search box.
 *
 * So the request opts into the envelope — `{ items, nextAfter, total }` — and
 * takes the first page only. There is still no second request: nobody pages a
 * search here, and a cap and a page boundary are different promises. `total` is
 * the match count for the whole term and `nextAfter` is the server saying it
 * held a row back, which is what lets the sidebar say "first 200 of 1,284"
 * instead of passing a truncated set off as the answer. A reader who wants the
 * rest narrows the term — which is both cheaper and what they actually want
 * from a 1,284-row "search".
 *
 * The rows come back under the list projection, so they carry no `blocks`:
 * `useFilters` is what works out which of them matched out of sight.
 *
 * @param {string} term the keyword, sent as typed (the server trims, caps at
 *   `MAX_TERM_LENGTH` and regex-escapes it)
 * @param {{ limit?: number }} opts
 * @returns {Promise<{ items: object[], nextAfter: { title: string, _id: string }|null, total: number }>}
 */
export const searchEntities = (term, { limit = SEARCH_RESULT_LIMIT } = {}) => {
  const params = new URLSearchParams({ q: term, limit: String(limit) });
  return req(`/entities?${params}`);
};

export const getEntity = (id) => req(`/entities/${id}`);
export const createEntity = (data) => req('/entities', { method: 'POST', body: JSON.stringify(data) });
export const updateEntity = (id, data) => req(`/entities/${id}`, { method: 'PUT', body: JSON.stringify(data) });
export const deleteEntity = (id) => req(`/entities/${id}`, { method: 'DELETE' });

/**
 * The entity's recent changes, newest first (≤50, ≤30 days — the ChangeLog
 * TTL). An entry the server marks `snapshotCategoryMissing` was saved under an
 * entity type the workspace no longer has, and restoring it needs a category
 * named below.
 */
export const getEntityHistory = (id) => req(`/entities/${id}/history`);

/**
 * Restores the entity from a log entry's snapshot. `category` is the one field
 * of a snapshot a rollback overrides: send one when the snapshot's own type was
 * renamed or deleted, or the server answers 409 with `snapshotCategory` and
 * `availableCategories` on the error's `body`.
 */
export const rollbackEntity = (id, logId, { category } = {}) =>
  req(`/entities/${id}/rollback/${logId}`, {
    method: 'POST',
    body: JSON.stringify(category ? { category } : {}),
  });

/**
 * The deleted entities this workspace can still put back (KOL-060) — newest
 * first, ≤50, and only for as long as their snapshots live (the ChangeLog TTL's
 * 30 days). Each is `{ _id (the log entry), entityId, entityTitle, category,
 * actorLabel, actorType, createdAt }`, plus `snapshotCategoryMissing` when the
 * type it was saved under is gone, as on a history entry. An id that is live
 * again is not listed: restoring over it is refused.
 */
export const getDeletedEntities = () => req('/deleted');

/**
 * Puts a deleted entity back from its `deleted` log entry: the same route a
 * rollback uses, which recreates the document at `entityId` when nothing is
 * live there. 409 when that id is live again, or when the snapshot's entity
 * type is gone and no `category` was named — `body.availableCategories` holds
 * the ones to choose from, exactly as for a rollback.
 *
 * Its relationships are NOT rebuilt: the delete pruned the groups it was in.
 */
export const restoreEntity = (entityId, logId, { category } = {}) =>
  rollbackEntity(entityId, logId, { category });

/**
 * The most entities one bulk category write may name — the server's own cap
 * (`MAX_BULK_IDS` in server/src/routes/entities.js). Not enforced here: the
 * server refuses past it in a sentence naming both the count and the cap, and
 * a second copy of the number in the browser is one that can drift.
 */
export const BULK_CATEGORY_LIMIT = 200;

/**
 * Moves a named set of entities onto one entity type in one request
 * (KOL-196) → `{ category, updated, unchanged, notFound }`.
 *
 * The counterpart of `bulkTagEntities` in api/tags.js, one field over: entity
 * types are per-workspace, so a type added to a workspace that already holds
 * three hundred entities leaves every one of them on the type it was created
 * with, and before this route the only way to move them was one detail panel
 * at a time.
 *
 * `category` must name a type in the workspace's registry — the same gate a
 * single `PUT /entities/:id` goes through — or the write is 400. `updated`
 * carries each moved entity as it now is, which is what the caller repaints
 * from: it is excluded from its own `entity:updated` frames, so the response
 * is the only account of the write it will get. An entity already on that type
 * is reported in `unchanged` and written nothing for.
 */
export const bulkCategoryEntities = (entityIds, category) =>
  req('/entities/bulk-category', { method: 'POST', body: JSON.stringify({ entityIds, category }) });

/**
 * Deletes a named set of entities in one request (KOL-202) →
 * `{ deleted, notFound }`, both arrays of ids.
 *
 * The third of the selection bar's writes, and the one with no `unchanged`: an
 * entity that is already gone is `notFound`, not a no-op. `deleted` names the
 * ids that actually went, which is what the caller drops its rows by — the
 * entities no longer exist, so there is nothing to repaint from. The same
 * 200-id cap as the category write, refused with a sentence naming both the
 * count and the cap.
 *
 * Every deleted entity keeps its own `ChangeLog` row, so each one comes back on
 * its own from Settings → Recently deleted exactly as a single delete does
 * (`getDeletedEntities` / `restoreEntity` above). Its relationships are not
 * rebuilt by that restore — the delete pruned the groups it was in, as a single
 * delete does.
 */
export const bulkDeleteEntities = (entityIds) =>
  req('/entities/bulk-delete', { method: 'POST', body: JSON.stringify({ entityIds }) });
