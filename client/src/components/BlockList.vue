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

    <template v-for="block in nonTimelineBlocks" :key="block._id">
      <div class="block-wrap" :class="{ 'other-editing': editingBlockId && editingBlockId !== block._id }">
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
        <!-- GalleryBlock has no inline editor to open, so it takes no lock
             listeners: it renders its rows and reads `canEdit`. -->
        <GalleryBlock
          v-else-if="block.type === 'gallery'"
          :block="block"
          :can-edit="blockEditable(block)"
          @save="data => saveBlock(block, data)"
        />
      </div>
    </template>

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
import { ref, computed, watch } from 'vue';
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
  inlineEditLog('light', `one-at-a-time: ${lockLabel} took the edit lock — every other block's pencil, the per-block ✕ and "+ Add block" are off until it releases (source: edit-start from that block's own editor)`);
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
  inlineEditLog('light', `one-at-a-time: ${held} released the edit lock — every pencil, the ✕ and "+ Add block" are back (source: ${why})`);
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
