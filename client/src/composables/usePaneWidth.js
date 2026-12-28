import { onMounted, onUnmounted, ref } from 'vue';

/**
 * The width of a resizable pane, and the three ways it moves: a pointer drag,
 * the arrow keys, and `Home`/`End`.
 *
 * This is KOL-190's `useSplitWidth` with the two things that were specific to
 * the list/detail split lifted out into parameters, so a second resizable edge
 * (the chat panel's, KOL-197) is a configuration rather than a second copy of
 * the rules:
 *
 *   - **The track** — the element the percentage is a percentage *of*. The
 *     list/detail split measures the layout root it lives inside; the chat
 *     panel is `position: fixed` against the viewport, so its track is the
 *     window and there is no element to measure. Pass a ref for the first,
 *     `null` for the second.
 *   - **The edge the pane grows from** — `'left'` for a pane anchored to the
 *     left of its track (the entity list: the pointer's distance from the
 *     track's left edge *is* the width), `'right'` for one anchored to the
 *     right (the chat panel: the same pointer position is the width measured
 *     the other way).
 *
 * Everything else is shared on purpose, because every one of these is a
 * decision that should not be made twice (the reasoning is KOL-190's, and it
 * did not change when a second pane needed it):
 *
 *   - **The width is a percentage, not pixels.** A fixed pixel width is the
 *     bug being fixed, and a stored *pixel* width is the same bug with an extra
 *     step: it means one thing on a laptop and another on a 34" monitor, and
 *     the reader who set it on one would have to set it again on the other. The
 *     percentage is also what `aria-valuenow` has to report, and a separator
 *     whose announced value is a different quantity from the one it stores is a
 *     separator with two sources of truth.
 *   - **Both bounds are hard.** A pane dragged to zero is a pane that cannot be
 *     dragged back: the separator would be at the edge of the window, under the
 *     scrollbar, with nothing to grab. So the width is clamped on *both* sides
 *     and neither side can be given away — see `clampPaneWidth`.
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
 * binding that only fires while a separator holds focus is not one. It is the
 * same call KOL-187 made for the block handle's arrows.
 */

/**
 * The mobile single-column mode, spelled exactly as the stylesheets spell it —
 * `WikiLayout`'s tab layout and `ChatPanel`'s full-width panel switch on this
 * same query. There is no edge to move in either: the tab bar shows the list or
 * the panel and never both, and the chat panel is the whole screen. So no
 * separator is rendered at all.
 */
export const SINGLE_COLUMN_QUERY = '(orientation: portrait) and (max-width: 768px)';

/**
 * @typedef {object} PaneWidthConfig
 * @property {string} storageKey      `localStorage` key holding the pane's share, in percent.
 * @property {number} min             The pane may not be squeezed below this share of the track.
 * @property {number} max             …nor grown past this one.
 * @property {number} defaultPct      What the width is when nothing usable is stored.
 * @property {number} step            One arrow press, in percent.
 * @property {'left'|'right'} edge    Which side of the track the pane is anchored to.
 * @property {string} paneName        The pane, as the log lines name it ("list pane").
 * @property {string} trackName       The track, as a refused drag names it ("the layout root").
 * @property {string} logPrefix       The `[prefix:level]` tag on every log line.
 * @property {string} logLevelKey     `localStorage` key holding this pane's log tier.
 */

/**
 * Into the bounds, and onto a tenth of a percent. The rounding is what keeps a
 * drag from writing `34.28571428571429%` into a style attribute and an
 * `aria-valuenow`, and it is applied to every source of a width — the pointer,
 * the keys and the stored value — so all three are comparable.
 */
export function clampPaneWidth(pct, { min, max }) {
  const bounded = Math.min(max, Math.max(min, pct));
  return Math.round(bounded * 10) / 10;
}

/**
 * The stored width, or the default. Four ways to get the default: the key is
 * absent, storage refused the read, the value is not a number, or it is a
 * number outside the bounds. The last one is a *fallback*, not a clamp: a value
 * out of range was not written by this code, so it is not evidence of what the
 * reader wanted — it is evidence the key cannot be trusted.
 *
 * @param {PaneWidthConfig} config
 */
export function readStoredPaneWidth(config) {
  const { storageKey, min, max, defaultPct } = config;
  let raw = null;
  try {
    raw = localStorage.getItem(storageKey);
  } catch {
    paneLog(config, 'normal', `stored width unreadable (storage refused the read) — starting at the ${defaultPct}% default`);
    return defaultPct;
  }
  if (raw === null) return defaultPct;

  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) {
    paneLog(config, 'normal', `stored width "${raw}" is not a number — starting at the ${defaultPct}% default, and leaving the key alone`);
    return defaultPct;
  }
  if (parsed < min || parsed > max) {
    paneLog(config, 'normal', `stored width ${parsed}% is outside ${min}–${max}% — starting at the ${defaultPct}% default, and leaving the key alone`);
    return defaultPct;
  }
  return clampPaneWidth(parsed, config);
}

function writeStoredPaneWidth(config, pct) {
  try {
    localStorage.setItem(config.storageKey, String(pct));
  } catch {
    paneLog(config, 'normal', `width ${pct}% not stored (storage refused the write); this window keeps it until it closes`);
  }
}

/**
 * @param {{ value: HTMLElement | null } | null} trackEl
 *   The element the percentage is a percentage *of*, as a ref — the component
 *   hands this over during setup, before there is one. `null` means the pane is
 *   fixed against the viewport and the window itself is the track.
 * @param {PaneWidthConfig} config
 */
export function usePaneWidth(trackEl, config) {
  const { min, max, defaultPct, step, edge, paneName, trackName } = config;

  /** The pane's share of the track, in percent. */
  const width = ref(readStoredPaneWidth(config));
  /** True between pointerdown and pointerup, for the no-transition class. */
  const dragging = ref(false);
  /** True in the mobile single-column mode, where there is no edge to move. */
  const singleColumn = ref(false);

  // ── Mobile single-column ──────────────────────────────────────────────────
  // Evaluated during setup, not on mount, so the separator is never painted on
  // a phone and then taken away again. `matchMedia` is guarded because jsdom
  // does not implement it: a test environment without it reads as "not mobile",
  // which is what a test of the resize wants.
  const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(SINGLE_COLUMN_QUERY)
    : null;
  singleColumn.value = !!mql?.matches;

  function onQueryChange(event) {
    singleColumn.value = !!event.matches;
    paneLog(config, 'normal', `single-column mode ${event.matches ? 'on' : 'off'} (source: the "${SINGLE_COLUMN_QUERY}" media query changing — a rotation or a resize)`);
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

  /**
   * The track's left edge and width in client pixels, or null if it has none to
   * speak of. A pane with no track element is fixed against the viewport, which
   * always starts at 0 and is as wide as `innerWidth`.
   */
  function measureTrack() {
    if (!trackEl) {
      const viewport = typeof window === 'undefined' ? 0 : window.innerWidth;
      return viewport > 0 ? { left: 0, width: viewport } : null;
    }
    const rect = trackEl?.value?.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0)) return null;
    return { left: rect.left, width: rect.width };
  }

  /**
   * Where a pointer is, as this pane's share of the track. A pane anchored to
   * the *right* grows as the pointer moves left, which is the whole difference
   * between the two edges — one subtraction, rather than a second composable.
   */
  function widthAtPointer(clientX) {
    const fromLeft = ((clientX - track.left) / track.width) * 100;
    return clampPaneWidth(edge === 'right' ? 100 - fromLeft : fromLeft, config);
  }

  /** A pointer went down on the separator. */
  function startDrag() {
    const measured = measureTrack();
    if (!measured) {
      paneLog(config, 'normal', `drag refused: ${trackName} measured 0px wide, so a pointer position is not a percentage of anything`);
      return;
    }
    track = measured;
    movedDuringDrag = false;
    dragging.value = true;
    // On window, not the separator: a fast drag outruns a 6px target, and the
    // pointer is then over the pane or the page while the button is still down.
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    paneLog(config, 'verbose', `drag started at ${width.value}% over a ${Math.round(measured.width)}px track`);
  }

  function onPointerMove(event) {
    if (!dragging.value || !track) return;
    const next = widthAtPointer(event.clientX);
    paneLog(config, 'verbose', `pointer at ${event.clientX}px → ${next}%`);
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
      paneLog(config, 'normal', 'drag ended without moving the separator; nothing stored');
      return;
    }
    writeStoredPaneWidth(config, width.value);
    paneLog(config, 'light', `${paneName} set to ${width.value}% (source: a pointer drag of the separator)`);
  }

  function stopListening() {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
  }

  // ── Keys ──────────────────────────────────────────────────────────────────

  /**
   * One step per press. `steps` is signed in *pane width*, not in screen
   * direction, so the component maps its own keys: the caller that grows
   * rightwards sends -1 for Left, and the one that grows leftwards sends +1.
   * Either way the separator follows the arrow.
   */
  function nudge(steps, keyName) {
    applyWidth(clampPaneWidth(width.value + steps * step, config), `the ${keyName} key on the separator`);
  }

  /** `Home` and `End`: straight to a bound, which is one press to each extreme. */
  function jumpTo(edgeName, keyName) {
    applyWidth(edgeName === 'max' ? max : min, `the ${keyName} key on the separator`);
  }

  function applyWidth(next, source) {
    if (next === width.value) {
      paneLog(config, 'normal', `already at ${next}% — ${source} changed nothing`);
      return;
    }
    width.value = next;
    writeStoredPaneWidth(config, next);
    paneLog(config, 'light', `${paneName} set to ${next}% (source: ${source})`);
  }

  // `defaultPct` is returned so a component can render it as a stylesheet
  // fallback without restating the number.
  return { width, dragging, singleColumn, startDrag, endDrag, nudge, jumpTo, defaultPct };
}

// ─── Debug tiers ──────────────────────────────────────────────────────────────
// A width is a number nobody can read off the screen, and three different
// things write it — a drag, a key, and whatever the last session left in
// storage. When a pane comes up wrong, "wrong" is the only symptom, so every
// line below says the *source* of the change and not just the new value.
//
// Each pane has its own `localStorage` level key (`config.logLevelKey`) ∈
// off | light | normal | verbose (default light), and its own `[prefix:level]`
// tag. light is every width that was actually stored, with what moved it.
// normal adds the decisions that store nothing: a rejected stored value, a
// press already at a bound, a drag that never moved, a rotation into or out of
// single-column mode. verbose adds every pointer sample.

const LOG_LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function paneLog(config, level, msg) {
  let setting = null;
  try { setting = localStorage.getItem(config.logLevelKey); } catch { /* storage blocked */ }
  if ((LOG_LEVELS[setting] ?? LOG_LEVELS.light) >= LOG_LEVELS[level]) {
    console.log(`[${config.logPrefix}:${level}] ${msg}`);
  }
}
