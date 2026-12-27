import { SINGLE_COLUMN_QUERY, clampPaneWidth, readStoredPaneWidth, usePaneWidth } from './usePaneWidth.js';

/**
 * The width of the list/detail split, and the three ways it moves: a pointer
 * drag, the arrow keys, and `Home`/`End` (KOL-190).
 *
 * Until this, `.wiki-root.panel-open .list-view` was `flex: 0 0 320px` and
 * nothing in the client could move it — so a long entity title was truncated in
 * a 320px list while a 2000px panel rendered one column of text, on every
 * screen, and the reader had no way to trade one for the other.
 *
 * The machinery moved to `usePaneWidth.js` when the chat panel needed the same
 * edge (KOL-197); what is left here is this split's half of it — the numbers,
 * the storage key, and the track. The four decisions behind the machinery (a
 * percentage rather than pixels, both bounds hard, stored per browser, and a
 * stored value read but not trusted) are documented there, once, because they
 * are the same decisions for every resizable pane in the client.
 */

/** `localStorage` key holding the list pane's share of the split, in percent. */
export const SPLIT_STORAGE_KEY = 'SPLIT_WIDTH_PCT';

/** The list pane may not be squeezed below this share of the window. */
export const SPLIT_MIN_PCT = 15;
/** …nor grown past this one, which is the detail panel's own floor (25%). */
export const SPLIT_MAX_PCT = 75;
/** What the split is when nothing usable is stored: 320px at a 1280px window. */
export const SPLIT_DEFAULT_PCT = 25;
/** One arrow press. Two percent is ~26px at 1280 — a nudge, not a jump. */
export const SPLIT_STEP_PCT = 2;

export { SINGLE_COLUMN_QUERY };

/**
 * The list pane is anchored to the left of the layout root, so the pointer's
 * distance from the root's left edge is the width itself.
 */
const SPLIT_CONFIG = {
  storageKey: SPLIT_STORAGE_KEY,
  min: SPLIT_MIN_PCT,
  max: SPLIT_MAX_PCT,
  defaultPct: SPLIT_DEFAULT_PCT,
  step: SPLIT_STEP_PCT,
  edge: 'left',
  paneName: 'list pane',
  trackName: 'the layout root',
  logPrefix: 'split',
  logLevelKey: 'SPLIT_LOG_LEVEL',
};

/** Into the bounds, and onto a tenth of a percent. */
export function clampSplitWidth(pct) {
  return clampPaneWidth(pct, SPLIT_CONFIG);
}

/** The stored width, or the default — and the default writes nothing back. */
export function readStoredSplitWidth() {
  return readStoredPaneWidth(SPLIT_CONFIG);
}

/**
 * @param {{ value: HTMLElement | null }} trackEl
 *   The layout root — the element the percentage is a percentage *of*. A ref
 *   rather than an element, because the component hands this over during setup,
 *   before there is one.
 */
export function useSplitWidth(trackEl) {
  return usePaneWidth(trackEl, SPLIT_CONFIG);
}
