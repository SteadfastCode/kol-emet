import { SINGLE_COLUMN_QUERY, clampPaneWidth, readStoredPaneWidth, usePaneWidth } from './usePaneWidth.js';

/**
 * The width of the chat panel, and the three ways it moves: a pointer drag,
 * the arrow keys, and `Home`/`End` (KOL-197).
 *
 * Until this, `.chat-panel` was `position: fixed; right: 0; width: 380px` with
 * one `.sidebar-open { width: 560px }` step, and the only control a reader had
 * over it was whether the conversation list happened to be open. 380px is a
 * narrow column for markdown, code blocks and tool output on a 34" monitor,
 * and most of the window on a small laptop — the same number being wrong in
 * both directions is what a percentage fixes.
 *
 * This is `useSplitWidth`'s sibling, not its copy: the clamp, the storage
 * rules, the drag, the keys and the single-column guard all live in
 * `usePaneWidth.js`, and the four decisions behind them are documented there.
 * What is here is this pane's half — the numbers, the storage key, and the
 * fact that it grows leftwards from the right edge of the viewport.
 */

/** `localStorage` key holding the chat panel's share of the window, in percent. */
export const CHAT_STORAGE_KEY = 'CHAT_WIDTH_PCT';

/**
 * The panel may not be squeezed below this share of the window. Narrower than
 * the list pane's floor would be, because what this pane renders is prose and
 * fenced code rather than a column of cards — 20% is 256px at 1280, which is
 * about where a code block stops being readable at all.
 */
export const CHAT_MIN_PCT = 20;
/**
 * …nor grown past this one. The panel is an overlay on the wiki rather than a
 * pane beside it, so the ceiling is higher than the split's — but it is still
 * hard: a panel at 100% hides the thing being discussed, and its own separator
 * with it.
 */
export const CHAT_MAX_PCT = 80;
/** What the width is when nothing usable is stored: today's 380px at 1280. */
export const CHAT_DEFAULT_PCT = 30;
/** One arrow press. Two percent is ~26px at 1280 — a nudge, not a jump. */
export const CHAT_STEP_PCT = 2;

/**
 * The conversation sidebar stays an *inset* of the panel rather than a second
 * width: opening it adds this to whatever the reader stored, the way today's
 * 380 → 560 adds it, instead of replacing a width they chose with one they did
 * not. Exported because both the panel's width and the sidebar's own are drawn
 * from it, and two spellings of 180 is how they drift apart.
 */
export const CHAT_SIDEBAR_PX = 180;

export { SINGLE_COLUMN_QUERY };

/**
 * The panel is fixed against the right of the viewport — so there is no track
 * element (the window is the track), and the pointer's distance from the
 * *right* edge is the width.
 */
const CHAT_CONFIG = {
  storageKey: CHAT_STORAGE_KEY,
  min: CHAT_MIN_PCT,
  max: CHAT_MAX_PCT,
  defaultPct: CHAT_DEFAULT_PCT,
  step: CHAT_STEP_PCT,
  edge: 'right',
  paneName: 'chat panel',
  trackName: 'the window',
  logPrefix: 'chat-width',
  logLevelKey: 'CHAT_WIDTH_LOG_LEVEL',
};

/** Into the bounds, and onto a tenth of a percent. */
export function clampChatWidth(pct) {
  return clampPaneWidth(pct, CHAT_CONFIG);
}

/** The stored width, or the default — and the default writes nothing back. */
export function readStoredChatWidth() {
  return readStoredPaneWidth(CHAT_CONFIG);
}

export function useChatWidth() {
  return usePaneWidth(null, CHAT_CONFIG);
}
