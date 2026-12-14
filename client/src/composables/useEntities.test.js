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
 * Falsification: clear `sidebarLoading` after the loop and the first case
 * fails; drop the `token !== loadToken` guard and the overlap case shows five
 * rows; wrap the walk in a `catch` that empties the list and the failure case
 * fails; leave `loadError` unset, or set it from a superseded run, and the
 * last three do.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const { getEntityPage, getEntity } = vi.hoisted(() => ({ getEntityPage: vi.fn(), getEntity: vi.fn() }));
vi.mock('../api/entities.js', () => ({
  ENTITY_PAGE_SIZE: 200,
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
      { limit: 200, after: null },
      { limit: 200, after: CURSOR },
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
