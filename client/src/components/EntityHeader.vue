<template>
  <div class="entity-header-wrap">
    <!-- View mode -->
    <template v-if="!isEditing">
      <div class="entity-header">
        <div class="header-top">
          <h2 class="entity-title">{{ entity.title }}</h2>
          <div class="header-right">
            <span class="entity-cat" :style="catStyle">{{ entity.category }}</span>
            <!-- The one write control up here, and the one a viewer used to be
                 shown (KOL-150): the form behind it saves through
                 `PUT /entities/:id`. -->
            <button v-if="canWrite" class="icon-btn" title="Edit header" @click="startEdit"><PencilIcon /></button>
          </div>
        </div>
        <p class="entity-summary">{{ entity.summary }}</p>
        <div v-if="entity.tags?.length" class="entity-tags">
          <span
            v-for="tag in entity.tags" :key="tag"
            class="tag"
            @click="$emit('set-tag', tag)"
          >#{{ tag }}</span>
        </div>
        <div v-if="questions.length || canWrite" class="oq-list">
          <div class="oq-head">
            <span class="oq-label">Open questions</span>
            <!-- Open ones only: a resolved question is answered, and a badge
                 that kept counting it would never reach zero. -->
            <span
              v-if="openCount"
              class="oq-count"
              :title="`${openCount} unanswered`"
            >{{ openCount }}</span>
          </div>

          <!-- Above the list, not instead of it: a refused write has to leave
               the questions on screen, because the row is where the retry is. -->
          <p v-if="questionError" class="oq-error" role="alert">{{ questionError }}</p>

          <div
            v-for="oq in questions" :key="oq._id"
            class="oq-item"
            :class="{ 'oq-resolved': oq.status === 'resolved', 'oq-relinking': relinkingId === oq._id }"
          >
            <button
              v-if="canWrite"
              type="button"
              class="oq-badge oq-badge-btn"
              :title="oq.status === 'resolved' ? 'Reopen this question' : 'Mark this question answered'"
              :disabled="pendingId === oq._id"
              @click.stop="toggleStatus(oq)"
            >{{ oq.status }}</button>
            <span v-else class="oq-badge">{{ oq.status }}</span>

            <template v-if="editingId === oq._id">
              <input
                v-model="editText"
                class="input oq-edit"
                aria-label="Question text"
                @click.stop
                @keyup.enter="commitEdit(oq)"
              />
              <button type="button" class="btn-sm" @click.stop="cancelQuestionEdit">Cancel</button>
              <button
                type="button" class="btn-sm primary"
                :disabled="!editText.trim() || pendingId === oq._id"
                @click.stop="commitEdit(oq)"
              >Save</button>
            </template>
            <!-- Relinking a question, from the entity it is read on (KOL-173).
                 The links are not on the row: `GET /entities/:id` populates
                 `open_questions` with `question status` and nothing else
                 (`lib/scopedPopulate.js`), so the picker is seeded from
                 `GET /open-questions/:id` — a relink built from this entity
                 alone would silently unlink the question from every *other*
                 entity it is about. -->
            <template v-else-if="relinkingId === oq._id">
              <span class="oq-text">{{ oq.question }}</span>
              <form class="oq-relink-form" @submit.prevent="commitRelink(oq)">
                <EntityPickerInput
                  v-model:selected="relinkSelection"
                  class="oq-relink-picker"
                  :entities="allEntities"
                  aria-label="Entities this question is about"
                  :disabled="pendingId === oq._id"
                />
                <button
                  type="button" class="btn-sm"
                  :disabled="pendingId === oq._id"
                  @click.stop="cancelRelink()"
                >Cancel</button>
                <button
                  type="submit" class="btn-sm primary"
                  :disabled="pendingId === oq._id"
                >{{ pendingId === oq._id ? 'Saving…' : 'Save' }}</button>
              </form>
            </template>

            <template v-else>
              <span class="oq-text">{{ oq.question }}</span>

              <!-- The ✕ asks; it does not delete. `DELETE /open-questions/:id`
                   is permanent — this collection writes no ChangeLog and has no
                   rollback route — so a mis-click would destroy the question
                   outright. Inline rather than window.confirm, like the passkey
                   rows: the question stays on screen beside the choice, and the
                   other rows' controls stay usable. -->
              <template v-if="canWrite && confirmingId === oq._id">
                <span class="oq-confirm">Delete permanently?</span>
                <button
                  :ref="(el) => { if (el) confirmButton = el; }"
                  type="button" class="btn-sm danger"
                  title="Open questions keep no history, so this cannot be undone"
                  :disabled="pendingId === oq._id"
                  @click.stop="removeQuestion(oq)"
                >{{ pendingId === oq._id ? 'Deleting…' : 'Delete' }}</button>
                <button
                  type="button" class="btn-sm"
                  :disabled="pendingId === oq._id"
                  @click.stop="cancelDelete"
                >Keep</button>
              </template>
              <template v-else>
                <button
                  v-if="canWrite"
                  type="button" class="icon-btn oq-action"
                  title="Edit question"
                  :disabled="pendingId === oq._id"
                  @click.stop="startQuestionEdit(oq)"
                ><PencilIcon /></button>
                <button
                  v-if="canWrite"
                  type="button" class="icon-btn oq-action"
                  title="Change entities"
                  :disabled="pendingId === oq._id"
                  @click.stop="startRelink(oq)"
                >⇄</button>
                <button
                  v-if="canWrite"
                  type="button" class="icon-btn oq-action"
                  title="Delete question"
                  :disabled="pendingId === oq._id"
                  @click.stop="askDelete(oq)"
                >✕</button>
              </template>
            </template>
          </div>

          <form v-if="canWrite" class="oq-add" @submit.prevent="addQuestion">
            <input
              v-model="newQuestion"
              class="input oq-new"
              placeholder="Add a question"
              aria-label="Add a question"
              @click.stop
            />
            <button
              type="submit" class="btn-sm"
              :disabled="!newQuestion.trim() || addPending"
            >{{ addPending ? 'Adding…' : 'Add' }}</button>
          </form>
        </div>
      </div>
    </template>

    <!-- Edit mode -->
    <template v-else>
      <div class="header-edit">
        <input v-model="form.title" class="input edit-title" placeholder="Title" @click.stop />

        <div class="edit-row">
          <select v-model="form.category" class="input edit-select">
            <option v-for="cat in categoryNames" :key="cat">{{ cat }}</option>
          </select>
        </div>

        <input v-model="form.summary" class="input" placeholder="Summary" @click.stop />

        <input
          v-model="form.tagsRaw"
          class="input"
          placeholder="Tags (comma separated)"
          @click.stop
        />

        <div class="edit-actions">
          <button class="btn-sm" @click="cancelEdit">Cancel</button>
          <button class="btn-sm primary" :disabled="isSaving || !form.title.trim()" @click="save">
            <span v-if="isSaving" class="spinner" />
            <span v-else>Save</span>
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, reactive, watch, nextTick, inject } from 'vue';
import { useEntityTypes } from '../composables/useEntityTypes.js';
import {
  createOpenQuestion,
  getOpenQuestion,
  renameOpenQuestion,
  setOpenQuestionStatus,
  setOpenQuestionEntries,
  deleteOpenQuestion,
} from '../api/openQuestions.js';
import PencilIcon from './icons/PencilIcon.vue';
import EntityPickerInput from './EntityPickerInput.vue';
import { commitInlineEdit } from '../lib/inlineEdit.js';

/**
 * The entity's header, and its open questions (KOL-104).
 *
 * The open-question list used to be static text: the questions arrive already
 * populated on `GET /entities/:id`, and nothing under `client/src` so much as
 * fetched `/open-questions`. So a reader could see what the workspace did not
 * know yet and could not add to it, and a question an agent raised through
 * `add_open_question` could never be marked answered from the UI. The four
 * routes now have a caller: api/openQuestions.js.
 *
 * The rows are held locally rather than written back through the entity: an
 * open question is its own document, and `PUT /entities/:id` has no say over
 * it. Each write renders **what came back** — the created question, the renamed
 * text, the new status — because the server is the one that decides (it drops
 * `entry_ids` outside the workspace, and could normalize or refuse the text).
 * A refused write leaves the list exactly as it was and says so above it.
 *
 * A question can be moved to other entities from here too (KOL-173), beside the
 * pencil that rewrites its text. It is the same write the workspace-wide panel
 * makes (`setOpenQuestionEntries`, which had no caller anywhere under
 * `client/src` until then): a question's entity links used to be fixed by
 * whichever entity's panel it was asked from, so a question that belongs to two
 * entities could name one, and one the generator attached to the wrong entity
 * could never be moved. Two things it needs that the rest of this section does
 * not: the question's *current* links, which are not on the row — the populate
 * selects `question status` — so the picker is seeded from
 * `GET /open-questions/:id`; and the workspace's entity list to pick from,
 * injected as `entities`, the same ref `RelationshipsSection` injects for its
 * member picker. A relink that takes the question off this entity drops its row
 * from this list, because that is what it now means.
 *
 * Deleting asks first (KOL-115). The delete is the one write here with nothing
 * behind it: `/open-questions` writes no ChangeLog and has no rollback route,
 * so the question and its back-links are simply gone. The ✕ therefore opens an
 * inline Delete / Keep choice on the row — the same shape PasskeySettings uses,
 * and the same promise EntityDetail and RelationshipsSection make with
 * window.confirm — and only that Delete calls the route.
 *
 * The local rows are re-seeded whenever a fresh `entity.open_questions` array
 * arrives — a reopened panel, the populated answer to an entity save, or the
 * panel's refetch after somebody else's question write — so the server's
 * account of the rows wins over ours as soon as there is one. What the reader
 * is in the middle of is theirs rather than the server's and survives that
 * re-seed (KOL-117): the text in "Add a question", and an open editor whose row
 * is still on the incoming list. A delete confirmation does not survive — it
 * was asked about a row that has just changed underneath it. A *different*
 * entity arriving in the panel is not a re-seed and keeps none of it.
 *
 * `canWrite` false renders the list as it always was, with no controls, and
 * takes the header's own Edit with it (KOL-150). Two things ask for that: the
 * panel also shows deleted entities' snapshots, and a question written against
 * one would be stored with no link to anything (the entity is gone, so the
 * server drops its id from `entry_ids`); and a `viewer` is refused every write
 * in the workspace by `requireWriteRole` (403 `NOT_WORKSPACE_EDITOR`), so the
 * title, the type, the summary and the tags are read-only for them too.
 *
 * Tiered debug logging: set localStorage.OPEN_QUESTION_LOG_LEVEL to
 * off | light | normal | verbose (default light).
 *   light   — every write: the question id, the field that changed, and what
 *             asked for it. A status write and a text write are both a
 *             `PUT /open-questions/:id` and otherwise indistinguishable after
 *             the fact. Failed writes too, with their status. And every re-seed
 *             from the entity prop, naming what it kept of the reader's own
 *             state and what it dropped — a re-seed that silently keeps state
 *             is exactly what a surprised reader asks about
 *   normal  — light, plus every delete that was asked for and then kept, and
 *             every entity picker opened and closed with nothing written — the
 *             write that did not happen is the one a surprised reader asks
 *             about
 *   verbose — normal, plus each row as the server returned it
 */

const props = defineProps({
  entity: Object,
  /** Whether this entity can be written — its header and its open questions. See above. */
  canWrite: { type: Boolean, default: true },
  /**
   * The page's save for the header's form (`PUT /entities/:id`), as a function
   * prop rather than an emit (KOL-156): the form closes itself, so it needs to
   * know whether the write landed, and `emit` returns no handler result.
   * `@save="…"` on this component still fills it in. Resolves `true` when the
   * entity was written; anything else leaves the form open holding the title,
   * the type, the summary and the tags as typed. See lib/inlineEdit.js.
   *
   * The open-question writes below do not go through it — they are their own
   * routes, and they already keep a refused row's text where it was typed.
   */
  onSave: Function,
});
defineEmits(['set-tag']);

const isEditing = ref(false);
const isSaving = ref(false);
const form = reactive({ title: '', category: '', summary: '', tagsRaw: '' });

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('OPEN_QUESTION_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[configured] ?? LEVELS.light) >= LEVELS[level]) console.log(`[openQuestions:${level}] ${msg}`);
}

/** This entity's questions, as the server last described them. */
const questions = ref([]);
/** The id of the question being written, or null — one write at a time per row. */
const pendingId = ref(null);
/** Whether the add field's own write is in flight. */
const addPending = ref(false);
const questionError = ref('');
/** The id of the question whose text is open in the inline editor, or null. */
const editingId = ref(null);
const editText = ref('');
const newQuestion = ref('');
/** The id of the question whose ✕ has been clicked and not yet answered, or null. */
const confirmingId = ref(null);
/** The id of the question whose entity picker is open, or null. */
const relinkingId = ref(null);
/**
 * The entities that question will be written with, seeded from the ones it has
 * — read from `GET /open-questions/:id`, since the row does not carry them.
 */
const relinkSelection = ref([]);
/**
 * The workspace's entities, to pick from. The same ref the layout provides for
 * `RelationshipsSection`'s member picker and the `[[link]]` autocomplete, so
 * the common case — an entity the sidebar has already loaded — costs no
 * request. Empty (a layout that provides nothing, a walk that failed) leaves a
 * picker that offers nothing rather than one that breaks.
 */
const allEntities = inject('entities', ref([]));

/**
 * Refused before the request, as the panel refuses it: `PUT` would take an
 * empty `entry_ids` and the question would be left reachable from the
 * workspace-wide list and nowhere else — not from this entity, not from any.
 */
const NEEDS_AN_ENTITY = 'Name at least one entity this question is about.';
/**
 * The Delete button of the row being confirmed, so the keyboard can reach it:
 * the ✕ that had focus is the element the confirmation replaces, and without
 * this a keyboard user would be tabbing from the top of the page to answer.
 * One row confirms at a time, so one plain handle is enough.
 */
let confirmButton = null;

/** Only what the entity populate carries, so a row's shape never varies. */
const asRow = (q) => ({ _id: String(q._id), question: q.question, status: q.status });

/**
 * The entity the rows above were seeded from, as a string id, or null before
 * the first seed. A re-seed of the same entity and a different entity arriving
 * in the panel reach this component as the same watcher fire — WikiLayout
 * replaces `selectedEntity` wholesale and the panel is not keyed, so nothing
 * here is remounted — and only the first is a re-seed of what the reader is
 * looking at.
 */
let seededFor = null;

// A fresh array from the server replaces ours; a re-render with the same array
// identity leaves our writes alone.
//
// The rows are the server's, but what is half-done is the reader's. Any write
// to this entity by somebody else — another tab, the chat relay, an MCP client,
// or this tab's own entity save — arrives here as a fresh array, and clearing
// everything on each one discarded text mid-sentence and re-enabled rows whose
// own write had not come back yet (KOL-117).
watch(() => props.entity?.open_questions, (rows) => {
  const entityId = props.entity?._id ? String(props.entity._id) : null;
  const sameEntity = seededFor !== null && entityId === seededFor;
  const incoming = (rows ?? []).map(asRow);
  const kept = [];
  const dropped = [];

  // The add field's text survives a re-seed of this entity, and goes when the
  // panel has moved on: it was typed for the section that just went away.
  if (!sameEntity) {
    if (newQuestion.value) dropped.push('the "Add a question" text (another entity)');
    newQuestion.value = '';
  } else if (newQuestion.value) {
    kept.push(`the "Add a question" text (${newQuestion.value.length} chars)`);
  }

  // The open editor survives as long as its row does: a row the incoming list
  // no longer holds has nothing left to save the typed text to.
  if (editingId.value) {
    if (sameEntity && incoming.some(q => q._id === editingId.value)) {
      kept.push(`the editor open on ${editingId.value}`);
    } else {
      dropped.push(`the editor open on ${editingId.value} (${sameEntity ? 'no longer on the list' : 'another entity'})`);
      editingId.value = null;
      editText.value = '';
    }
  }

  // An open entity picker survives on the same terms as the editor, and for the
  // same reason: the entities chosen in it are the reader's half-finished
  // sentence, and a row the incoming list no longer holds has nothing to write
  // them to. Its seed came from `GET /open-questions/:id`, so a re-seed of the
  // entity cannot refresh it anyway.
  if (relinkingId.value) {
    if (sameEntity && incoming.some(q => q._id === relinkingId.value)) {
      kept.push(`the entity picker open on ${relinkingId.value} (${relinkSelection.value.length} chosen)`);
    } else {
      dropped.push(`the entity picker open on ${relinkingId.value} (${sameEntity ? 'no longer on the list' : 'another entity'})`);
      relinkingId.value = null;
      relinkSelection.value = [];
    }
  }

  // A delete confirmation is always dropped: it was asked about a row that has
  // just changed underneath it, so the answer would be about something else.
  if (confirmingId.value) {
    dropped.push(`the delete confirmation on ${confirmingId.value}`);
    confirmingId.value = null;
    confirmButton = null;
  }

  // `pendingId` and `addPending` are left to the write that set them, which
  // clears them in its own `finally`. Clearing them here re-enabled a row whose
  // `PUT`/`DELETE` was still in flight: a second conflicting write became
  // possible, and the first one's late answer then landed in a list that had
  // already been re-seeded.
  if (pendingId.value) kept.push(`the write in flight on ${pendingId.value}`);
  if (addPending.value) kept.push('the add in flight');

  questions.value = incoming;
  questionError.value = '';
  seededFor = entityId;
  log('light', `${sameEntity ? 're-seeded' : 'seeded'} ${incoming.length} question(s) for ${entityId} (source: entity.open_questions); kept ${kept.join(', ') || 'nothing'}; dropped ${dropped.join(', ') || 'nothing'}`);
  for (const row of questions.value) log('verbose', `${row._id} [${row.status}] ${JSON.stringify(row.question)}`);
}, { immediate: true });

/** Unanswered only — the badge's whole point. */
const openCount = computed(() => questions.value.filter(q => q.status !== 'resolved').length);

function failed(what, id, err) {
  questionError.value = err.message;
  log('light', `${what} ${id ?? '(new)'} failed: ${err.status ?? ''} ${err.message} (source: the open-questions section of ${props.entity?._id})`);
}

async function addQuestion() {
  const text = newQuestion.value.trim();
  if (!text || addPending.value) return;
  // Read once, up front: a re-seed can land before this write comes back, and
  // the list it was written against is the only one it may appear on.
  const entityId = String(props.entity._id);
  addPending.value = true;
  questionError.value = '';
  try {
    // Linked to the entity whose panel this is, which is the only entity this
    // section knows about. The server drops the id if it is not in the
    // workspace, so the question that comes back is what was actually linked.
    const created = await createOpenQuestion({ question: text, entry_ids: [entityId] });
    const row = asRow(created);
    if (seededFor === entityId) {
      // Upsert, not append: a re-seed while this POST was in flight may already
      // carry the created question (the panel refetches the entity on an
      // open-question frame), and appending would list one `_id` twice.
      questions.value = questions.value.some(q => q._id === row._id)
        ? questions.value.map(q => (q._id === row._id ? row : q))
        : [...questions.value, row];
      newQuestion.value = '';
      log('light', `created ${created._id}: question + entry_ids [${entityId}] (source: the "Add a question" field)`);
    } else {
      // Written, just not onto this list: the panel is showing another entity
      // now, and the row — and the text that is in the field — belong to it.
      log('light', `created ${created._id} against ${entityId}: not listed, the panel is on ${seededFor} now (source: the "Add a question" field)`);
    }
    log('verbose', `server returned ${JSON.stringify(created)}`);
  } catch (err) {
    // The typed text stays in the field: the question the server refused is not
    // put on the list, and retrying should not mean typing it again.
    failed('creating a question against', entityId, err);
  } finally {
    addPending.value = false;
  }
}

function startQuestionEdit(oq) {
  editingId.value = oq._id;
  editText.value = oq.question;
  questionError.value = '';
  confirmingId.value = null;   // rewriting a question is not deleting it
  relinkingId.value = null;    // nor moving it
}

/** An entity as the picker holds it, from a populated link or a bare id. */
function linkedEntity(link) {
  if (link && typeof link === 'object' && link._id) {
    return { _id: String(link._id), title: link.title ?? titleOf(String(link._id)) };
  }
  const id = String(link);
  return { _id: id, title: titleOf(id) };
}

/** A title for an id the injected list has not loaded — still a real link. */
function titleOf(id) {
  return allEntities.value?.find(e => String(e._id) === id)?.title ?? 'An entity';
}

/**
 * Opens the entity picker on a row, holding the entities that question is
 * linked to **now**. That costs the one request this section makes for a read:
 * the row carries `question` and `status` only, and a relink sent from a
 * picker seeded with this entity alone would unlink the question from every
 * other entity it is about — the write is a replacement, not an addition.
 */
async function startRelink(oq) {
  if (pendingId.value) return;
  pendingId.value = oq._id;
  questionError.value = '';
  confirmingId.value = null;   // moving a question is not deleting it
  editingId.value = null;      // nor rewriting it
  try {
    const full = await getOpenQuestion(oq._id);
    relinkSelection.value = (full.entry_ids ?? []).map(linkedEntity);
    relinkingId.value = oq._id;
    log('normal', `opened the entity picker on ${oq._id} holding [${relinkSelection.value.map(e => e._id).join(', ')}] (source: the ⇄ on that row)`);
    log('verbose', `server returned ${JSON.stringify(full)}`);
  } catch (err) {
    // Nothing opens: a picker seeded from a failed read would write the wrong
    // set, and a replacement is not recoverable from.
    failed('reading the entities of question', oq._id, err);
  } finally {
    pendingId.value = null;
  }
}

function cancelRelink(source = 'the Cancel button on that row') {
  log('normal', `closed the entity picker open on ${relinkingId.value} with nothing written (source: ${source})`);
  relinkingId.value = null;
  relinkSelection.value = [];
}

/**
 * Writes the question's entities — `entry_ids` alone, for the reason
 * `renameOpenQuestion` sends `question` alone: a body built from the whole row
 * would carry a status that may be somebody else's by now.
 *
 * The server syncs the back-links on both ends and drops ids outside the
 * workspace, so what came back decides what happened: the question is still on
 * this entity (the row is replaced with the server's version) or it is not (the
 * row leaves this list, and the badge above counts one fewer).
 */
async function commitRelink(oq) {
  if (pendingId.value) return;
  const chosen = relinkSelection.value.map(e => String(e._id));
  if (!chosen.length) {
    questionError.value = NEEDS_AN_ENTITY;
    log('light', `refused to unlink ${oq._id} from every entity (source: the entity picker on that row)`);
    return;
  }
  // The list this write belongs to, read before it goes: a re-seed can land
  // first, and the panel may be showing another entity by the time it answers.
  const listEntity = seededFor;
  pendingId.value = oq._id;
  questionError.value = '';
  try {
    const saved = await setOpenQuestionEntries(oq._id, chosen);
    const links = (saved.entry_ids ?? []).map(l => String(l?._id ?? l));
    if (seededFor !== listEntity) {
      log('light', `updated ${oq._id}: entities → [${links.join(', ')}]; not applied, the panel is on ${seededFor} now (source: the entity picker on that row)`);
    } else if (links.includes(String(listEntity))) {
      replaceRow(saved);
      log('light', `updated ${oq._id}: entities → [${links.join(', ')}], still one of this entity's (source: the entity picker on that row)`);
    } else {
      questions.value = questions.value.filter(q => q._id !== oq._id);
      log('light', `updated ${oq._id}: entities → [${links.join(', ')}], and dropped from ${listEntity}'s list (source: the entity picker on that row)`);
    }
    cancelRelink('the write landing');
  } catch (err) {
    // The picker stays open holding what was chosen; the row keeps its links.
    failed('relinking question', oq._id, err);
  } finally {
    pendingId.value = null;
  }
}

function cancelQuestionEdit() {
  editingId.value = null;
  editText.value = '';
}

async function commitEdit(oq) {
  const text = editText.value.trim();
  if (!text || pendingId.value) return;
  if (text === oq.question) return cancelQuestionEdit();
  pendingId.value = oq._id;
  questionError.value = '';
  try {
    const saved = await renameOpenQuestion(oq._id, text);
    replaceRow(saved);
    cancelQuestionEdit();
    log('light', `updated ${oq._id}: question ${JSON.stringify(oq.question)} → ${JSON.stringify(saved.question)} (source: the pencil on that row)`);
  } catch (err) {
    // The editor stays open holding the typed text; the row keeps the old one.
    failed('rewriting question', oq._id, err);
  } finally {
    pendingId.value = null;
  }
}

async function toggleStatus(oq) {
  if (pendingId.value) return;
  const next = oq.status === 'resolved' ? 'open' : 'resolved';
  pendingId.value = oq._id;
  questionError.value = '';
  try {
    const saved = await setOpenQuestionStatus(oq._id, next);
    replaceRow(saved);
    log('light', `updated ${oq._id}: status ${oq.status} → ${saved.status} (source: the status badge on that row)`);
  } catch (err) {
    failed('changing the status of question', oq._id, err);
  } finally {
    pendingId.value = null;
  }
}

/** Opens the row's Delete / Keep choice and puts the keyboard on Delete. */
async function askDelete(oq) {
  if (pendingId.value) return;
  confirmingId.value = oq._id;
  questionError.value = '';
  log('normal', `asked whether to delete ${oq._id} (source: the ✕ on that row)`);
  await nextTick();
  confirmButton?.focus();
}

function cancelDelete() {
  log('normal', `kept ${confirmingId.value} (source: the "Keep" button on that row)`);
  confirmingId.value = null;
  confirmButton = null;
}

async function removeQuestion(oq) {
  if (pendingId.value) return;
  // The guard lives here and not only in the template: nothing may delete a
  // question the reader was not asked about, so an unconfirmed call asks.
  if (confirmingId.value !== oq._id) return askDelete(oq);
  pendingId.value = oq._id;
  questionError.value = '';
  try {
    await deleteOpenQuestion(oq._id);
    questions.value = questions.value.filter(q => q._id !== oq._id);
    if (editingId.value === oq._id) cancelQuestionEdit();
    confirmingId.value = null;
    confirmButton = null;
    log('light', `deleted ${oq._id}: the whole question ${JSON.stringify(oq.question)} (source: the confirmed Delete on that row)`);
  } catch (err) {
    // The choice stays open on the row the error names, so the retry is still
    // one click away and no other row has quietly become armed.
    failed('deleting question', oq._id, err);
  } finally {
    pendingId.value = null;
  }
}

/** Swaps one row for the server's version of it, leaving the order alone. */
function replaceRow(saved) {
  const row = asRow(saved);
  questions.value = questions.value.map(q => (q._id === row._id ? row : q));
  log('verbose', `server returned ${JSON.stringify(saved)}`);
}

const { names: categoryNames, styleFor } = useEntityTypes();

// Text colour only: this pill has never been given a background here.
const catStyle = computed(() => ({ color: styleFor(props.entity.category).color }));

function startEdit() {
  form.title = props.entity.title;
  form.category = props.entity.category;
  form.summary = props.entity.summary;
  form.tagsRaw = (props.entity.tags ?? []).join(', ');
  isEditing.value = true;
}

function cancelEdit() { isEditing.value = false; }

async function save() {
  isSaving.value = true;
  try {
    const landed = await commitInlineEdit(
      props.onSave,
      {
        title: form.title.trim(),
        category: form.category,
        summary: form.summary.trim(),
        tags: form.tagsRaw.split(',').map(t => t.trim()).filter(Boolean),
      },
      `header of ${props.entity?._id ?? '(no entity)'}`,
    );
    // Only a write that landed closes the form. A refused one (a role that
    // answered `viewer` after the first paint, a 409, a 400 from the block
    // validator over the blocks sent with it) leaves it open with what was
    // typed in it — WikiLayout says what the refusal was, in a toast.
    if (landed) isEditing.value = false;
  } finally {
    isSaving.value = false;
  }
}
</script>

<style scoped>
.entity-header-wrap { padding: 20px 24px 0; }

.entity-header { display: flex; flex-direction: column; gap: 10px; }

.header-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.entity-title { font-size: 1.4rem; font-weight: 600; color: #e0e0e0; }

.header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

.entity-summary { font-size: 14px; color: #888; line-height: 1.5; }

.entity-tags { display: flex; gap: 6px; flex-wrap: wrap; }

.oq-list { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.oq-head { display: flex; align-items: center; gap: 8px; }
.oq-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #c07020; }
.oq-count {
  min-width: 18px; padding: 0 5px; border-radius: 9px;
  background: #c07020; color: #140c00;
  font-size: 11px; font-weight: 600; line-height: 18px; text-align: center;
}
.oq-error { font-size: 12px; color: #c66; }
.oq-item {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 10px; background: #2a1800; border-radius: 7px; font-size: 12px; color: #f0a040;
}
.oq-item.oq-resolved { background: #171717; color: #777; }
.oq-text { flex: 1; min-width: 0; }
.oq-badge-btn {
  border: none; border-radius: 5px; padding: 2px 6px; cursor: pointer;
  background: #3a2200; color: inherit; font-size: 11px; font-family: inherit;
}
.oq-badge-btn:hover:not(:disabled) { background: #4a2c00; }
.oq-badge-btn:disabled { cursor: default; opacity: 0.6; }
.oq-item.oq-resolved .oq-badge-btn { background: #222; }
.oq-confirm { color: #e07070; flex-shrink: 0; }
.oq-action { color: #8a6030; flex-shrink: 0; }
.oq-action:hover:not(:disabled) { color: #f0a040; }
.oq-action:disabled { cursor: default; opacity: 0.5; }
.oq-edit { flex: 1; min-width: 0; font-size: 12px; }
.oq-item.oq-relinking { flex-wrap: wrap; }
.oq-relink-form { flex: 1 1 100%; display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; }
.oq-relink-picker { flex: 1 1 200px; min-width: 0; }
.oq-add { display: flex; gap: 6px; align-items: center; }
.oq-new { flex: 1; font-size: 12px; }

/* Edit mode */
.header-edit { display: flex; flex-direction: column; gap: 8px; }
.edit-title { font-size: 15px; font-weight: 500; }
.edit-row { display: flex; gap: 8px; }
.edit-select { flex: 1; }
.edit-actions { display: flex; gap: 8px; justify-content: flex-end; }

.icon-btn {
  background: none; border: none; color: #444; cursor: pointer;
  font-size: 13px; padding: 2px 4px; border-radius: 4px; transition: color 0.1s;
}
.icon-btn:hover { color: #aaa; }
</style>
