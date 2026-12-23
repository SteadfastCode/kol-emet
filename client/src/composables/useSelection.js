import { computed, ref } from 'vue';
import { getTags, bulkTagEntities } from '../api/tags.js';

/**
 * Which sidebar rows the reader has ticked, and the one write that acts on them
 * (KOL-192).
 *
 * The sidebar list is virtualized (`VirtualList.vue`): a row component is
 * created and destroyed as the list scrolls, so selection state cannot live in
 * the row — scrolling a ticked card out of view and back would untick it. It
 * lives here instead, keyed by entity id, and `SidebarCard` is not touched at
 * all; the checkbox sits beside it in the row the sidebar wraps each card in.
 *
 * State is module-level, like `useToasts` and `useEntityTypes`, so the sidebar
 * and the layout read the one selection without a prop per field. The layout
 * needs it for exactly one thing — a workspace switch resets it — and the
 * sidebar for everything else.
 *
 * What the selection deliberately does and does not survive:
 *
 *   **A filter change keeps it.** Narrowing to a category, typing in the search
 *   box, or following a tag pill are all ways of *finding* the next entity to
 *   tick; a selection that emptied whenever the list under it changed would
 *   make "tag these twelve" impossible for any twelve that do not share a
 *   filter. So the ids are kept even while their rows are off screen, and the
 *   count says how many are selected, not how many are visible.
 *
 *   **A workspace switch drops it.** An entity id means nothing in another
 *   workspace — the server would answer `notFound` for every one of them — and
 *   a count carried across the switch would be a count of nothing. The switch
 *   reloads the page today, which would clear this anyway; `resetSelection` is
 *   called explicitly so the rule holds if that ever stops being true.
 *
 * `GET /tags` is the tag vocabulary the add/remove fields suggest from. It is
 * the workspace's whole vocabulary rather than the tags on the loaded rows: the
 * list is paged and the search is capped, so the rows in the browser are not
 * all the rows, and a suggestion list built from them would quietly offer
 * fewer words than the workspace has.
 *
 * Tiered debug logging: set localStorage.SELECTION_LOG_LEVEL to
 * off | light | normal | verbose (default light). A selection is invisible
 * state — the ticks are on rows that may be scrolled away or filtered out — so
 * a count that looks wrong has no other trace. The server logs its half of the
 * write on its own TAG_LOG_LEVEL.
 *   light   — every write sent from here and how it ended (how many changed,
 *             were already as asked, or were not found), naming the action that
 *             started it; every refusal with its status; and every reset,
 *             naming what reset it
 *   normal  — light, plus selection mode opening and closing, each clear, and
 *             each vocabulary load with its source
 *   verbose — normal, plus every individual tick and untick, with the count it
 *             left behind
 */

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let setting = null;
  try { setting = localStorage.getItem('SELECTION_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[setting] ?? LEVELS.light) >= LEVELS[level]) console.log(`[selection:${level}] ${msg}`);
}

const SESSION_EXPIRED = 'Your session has expired. Sign in again to tag these entities.';
const FORBIDDEN = 'Your role in this workspace is read-only, so these tags were not written.';

/** Whether selection mode is on — i.e. whether the rows carry checkboxes. */
const selecting = ref(false);

/** The ticked entity ids, in the order they were ticked. */
const selectedIds = ref([]);

/** Every tag in the workspace, as `GET /tags` sorted them. */
const vocabulary = ref([]);

/** True while `applyTags` has a request in flight. */
const applying = ref(false);

/** What the last `applyTags` said when it did not land, or '' . */
const applyError = ref('');

/** What the last `applyTags` did, for the bar to report: `{ changed, unchanged, notFound, add, remove }`. */
const lastResult = ref(null);

const selectedCount = computed(() => selectedIds.value.length);

/** A `Set` for the per-row lookup the list does on every render. */
const selectedSet = computed(() => new Set(selectedIds.value));

/** What to put on screen for a write that did not land. */
function messageFor(err) {
  if (err.status === 401) return SESSION_EXPIRED;
  if (err.status === 403) return FORBIDDEN;
  // 400 is the route's own sentence — the cap with its count, a tag named in
  // both halves — and each names what the caller has to change.
  if (err.status === 400) return err.message;
  return 'These tags could not be saved. Please try again.';
}

/** Turns selection mode on, and loads the tag vocabulary the form suggests from. */
function openSelection(source = 'unknown') {
  selecting.value = true;
  applyError.value = '';
  lastResult.value = null;
  log('normal', `selection mode on (source: ${source})`);
  loadVocabulary(source);
}

/** Turns selection mode off and drops the ticks with it. */
function closeSelection(source = 'unknown') {
  selecting.value = false;
  selectedIds.value = [];
  applyError.value = '';
  lastResult.value = null;
  log('normal', `selection mode off, ticks dropped (source: ${source})`);
}

/** Ticks or unticks one row. */
function toggleSelected(id, source = 'unknown') {
  const key = String(id);
  const next = selectedIds.value.filter((existing) => existing !== key);
  const ticked = next.length === selectedIds.value.length;
  if (ticked) next.push(key);
  selectedIds.value = next;
  // A changed selection makes the previous write's report stale.
  lastResult.value = null;
  applyError.value = '';
  log('verbose', `${ticked ? 'ticked' : 'unticked'} ${key} (source: ${source}); ${next.length} selected`);
}

/** Drops every tick, leaving selection mode on. */
function clearSelection(source = 'unknown') {
  const had = selectedIds.value.length;
  selectedIds.value = [];
  applyError.value = '';
  lastResult.value = null;
  log('normal', `cleared ${had} tick(s) (source: ${source})`);
}

/** Drops the ticks *and* selection mode — what a workspace switch does. */
function resetSelection(source = 'unknown') {
  const had = selectedIds.value.length;
  selecting.value = false;
  selectedIds.value = [];
  vocabulary.value = [];
  applyError.value = '';
  lastResult.value = null;
  log('light', `reset: ${had} tick(s) and the tag vocabulary dropped (source: ${source})`);
}

/**
 * The workspace's tag vocabulary. A failure is not reported on screen: the
 * fields take whatever is typed either way — a word the workspace has no row
 * for is how the next tag gets in — so an empty suggestion list costs a
 * convenience and not the feature.
 */
async function loadVocabulary(source = 'unknown') {
  try {
    const tags = await getTags();
    vocabulary.value = Array.isArray(tags) ? tags : [];
    log('normal', `loaded ${vocabulary.value.length} tag(s) from GET /tags (source: ${source})`);
  } catch (err) {
    vocabulary.value = [];
    log('light', `GET /tags failed, so the fields suggest nothing: ${err.status ?? err.message} (source: ${source})`);
  }
}

/**
 * Writes `add`/`remove` over the ticked entities.
 *
 * Resolves with the server's response on success and `null` on a refusal — a
 * refused write **keeps the selection**, because the reader's next move is
 * either to change the tags or to deselect a few, and both need the ticks they
 * already made. A write that landed keeps them too: the response says what each
 * entity now holds, so the bar can report it against the same selection.
 *
 * @param {{ add?: string[], remove?: string[] }} tags
 * @param {string} source names the control that asked, for the log
 */
async function applyTags({ add = [], remove = [] } = {}, source = 'unknown') {
  if (!selectedIds.value.length || (!add.length && !remove.length)) {
    log('light', `refused to send an empty write: ${selectedIds.value.length} selected, ${add.length} to add, ${remove.length} to remove (source: ${source})`);
    return null;
  }

  applying.value = true;
  applyError.value = '';
  lastResult.value = null;
  const ids = [...selectedIds.value];
  try {
    const res = await bulkTagEntities(ids, { add, remove });
    lastResult.value = {
      changed: res.updated?.length ?? 0,
      unchanged: res.unchanged?.length ?? 0,
      notFound: res.notFound?.length ?? 0,
      add: res.add ?? add,
      remove: res.remove ?? remove,
    };
    log('light', `${[...add.map((t) => `+${t}`), ...remove.map((t) => `-${t}`)].join(' ')} on ${ids.length} selected entities: ${lastResult.value.changed} changed, ${lastResult.value.unchanged} already as asked, ${lastResult.value.notFound} not in this workspace (source: ${source})`);
    return res;
  } catch (err) {
    applyError.value = messageFor(err);
    log('light', `the write failed with ${err.status ?? 'no status'} "${err.message}", and the ${ids.length} tick(s) are kept (source: ${source})`);
    return null;
  } finally {
    applying.value = false;
  }
}

export function useSelection() {
  return {
    selecting,
    selectedIds,
    selectedSet,
    selectedCount,
    vocabulary,
    applying,
    applyError,
    lastResult,
    openSelection,
    closeSelection,
    toggleSelected,
    clearSelection,
    resetSelection,
    loadVocabulary,
    applyTags,
  };
}

export default useSelection;
