<template>
  <div class="block quote-block">
    <div class="block-toolbar">
      <span class="block-type-label">Quote</span>
      <button v-if="!isEditing && canEdit" class="icon-btn" @click="startEdit"><PencilIcon /></button>
    </div>

    <div v-if="!isEditing" class="quote-view">
      <blockquote class="quote-text">{{ block.data.text }}</blockquote>
      <div v-if="block.data.attribution" class="quote-attr">— {{ block.data.attribution }}</div>
    </div>

    <div v-else class="block-edit">
      <textarea v-model="draftText" class="block-textarea" rows="4" placeholder="Quote text…" />
      <input v-model="draftAttr" class="input" placeholder="Attribution (optional)" style="margin-top:6px" />
      <div class="block-edit-actions">
        <button class="btn-sm" @click="cancel">Cancel</button>
        <button class="btn-sm primary" :disabled="isSaving" @click="save">
          <span v-if="isSaving" class="spinner" /><span v-else>Save</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import PencilIcon from '../icons/PencilIcon.vue';
import { commitInlineEdit } from '../../lib/inlineEdit.js';

const props = defineProps({
  block: Object,
  canEdit: Boolean,
  /**
   * The page's save for this block, as a function prop rather than an emit
   * (KOL-156): this editor may only close if the write actually landed, and
   * `emit` returns no handler result to tell it. `@save="…"` on this component
   * still fills it in. Resolves `true` when the entity was written; anything
   * else leaves the editor open with the draft. See lib/inlineEdit.js.
   */
  onSave: Function,
});

/**
 * Tells the list which block is being edited, so it can hold the one-at-a-time
 * rule (KOL-166): `edit-start` when this editor opens, `edit-end` when it
 * closes, with `'cancel'` or `'saved'` for *why* it closed so the lock's log
 * can name what released it. A refused save does **not** close this editor
 * (KOL-156), so it must not emit `edit-end` either — this is still the block
 * being edited, and it is still holding a draft. See `BlockList.vue`.
 */
const emit = defineEmits(['edit-start', 'edit-end']);

const isEditing = ref(false);
const isSaving = ref(false);
const draftText = ref('');
const draftAttr = ref('');

function startEdit() {
  draftText.value = props.block.data.text ?? '';
  draftAttr.value = props.block.data.attribution ?? '';
  isEditing.value = true;
  emit('edit-start');
}
function cancel() {
  isEditing.value = false;
  emit('edit-end', 'cancel');
}
async function save() {
  isSaving.value = true;
  try {
    // Only a write that landed closes this editor: a refused save keeps the
    // fields and what was typed into them (KOL-156), and keeps the
    // one-at-a-time lock, since this is still the block being edited.
    const landed = await commitInlineEdit(props.onSave, { text: draftText.value, attribution: draftAttr.value }, `quote block ${props.block?._id ?? '(unsaved)'}`);
    if (landed) {
      isEditing.value = false;
      emit('edit-end', 'saved');
    }
  } finally { isSaving.value = false; }
}
</script>

<style scoped>
.quote-view { display: flex; flex-direction: column; gap: 6px; }
.quote-text {
  border-left: 3px solid #444; padding-left: 14px;
  font-size: 14px; color: #aaa; line-height: 1.7; font-style: italic;
}
.quote-attr { font-size: 12px; color: #555; padding-left: 17px; }
.block-textarea {
  width: 100%; background: #0e0e0e; border: 1px solid #333; border-radius: 7px;
  color: #e0e0e0; font-family: inherit; font-size: 13px; line-height: 1.7;
  padding: 8px 10px; resize: vertical;
}
.block-textarea:focus { outline: none; border-color: #555; }
</style>
