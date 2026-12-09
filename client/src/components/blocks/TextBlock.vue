<template>
  <div class="block text-block">
    <div class="block-toolbar">
      <span class="block-type-label">Text</span>
      <button v-if="!isEditing && canEdit" class="icon-btn" @click="startEdit"><PencilIcon /></button>
    </div>

    <!-- View mode -->
    <div
      v-if="!isEditing"
      class="markdown-body"
      v-html="renderedMarkdown"
      @click="handleClick"
    />

    <!-- Edit mode -->
    <div v-else class="block-edit">
      <textarea v-model="draft" class="block-textarea" rows="8" />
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
import { ref, computed, inject } from 'vue';
import PencilIcon from '../icons/PencilIcon.vue';
import { renderMarkdown, escapeHtml } from '../../lib/markdown.js';
import { commitInlineEdit } from '../../lib/inlineEdit.js';

const props = defineProps({
  block: Object,
  canEdit: Boolean,
  /**
   * The page's save for this block, as a function prop rather than an emit
   * (KOL-156): this editor may only close if the write actually landed, and
   * `emit` returns no handler result to tell it. `@save="…"` on this component
   * still fills it in — the parent's template is unchanged. Resolves `true`
   * when the entity was written; anything else leaves the editor open with the
   * draft. See lib/inlineEdit.js.
   */
  onSave: Function,
});

/**
 * Tells the list which block is being edited, so it can hold the one-at-a-time
 * rule (KOL-166): `edit-start` when this editor opens, `edit-end` when it
 * closes, with `'cancel'` or `'saved'` for *why* it closed so the lock's log
 * can name what released it. `BlockList` has bound both since KOL-156 and no
 * block editor emitted either, so the rule — every other block read-only, no
 * per-block ✕, no "+ Add block" while one editor is open — never engaged.
 *
 * The pairing is the whole contract: a refused save does **not** close this
 * editor (KOL-156), so it must not emit `edit-end` either, or the list would
 * hand the pencil back to every other block while this one still holds a draft.
 */
const emit = defineEmits(['edit-start', 'edit-end']);

const entities = inject('entities', ref([]));
const followLink = inject('followLink', () => {});

const isEditing = ref(false);
const isSaving = ref(false);
const draft = ref('');

/**
 * Turns `[[Title]]` into the span `handleClick` reads.
 *
 * Every interpolated value is escaped (KOL-176). This used to drop the raw
 * title straight into `class`, `data-wiki-title` and the span's text, and the
 * `[^\]]+` the title is captured by admits a double quote — so
 * `[[a" onmouseover="…]]` closed the attribute and opened one of its own,
 * which `marked` passed through untouched and `v-html` then executed. The
 * title is a user's text, not markup, and is rendered as text.
 */
function processWikiLinks(text) {
  return text.replace(/\[\[([^\]]+)\]\]/g, (_, title) => {
    const entity = entities.value?.find(e => e.title.toLowerCase() === title.toLowerCase());
    const cls = entity ? 'wiki-link' : 'wiki-link wiki-link--dangling';
    const id = entity?._id ?? '';
    return `<span class="${escapeHtml(cls)}" data-wiki-id="${escapeHtml(id)}" data-wiki-title="${escapeHtml(title)}">${escapeHtml(title)}</span>`;
  });
}

/**
 * Parsed *and sanitized* — see lib/markdown.js. `marked` has no `sanitize`
 * option any more, so without that pass the stored markdown's raw HTML reached
 * `v-html` verbatim, and a block written by another member of the workspace,
 * by the generator from a pasted document, or by an import ran script in the
 * reader's session (KOL-176).
 */
const renderedMarkdown = computed(() => {
  const processed = processWikiLinks(props.block.data.markdown ?? '');
  return renderMarkdown(processed, { source: `text block ${props.block?._id ?? '(unsaved)'}` });
});

function handleClick(e) {
  const el = e.target.closest('[data-wiki-id]');
  if (!el) return;
  const id = el.dataset.wikiId;
  const title = el.dataset.wikiTitle;
  if (id) followLink(id, title);
}

function cancel() {
  isEditing.value = false;
  emit('edit-end', 'cancel');
}

async function save() {
  isSaving.value = true;
  try {
    const landed = await commitInlineEdit(
      props.onSave,
      { ...props.block.data, markdown: draft.value },
      `text block ${props.block?._id ?? '(unsaved)'}`,
    );
    // Only a write that landed closes this editor: a refused save keeps the
    // textarea and the markdown in it, which is the only copy there is — and
    // keeps the one-at-a-time lock with it, since this is still the block
    // being edited.
    if (landed) {
      isEditing.value = false;
      emit('edit-end', 'saved');
    }
  } finally {
    isSaving.value = false;
  }
}

// Populate draft when entering edit mode
function startEdit() {
  draft.value = props.block.data.markdown ?? '';
  isEditing.value = true;
  emit('edit-start');
}
</script>

<style scoped>
.text-block { }

/* Markdown output — :deep needed because v-html content is not scoped */
.markdown-body :deep(p) { margin-bottom: 0.75em; line-height: 1.7; font-size: 14px; color: #ccc; }
.markdown-body :deep(p:last-child) { margin-bottom: 0; }
.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3) { color: #e0e0e0; margin-bottom: 0.5em; margin-top: 1em; }
.markdown-body :deep(strong) { color: #e0e0e0; }
.markdown-body :deep(code) {
  background: #1e1e1e; border-radius: 4px; padding: 1px 5px;
  font-size: 12px; color: #c8c8c8;
}
.markdown-body :deep(pre) {
  background: #1e1e1e; border-radius: 7px; padding: 12px;
  overflow-x: auto; margin-bottom: 0.75em;
}
.markdown-body :deep(ul), .markdown-body :deep(ol) {
  padding-left: 1.5em; margin-bottom: 0.75em; font-size: 14px; color: #ccc;
}
.markdown-body :deep(blockquote) {
  border-left: 3px solid #333; padding-left: 12px; color: #777; margin-bottom: 0.75em;
}

/* Wiki links */
.markdown-body :deep(.wiki-link) {
  color: #7ab4f5; cursor: pointer; border-bottom: 1px solid transparent;
  transition: border-color 0.1s;
}
.markdown-body :deep(.wiki-link:hover) { border-bottom-color: #7ab4f5; }
.markdown-body :deep(.wiki-link--dangling) { color: #f5a07a; }

.block-textarea {
  width: 100%; background: #0e0e0e; border: 1px solid #333; border-radius: 7px;
  color: #e0e0e0; font-family: inherit; font-size: 13px; line-height: 1.7;
  padding: 8px 10px; resize: vertical;
}
.block-textarea:focus { outline: none; border-color: #555; }
</style>
