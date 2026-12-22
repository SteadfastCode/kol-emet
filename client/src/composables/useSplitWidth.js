import { onMounted, onUnmounted, ref } from 'vue';

/**
 * The width of the list/detail split, and the three ways it moves: a pointer
 * drag, the arrow keys, and `Home`/`End` (KOL-190).
 *
 * Until this, `.wiki-root.panel-open .list-view` was `flex: 0 0 320px` and
 * nothing in the client could move it — so a long entity title was truncated in
 * a 320px list while a 2000px panel rendered one column of text, on every
 * screen, and the reader had no way to trade one for the other.
 *
 * Four decisions live here rather than in the component:
 *
 *   - **The width is a percentage, not pixels.** A fixed 320px is the bug, and
 *     a stored *pixel* width is the same bug with an extra step: it means one
 *     thing on a laptop and another on a 34" monitor, and the reader who set it
 *     on one would have to set it again on the other. The percentage is also
 *     what `aria-valuenow` has to report, and a separator whose announced value
 *     is a different quantity from the one it stores is a separator with two
 *     sources of truth. Today's 320px default became `SPLIT_DEFAULT_PCT` — 25%,
 *     which is 320px at the 1280px width the layout was drawn against.
 *   - **Both bounds are hard.** A pane dragged to zero is a pane that cannot be
 *     dragged back: the separator would be at the edge of the window, under the
 *     scrollbar, with nothing to grab. So the width is clamped on *both* sides
 *     and neither pane can be given away — see `clampSplitWidth`.
 *   - **It is stored per browser, not per account.** `localStorage`, on the
 *     same reasoning the log levels in this client use it: a window dimension
 *     is a property of the screen in front of the reader, not of the person.
 *     The same account on a phone and a monitor wants two different answers,
 *     and a per-account width would need a user-preferences surface the product
 *     does not have (the open half of KOL-072).
 *   - **A stored value is read, not trusted.** Absent, unparseable, or outside
 *     the bounds all fall back to the default, and the fallback writes
 *     *nothing* — a corrupt key stays on disk until the reader moves the
 *     separator themselves. Rendering a broken layout off a bad key, or
 *     silently rewriting a key this version does not understand, are both worse
 *     than starting from the default.
 *
 * The keys are deliberately NOT registered in `useKeyboardShortcuts`: that map
 * owns the app's *global* keys and renders the `?` cheatsheet from them, and a
 * binding that only fires while the separator holds focus is not one. It is the
 * same call KOL-187 made for the block handle's arrows.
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

/**
 * The mobile single-column mode, spelled exactly as `WikiLayout`'s stylesheet
 * spells it. There is no split to move there — the tab bar shows the list or
 * the panel, never both — so the separator is not rendered at all.
 */
export const SINGLE_COLUMN_QUERY = '(orientation: portrait) and (max-width: 768px)';

/**
 * Into the bounds, and onto a tenth of a percent. The rounding is what keeps a
 * drag from writing `34.28571428571429%` into a style attribute and an
 * `aria-valuenow`, and it is applied to every source of a width — the pointer,
 * the keys and the stored value — so all three are comparable.
 */
export function clampSplitWidth(pct) {
  const bounded = Math.min(SPLIT_MAX_PCT, Math.max(SPLIT_MIN_PCT, pct));
  return Math.round(bounded * 10) / 10;
}

/**
 * The stored width, or the default. Four ways to get the default: the key is
 * absent, storage refused the read, the value is not a number, or it is a
 * number outside the bounds. The last one is a *fallback*, not a clamp: a value
 * out of range was not written by this code, so it is not evidence of what the
 * reader wanted — it is evidence the key cannot be trusted.
 */
export function readStoredSplitWidth() {
  let raw = null;
  try {
    raw = localStorage.getItem(SPLIT_STORAGE_KEY);
  } catch {
    splitLog('normal', `stored width unreadable (storage refused the read) — starting at the ${SPLIT_DEFAULT_PCT}% default`);
    return SPLIT_DEFAULT_PCT;
  }
  if (raw === null) return SPLIT_DEFAULT_PCT;

  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) {
    splitLog('normal', `stored width "${raw}" is not a number — starting at the ${SPLIT_DEFAULT_PCT}% default, and leaving the key alone`);
    return SPLIT_DEFAULT_PCT;
  }
  if (parsed < SPLIT_MIN_PCT || parsed > SPLIT_MAX_PCT) {
    splitLog('normal', `stored width ${parsed}% is outside ${SPLIT_MIN_PCT}–${SPLIT_MAX_PCT}% — starting at the ${SPLIT_DEFAULT_PCT}% default, and leaving the key alone`);
    return SPLIT_DEFAULT_PCT;
  }
  return clampSplitWidth(parsed);
}

function writeStoredSplitWidth(pct) {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(pct));
  } catch {
    splitLog('normal', `width ${pct}% not stored (storage refused the write); this window keeps it until it closes`);
  }
}

/**
 * @param {{ value: HTMLElement | null }} trackEl
 *   The layout root — the element the percentage is a percentage *of*. A ref
 *   rather than an element, because the component hands this over during setup,
 *   before there is one.
 */
export function useSplitWidth(trackEl) {
  /** The list pane's share of the split, in percent. */
  const width = ref(readStoredSplitWidth());
  /** True between pointerdown and pointerup, for the no-transition class. */
  const dragging = ref(false);
  /** True in the mobile single-column mode, where there is no split. */
  const singleColumn = ref(false);

  // ── Mobile single-column ──────────────────────────────────────────────────
  // Evaluated during setup, not on mount, so the separator is never painted on
  // a phone and then taken away again. `matchMedia` is guarded because jsdom
  // does not implement it: a test environment without it reads as "not mobile",
  // which is what a test of the split wants.
  const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(SINGLE_COLUMN_QUERY)
    : null;
  singleColumn.value = !!mql?.matches;

  function onQueryChange(event) {
    singleColumn.value = !!event.matches;
    splitLog('normal', `single-column mode ${event.matches ? 'on' : 'off'} (source: the "${SINGLE_COLUMN_QUERY}" media query changing — a rotation or a resize)`);
  }

  onMounted(() => {
    if (!mql) return;
    // addListener is the pre-2020 Safari spelling; still the only one there.
    if (mql.addEventListener) mql.addEventListener('change', onQueryChange);
    else mql.addListener?.(onQueryChange);
  });

  onUnmounted(() => {
    stopListening();
    if (!mql) return;
    if (mql.removeEventListener) mql.removeEventListener('change', onQueryChange);
    else mql.removeListener?.(onQueryChange);
  });

  // ── Pointer drag ──────────────────────────────────────────────────────────
  // The track is measured once, at pointerdown, and not re-measured per move:
  // the move itself changes the panes' widths, and measuring the root mid-drag
  // is a layout read in the middle of a run of layout writes.
  let track = null;
  let movedDuringDrag = false;

  function measureTrack() {
    const rect = trackEl?.value?.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0)) return null;
    return { left: rect.left, width: rect.width };
  }

  /** A pointer went down on the separator. */
  function startDrag(event) {
    const measured = measureTrack();
    if (!measured) {
      splitLog('normal', 'drag refused: the layout root measured 0px wide, so a pointer position is not a percentage of anything');
      return;
    }
    track = measured;
    movedDuringDrag = false;
    dragging.value = true;
    // On window, not the separator: a fast drag outruns a 6px target, and the
    // pointer is then over the panel or the list while the button is still down.
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    splitLog('verbose', `drag started at ${width.value}% over a ${Math.round(measured.width)}px track`);
  }

  function onPointerMove(event) {
    if (!dragging.value || !track) return;
    const next = clampSplitWidth(((event.clientX - track.left) / track.width) * 100);
    splitLog('verbose', `pointer at ${event.clientX}px → ${next}%`);
    if (next === width.value) return;
    width.value = next;
    movedDuringDrag = true;
  }

  /**
   * The drag ended. The write happens here rather than per move: a drag across
   * a wide window is hundreds of moves, and `localStorage` is synchronous.
   */
  function endDrag() {
    if (!dragging.value) return;
    dragging.value = false;
    stopListening();
    track = null;
    if (!movedDuringDrag) {
      splitLog('normal', 'drag ended without moving the separator; nothing stored');
      return;
    }
    writeStoredSplitWidth(width.value);
    splitLog('light', `list pane set to ${width.value}% (source: a pointer drag of the separator)`);
  }

  function stopListening() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
  }

  // ── Keys ──────────────────────────────────────────────────────────────────

  /** One step per press. `steps` is -1 towards the list, +1 away from it. */
  function nudge(steps, keyName) {
    applyWidth(clampSplitWidth(width.value + steps * SPLIT_STEP_PCT), `the ${keyName} key on the separator`);
  }

  /** `Home` and `End`: straight to a bound, which is one press to each extreme. */
  function jumpTo(edge, keyName) {
    applyWidth(edge === 'max' ? SPLIT_MAX_PCT : SPLIT_MIN_PCT, `the ${keyName} key on the separator`);
  }

  function applyWidth(next, source) {
    if (next === width.value) {
      splitLog('normal', `already at ${next}% — ${source} changed nothing`);
      return;
    }
    width.value = next;
    writeStoredSplitWidth(next);
    splitLog('light', `list pane set to ${next}% (source: ${source})`);
  }

  return { width, dragging, singleColumn, startDrag, endDrag, nudge, jumpTo };
}

// ─── Debug tiers ──────────────────────────────────────────────────────────────
// A width is a number nobody can read off the screen, and three different
// things write it — a drag, a key, and whatever the last session left in
// storage. When the split comes up wrong, "wrong" is the only symptom, so every
// line below says the *source* of the change and not just the new value.
//
// localStorage `SPLIT_LOG_LEVEL` ∈ off | light | normal | verbose (default
// light). light is every width that was actually stored, with what moved it.
// normal adds the decisions that store nothing: a rejected stored value, a
// press already at a bound, a drag that never moved, a rotation into or out of
// single-column mode. verbose adds every pointer sample.

const LOG_LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function splitLog(level, msg) {
  let setting = null;
  try { setting = localStorage.getItem('SPLIT_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LOG_LEVELS[setting] ?? LOG_LEVELS.light) >= LOG_LEVELS[level]) {
    console.log(`[split:${level}] ${msg}`);
  }
}
