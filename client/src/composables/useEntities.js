import { ref } from 'vue';
import { getEntityPage, getEntity, createEntity, updateEntity, deleteEntity, ENTITY_PAGE_SIZE } from '../api/entities.js';

/**
 * Tiered debug logging: set localStorage.ENTITY_LOAD_LOG_LEVEL to
 * off | light | normal | verbose (default light). The walk is several requests
 * deep, asynchronous and raced against other loads, and none of that is visible
 * in the sidebar — a row that should be there and is not looks the same whether
 * a page failed, a page was discarded as stale, or the workspace simply ends
 * there.
 *   light   — every failed page, naming the load's source, which page it was,
 *             and how much of the workspace was already on screen; and every
 *             failed `selectEntity`, naming where the open came from, the
 *             status, and whether the panel kept what it was showing; and
 *             every clear of the panel, naming what closed it
 *   normal  — light, plus each load and page that landed (with its source) and
 *             each page discarded because a newer load took the list; plus each
 *             entity selected or discarded as stale, with its source; plus each
 *             `patchEntities` call and how many rows it replaced
 *   verbose — normal, plus the titles each page brought, in order, and the id,
 *             title and tags of every row a patch replaced
 */
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let setting = null;
  try { setting = localStorage.getItem('ENTITY_LOAD_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[setting] ?? LEVELS.light) >= LEVELS[level]) console.log(`[entityLoad:${level}] ${msg}`);
}

const SESSION_EXPIRED = 'Your session has expired. Sign in again to load the rest of your workspace.';
const LOAD_FAILED = 'Part of your workspace could not be loaded.';

const SELECT_SESSION_EXPIRED = 'Your session has expired. Sign in again to read this entity.';
const SELECT_GONE = 'This entity no longer exists — it was deleted after this view was loaded.';
const SELECT_FAILED = 'This entity could not be loaded.';

/** What to put on screen for a select that did not answer. */
function selectMessageFor(err) {
  if (err.status === 401) return SELECT_SESSION_EXPIRED;
  if (err.status === 404) return SELECT_GONE;
  return SELECT_FAILED;
}

export function useEntities() {
  const entities = ref([]);
  const selectedEntity = ref(null);
  const sidebarLoading = ref(false);
  const detailLoading = ref(false);

  /**
   * How the last load of `entities` ended, when it ended badly (KOL-083):
   * `{ message, status, loaded, total, source }`, or null after a load that
   * walked the whole workspace. The sidebar renders it; see `loadEntities`.
   */
  const loadError = ref(null);

  /**
   * How the last `selectEntity` ended, when it ended badly (KOL-175):
   * `{ message, status, id, source, keptOnScreen }`, or null after a select
   * that answered. The detail panel renders it; see `selectEntity`.
   */
  const detailError = ref(null);

  /**
   * Which `loadEntities` run owns `entities`. A load is several requests now,
   * and the layout starts one from a handful of places — mount, a draft apply,
   * a tag change, a restore, a create — so two can overlap. Without a token the
   * slower run's later pages would append onto the faster run's list and the
   * sidebar would show rows twice. The newest run wins; an older one notices
   * its token is stale and stops writing.
   */
  let loadToken = 0;

  /**
   * The workspace's entities, a page at a time (KOL-067).
   *
   * `GET /entities` used to answer with every row in the workspace in one go,
   * and this is the request that decides how long a workspace takes to open.
   * It now walks pages of `ENTITY_PAGE_SIZE` and appends, and `sidebarLoading`
   * is cleared after the *first* page: the sidebar paints the first 200 rows
   * immediately instead of waiting for the whole workspace, and the rest arrive
   * under it. A partial list is the right thing on screen while more is coming
   * — the search box asks the server rather than this list (KOL-068), the pills
   * narrow what has arrived, and every card opens by id.
   *
   * A failing page keeps what earlier pages already put on screen, rather than
   * rolling the list back to nothing — but it says so (KOL-083). A walk that
   * stops on page 3 of 5 leaves a list that is *indistinguishable from a
   * complete one*: `sidebarLoading` was cleared after page 1, so there is no
   * spinner left to miss, and the count above the list reads as the whole
   * workspace. So the failure is recorded in `loadError` for the sidebar to
   * show, with how many rows of how many are actually there and a retry.
   *
   * It is recorded rather than thrown. A rejection had no catch at any call
   * site — the layout starts most loads without awaiting them — and the one
   * caller that does await (`addEntity`) would have reported a create that
   * succeeded as a failure. `loadError` reaches the one place that can do
   * something about it.
   *
   * @param {string} source names the caller, for the log and the error record
   */
  async function loadEntities(source = 'unknown') {
    const token = ++loadToken;
    sidebarLoading.value = true;
    loadError.value = null;
    const collected = [];
    let after = null;
    let pageNo = 0;
    let total = null;

    try {
      do {
        const page = await getEntityPage({ limit: ENTITY_PAGE_SIZE, after });
        // A newer load has taken over; its pages are the ones that belong in
        // the list, and clearing its loading flag below is its business too.
        if (token !== loadToken) {
          log('normal', `discarded page ${pageNo + 1} of the load from ${source}: a newer load owns the list`);
          return;
        }

        pageNo += 1;
        if (Number.isInteger(page.total)) total = page.total;
        collected.push(...page.items);
        // Replaced rather than mutated: `useFilters` and the virtual list both
        // recompute off the ref, and a new array is the cheap way to say so.
        entities.value = [...collected];
        sidebarLoading.value = false;

        after = page.nextAfter;
        log('normal', `load from ${source}: page ${pageNo} brought ${page.items.length} row(s), ${collected.length} of ${total ?? '?'} on screen`);
        log('verbose', `load from ${source}: page ${pageNo} titles: ${page.items.map((e) => e.title).join(', ')}`);
      } while (after);

      log('normal', `load from ${source} finished: ${collected.length} row(s) over ${pageNo} page(s)`);
    } catch (err) {
      // A superseded run's failure is not this list's problem: the newer run
      // owns both the rows and the banner over them.
      if (token !== loadToken) {
        log('normal', `ignored a failed page ${pageNo + 1} from the load from ${source}: a newer load owns the list (${err.message})`);
        return;
      }
      loadError.value = {
        message: err.status === 401 ? SESSION_EXPIRED : LOAD_FAILED,
        status: err.status ?? null,
        loaded: collected.length,
        total,
        source,
      };
      log('light', `load from ${source} failed on page ${pageNo + 1} with ${collected.length} of ${total ?? '?'} row(s) on screen: ${err.message}`);
    } finally {
      if (token === loadToken) sidebarLoading.value = false;
    }
  }

  /**
   * Which `selectEntity` run owns `selectedEntity` and `detailError`. The same
   * token `loadEntities` keeps above, for the same reason and one more: two
   * selects overlap whenever a reader follows a link while the previous entity
   * is still in flight, and now that a *failed* select clears the panel, a
   * stale rejection arriving after a newer select landed would wipe the entity
   * that reader is looking at. The newest run wins.
   */
  let selectToken = 0;

  /**
   * The entity the detail panel shows (KOL-175 for the failure half).
   *
   * It used to let the rejection out: `getEntity` throws on a 404, no call site
   * caught it — the layout opens panels without awaiting this — so the browser
   * logged an unhandled rejection and `selectedEntity` kept its *previous*
   * value. A panel opened for an entity that had since been deleted therefore
   * showed another entity's content under the title of the one that was asked
   * for, with nothing on screen to say the open had failed. An Activity row for
   * an entity deleted later in the trail is exactly that click
   * (components/ActivityFeed.vue suppresses the ones it can see).
   *
   * So the failure is recorded rather than thrown, as `loadEntities` records
   * its own, and the panel renders it. What is on screen afterwards depends on
   * which kind of select failed:
   *
   *   **A navigation** — a select for an entity other than the one showing —
   *   clears the panel. Whatever was there belongs to a different entity than
   *   the panel is titled for, and that is the bug.
   *
   *   **A refetch** of the entity already on screen keeps it. These come from
   *   the live-sync handlers and the panel's own refresh; dropping the rows a
   *   reader is reading because a refetch timed out would be a worse answer
   *   than the slightly stale ones.
   *
   * @param {string|null} id the entity to show; a falsy id clears the panel —
   *   the entity, the recorded failure and the loading flag all go, because
   *   there is no panel left to render any of them (KOL-180). The layout calls
   *   it that way when the last panel is closed, so a closed panel's entity is
   *   not left here for the next open to race against.
   * @param {string} source names the caller, for the log and the error record
   */
  async function selectEntity(id, source = 'unknown') {
    if (!id) {
      // A select in flight must not land on a panel that has been cleared.
      selectToken += 1;
      selectedEntity.value = null;
      detailError.value = null;
      // A cleared panel has nothing loading in it (KOL-180). The bump above
      // makes the in-flight select stale, and a stale select skips the clear in
      // its own `finally` — so this is the only place left that can lower the
      // flag, and without it the panel's spinner stays armed until some later
      // select settles.
      detailLoading.value = false;
      log('light', `cleared the panel (source: ${source}; the entity it was showing and any failure recorded for it are dropped, and nothing is loading into it)`);
      return;
    }
    const token = ++selectToken;
    detailLoading.value = true;
    detailError.value = null;
    try {
      const entity = await getEntity(id);
      if (token !== selectToken) {
        log('normal', `discarded the entity from the select of ${id} (source: ${source}): a newer select owns the panel`);
        return;
      }
      selectedEntity.value = entity;
      log('normal', `selected ${id} "${entity.title}" (source: ${source})`);
    } catch (err) {
      if (token !== selectToken) {
        log('normal', `ignored a failed select of ${id} (source: ${source}): a newer select owns the panel (${err.message})`);
        return;
      }
      const keptOnScreen = String(selectedEntity.value?._id ?? '') === String(id);
      if (!keptOnScreen) selectedEntity.value = null;
      detailError.value = {
        message: selectMessageFor(err),
        status: err.status ?? null,
        id,
        source,
        keptOnScreen,
      };
      log('light', `select of ${id} failed with ${err.status ?? 'no status'} "${err.message}" (source: ${source}; the panel ${keptOnScreen ? 'keeps the copy it already had — this was a refetch of the entity on screen' : 'is cleared — this was a navigation, and the entity it was showing is a different one'})`);
    } finally {
      if (token === selectToken) detailLoading.value = false;
    }
  }

  /**
   * Replaces rows in the loaded list with the versions `updated` carries, by id
   * (KOL-192). What a write that touched several entities at once repaints
   * from: `POST /tags/bulk` answers with each changed entity as it now is, and
   * the tab that asked is excluded from its own `entity:updated` frames — so
   * this response is the only account of the write it gets, and a refetch would
   * cost a walk of the whole workspace to learn what is already in hand.
   *
   * An id the list does not hold is skipped rather than appended: the list is
   * paged and a search result set is capped, so "not in the list" means "not
   * loaded here", not "new". The open detail panel is repainted too when it is
   * showing one of them, the way `editEntity` does for a single edit.
   *
   * @param {object[]} updated entities as the server now has them
   * @param {string} source names the caller, for the log
   * @returns {number} how many rows were actually replaced
   */
  function patchEntities(updated, source = 'unknown') {
    const rows = Array.isArray(updated) ? updated : [];
    if (!rows.length) return 0;

    const byId = new Map(rows.map((e) => [String(e._id), e]));
    let patched = 0;
    entities.value = entities.value.map((row) => {
      const next = byId.get(String(row._id));
      if (!next) return row;
      patched += 1;
      return next;
    });

    const open = selectedEntity.value && byId.get(String(selectedEntity.value._id));
    if (open) selectedEntity.value = open;

    log('normal', `patched ${patched} of ${rows.length} row(s) from a write that answered with them (source: ${source}${open ? '; the open panel was one of them' : ''})`);
    log('verbose', `patched rows: ${rows.map((e) => `${e._id} "${e.title}" [${e.tags ?? []}]`).join(', ')}`);
    return patched;
  }

  async function addEntity(data) {
    const entity = await createEntity(data);
    await loadEntities('a new entity was created');
    return entity;
  }

  async function editEntity(id, data) {
    const updated = await updateEntity(id, data);
    const idx = entities.value.findIndex(e => e._id === id);
    if (idx !== -1) entities.value[idx] = updated;
    if (selectedEntity.value?._id === id) selectedEntity.value = updated;
    return updated;
  }

  async function removeEntity(id) {
    await deleteEntity(id);
    entities.value = entities.value.filter(e => e._id !== id);
    if (selectedEntity.value?._id === id) selectedEntity.value = null;
  }

  return {
    entities,
    selectedEntity,
    sidebarLoading,
    detailLoading,
    loadError,
    detailError,
    loadEntities,
    selectEntity,
    patchEntities,
    addEntity,
    editEntity,
    removeEntity,
  };
}
