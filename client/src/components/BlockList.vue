<template>
  <div class="block-list">
    <template v-if="timelineEvents.length >= 2">
      <div v-if="!isEditingTimeline" class="block-wrap timeline-wrap">
        <TimelineView :events="timelineEvents" :can-edit="canEdit" @edit="isEditingTimeline = true" />
      </div>
      <template v-else>
        <div class="timeline-edit-header">
          <span class="block-type-label">Timeline — editing events</span>
          <button class="btn-sm" @click="isEditingTimeline = false">Done</button>
        </div>
        <!-- The lock listeners are bound here too (KOL-177). Without them an
             editor opened in this sub-mode armed nothing, so a text block in
             the main list could hold a second draft of the same entity — the
             bug KOL-166 fixed, surviving in the one list it left out. -->
        <div class="block-wrap" v-for="block in timelineEvents" :key="block._id">
          <TimelineEventBlock
            :block="block"
            :can-edit="blockEditable(block)"
            @save="data => saveBlock(block, data)"
            @edit-start="armLock(block)"
            @edit-end="why => onEditEnd(block, why)"
          />
        </div>
      </template>
    </template>

    <!-- A refused reorder puts the order on screen back to the server's
         (KOL-178), which leaves nothing on screen to say why. The line goes
         *above* the list rather than instead of it: the blocks it is about are
         where the drag that fixes it is made. -->
    <p v-if="reorderError" class="reorder-error" role="alert">{{ reorderError }}</p>

    <!-- A reorder moves a glyph and changes nothing else on screen, so a
         screen-reader user is told in words what the sighted one just watched
         (KOL-187). Kept outside `draggable` so Sortable never reparents it,
         and rendered from the first paint so the first message is a *change*
         to a live region rather than a region arriving with text already in
         it — which is not announced. -->
    <p class="reorder-status" role="status" aria-live="polite">{{ reorderStatus }}</p>

    <!-- The same affordance EntityEditor's block list uses — `vuedraggable`
         over a `.drag-handle` — so the two surfaces behave alike (KOL-178).
         A drop is handed up as one whole-`blocks` write; see `applyReorder`. -->
    <draggable
      v-model="draggableBlocks"
      item-key="_id"
      handle=".drag-handle"
      ghost-class="drag-ghost"
      animation="150"
      :disabled="reorderDisabled"
    >
      <template #item="{ element: block, index }">
        <div class="block-wrap" :class="{ 'other-editing': editingBlockId && editingBlockId !== block._id }">
          <!-- The move handle, gated exactly as the ✕ and "+ Add block" below
               are: off for a viewer and for a deleted entity's snapshot, and
               off while an inline editor holds the lock, because a reorder is
               a write of the whole `blocks` array and would carry an open
               draft's stored content over the top of it.

               A real button since KOL-187, not the bare span it was: that took
               no focus and carried no name, so reordering was pointer-only and
               nothing announced that the row could be moved at all. The arrow
               keys move it one slot per press while it holds focus, through
               the same `draggableBlocks` setter a drop goes through. -->
          <button
            v-if="canReorder"
            :ref="el => registerHandle(block._id, el)"
            type="button"
            class="drag-handle"
            :title="HANDLE_TITLE"
            :aria-label="handleName(block, index)"
            @keydown.up.prevent="moveByKey(block, -1, 'Up arrow')"
            @keydown.down.prevent="moveByKey(block, 1, 'Down arrow')"
          >⠿</button>

          <!-- Delete button -->
          <button
            v-if="!editingBlockId && canEdit"
            class="block-delete-btn"
            title="Remove block"
            @click="$emit('delete-block', block._id)"
          >✕</button>

          <TextBlock
            v-if="block.type === 'text'"
            :block="block"
            :can-edit="blockEditable(block)"
            @save="data => saveBlock(block, data)"
            @edit-start="armLock(block)"
            @edit-end="why => onEditEnd(block, why)"
          />
          <TimelineEventBlock
            v-else-if="block.type === 'timeline_event'"
            :block="block"
            :can-edit="blockEditable(block)"
            @save="data => saveBlock(block, data)"
            @edit-start="armLock(block)"
            @edit-end="why => onEditEnd(block, why)"
          />
          <AttributeBlock
            v-else-if="block.type === 'attribute'"
            :block="block"
            :can-edit="blockEditable(block)"
            @save="data => saveBlock(block, data)"
            @edit-start="armLock(block)"
            @edit-end="why => onEditEnd(block, why)"
          />
          <QuoteBlock
            v-else-if="block.type === 'quote'"
            :block="block"
            :can-edit="blockEditable(block)"
            @save="data => saveBlock(block, data)"
            @edit-start="armLock(block)"
            @edit-end="why => onEditEnd(block, why)"
          />
          <!-- Bound exactly as the other four are since KOL-201. Until then
               `GalleryBlock` had no inline editor to open, so `@save` was
               bound to a component that emitted nothing and the gallery was
               the one block type that could be opened beside an open one. -->
          <GalleryBlock
            v-else-if="block.type === 'gallery'"
            :block="block"
            :can-edit="blockEditable(block)"
            @save="data => saveBlock(block, data)"
            @edit-start="armLock(block)"
            @edit-end="why => onEditEnd(block, why)"
          />
        </div>
      </template>
    </draggable>

    <!-- Add block -->
    <div v-if="canEdit && !editingBlockId" class="add-block-section">
      <div v-if="!showAddMenu" class="add-block-trigger" @click="showAddMenu = true">
        + Add block
      </div>
      <div v-else class="add-block-menu">
        <button
          v-for="type in BLOCK_TYPES"
          :key="type"
          class="block-type-btn"
          @click="addBlock(type)"
        >{{ BLOCK_TYPE_LABELS[type] }}</button>
        <button class="btn-sm" @click="showAddMenu = false">Cancel</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick } from 'vue';
import draggable from 'vuedraggable';
import TextBlock from './blocks/TextBlock.vue';
import TimelineEventBlock from './blocks/TimelineEventBlock.vue';
import TimelineView from './blocks/TimelineView.vue';
import AttributeBlock from './blocks/AttributeBlock.vue';
import QuoteBlock from './blocks/QuoteBlock.vue';
import GalleryBlock from './blocks/GalleryBlock.vue';
import { inlineEditLog } from '../lib/inlineEdit.js';

const BLOCK_TYPES = ['text', 'timeline_event', 'attribute', 'quote', 'gallery'];
const BLOCK_TYPE_LABELS = {
  text: 'Text',
  timeline_event: 'Timeline Event',
  attribute: 'Attribute',
  quote: 'Quote',
  gallery: 'Gallery',
};

const BLOCK_DEFAULTS = {
  text: { markdown: '' },
  timeline_event: { date: '', sortKey: 0, era: '', description: '', linkedEntryId: null },
  attribute: { label: '', value: '' },
  quote: { text: '', attribution: '' },
  gallery: { images: [] },
};

const props = defineProps({
  blocks: Array,
  /**
   * Whether this entity's blocks can be written at all: false for a viewer,
   * whose writes the server refuses with `403 NOT_WORKSPACE_EDITOR`, and for a
   * deleted entity's snapshot (KOL-150). It already gated the ✕ and
   * "+ Add block"; see `blockEditable` for the part it did not.
   */
  canEdit: Boolean,
  /**
   * The page's save for one block, as a function prop rather than an emit
   * (KOL-156): each block's own editor closes only if the write landed, and
   * only this handler knows whether it did. `@save-block="…"` on this
   * component still fills it in — the parent's template is unchanged — and it
   * resolves `true` when the entity was written. See lib/inlineEdit.js.
   */
  onSaveBlock: Function,
  /**
   * The page's save for a **reorder** (KOL-178), in the same function-prop
   * shape as `onSaveBlock` — `@reorder-blocks="…"` fills it in — so the panel
   * keeps its single chain to `WikiLayout.onEntityUpdated`.
   *
   * It takes the entity's **whole** `blocks` array with `order` renumbered
   * into the new sequence, not the one block that moved: `PUT /entities/:id`
   * replaces the array wholesale, and its `normalizeBlockOrder` **sorts by
   * `order`** before renumbering, so array position alone would be thrown
   * away. Resolves `true` when the entity was written; anything else means the
   * order on screen goes back to the server's.
   */
  onReorderBlocks: Function,
});
const emit = defineEmits(['delete-block', 'add-block']);

/**
 * The block whose inline editor is open, or `null` — the one-at-a-time lock.
 *
 * It is armed and released by the `edit-start`/`edit-end` events the four
 * inline block editors emit (KOL-166). Those listeners were bound on
 * `TextBlock` by KOL-156 and no block editor ever emitted either, so this ref
 * stayed `null` for the whole life of the component and all four gates that
 * read it — `blockEditable`, the per-block ✕, "+ Add block" and the
 * `.other-editing` dimming — were dead code: two editors could hold two drafts
 * of the same entity, and the second save overwrote the first.
 */
const editingBlockId = ref(null);
/**
 * How the light-tier log names the block holding the lock. `editingBlockId` is
 * only an id, and the release line has to be readable on its own; not reactive,
 * because nothing renders it.
 */
let lockLabel = '';
const showAddMenu = ref(false);
const isEditingTimeline = ref(false);

/** What `edit-end`'s reason means, for the log line that reports the release. */
const RELEASED_BY = {
  cancel: "Cancel in that block's editor",
  saved: "a save that landed, so that block's editor closed itself",
};

/**
 * One block's editor just opened: it takes the lock.
 *
 * Logged at `light` because a lock that sticks is indistinguishable from a
 * read-only entity — every pencil dead, no ✕, no "+ Add block" — and nothing
 * else on the page says which block is holding it.
 */
function armLock(block) {
  editingBlockId.value = block._id;
  lockLabel = `${block.type} block ${block._id}`;
  inlineEditLog('light', `one-at-a-time: ${lockLabel} took the edit lock — every other block's pencil, the per-block ✕, the drag handles and "+ Add block" are off until it releases (source: edit-start from that block's own editor)`);
}

/**
 * Releases the lock, if `blockId` is the block actually holding it. A release
 * from anything else is ignored: the editor that reports closing is the one
 * whose draft is gone, and only the holder's closing frees the other blocks.
 */
function releaseLock(blockId, why) {
  if (!editingBlockId.value || editingBlockId.value !== blockId) return;
  const held = lockLabel || `block ${blockId}`;
  editingBlockId.value = null;
  lockLabel = '';
  inlineEditLog('light', `one-at-a-time: ${held} released the edit lock — every pencil, the ✕, the drag handles and "+ Add block" are back (source: ${why})`);
}

/** A block editor reporting that it closed; `why` is `'cancel'` or `'saved'`. */
function onEditEnd(block, why) {
  releaseLock(block._id, RELEASED_BY[why] ?? `edit-end from that block's editor (${why ?? 'no reason given'})`);
}

/**
 * Whether one block's own editor may be opened. Two gates, and they say
 * different things: `canEdit` is whether this page may be written at all, and
 * the rest is the one-at-a-time rule that keeps every *other* block read-only
 * while one is open.
 *
 * Until KOL-150 each block was handed the second clause alone, so a list
 * mounted `can-edit="false"` still rendered a pencil on every block in it —
 * the parent flag reached the delete ✕ and the add menu and stopped there.
 * The second clause only started meaning anything in KOL-166, when the block
 * editors began emitting `edit-start`/`edit-end`: before that `editingBlockId`
 * was permanently `null`, so this read `props.canEdit && true`.
 */
const blockEditable = (block) =>
  props.canEdit && (!editingBlockId.value || editingBlockId.value === block._id);

const sorted = computed(() => [...(props.blocks ?? [])].sort((a, b) => a.order - b.order));
const timelineEvents = computed(() => sorted.value.filter(b => b.type === 'timeline_event'));
const nonTimelineBlocks = computed(() =>
  timelineEvents.value.length >= 2
    ? sorted.value.filter(b => b.type !== 'timeline_event')
    : sorted.value
);

/**
 * The blocks whose editors are on screen *with the lock's listeners bound* —
 * so the only blocks that can release the lock themselves.
 *
 * This is not every block of the entity (KOL-177). From two timeline events on,
 * the fold moves all of them out of the main list, and while it is collapsed
 * they render inside `TimelineView`, which has no editor and emits no
 * `edit-end`. In the fold's expanded sub-mode they are editors again and are
 * bound like the main list's, so the whole of `sorted` can hold the lock.
 */
const lockListenerBlocks = computed(() =>
  isEditingTimeline.value ? sorted.value : nonTimelineBlocks.value
);

/**
 * Passes one block's edited data up to the page and reports back whether the
 * entity was written — the block's own editor closes on nothing less (KOL-156).
 *
 * The one-at-a-time rule has to agree with that: a block whose editor is still
 * open because its save was refused is still the block being edited, so the
 * lock is released only when the write landed.
 */
async function saveBlock(block, newData) {
  const landed = (await props.onSaveBlock?.({ ...block, data: newData })) === true;
  // The editor emits `edit-end` for a landed save too, so this is the belt to
  // that braces — whichever arrives first releases, and `releaseLock` ignores
  // the second. It is kept because a block type that closed itself without
  // emitting would otherwise lock the whole list for good.
  if (landed) releaseLock(block._id, RELEASED_BY.saved);
  return landed;
}

// ─── Reordering (KOL-178) ────────────────────────────────────────────────────
// A drag in this list is a whole-`blocks` write, the same write the per-block
// save, the add and the delete already make. Three rules the rest of the code
// dictates:
//
//   - the new sequence travels as distinct `order` values, because the server's
//     `normalizeBlockOrder` sorts by `order` before renumbering and would
//     otherwise discard array position entirely;
//   - the folded timeline is one row in this list, not a run of draggable ones:
//     its events keep their stored slots, so their relative order survives a
//     drag of the blocks around them untouched;
//   - a refused write puts the order on screen back to the server's, because
//     KOL-156's rule for this panel is that the screen shows what landed.

/** How a reorder names itself in the light-tier log, per input device. */
const DRAG_SOURCE = "a drag in the detail panel's block list";
const keySource = (key) => `the ${key} key on that block's move handle in the detail panel's block list`;

/** The tooltip on the handle; the accessible name is `handleName` instead. */
const HANDLE_TITLE = 'Drag to reorder, or move with the arrow keys';

/**
 * The ids of the blocks in the order the user just dragged them into, or
 * `null` to follow the server's order from `props.blocks`.
 *
 * Ids rather than the block objects: a live-sync refetch of the open entity
 * replaces `props.blocks` under this component, and holding the old objects
 * would paint a stale copy of someone else's edit.
 */
const pendingOrder = ref(null);
/** Why the order on screen went back to the server's, or `''`. */
const reorderError = ref('');
/** True while a reorder write is in flight, so a second drop cannot race it. */
const savingOrder = ref(false);

/**
 * What the draggable list shows, and where a drop arrives.
 *
 * The getter honours a dragged sequence only while it still describes this
 * list exactly. A refetch that added or removed a block makes the sequence
 * meaningless, and the server's order is then the one to show.
 */
const draggableBlocks = computed({
  get() {
    const wanted = pendingOrder.value;
    const live = nonTimelineBlocks.value;
    if (!wanted) return live;
    const byId = new Map(live.map(b => [b._id, b]));
    if (wanted.length !== live.length || wanted.some(id => !byId.has(id))) return live;
    return wanted.map(id => byId.get(id));
  },
  set(sequence) {
    applyReorder(sequence);
  },
});

/**
 * Whether a drag handle is on screen at all. The same two gates as the ✕ and
 * "+ Add block", plus the obvious one: a single row has nothing to reorder.
 */
const canReorder = computed(() =>
  props.canEdit && !editingBlockId.value && nonTimelineBlocks.value.length > 1
);

/** What Sortable is told. A write in flight owns the order until it settles. */
const reorderDisabled = computed(() => !canReorder.value || savingOrder.value);

/**
 * The entity's whole `blocks` array with `order` renumbered so that sorting by
 * `order` reproduces `sequence` — and so that every block *not* in `sequence`
 * keeps the slot it already had.
 *
 * That second half is what keeps the collapsed timeline's events in their
 * relative order: while the fold is up they are not in the draggable list, so
 * their slots are simply not reassigned. Returns `null` if `sequence` no
 * longer matches this entity's blocks, which means a refetch landed under the
 * drag and there is nothing safe to write.
 */
function blocksAfterReorder(sequence) {
  const stored = sorted.value;
  const moving = new Set(sequence.map(b => b._id));
  const slots = [];
  stored.forEach((block, i) => { if (moving.has(block._id)) slots.push(i); });
  if (slots.length !== sequence.length) return null;
  const next = stored.map((block, i) => ({ ...block, order: i }));
  slots.forEach((slot, i) => { next[slot] = { ...sequence[i], order: slot }; });
  return next;
}

/**
 * Which block the drop moved, for the log: the one whose position changed
 * most. Sortable moves exactly one element, and naming it is the difference
 * between a line a reader can act on and one that only says "the order
 * changed".
 */
function describeMove(before, after) {
  const moves = after.map((block, to) => ({
    block,
    to,
    from: before.findIndex(b => b._id === block._id),
  })).filter(m => m.from !== -1);
  if (!moves.length) return null;
  const moved = moves.reduce((best, m) =>
    Math.abs(m.to - m.from) > Math.abs(best.to - best.from) ? m : best);
  return moved.from === moved.to ? null : moved;
}

/** `b1:0 b2:1 …` — the sequence as written, without any of the block content. */
const orderSummary = (blocks) => blocks.map(b => `${b._id}:${b.order}`).join(' ');

/**
 * A drop in the block list: paint the new order, write the whole array, and
 * keep whichever of the two the server agreed to.
 */
async function applyReorder(sequence, source = DRAG_SOURCE) {
  if (savingOrder.value || !canReorder.value) {
    // Silent until KOL-187: a drop Sortable had already refused to start was
    // the only way here. A key press is not refused before it arrives, so the
    // press that did nothing now says why it did nothing.
    inlineEditLog('light', `reorder: nothing written — ${savingOrder.value
      ? 'a reorder write is already in flight, and two whole-array writes at once are two answers to the same question'
      : 'this list cannot be reordered: the entity is read-only, an inline editor holds the edit lock, or there is only one block in it'} (source: ${source})`);
    return false;
  }

  const before = draggableBlocks.value;
  const moved = describeMove(before, sequence);
  const payload = blocksAfterReorder(sequence);
  if (!payload || !moved) {
    inlineEditLog('light', `reorder: nothing written — ${moved ? "this entity's blocks changed under the move, so the sequence no longer describes them" : 'the move left the order exactly as it was'} (source: ${source})`);
    return false;
  }

  // Paint it before the write: the panel shows what the user did, and a
  // refusal below is what takes it back.
  pendingOrder.value = sequence.map(b => b._id);
  reorderError.value = '';
  savingOrder.value = true;

  announce(`Moved ${blockTypeName(moved.block.type)} block to position ${moved.to + 1} of ${before.length}.`);

  inlineEditLog('light', `reorder: ${moved.block.type} block ${moved.block._id} moved from position ${moved.from} to ${moved.to} — writing all ${payload.length} block(s) of this entity with order renumbered into the new sequence (source: ${source})`);
  inlineEditLog('normal', `reorder: sending ${orderSummary(payload)}`);
  inlineEditLog('verbose', `reorder: payload as sent ${JSON.stringify(payload)}`);

  let landed = false;
  let threw = null;
  try {
    landed = (await props.onReorderBlocks?.(payload)) === true;
  } catch (err) {
    // The page is meant to report a refusal rather than throw it, as
    // lib/inlineEdit.js describes — but a handler that threw wrote nothing
    // either, and the order on screen must not keep a write that did not land.
    threw = err;
  } finally {
    savingOrder.value = false;
  }

  // Either way the dragged sequence stops overriding the props: a write that
  // landed comes back from the server as the new `props.blocks`, and a refused
  // one leaves the stored order to show.
  pendingOrder.value = null;

  if (landed) {
    inlineEditLog('light', 'reorder: saved — the list shows the order that landed (source: the page reported the write landed)');
    return true;
  }
  reorderError.value = 'That new order was not saved, so these blocks are back in the order the server has. The “Not saved” notice says why.';
  // The notice above is on screen for anyone reading it; the live region is
  // the only thing that reaches a reader who heard the move announced and
  // would otherwise be told nothing when it was taken back.
  announce(`Not saved: ${blockTypeName(moved.block.type)} block is back at position ${moved.from + 1} of ${before.length}, the order the server has.`);
  inlineEditLog('light', `reorder: not saved — the list is back in the order the server has (source: ${threw
    ? `the rejected promise from this move; the page's save handler threw "${threw?.message ?? threw}"`
    : 'the page reported the write did not land; see ENTITY_WRITE_LOG_LEVEL for which refusal it was'})`);
  return false;
}

// ─── Keyboard reordering (KOL-187) ───────────────────────────────────────────
// KOL-178 left the accessibility half open: the handle was a bare
// `<span class="drag-handle">⠿</span>`, so it took no focus, carried no name
// and answered no key. A keyboard or screen-reader user could write a block,
// edit it and delete it and never move it, and nothing announced that the row
// could be moved at all.
//
// The write is the one that already exists. An arrow press builds the sequence
// a drop would have produced and hands it to `applyReorder` — so the
// whole-`blocks` payload, the `canReorder` gate, the in-flight lock, the
// refetch-landed-under-the-move check and KOL-156's put-it-back-on-a-refusal
// all hold unchanged, and a keyboard move is indistinguishable from a drag to
// the server. Nothing is registered in `useKeyboardShortcuts`: that map owns
// the app's *global* keys, and a binding that only fires while one handle has
// focus is not one — it would also appear in the `?` cheatsheet as a key that
// does nothing from anywhere else on the page.

/** What the handle's accessible name calls a block: 'quote', 'timeline event'. */
const blockTypeName = (type) => (BLOCK_TYPE_LABELS[type] ?? type).toLowerCase();

/**
 * The handle's accessible name. It says both halves of what a move needs: which
 * block this handle moves, and where that block currently is — "Move quote
 * block, 2 of 5" — because the position is the only feedback a non-visual user
 * has that the last press did anything.
 */
const handleName = (block, index) =>
  `Move ${blockTypeName(block.type)} block, ${index + 1} of ${draggableBlocks.value.length}`;

/** What the live region says; empty until the first move. */
const reorderStatus = ref('');
const announce = (message) => { reorderStatus.value = message; };

/**
 * The handle elements by block id, so a move can put focus back on the handle
 * it moved. Not a ref: nothing renders this, and a reactive Map here would
 * re-run the render that writes it.
 */
const handleEls = new Map();
function registerHandle(id, el) {
  if (el) handleEls.set(id, el);
  else handleEls.delete(id);
}
function focusHandle(id) {
  handleEls.get(id)?.focus?.();
}

/**
 * An arrow key on a block's move handle: one slot per press, through the same
 * setter a drop goes through.
 *
 * Focus is put back on the handle after each repaint. Vue reuses the keyed
 * element and re-inserts it, and re-inserting a focused element drops focus to
 * the body — so without this the *second* press of a run would have nothing
 * focused to fire from, and walking a block down a list would take one press
 * and a re-tab per slot.
 */
async function moveByKey(block, delta, keyName) {
  const source = keySource(keyName);
  const current = draggableBlocks.value;
  const from = current.findIndex(b => b._id === block._id);
  const to = from + delta;

  if (from === -1 || to < 0 || to >= current.length) {
    const why = from === -1
      ? 'that block is no longer in this list'
      : `that block is already ${delta < 0 ? 'first' : 'last'} in this list`;
    if (from !== -1) {
      announce(`${blockTypeName(block.type)} block is already ${delta < 0 ? 'first' : 'last'} of ${current.length}; nothing moved.`);
    }
    inlineEditLog('light', `reorder: nothing written — ${why} (source: ${source})`);
    return;
  }

  const sequence = [...current];
  const [moving] = sequence.splice(from, 1);
  sequence.splice(to, 0, moving);

  // `applyReorder` paints the new order synchronously and only then awaits the
  // write, so focus is restored twice: once over the optimistic paint, and
  // again over whatever the answer did to it — a landed write arrives as new
  // props, a refused one puts the old order back.
  const settled = applyReorder(sequence, source);
  await nextTick();
  focusHandle(block._id);
  await settled;
  await nextTick();
  focusHandle(block._id);
}

/**
 * New blocks under this component — a live-sync refetch of the open entity, a
 * write of any kind landing, or the panel moving to another entity — are the
 * server's word on the order, so a dragged sequence and the message explaining
 * a refused one both stop applying.
 *
 * A refusal does *not* come through here: it changes nothing about
 * `props.blocks`, which is exactly why the message it leaves behind survives.
 */
watch(() => props.blocks, () => {
  pendingOrder.value = null;
  reorderError.value = '';
});

/**
 * A lock whose block is no longer on screen can never be released by that
 * block — it is unmounted, so it emits nothing — and a stuck lock reads as a
 * read-only entity: every pencil dead, no per-block ✕, no "+ Add block", and
 * no way out of it but navigating away.
 *
 * Two different events leave a holder unmounted, so this watches the list that
 * carries the lock's listeners rather than every block of the entity (KOL-177):
 *
 *   - the block left the entity. `BlockList` is mounted without a key, so
 *     moving the detail panel to another entity replaces `blocks` under a live
 *     instance; a block removed from the list is the same shape of event.
 *   - the block is still in `blocks`, but the timeline fold took it off screen:
 *     a second timeline event arrived — another actor's, through a live-sync
 *     refetch of the open entity — so every timeline event moved into the
 *     collapsed `TimelineView`, or the expanded sub-mode was closed with Done.
 *
 * Guarding on `sorted` caught only the first. It still found a folded-away
 * holder among the entity's blocks and returned early, which is how an entity
 * with one timeline event and an open editor went fully read-only the moment
 * someone else added a second.
 */
watch(lockListenerBlocks, (blocks) => {
  const held = editingBlockId.value;
  if (!held || blocks.some(b => b._id === held)) return;
  releaseLock(held, sorted.value.some(b => b._id === held)
    ? 'the timeline fold took the block holding it off screen — its events render inside the collapsed timeline, which has no editor to close'
    : 'the block holding it is no longer in this list — the panel moved to another entity, or that block was removed');
});

/**
 * A new block's data, copied out of `BLOCK_DEFAULTS`. A shallow spread is not
 * a copy of `BLOCK_DEFAULTS.gallery`: its `images` array would be shared by
 * every gallery block this menu creates (KOL-148, where the same aliasing in
 * EntityEditor made two galleries show each other's rows). Nothing on this
 * path edits rows in place today — the block is emitted straight to a save —
 * but anything that did would write them into both blocks.
 */
function freshBlockData(type) {
  const data = { ...BLOCK_DEFAULTS[type] };
  if (type === 'gallery') data.images = [];
  return data;
}

function addBlock(type) {
  const newBlock = {
    type,
    order: (props.blocks?.length ?? 0),
    data: freshBlockData(type),
  };
  emit('add-block', newBlock);
  showAddMenu.value = false;
}
</script>

<style scoped>
.block-list {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.block-wrap {
  position: relative;
  transition: opacity 0.1s;
  padding: 14px 0;
  border-bottom: 1px solid #1a1a1a;
}
.block-wrap.other-editing { opacity: 0.4; pointer-events: none; }

.block-delete-btn {
  position: absolute;
  top: 14px;
  right: 0;
  background: none;
  border: none;
  color: #333;
  cursor: pointer;
  font-size: 11px;
  z-index: 1;
  padding: 2px 4px;
  border-radius: 4px;
  transition: color 0.1s;
}
.block-wrap:hover .block-delete-btn { color: #e07070; }

/* In the gutter `.blocks-section` already reserves (24px of padding), so the
   handle costs the blocks no width and shifts nothing when it appears. */
.drag-handle {
  position: absolute;
  top: 14px;
  left: -18px;
  /* It is a <button> since KOL-187; these four keep it looking like the span
     it replaced rather than a browser-chrome button. */
  background: none;
  border: none;
  padding: 0;
  font-family: inherit;
  color: #2d2d2d;
  cursor: grab;
  font-size: 14px;
  line-height: 1;
  user-select: none;
  touch-action: none;
  z-index: 1;
  transition: color 0.1s;
}
.block-wrap:hover .drag-handle { color: #777; }
.drag-handle:active { cursor: grabbing; }
/* The handle is near-invisible until the row is hovered, which a keyboard user
   never does: focus has to light it the way hover does, and show where it is. */
.drag-handle:focus-visible {
  color: #e0e0e0;
  outline: 1px solid #777;
  outline-offset: 3px;
  border-radius: 3px;
}

/* The live region carries the move for a screen reader only; `display: none`
   and `visibility: hidden` would take it out of the accessibility tree with
   the layout, so it is clipped instead. */
.reorder-status {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.drag-ghost { opacity: 0.4; }

.reorder-error {
  font-size: 13px;
  color: #c66;
  margin: 12px 0 0;
}

.timeline-edit-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0 6px;
  border-bottom: 1px solid #1e1e1e;
  margin-bottom: 4px;
}

.add-block-section {
  padding: 14px 0 16px;
}

.add-block-trigger {
  font-size: 12px;
  color: #333;
  cursor: pointer;
  padding: 6px 0;
  transition: color 0.1s;
}
.add-block-trigger:hover { color: #777; }

.add-block-menu {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 0;
}

.block-type-btn {
  font-size: 11px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid #333;
  background: #1a1a1a;
  color: #888;
  cursor: pointer;
  transition: all 0.1s;
}
.block-type-btn:hover { color: #e0e0e0; border-color: #555; }
</style>
