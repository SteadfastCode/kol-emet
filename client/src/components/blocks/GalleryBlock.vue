<template>
  <div class="block gallery-block">
    <div class="block-toolbar">
      <span class="block-type-label">Gallery</span>
      <button v-if="!isEditing && canEdit" class="icon-btn" @click="startEdit"><PencilIcon /></button>
    </div>

    <template v-if="!isEditing">
      <div v-if="!images.length" class="gallery-empty">No images yet.</div>

      <div v-else class="gallery-grid">
        <figure v-for="image in images" :key="image.key" class="gallery-item">
          <img
            v-if="!failed.has(image.key)"
            class="gallery-img"
            :src="image.url"
            :alt="image.alt"
            loading="lazy"
            referrerpolicy="no-referrer"
            @error="onError(image)"
          />
          <!-- A URL someone pasted can die, and the host is the only actionable
               thing we know about it: "imgur.com did not serve this" tells the
               owner where to look, a broken-image glyph tells them nothing. -->
          <div v-else class="gallery-failed" data-test="gallery-failed">
            This image did not load from {{ image.host }}.
          </div>
          <figcaption v-if="image.caption" class="gallery-caption">{{ image.caption }}</figcaption>
        </figure>
      </div>
    </template>

    <!-- Edit mode: the same URL + caption rows the whole-entity editor has, in
         the panel the gallery is read in. -->
    <div v-else class="block-edit">
      <p v-if="blockError" class="gallery-block-error" role="alert" data-test="gallery-block-error">{{ blockError }}</p>

      <div v-if="!draftRows.length" class="gallery-empty">No images yet.</div>

      <div v-for="(row, i) in draftRows" :key="row.key" class="gallery-row-group">
        <div class="gallery-row">
          <input
            v-model="row.url"
            class="input"
            type="url"
            inputmode="url"
            placeholder="Image URL (https://…)"
            :aria-label="`Image ${i + 1} URL`"
            style="flex:3"
          />
          <input
            v-model="row.caption"
            class="input"
            placeholder="Caption (optional)"
            :aria-label="`Image ${i + 1} caption`"
            style="flex:2"
          />
          <button
            class="icon-btn small danger"
            title="Remove image"
            :aria-label="`Remove image ${i + 1}`"
            @click="removeRow(i)"
          >✕</button>
        </div>
        <p v-if="rowErrors[i]" class="gallery-row-error" role="alert" data-test="gallery-row-error">{{ rowErrors[i] }}</p>
      </div>

      <button class="btn-sm add-image-btn" @click="addRow">+ Add image</button>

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
/**
 * The gallery block (KOL-142 for the reader, KOL-201 for the editor). A
 * gallery holds images the user hosts somewhere already — `data.images` is
 * `[{ url, caption }]`, and there is no upload path here.
 *
 * Until KOL-201 this component declared `canEdit` and never read it: the
 * gallery was the one block type with no inline editor, so adding, captioning
 * or dropping an image meant leaving the panel for the whole-entity editor,
 * which rewrites the entity's entire `blocks` array — the round trip KOL-178
 * removed for reordering and KOL-186 removed for questions. It now opens in
 * place like every other block, and joins the one-at-a-time lock (KOL-166)
 * instead of being the one block that can be opened beside an open one.
 *
 * Three things about the reader are deliberate:
 *
 *   - `referrerpolicy="no-referrer"` on every image. These are third-party
 *     hosts, and a Referer header would tell each one which wiki page — and so
 *     which workspace — is being read. A wiki must not leak its own URLs to
 *     whoever hosts a picture in it.
 *   - `loading="lazy"`, because a gallery is below the fold of an entity far
 *     more often than not.
 *   - the scheme is checked here too, even though the server refuses anything
 *     but http/https on write (models/Entity.js, blockDataError). Rows written
 *     before that validation existed are still in people's workspaces, and the
 *     reader does not get to assume its data was validated.
 *
 * `img-src` is not constrained by any CSP this app ships; a gallery URL is
 * fetched by the browser from whatever host it names.
 *
 * The editor checks a row against those same server rules *before* sending it,
 * through `lib/galleryRows.js` — the one helper the whole-entity editor uses
 * too, so the two row lists cannot drift apart. A row it refuses is named
 * beside itself and nothing is sent.
 *
 * ─── Tiered debug logging ───────────────────────────────────────────────────
 * localStorage.GALLERY_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — every image this block will not render and why it was dropped —
 *             a load that failed (naming the URL and host that failed it) and
 *             a row rejected before render (naming the row and its scheme) —
 *             plus every save this editor refused to send and the row that
 *             refused it (see lib/galleryRows.js).
 *             A gallery that silently shows four of five images leaves no
 *             other trace: nothing errors, the page just looks thin.
 *   normal  — light, plus what each render decided: how many rows the block
 *             carried and how many survived, and the rows a passing save sends
 *   verbose — normal, plus every surviving URL in order
 */
import { computed, ref } from 'vue';
import PencilIcon from '../icons/PencilIcon.vue';
import { commitInlineEdit } from '../../lib/inlineEdit.js';
import {
  checkGalleryRows,
  galleryLog as log,
  logGalleryAccepted,
  logGalleryRefusal,
} from '../../lib/galleryRows.js';

const props = defineProps({
  block: Object,
  canEdit: Boolean,
  /**
   * The page's save for this block, as a function prop rather than an emit
   * (KOL-156): this editor may only close if the write actually landed, and
   * `emit` returns no handler result to tell it. `@save="…"` on this component
   * still fills it in. Resolves `true` when the entity was written; anything
   * else leaves the editor open with the rows that were typed. See
   * lib/inlineEdit.js.
   */
  onSave: Function,
});

/**
 * Tells the list which block is being edited, so it can hold the one-at-a-time
 * rule (KOL-166): `edit-start` when this editor opens, `edit-end` when it
 * closes, with `'cancel'` or `'saved'` for *why* it closed so the lock's log
 * can name what released it. A refused save does **not** close this editor
 * (KOL-156), so it must not emit `edit-end` either — this is still the block
 * being edited, and it is still holding its rows. See `BlockList.vue`.
 */
const emit = defineEmits(['edit-start', 'edit-end']);

const failed = ref(new Set());

/** The host of a URL, for a message about an image that will not load. */
function hostOf(url) {
  try { return new URL(url).host || 'an unnamed host'; } catch { return 'an unreadable address'; }
}

const images = computed(() => {
  const rows = Array.isArray(props.block?.data?.images) ? props.block.data.images : [];
  const out = [];

  rows.forEach((row, i) => {
    const url = typeof row?.url === 'string' ? row.url.trim() : '';
    if (!url) {
      log('light', `dropped images[${i}]: no url (source: block ${props.block?._id ?? 'unsaved'})`);
      return;
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      log('light', `dropped images[${i}]: ${url} is not a URL (source: block ${props.block?._id ?? 'unsaved'})`);
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      log('light', `dropped images[${i}]: scheme ${parsed.protocol} is not http/https (source: block ${props.block?._id ?? 'unsaved'})`);
      return;
    }

    const caption = typeof row.caption === 'string' ? row.caption.trim() : '';
    out.push({
      // Keyed by position AND url so replacing a dead URL in the editor clears
      // the failure recorded against the old one.
      key: `${i}:${url}`,
      url,
      caption,
      host: parsed.host,
      // Caption-derived: the caption is the only description of the picture
      // anyone wrote. With none, the alt stays empty, which marks the image
      // decorative rather than reading a URL aloud to a screen reader.
      alt: caption,
    });
  });

  log('normal', `block ${props.block?._id ?? 'unsaved'}: ${rows.length} row(s) carried, ${out.length} rendered`);
  log('verbose', `block ${props.block?._id ?? 'unsaved'} urls: ${out.map(o => o.url).join(', ') || '(none)'}`);
  return out;
});

function onError(image) {
  log('light', `load failed for ${image.url} (source: img error event from ${image.host})`);
  failed.value = new Set(failed.value).add(image.key);
}

/* ── Edit mode (KOL-201) ─────────────────────────────────────────────────── */

const isEditing = ref(false);
const isSaving = ref(false);

/**
 * The rows being edited — this component's own objects, never the block's.
 * Editing `props.block.data.images` in place would paint an unsaved row as
 * though it had landed, and leave it on screen after Cancel.
 *
 * Each carries a `key` from a counter rather than its index, so removing a row
 * does not hand its input element (and the text in it) to the row below.
 */
const draftRows = ref([]);
let rowKey = 0;

/**
 * Whether Save has been pressed on these rows yet. Nothing is marked wrong
 * before then: every URL is invalid halfway through being typed, and a field
 * that complains while it is being filled in reads as broken.
 *
 * After a refusal the messages *do* follow the typing, so fixing the row the
 * message names clears it without pressing Save again to find out.
 */
const attempted = ref(false);

const check = computed(() => checkGalleryRows(draftRows.value));
const rowErrors = computed(() => (attempted.value ? check.value.rowErrors : []));
const blockError = computed(() => (attempted.value ? check.value.blockError : ''));

function startEdit() {
  const stored = Array.isArray(props.block?.data?.images) ? props.block.data.images : [];
  draftRows.value = stored.map((row) => ({
    key: ++rowKey,
    url: typeof row?.url === 'string' ? row.url : '',
    caption: typeof row?.caption === 'string' ? row.caption : '',
  }));
  attempted.value = false;
  isEditing.value = true;
  emit('edit-start');
}

function addRow() {
  draftRows.value.push({ key: ++rowKey, url: '', caption: '' });
}

function removeRow(index) {
  draftRows.value.splice(index, 1);
}

function cancel() {
  isEditing.value = false;
  emit('edit-end', 'cancel');
}

async function save() {
  attempted.value = true;
  const checked = check.value;
  if (!checked.ok) {
    // Refused here, so no request is made: the server would answer this with a
    // 400 naming the block rather than the row, and the toast for it would be
    // the only thing on screen. See lib/galleryRows.js.
    logGalleryRefusal(checked, `the gallery block's inline editor (block ${props.block?._id ?? 'unsaved'})`);
    return;
  }
  logGalleryAccepted(checked, `the gallery block's inline editor (block ${props.block?._id ?? 'unsaved'})`);

  isSaving.value = true;
  try {
    // Only a write that landed closes this editor: a refused save keeps the
    // rows and what was typed into them (KOL-156), and keeps the one-at-a-time
    // lock, since this is still the block being edited.
    const landed = await commitInlineEdit(
      props.onSave,
      { images: checked.images },
      `gallery block ${props.block?._id ?? '(unsaved)'}`,
    );
    if (landed) {
      isEditing.value = false;
      emit('edit-end', 'saved');
    }
  } finally { isSaving.value = false; }
}
</script>

<style scoped>
.gallery-empty {
  font-size: 13px; color: #666; padding: 10px 0;
}
.gallery-grid {
  display: grid; gap: 10px; margin-top: 6px;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
}
.gallery-item { margin: 0; }
.gallery-img {
  display: block; width: 100%; height: auto; max-height: 260px;
  object-fit: cover; border-radius: 7px; background: #141414;
}
.gallery-failed {
  font-size: 12px; color: #888; padding: 14px 10px; text-align: center;
  border: 1px dashed #2a2a2a; border-radius: 7px; word-break: break-word;
}
.gallery-caption {
  font-size: 12px; color: #999; margin-top: 4px; line-height: 1.35;
}
.gallery-row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
.gallery-row-error,
.gallery-block-error {
  font-size: 12px; color: #e0785a; margin: -2px 0 8px; line-height: 1.4;
  word-break: break-word;
}
.add-image-btn { margin-top: 2px; }
.icon-btn.small { font-size: 11px; padding: 2px 4px; }
.icon-btn.danger { color: #555; }
.icon-btn.danger:hover { color: #e07070; }
</style>
