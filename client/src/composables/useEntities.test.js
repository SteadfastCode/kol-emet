/**
 * The paged load's own rules (KOL-067) — the ones that are about the composable
 * rather than about what the sidebar ends up showing (which
 * components/WikiLayout.test.js pins, over the real layout).
 *
 *   `sidebarLoading` is cleared after the *first* page, not after the walk. The
 *   whole reason for paging is that a workspace of a few thousand entities
 *   should not hold the sidebar blank, so the flag is load-bearing rather than
 *   cosmetic and the boundary it is cleared on is the thing to pin.
 *
 *   The newest load owns the list. A load is several requests now, and the
 *   layout starts one from a handful of places — mount, a draft apply, a tag
 *   change, a restore, a create — so two can be in flight at once. Without the
 *   token the slower run's later pages would append onto the faster run's list
 *   and the sidebar would show rows twice.
 *
 *   A failing page leaves what is already on screen alone, rather than
 *   resetting the list to nothing — and records that it failed (KOL-083).
 *   `sidebarLoading` is already false by page 2, so a walk that stops partway
 *   through otherwise leaves a truncated workspace that looks exactly like a
 *   whole one; `loadError` carries how much of how much is there, for the
 *   sidebar to say so. It is recorded rather than thrown: no call site catches
 *   this (the layout starts most loads without awaiting them) and the one that
 *   awaits is `addEntity`, which would have reported a create that worked as a
 *   failure.
 *
 *   The order the walk asks for is the composable's, not the call site's
 *   (KOL-198). `loadEntities` is started from a dozen places in the layout and
 *   none of them names a sort, so a sort held anywhere but here is a list that
 *   reverts to alphabetical the next time a draft apply or a live-sync frame
 *   reloads it. Every page of a walk asks for the same one, because a cursor
 *   is a position in *an* order and the route refuses one whose shape does not
 *   match the sort it arrives with.
 *
 * Falsification: clear `sidebarLoading` after the loop and the first case
 * fails; drop the `token !== loadToken` guard and the overlap case shows five
 * rows; wrap the walk in a `catch` that empties the list and the failure case
 * fails; leave `loadError` unset, or set it from a superseded run, and the
 * next three do; re-read the sort ref per page instead of once per walk and
 * the mid-walk case sends two orders down one cursor chain.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const { getEntityPage, getEntity } = vi.hoisted(() => ({ getEntityPage: vi.fn(), getEntity: vi.fn() }));
vi.mock('../api/entities.js', () => ({
  ENTITY_PAGE_SIZE: 200,
  // The sort names are the wire values (KOL-198), so the mock carries the real
  // ones rather than placeholders: a composable that sent something else would
  // be sending it to the route.
  ENTITY_SORT_TITLE: 'title',
  ENTITY_SORT_UPDATED: 'updated',
  ENTITY_SORTS: ['title', 'updated'],
  ENTITY_SORT_DEFAULT: 'title',
  getEntityPage, getEntity,
  createEntity: vi.fn(), updateEntity: vi.fn(), deleteEntity: vi.fn(),
}));

const { useEntities } = await import('./useEntities.js');

const row = (id, title) => ({ _id: id, title, category: 'Worlds', summary: `${title}.`, tags: [] });
const PAGE_1 = [row('p1', 'Aqueduct'), row('p2', 'Brakeman')];
const PAGE_2 = [row('p3', 'Coupling')];
const CURSOR = { title: 'Brakeman', _id: 'p2' };

/** A promise plus the handle to settle it, so a page can be left in flight. */
function pending() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

describe('useEntities paged load', () => {
  beforeEach(() => {
    getEntityPage.mockReset();
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'off');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('asks for pages at ENTITY_PAGE_SIZE and hands back the cursor it was given', async () => {
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null, total: 3 });

    const { entities, loadEntities } = useEntities();
    await loadEntities();

    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
    expect(getEntityPage.mock.calls.map((c) => c[0])).toEqual([
      { limit: 200, after: null, sort: 'title' },
      { limit: 200, after: CURSOR, sort: 'title' },
    ]);
  });

  it('clears sidebarLoading after the first page, not after the last', async () => {
    const second = pending();
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockReturnValueOnce(second.promise);

    const { entities, sidebarLoading, loadEntities } = useEntities();
    const walk = loadEntities();
    expect(sidebarLoading.value).toBe(true);

    // Let page 1 land. Page 2 is still in flight.
    await Promise.resolve();
    await Promise.resolve();
    expect(sidebarLoading.value).toBe(false);
    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman']);

    second.resolve({ items: PAGE_2, nextAfter: null, total: 3 });
    await walk;
    expect(sidebarLoading.value).toBe(false);
    expect(entities.value).toHaveLength(3);
  });

  it('the newest load owns the list — an overlapping slow one stops writing to it', async () => {
    const slowSecondPage = pending();
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockReturnValueOnce(slowSecondPage.promise)
      .mockResolvedValueOnce({ items: [...PAGE_1, ...PAGE_2], nextAfter: null, total: 3 });

    const { entities, loadEntities } = useEntities();
    const slow = loadEntities();
    await Promise.resolve();
    await Promise.resolve();

    // A second load, started while the first is waiting on its page 2.
    const fresh = loadEntities();
    await fresh;
    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);

    // The superseded run's page finally arrives and must change nothing.
    slowSecondPage.resolve({ items: PAGE_2, nextAfter: null, total: 3 });
    await slow;
    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
  });

  it('a failing page keeps the pages already loaded and records what is missing', async () => {
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401 }));

    const { entities, sidebarLoading, loadError, loadEntities } = useEntities();
    // Resolves: a rejection here reached no catch anywhere in the client.
    await loadEntities('test');

    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman']);
    expect(sidebarLoading.value).toBe(false);
    // Two of the three rows are on screen, and the record says exactly that —
    // the sidebar has no other way to tell this list from a complete one.
    expect(loadError.value).toMatchObject({ status: 401, loaded: 2, total: 3, source: 'test' });
    expect(loadError.value.message).toMatch(/session has expired/i);
  });

  it('a first page that fails leaves an empty list that knows it is not an empty workspace', async () => {
    getEntityPage.mockRejectedValueOnce(Object.assign(new Error('500 Internal Server Error'), { status: 500 }));

    const { entities, sidebarLoading, loadError, loadEntities } = useEntities();
    await loadEntities('mount');

    expect(entities.value).toEqual([]);
    expect(sidebarLoading.value).toBe(false);
    // No page landed, so there is no workspace total to report against.
    expect(loadError.value).toMatchObject({ status: 500, loaded: 0, total: null, source: 'mount' });
    expect(loadError.value.message).toMatch(/could not be loaded/i);
  });

  it('a retry that completes clears the record', async () => {
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null, total: 3 });

    const { entities, loadError, loadEntities } = useEntities();
    await loadEntities('mount');
    expect(loadError.value).not.toBeNull();

    await loadEntities('retry');
    expect(loadError.value).toBeNull();
    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
  });

  it("a superseded load's failure does not put a banner over the newer load's list", async () => {
    const slowSecondPage = pending();
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockReturnValueOnce(slowSecondPage.promise)
      .mockResolvedValueOnce({ items: [...PAGE_1, ...PAGE_2], nextAfter: null, total: 3 });

    const { entities, loadError, loadEntities } = useEntities();
    const slow = loadEntities('mount');
    await Promise.resolve();
    await Promise.resolve();

    const fresh = loadEntities('tag change');
    await fresh;

    slowSecondPage.reject(Object.assign(new Error('503 Service Unavailable'), { status: 503 }));
    await slow;

    // The newer load walked the whole workspace; the older one's failure is
    // about a list that is no longer on screen.
    expect(loadError.value).toBeNull();
    expect(entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
  });
});

/**
 * The select's own rules (KOL-175) — what the detail panel is left holding when `GET
 * /entities/:id` does not answer.
 *
 * It used to let the rejection out. No call site caught it (the layout opens panels without
 * awaiting this one), so the browser logged an unhandled rejection and `selectedEntity` kept its
 * *previous* value: a panel opened for a deleted entity showed a different entity's content under
 * the title that was asked for, with nothing on screen to say the open had failed. An Activity row
 * for an entity deleted later in the trail is exactly that click, and the feed can only suppress
 * the ones its own loaded rows prove are gone.
 *
 * So the failure is recorded, as `loadEntities` records its own — and what stays on screen depends
 * on which kind of select failed. A *navigation* to another entity clears the panel, because what
 * is there belongs to something else. A *refetch* of the entity already showing keeps it: those
 * come from the live-sync handlers, and dropping the rows a reader is reading because a refetch
 * timed out is the worse answer.
 *
 * The falsy id is the other half (KOL-180): it is how a caller says the panel is gone, and a panel
 * that is gone has nothing loading in it. It bumps the token, so a select still in flight finds
 * itself stale and skips the clear in its own `finally` — which makes this branch the only place
 * left that can lower `detailLoading`. Left raised, the spinner stays armed until some later
 * select settles, over a panel nobody opened.
 *
 * Falsification: drop the catch and the first three cases fail on the rejection; clear
 * `selectedEntity` unconditionally and the refetch case fails; keep it unconditionally and the
 * navigation case fails; drop the token and the stale-rejection case wipes the newer entity;
 * drop the `detailLoading` clear from the falsy-id branch and the in-flight case fails, and
 * drop its log line and the last one does.
 */
describe('useEntities selectEntity', () => {
  const E1 = { _id: 'e1', title: 'Boiler Room', blocks: [] };
  const E2 = { _id: 'e2', title: 'Signal Box', blocks: [] };
  const refused = (status) => Object.assign(new Error(`${status} refused`), { status });

  beforeEach(() => {
    getEntity.mockReset();
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'off');
  });

  it('never rejects, so a caller that does not await it has nothing to catch', async () => {
    getEntity.mockRejectedValueOnce(refused(404));
    const { selectEntity } = useEntities();

    await expect(selectEntity('e2', 'an Activity row')).resolves.toBeUndefined();
  });

  it('a failed open clears the panel rather than leaving another entity under its title', async () => {
    getEntity.mockResolvedValueOnce(E1).mockRejectedValueOnce(refused(404));
    const { selectedEntity, detailError, detailLoading, selectEntity } = useEntities();

    await selectEntity('e1', 'a card in the sidebar');
    expect(selectedEntity.value).toEqual(E1);
    expect(detailError.value).toBeNull();

    await selectEntity('e2', 'an Activity row');

    expect(selectedEntity.value).toBeNull();
    expect(detailLoading.value).toBe(false);
    expect(detailError.value).toMatchObject({ status: 404, id: 'e2', source: 'an Activity row', keptOnScreen: false });
    // The sentence is about this entity, not about the workspace: it says it is gone.
    expect(detailError.value.message).toMatch(/no longer exists/i);
  });

  it('a failed refetch of the entity on screen keeps the copy the reader is reading', async () => {
    getEntity.mockResolvedValueOnce(E1).mockRejectedValueOnce(refused(503));
    const { selectedEntity, detailError, selectEntity } = useEntities();

    await selectEntity('e1', 'a card in the sidebar');
    await selectEntity('e1', 'a question:* frame touching the open panel');

    expect(selectedEntity.value).toEqual(E1);
    expect(detailError.value).toMatchObject({ status: 503, id: 'e1', keptOnScreen: true });
  });

  it('an expired session says to sign in again rather than that the entity is gone', async () => {
    getEntity.mockRejectedValueOnce(refused(401));
    const { detailError, selectEntity } = useEntities();

    await selectEntity('e2', 'an Activity row');

    expect(detailError.value.message).toMatch(/sign in again/i);
  });

  it('a select that lands clears the record of the one that did not', async () => {
    getEntity.mockRejectedValueOnce(refused(404)).mockResolvedValueOnce(E2);
    const { selectedEntity, detailError, selectEntity } = useEntities();

    await selectEntity('e2', 'an Activity row');
    expect(detailError.value).not.toBeNull();

    await selectEntity('e2', 'the detail panel’s retry after a failed open');

    expect(detailError.value).toBeNull();
    expect(selectedEntity.value).toEqual(E2);
  });

  it("a superseded select's failure does not take the panel from the newer one", async () => {
    const slow = pending();
    getEntity.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(E2);
    const { selectedEntity, detailError, selectEntity } = useEntities();

    const stale = selectEntity('e1', 'a card in the sidebar');
    await selectEntity('e2', 'a link followed inside the detail panel');
    expect(selectedEntity.value).toEqual(E2);

    slow.reject(refused(404));
    await stale;

    // The entity the reader is looking at is the newer one; the older select's 404 is about a
    // panel that has moved on.
    expect(selectedEntity.value).toEqual(E2);
    expect(detailError.value).toBeNull();
  });

  it('clearing the panel drops the failure with it', async () => {
    getEntity.mockRejectedValueOnce(refused(404));
    const { selectedEntity, detailError, selectEntity } = useEntities();

    await selectEntity('e2', 'an Activity row');
    await selectEntity(null);

    expect(selectedEntity.value).toBeNull();
    expect(detailError.value).toBeNull();
  });

  it('a clear while a select is in flight leaves nothing loading over the empty panel', async () => {
    const slow = pending();
    getEntity.mockReturnValueOnce(slow.promise);
    const { selectedEntity, detailLoading, selectEntity } = useEntities();

    const inFlight = selectEntity('e1', 'a card in the sidebar');
    expect(detailLoading.value).toBe(true);

    await selectEntity(null, 'the last panel was closed');

    expect(selectedEntity.value).toBeNull();
    expect(detailLoading.value).toBe(false);

    slow.resolve(E1);
    await inFlight;

    // The in-flight select is stale now, so it skips the clear in its own `finally` and does not
    // land its entity either: the panel stays empty and nothing is loading into it.
    expect(detailLoading.value).toBe(false);
    expect(selectedEntity.value).toBeNull();
  });

  it('a select that fails after the clear puts no message under a panel that is gone', async () => {
    const slow = pending();
    getEntity.mockReturnValueOnce(slow.promise);
    const { selectedEntity, detailError, detailLoading, selectEntity } = useEntities();

    const stale = selectEntity('e2', 'an Activity row');
    await selectEntity(null, 'the last panel was closed');

    slow.reject(refused(404));
    await stale;

    expect(detailError.value).toBeNull();
    expect(selectedEntity.value).toBeNull();
    expect(detailLoading.value).toBe(false);
  });

  it('names what cleared the panel in the light-tier line', async () => {
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'light');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { selectEntity } = useEntities();

    await selectEntity(null, 'the last panel was closed');

    const lines = spy.mock.calls.map((c) => c.join(' '));
    expect(lines.some((l) => l.includes('[entityLoad:light]')
      && l.includes('cleared the panel')
      && l.includes('the last panel was closed'))).toBe(true);
    spy.mockRestore();
  });

  it('names the open and whether the panel was cleared in the light-tier line', async () => {
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'light');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    getEntity.mockRejectedValueOnce(refused(404));
    const { selectEntity } = useEntities();

    await selectEntity('e2', 'a row in Settings → Activity');

    const lines = spy.mock.calls.map((c) => c.join(' '));
    expect(lines.some((l) => l.includes('[entityLoad:light]')
      && l.includes('select of e2 failed with 404')
      && l.includes('Settings → Activity')
      && l.includes('is cleared'))).toBe(true);
    spy.mockRestore();
  });
});

/**
 * `patchEntities` (KOL-192) — what a write that changed several entities at once repaints from.
 *
 * `POST /tags/bulk` answers with each changed entity as it now is, and the tab that asked is
 * excluded from its own `entity:updated` frames, so that response is the only account of the write
 * it gets. Patching by id is therefore not an optimization over a refetch: a refetch would walk the
 * whole workspace to learn what is already in hand, and in the window before it lands the sidebar
 * shows rows the write has already changed.
 *
 * Falsification: mutate `entities.value` in place instead of replacing it and the array-identity
 * case fails (the virtual list and `useFilters` both recompute off the ref); append an unknown id
 * instead of skipping it and the paged-list case fails; leave `selectedEntity` alone and the open
 * panel keeps rendering tags the write replaced.
 */
describe('useEntities patchEntities', () => {
  beforeEach(() => {
    getEntityPage.mockReset();
    getEntity.mockReset();
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'off');
  });

  afterEach(() => localStorage.clear());

  /** A loaded list of the three rows above. */
  async function loaded() {
    const api = useEntities();
    getEntityPage.mockResolvedValueOnce({ items: [...PAGE_1, ...PAGE_2], total: 3, nextAfter: null });
    await api.loadEntities('a test');
    return api;
  }

  it('replaces the rows the response names, by id, and leaves the rest untouched', async () => {
    const api = await loaded();
    const before = api.entities.value;

    const patched = api.patchEntities([{ ...row('p2', 'Brakeman'), tags: ['rail'] }], 'a test');

    expect(patched).toBe(1);
    expect(api.entities.value.map((e) => e._id)).toEqual(['p1', 'p2', 'p3']);
    expect(api.entities.value[1].tags).toEqual(['rail']);
    expect(api.entities.value[0]).toBe(before[0]);
    expect(api.entities.value[2]).toBe(before[2]);
    // A new array, not a mutated one: useFilters and the virtual list recompute off the ref.
    expect(api.entities.value).not.toBe(before);
  });

  it('patches several rows in one call and keeps the list in its loaded order', async () => {
    const api = await loaded();

    const patched = api.patchEntities([
      { ...row('p3', 'Coupling'), tags: ['rail'] },
      { ...row('p1', 'Aqueduct'), tags: ['rail'] },
    ], 'a test');

    expect(patched).toBe(2);
    expect(api.entities.value.map((e) => [e._id, e.tags])).toEqual([
      ['p1', ['rail']], ['p2', []], ['p3', ['rail']],
    ]);
  });

  it('skips an id the loaded list does not hold rather than appending it', async () => {
    const api = await loaded();

    // The list is paged and a search result set is capped, so "not in the list" means
    // "not loaded here" — never "new".
    const patched = api.patchEntities([{ ...row('p9', 'Unloaded'), tags: ['rail'] }], 'a test');

    expect(patched).toBe(0);
    expect(api.entities.value.map((e) => e._id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('repaints the open detail panel when the write changed the entity it is showing', async () => {
    const api = await loaded();
    getEntity.mockResolvedValueOnce(row('p2', 'Brakeman'));
    await api.selectEntity('p2', 'a test');

    const next = { ...row('p2', 'Brakeman'), tags: ['rail'] };
    api.patchEntities([next], 'a test');

    expect(api.selectedEntity.value.tags).toEqual(['rail']);
  });

  it('leaves the open panel alone when the write did not touch it', async () => {
    const api = await loaded();
    getEntity.mockResolvedValueOnce(row('p1', 'Aqueduct'));
    await api.selectEntity('p1', 'a test');
    const showing = api.selectedEntity.value;

    api.patchEntities([{ ...row('p2', 'Brakeman'), tags: ['rail'] }], 'a test');

    expect(api.selectedEntity.value).toBe(showing);
  });

  it('does nothing at all for an empty or non-array payload', async () => {
    const api = await loaded();
    const before = api.entities.value;

    for (const payload of [[], null, undefined, 'rail', { _id: 'p1' }]) {
      expect(api.patchEntities(payload, 'a test')).toBe(0);
      expect(api.entities.value).toBe(before);
    }
  });
});

/**
 * The list's order (KOL-198) — `sort` and `setSort`.
 *
 * `GET /entities` served one order until this item, so the sidebar could only be read
 * alphabetically. The sort is the *server's* — a page is a position in the server's order, so the
 * loaded rows are not a set that can be re-sorted in the browser into the one the reader asked for
 * (the first 200 rows alphabetically are not the 200 most recently updated). Choosing an order is
 * therefore a fresh walk, and the thing to pin is that every page of it asks for the same one.
 *
 * Falsification: re-sort `entities.value` instead of reloading and the re-walk case fails; pass the
 * sort per call site instead of holding it here and the "a later load keeps the order" case does;
 * send a name the route does not serve and the guard case does; re-read the ref inside the loop and
 * the mid-walk case sends `updated` down a cursor chain that started under `title`.
 */
describe('useEntities sort', () => {
  beforeEach(() => {
    getEntityPage.mockReset();
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'off');
  });

  afterEach(() => localStorage.clear());

  it('starts alphabetical — the order the route answers when nothing asks', async () => {
    getEntityPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 2 });

    const { sort, loadEntities } = useEntities();
    await loadEntities('a test');

    expect(sort.value).toBe('title');
    expect(getEntityPage.mock.calls[0][0].sort).toBe('title');
  });

  it('re-walks the workspace when the order changes, rather than re-sorting what is loaded', async () => {
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 2 })
      .mockResolvedValueOnce({ items: [...PAGE_2, ...PAGE_1], nextAfter: null, total: 3 });

    const api = useEntities();
    await api.loadEntities('a test');
    expect(api.entities.value.map((e) => e.title)).toEqual(['Aqueduct', 'Brakeman']);

    expect(await api.setSort('updated', 'a test')).toBe(true);

    expect(api.sort.value).toBe('updated');
    expect(getEntityPage).toHaveBeenCalledTimes(2);
    expect(getEntityPage.mock.calls[1][0]).toEqual({ limit: 200, after: null, sort: 'updated' });
    // The rows are the server's answer in the server's order, not a browser re-sort of page one.
    expect(api.entities.value.map((e) => e.title)).toEqual(['Coupling', 'Aqueduct', 'Brakeman']);
  });

  it('asks every page of the walk for the same order, and sends the cursor back verbatim', async () => {
    const UPDATED_CURSOR = { updatedAt: '2026-01-01T00:00:03.000Z', _id: 'p3' };
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 2 })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: UPDATED_CURSOR, total: 3 })
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 3 });

    const api = useEntities();
    await api.loadEntities('a test');
    await api.setSort('updated', 'a test');

    // Pages two and three are the re-walk. A cursor whose shape does not match the sort it arrives
    // with is a 400 at the route, so both of them have to carry `updated`.
    expect(getEntityPage.mock.calls.slice(1).map((c) => c[0])).toEqual([
      { limit: 200, after: null, sort: 'updated' },
      { limit: 200, after: UPDATED_CURSOR, sort: 'updated' },
    ]);
  });

  it('keeps the chosen order for the loads nothing names a sort on', async () => {
    getEntityPage.mockResolvedValue({ items: PAGE_1, nextAfter: null, total: 2 });

    const api = useEntities();
    await api.setSort('updated', 'a test');
    // The layout starts these without a sort — a draft apply, a live-sync frame, a retry.
    await api.loadEntities('another client applied a generated draft');

    expect(getEntityPage.mock.calls.at(-1)[0].sort).toBe('updated');
  });

  it('a page in flight when the order changes does not land in the list the new order built', async () => {
    const slowSecondPage = pending();
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: CURSOR, total: 3 })
      .mockReturnValueOnce(slowSecondPage.promise)
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null, total: 1 });

    const api = useEntities();
    const alphabetical = api.loadEntities('a test');
    await Promise.resolve();
    await Promise.resolve();

    const byRecency = api.setSort('updated', 'a test');
    await byRecency;
    expect(api.entities.value.map((e) => e.title)).toEqual(['Coupling']);

    // The superseded walk's page finally arrives, in the order nobody is reading.
    slowSecondPage.resolve({ items: PAGE_1, nextAfter: null, total: 3 });
    await alphabetical;
    expect(api.entities.value.map((e) => e.title)).toEqual(['Coupling']);
  });

  it('the same order twice is a no-op, not a reload', async () => {
    getEntityPage.mockResolvedValue({ items: PAGE_1, nextAfter: null, total: 2 });

    const api = useEntities();
    await api.loadEntities('a test');

    expect(await api.setSort('title', 'a test')).toBe(false);
    expect(getEntityPage).toHaveBeenCalledTimes(1);
  });

  it('a name the route does not serve is ignored rather than sent', async () => {
    getEntityPage.mockResolvedValue({ items: PAGE_1, nextAfter: null, total: 2 });

    const api = useEntities();
    await api.loadEntities('a test');

    for (const bad of ['sideways', 'Updated', '', null, undefined]) {
      expect(await api.setSort(bad, 'a test')).toBe(false);
    }
    // Nothing reloaded, and the control still describes the order the list is in.
    expect(getEntityPage).toHaveBeenCalledTimes(1);
    expect(api.sort.value).toBe('title');
  });

  it('names the order it moved to, and what asked, in the light-tier line', async () => {
    localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'light');
    getEntityPage.mockResolvedValue({ items: PAGE_1, nextAfter: null, total: 2 });
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const api = useEntities();
    await api.setSort('updated', "the sidebar's order control");

    const lines = spy.mock.calls.map((c) => c.join(' '));
    expect(lines.some((l) => l.includes('sorting the list by updated')
      && l.includes('was title')
      && l.includes("the sidebar's order control"))).toBe(true);
    spy.mockRestore();
  });
});
