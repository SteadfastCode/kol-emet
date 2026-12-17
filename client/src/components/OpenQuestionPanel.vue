<template>
  <div class="oq-panel">
    <div class="oq-toolbar">
      <span class="oq-panel-title">Open questions</span>

      <!-- Server-side, not a filter over the rows already here: `?status=` is
           part of the query the walk below runs, so switching reloads from the
           route (see `setStatus`). Filtering the loaded page in the browser
           would show "the open questions among the ones this tab happens to
           hold", which is a different sentence. -->
      <div class="oq-filters">
        <span
          v-for="choice in STATUS_CHOICES" :key="choice.value"
          class="oq-pill"
          :class="{ active: status === choice.value }"
          role="button"
          :aria-pressed="status === choice.value"
          @click="setStatus(choice.value)"
        >{{ choice.label }}</span>
      </div>

      <span v-if="!loading" class="oq-stats">
        {{ rows.length }} question{{ rows.length === 1 ? '' : 's' }}
      </span>
      <button class="oq-panel-close" title="Close open questions (Escape)" @click="$emit('close')">✕</button>
    </div>

    <!-- Asking a question from here (KOL-173). Every question is attached to
         entities, so the form is the text *and* the picker, and it refuses to
         send a question attached to nothing: an unattached question is
         reachable from this one list and nowhere else in the product. -->
    <form v-if="canWrite" class="oq-add" @submit.prevent="addQuestion">
      <input
        v-model="newQuestion"
        class="input oq-add-text"
        placeholder="What doesn’t the graph know yet?"
        aria-label="New question"
      />
      <EntityPickerInput
        v-model:selected="newEntities"
        class="oq-add-picker"
        :entities="entities"
        aria-label="Entities this question is about"
        placeholder="Which entity is it about?"
        :disabled="addPending"
      />
      <button
        type="submit" class="oq-btn oq-add-btn"
        :disabled="!newQuestion.trim() || addPending"
      >{{ addPending ? 'Adding…' : 'Ask' }}</button>
      <!-- Beside the form it was refused in, not over the list: what has to be
           fixed is in the form, and the typed question is still in it. -->
      <p v-if="addError" class="oq-form-error" role="alert">{{ addError }}</p>
    </form>

    <!-- A refused write stays above the list rather than replacing it: the row
         is where the retry is (the same rule EntityHeader's section follows). -->
    <p v-if="writeError" class="oq-error" role="alert">{{ writeError }}</p>

    <!-- A walk that stopped partway leaves a list that looks finished — the
         spinner is cleared after the first page — so it says so, with the
         retry that finishes it. -->
    <div v-if="loadError" class="oq-load-failed" role="status">
      <span>{{ loadError.message }}<template v-if="loadError.loaded"> Showing {{ loadError.loaded }} question{{ loadError.loaded === 1 ? '' : 's' }}.</template></span>
      <button class="oq-btn" @click="reload('the Retry button on the failed-load notice')">Retry</button>
    </div>

    <div v-if="loading" class="oq-empty">Loading…</div>

    <div v-else-if="rows.length" class="oq-scroll">
      <ul class="oq-rows">
        <li
          v-for="row in rows" :key="row._id"
          class="oq-row"
          :class="{ 'oq-row-resolved': row.status === 'resolved' }"
        >
          <!-- The write gate (KOL-150): a viewer reads the status, an editor
               changes it. `PUT /open-questions/:id` is refused for a viewer
               with 403 NOT_WORKSPACE_EDITOR, so this would be a control whose
               click can only fail. -->
          <button
            v-if="canWrite"
            type="button"
            class="oq-status oq-status-btn"
            :title="row.status === 'resolved' ? 'Reopen this question' : 'Mark this question answered'"
            :disabled="pendingId === row._id"
            @click.stop="toggleStatus(row)"
          >{{ row.status }}</button>
          <span v-else class="oq-status">{{ row.status }}</span>

          <div class="oq-row-body">
            <!-- Rewriting a question, where it is read (KOL-186). The text was
                 editable from an entity's header and from nowhere else, so a
                 typo in a question asked *here* was fixed by hunting down an
                 entity it happened to be attached to — and a question attached
                 to nothing could not be fixed at all. `renameOpenQuestion`
                 sends `question` alone, and only a write that landed closes
                 this editor (KOL-156): the typed text is all there is. -->
            <form v-if="editingId === row._id" class="oq-edit-form" @submit.prevent="commitEdit(row)">
              <input
                v-model="editText"
                class="input oq-edit-text"
                aria-label="Question text"
                :disabled="pendingId === row._id"
                @click.stop
              />
              <button
                type="button" class="oq-btn"
                :disabled="pendingId === row._id"
                @click.stop="cancelEdit()"
              >Cancel</button>
              <button
                type="submit" class="oq-btn oq-btn-primary"
                :disabled="!editText.trim() || pendingId === row._id"
              >{{ pendingId === row._id ? 'Saving…' : 'Save' }}</button>
              <p v-if="editError" class="oq-form-error" role="alert">{{ editError }}</p>
            </form>

            <!-- The question is the row: a click opens the entity it is
                 attached to, through the layout's `openEntry`. A question with
                 several entities names them all below, each its own way in. -->
            <button
              v-else-if="row.entities.length"
              type="button"
              class="oq-question oq-question-btn"
              :title="`Open ${row.entities[0].title}`"
              @click="open(row.entities[0])"
            >{{ row.question }}</button>
            <span v-else class="oq-question">{{ row.question }}</span>

            <!-- Relinking a question, in place (KOL-173). `PUT` syncs the
                 back-links on both sides, so this is how a question asked
                 against the wrong entity — or against one of the two it is
                 about — is moved, and `GET /entities/:id` is what repaints the
                 count on each end (the layout refetches on `written`). -->
            <form v-if="relinkingId === row._id" class="oq-relink-form" @submit.prevent="commitRelink(row)">
              <EntityPickerInput
                v-model:selected="relinkSelection"
                class="oq-relink-picker"
                :entities="entities"
                aria-label="Entities this question is about"
                placeholder="Add an entity"
                :disabled="pendingId === row._id"
              />
              <button
                type="button" class="oq-btn"
                :disabled="pendingId === row._id"
                @click.stop="cancelRelink"
              >Cancel</button>
              <button
                type="submit" class="oq-btn oq-btn-primary"
                :disabled="pendingId === row._id"
              >{{ pendingId === row._id ? 'Saving…' : 'Save' }}</button>
              <p v-if="relinkError" class="oq-form-error" role="alert">{{ relinkError }}</p>
            </form>

            <div v-else class="oq-attached">
              <button
                v-for="entity in row.entities" :key="entity._id"
                type="button"
                class="oq-entity"
                :title="`Open ${entity.title}`"
                @click.stop="open(entity)"
              >{{ entity.title }}</button>
              <!-- Possible: `POST /open-questions` takes an empty `entry_ids`,
                   and the server drops ids outside the workspace. Said rather
                   than left as an empty line, because this row is the only
                   place in the product such a question is visible at all. -->
              <span v-if="!row.entities.length" class="oq-unattached">Not attached to an entity</span>

              <!-- The row's three writes, under the same gate as the status
                   badge and the relink form: a viewer's `PUT`/`DELETE` is
                   refused with 403 NOT_WORKSPACE_EDITOR, so these would be
                   controls whose click can only fail. Gone while the editor is
                   open on this row, the way the relink form replaces this whole
                   line — one write at a time on one row. -->
              <template v-if="canWrite && editingId !== row._id">
                <!-- The ✕ asks; it does not delete. `DELETE /open-questions/:id`
                     is permanent — this collection writes no ChangeLog and has
                     no rollback route (KOL-115 gave the delete a confirmation
                     rather than an undo for exactly that reason) — and a
                     question deleted from here may have been the only record
                     that the graph does not know something. Inline rather than
                     `window.confirm`, like EntityHeader's rows: the question
                     stays on screen beside the choice, and the other rows'
                     controls stay usable. -->
                <template v-if="confirmingId === row._id">
                  <span class="oq-confirm">Delete permanently?</span>
                  <button
                    :ref="(el) => { if (el) confirmButton = el; }"
                    type="button" class="oq-btn oq-btn-danger"
                    title="Open questions keep no history, so this cannot be undone"
                    :disabled="pendingId === row._id"
                    @click.stop="removeQuestion(row)"
                  >{{ pendingId === row._id ? 'Deleting…' : 'Delete' }}</button>
                  <button
                    type="button" class="oq-btn"
                    :disabled="pendingId === row._id"
                    @click.stop="cancelDelete()"
                  >Keep</button>
                </template>
                <template v-else>
                  <button
                    type="button"
                    class="oq-action"
                    title="Edit question"
                    :disabled="pendingId === row._id"
                    @click.stop="startEdit(row)"
                  ><PencilIcon :size="11" /></button>
                  <button
                    type="button"
                    class="oq-relink"
                    title="Change entities"
                    :disabled="pendingId === row._id"
                    @click.stop="startRelink(row)"
                  >Entities…</button>
                  <button
                    type="button"
                    class="oq-action oq-action-danger"
                    title="Delete question"
                    :disabled="pendingId === row._id"
                    @click.stop="askDelete(row)"
                  >✕</button>
                </template>
              </template>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <!-- Three different nothings, and they want different answers: a status
         filter that matched nothing wants the filter cleared, a failed first
         page wants a retry (above), and a workspace with no questions at all
         wants to be told what would put one here. -->
    <div v-else-if="status !== 'all'" class="oq-empty">
      <p class="oq-empty-title">No {{ status }} questions</p>
      <p class="oq-empty-body">Nothing in this workspace is marked {{ status }}.</p>
      <button class="oq-btn" @click="setStatus('all')">Show all questions</button>
    </div>
    <div v-else-if="!loadError" class="oq-empty">
      <p class="oq-empty-title">Nothing unanswered here</p>
      <p class="oq-empty-body">
        An open question is what the graph does not know yet.
        <template v-if="canWrite">Ask one above, naming the entity it is about,</template>
        <template v-else>Anyone who can write here can ask one, from this list or from an entity,</template>
        or let an AI client raise one while it reads — they all collect here.
      </p>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue';
import {
  getOpenQuestionPage,
  createOpenQuestion,
  setOpenQuestionStatus,
  setOpenQuestionEntries,
  renameOpenQuestion,
  deleteOpenQuestion,
  QUESTION_PAGE_SIZE,
} from '../api/openQuestions.js';
import EntityPickerInput from './EntityPickerInput.vue';
import PencilIcon from './icons/PencilIcon.vue';

/**
 * The workspace's open questions, in one place (KOL-152).
 *
 * `GET /open-questions` has answered the whole workspace's questions
 * newest-first, with `?status=` and a bare-id cursor, since KOL-092, and
 * `getOpenQuestionPage` has wrapped it since KOL-104 — with no caller at all.
 * Questions were reachable one entity at a time, through the section in
 * `EntityHeader.vue` that renders the `open_questions` arriving populated on
 * `GET /entities/:id`. So the product's answer to "what is still unanswered in
 * here" was to open every entity in turn. On a graph an agent maintains, the
 * list of what the graph does not know yet is a first-class view.
 *
 * Four things this panel is deliberately *not*:
 *
 *   **Not a second filter over a list the browser holds.** The status pills
 *   re-run the query (`setStatus` → `load`), because the route filters and a
 *   filter applied here would narrow whatever pages happened to have arrived.
 *
 *   **Not a one-page view.** It walks pages exactly as the sidebar walks
 *   entities (`composables/useEntities.js`): append, paint after the *first*
 *   page, and a page that fails keeps what arrived and says so, because a walk
 *   that stops halfway leaves a list indistinguishable from a complete one.
 *
 *   **Not a refetcher.** The three `question:*` frames KOL-116 broadcasts carry
 *   the row and the ids it links to, which is enough to move, drop or insert a
 *   row in place — so a question answered in another tab arrives here without a
 *   request. `applyFrame` is what the layout hands them to.
 *
 *   **Not a refuser of the writes a reader makes where they read.** A question
 *   is editable and deletable where it is read in context, and this list is
 *   where a whole workspace's questions are read — the only place one attached
 *   to nothing is reachable at all. So the pencil and the confirmed ✕ that
 *   `EntityHeader.vue` has are here too (KOL-186), beside the three writes that
 *   came first, each still sending one field: `status` alone (KOL-104), a
 *   question with its `entry_ids` (KOL-173), `entry_ids` alone, `question`
 *   alone — or, for the ✕, no body at all.
 *
 * Asking and relinking are what KOL-173 added, and they are the same gap from
 * two sides. A question's entity links used to be write-once, fixed by
 * whichever entity happened to be open when it was asked: `createOpenQuestion`
 * was called from one entity's header with that entity's id, and
 * `setOpenQuestionEntries` had no caller at all. So "the graph does not know X"
 * could only be recorded from inside one entity, a question about two entities
 * could name one, and a question the generator attached to the wrong entity
 * could never be moved. Both writes go through `EntityPickerInput` over the
 * `entities` the layout already holds, so the common case costs no request, and
 * both render **what came back**: the server drops `entry_ids` outside the
 * workspace rather than storing them, so the response is the only honest
 * account of what was linked.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * localStorage.OPEN_QUESTION_PANEL_LOG_LEVEL = off | light | normal | verbose
 * (default light). Nothing here is visible after the fact: a row that moved
 * could have moved because of a frame, a write of this tab's own, or a reload,
 * and a row that is missing could be a dropped page or a filter.
 *   light   — every change to the list that did not come from a plain page
 *             (each frame applied and what it did, each write — a status, an
 *             ask, a relink, a rewrite, a delete — and how it ended, each
 *             failed page), always naming what caused it. A rewrite names the
 *             text on both sides of it and a delete names the question it
 *             destroyed, because nothing else keeps either: this collection
 *             has no ChangeLog
 *   normal  — light, plus every load and page that landed with its source, and
 *             every page discarded because a newer load took the list
 *   verbose — normal, plus the row ids each page brought, in order
 */

const props = defineProps({
  /**
   * Whether this session may write in the workspace (KOL-150). False for a
   * viewer: the status badge is text rather than a button, since the route
   * refuses the write with 403 NOT_WORKSPACE_EDITOR.
   */
  canWrite: { type: Boolean, default: true },
  /**
   * The entity list the layout already holds. Two readers now:
   *
   *   naming an entity a *frame* links a question to — `entry_ids` on a frame
   *   is always bare string ids (KOL-116), and so is a freshly created
   *   question's (`POST` answers the unpopulated document), while the ids on a
   *   loaded row arrive populated;
   *
   *   and the vocabulary behind the picker on the add form and on a relink
   *   (KOL-173), which is why picking an entity that is already on screen
   *   sends nothing.
   *
   * Handed in rather than fetched, exactly as the Tags group takes it.
   */
  entities: { type: Array, default: () => [] },
});

/**
 * `written` carries a question this panel just created or relinked, frame-shaped
 * (`{ question, entry_ids }`), for the layout to repaint the detail panel
 * underneath. The server leaves the writing client out of its own `question:*`
 * frames, so nothing else would tell the entity on screen that it has gained or
 * lost a question — see `onQuestionWritten` in WikiLayout.vue.
 */
const emit = defineEmits(['close', 'open-entry', 'written']);

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('OPEN_QUESTION_PANEL_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[configured] ?? LEVELS.light) >= LEVELS[level]) console.log(`[questionPanel:${level}] ${msg}`);
}

/** The pills, and the only three queries this panel runs. */
const STATUS_CHOICES = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
];

const SESSION_EXPIRED = 'Your session has expired. Sign in again to see the rest of your questions.';
const LOAD_FAILED = 'Some of this workspace’s questions could not be loaded.';
const WRITE_SESSION_EXPIRED = 'Your session has expired. Sign in again to change a question.';
/**
 * Refused here rather than sent: `POST /open-questions` would take it, and the
 * row it made would be readable from this one list and nowhere else — not from
 * any entity, not from the detail panel, not from `get_entity` over MCP. A
 * question is about something.
 */
const NEEDS_AN_ENTITY = 'Name at least one entity this question is about.';

/** The questions on screen, newest first — the order the route answers in. */
const rows = ref([]);
/** Which pill is down; `'all'` sends no `?status=` at all. */
const status = ref('all');
const loading = ref(true);
/** `{ message, loaded }` when a page of the walk failed, null otherwise. */
const loadError = ref(null);
/** What a refused status write said, or ''. */
const writeError = ref('');
/** The id of the question whose status or links are being written, or null. */
const pendingId = ref(null);

/** The add form: the text, the entities picked for it, and how it last ended. */
const newQuestion = ref('');
const newEntities = ref([]);
const addPending = ref(false);
const addError = ref('');

/** The id of the question whose links are open in the picker, or null. */
const relinkingId = ref(null);
/** The entities that row will be written with, seeded from the ones it has. */
const relinkSelection = ref([]);
const relinkError = ref('');

/** The id of the question whose text is open in the editor, or null. */
const editingId = ref(null);
/** What is in that editor. A refused write keeps it (KOL-156). */
const editText = ref('');
const editError = ref('');

/** The id of the question whose ✕ has been pressed and not yet answered. */
const confirmingId = ref(null);
/**
 * The Delete button of that choice, so the keyboard lands on it rather than
 * back at the top of the panel — the same ref dance EntityHeader's rows do.
 */
let confirmButton = null;

/**
 * Questions created from this panel since the current walk began.
 *
 * A walk sets `rows` from its own accumulator after every page, so a question
 * asked while the rest of the workspace is still arriving would be wiped off
 * the list by the next page that landed — and the pages were fetched before it
 * existed, so nothing would bring it back until a reload. Asking a question and
 * watching it vanish is indistinguishable from an add that failed. These are
 * prepended to every page the walk paints, and reset whenever a new load takes
 * the list (its first page will carry them: the sort is newest first).
 */
let localInserts = [];

/**
 * Which `load` run owns `rows`. A load is several requests and three things
 * start one — the mount, a pill, the retry — so two can overlap; without this
 * the slower run's later pages would append onto the faster run's list and the
 * same question would be listed twice under the wrong filter.
 */
let loadToken = 0;

/** The entity this question is attached to, as a row can name it. */
function entityFor(link) {
  if (link && typeof link === 'object' && link._id) {
    return { _id: String(link._id), title: link.title ?? titleFor(String(link._id)) };
  }
  const id = String(link);
  return { _id: id, title: titleFor(id) };
}

/**
 * An entity's title from the list the layout holds. Only a frame needs this —
 * its `entry_ids` are bare ids — and an id the sidebar has not loaded yet is
 * still a working way in, so it gets a label rather than being dropped.
 */
function titleFor(id) {
  return props.entities.find((e) => String(e._id) === id)?.title ?? 'An entity';
}

/**
 * A question as this panel renders it. `links` overrides the row's own
 * `entry_ids` for a frame, which carries them separately.
 */
function asRow(question, links = null) {
  return {
    _id: String(question._id),
    question: question.question,
    status: question.status,
    entities: (links ?? question.entry_ids ?? []).map(entityFor),
  };
}

/** Whether a row with this status belongs under the pill that is down. */
const matchesFilter = (rowStatus) => status.value === 'all' || rowStatus === status.value;

/** What `?status=` the query carries: nothing under "All". */
const queryStatus = () => (status.value === 'all' ? null : status.value);

/**
 * The list a page of the walk paints: what the walk has collected, with any
 * question asked from here since it began kept above it (see `localInserts`).
 * A page that already carries one wins — it is the server's own account of it.
 */
function painted(collected) {
  const landed = new Set(collected.map((r) => r._id));
  return [...localInserts.filter((r) => !landed.has(r._id)), ...collected];
}

/**
 * Keeps the local additions in step with the list, so a page that lands late
 * cannot repaint a row the server has since answered about — `row` null for a
 * question that left the list.
 */
function syncInserts(id, row = null) {
  if (!localInserts.length) return;
  localInserts = row
    ? localInserts.map((r) => (r._id === id ? row : r))
    : localInserts.filter((r) => r._id !== id);
}

/**
 * A control open on a row the list no longer holds has nothing left to write
 * to: the question was deleted elsewhere, or left the filter that is down. All
 * three of the row's own controls are checked, not just the picker — an editor
 * left open over a row that is gone would `PUT` a question that no longer
 * exists, and an armed ✕ would delete one the reader is no longer looking at.
 */
function closeRowControlsIfGone() {
  const gone = (id) => id && !rows.value.some((r) => r._id === id);
  const because = 'the list no longer holding that row';
  if (gone(relinkingId.value)) cancelRelink(because);
  if (gone(editingId.value)) cancelEdit(because);
  if (gone(confirmingId.value)) cancelDelete(because);
}

/**
 * The workspace's questions, a page at a time.
 *
 * Shaped on `loadEntities` (`composables/useEntities.js`): append, clear
 * `loading` after the first page so the list paints while the rest arrives, and
 * record a failed page instead of throwing — there is no caller above to catch
 * one, and the rows that did arrive are worth keeping.
 *
 * A server from before KOL-092's cap answers the bare array however it is
 * asked; the client and the API deploy independently (Netlify and Railway), so
 * a browser on this build can be talking to an older API. Then the array is the
 * whole answer and there is nothing to page.
 */
async function load(source) {
  const token = ++loadToken;
  const asked = queryStatus();
  loading.value = true;
  loadError.value = null;
  writeError.value = '';
  // This walk reads the whole query again, newest first, so it is the one that
  // carries anything asked from here.
  localInserts = [];
  const collected = [];
  let after = null;
  let pageNo = 0;

  try {
    do {
      const page = await getOpenQuestionPage({ status: asked, limit: QUESTION_PAGE_SIZE, after });
      if (token !== loadToken) {
        log('normal', `discarded page ${pageNo + 1} of the load from ${source}: a newer load owns the list`);
        return;
      }
      pageNo += 1;

      if (Array.isArray(page)) {
        rows.value = painted(page.map((q) => asRow(q)));
        loading.value = false;
        closeRowControlsIfGone();
        log('normal', `load from ${source}: an unpaged bare array of ${page.length} question(s) — an API from before the page cap`);
        return;
      }

      collected.push(...page.items.map((q) => asRow(q)));
      // Replaced rather than mutated, so the list repaints on the new array.
      rows.value = painted(collected);
      loading.value = false;
      closeRowControlsIfGone();
      after = page.nextAfter;
      log('normal', `load from ${source}: page ${pageNo} brought ${page.items.length} question(s), ${collected.length} on screen, next ${after ?? '(none)'}`);
      log('verbose', `load from ${source}: page ${pageNo} ids: ${page.items.map((q) => q._id).join(', ')}`);
    } while (after);

    log('normal', `load from ${source} finished: ${collected.length} question(s) over ${pageNo} page(s), status ${asked ?? '(any)'}`);
  } catch (err) {
    if (token !== loadToken) {
      log('normal', `ignored a failed page ${pageNo + 1} from the load from ${source}: a newer load owns the list (${err.message})`);
      return;
    }
    loadError.value = {
      message: err.status === 401 ? SESSION_EXPIRED : LOAD_FAILED,
      loaded: collected.length,
    };
    log('light', `load from ${source} failed on page ${pageNo + 1} with ${collected.length} question(s) on screen: ${err.status ?? 'no status'} ${err.message}`);
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

/** Awaitable, and exposed, so the layout and the retry can both ask for one. */
function reload(source = 'a reload') {
  return load(source);
}

/**
 * A pill. The query changes, so the list is re-read from the route rather than
 * narrowed here — see the template.
 */
function setStatus(next) {
  if (next === status.value) return;
  const from = status.value;
  status.value = next;
  log('normal', `status filter ${from} → ${next} (source: a status pill); re-querying the route`);
  return load(`the status filter set to ${next}`);
}

function open(entity) {
  log('normal', `opening ${entity._id} "${entity.title}" (source: a click on its question row)`);
  emit('open-entry', entity._id, entity.title);
}

/**
 * Asks a question, from the list of what is unanswered (KOL-173).
 *
 * The text is trimmed and the entities are the ones picked, and the row that
 * goes on the list is **the one the server answered with** — `POST` drops ids
 * outside the workspace rather than storing them, so the response is the only
 * honest account of what was linked (its `entry_ids` come back unpopulated,
 * which `entityFor` names from the layout's list).
 *
 * No entity picked is refused here, before the request: the route would take it
 * and the question would be readable from this one list and nowhere else.
 */
async function addQuestion() {
  const text = newQuestion.value.trim();
  if (!text || addPending.value) return;
  const chosen = newEntities.value.map((e) => String(e._id));
  if (!chosen.length) {
    addError.value = NEEDS_AN_ENTITY;
    log('light', `refused to send "${text}": no entity was picked for it (source: the add form)`);
    return;
  }
  addPending.value = true;
  addError.value = '';
  try {
    const created = await createOpenQuestion({ question: text, entry_ids: chosen });
    const row = asRow(created);
    // Against the pill that is down, like a frame: a created question is open,
    // so a "Resolved" list is not where it belongs — and it was still written.
    if (matchesFilter(row.status)) {
      localInserts = [row, ...localInserts.filter((r) => r._id !== row._id)];
      rows.value = [row, ...rows.value.filter((r) => r._id !== row._id)];
      log('light', `added ${row._id} at the top of the list: ${row.entities.length} entity(ies) [${row.entities.map((e) => e._id).join(', ')}] (source: the add form)`);
    } else {
      log('light', `created ${row._id}, not listed: status "${row.status}" is outside the "${status.value}" filter (source: the add form)`);
    }
    log('verbose', `server returned ${JSON.stringify(created)}`);
    newQuestion.value = '';
    newEntities.value = [];
    // The entity on screen behind this overlay may have just gained it.
    emit('written', { question: created, entry_ids: row.entities.map((e) => e._id) });
  } catch (err) {
    // The typed question and the entities picked for it stay in the form: the
    // question the server refused is not on the list, and retrying should not
    // mean naming it all again.
    addError.value = err.status === 401 ? WRITE_SESSION_EXPIRED : err.message;
    log('light', `asking "${text}" on [${chosen.join(', ')}] failed: ${err.status ?? 'no status'} ${err.message} (source: the add form)`);
  } finally {
    addPending.value = false;
  }
}

/** Opens the picker on a row, holding the entities it is linked to now. */
function startRelink(row) {
  if (pendingId.value) return;
  if (editingId.value) cancelEdit('the entity picker opening');  // moving a question is not rewriting it
  if (confirmingId.value) cancelDelete('the entity picker opening');  // nor deleting it
  relinkingId.value = row._id;
  relinkSelection.value = row.entities.map((e) => ({ _id: e._id, title: e.title }));
  relinkError.value = '';
  log('normal', `opened the entity picker on ${row._id} holding [${row.entities.map((e) => e._id).join(', ')}] (source: the Entities… button on that row)`);
}

function cancelRelink(source = 'the Cancel button on that row') {
  log('normal', `closed the entity picker open on ${relinkingId.value} with nothing written (source: ${source})`);
  relinkingId.value = null;
  relinkSelection.value = [];
  relinkError.value = '';
}

/**
 * Opens the row's text in an editor, holding what it says now. Exclusive with
 * the other two controls on a row: a question being rewritten is not one being
 * moved or deleted, and all three write the same document.
 */
function startEdit(row) {
  if (pendingId.value) return;
  if (relinkingId.value) cancelRelink('the editor opening on a row');
  if (confirmingId.value) cancelDelete('the editor opening on a row');
  editingId.value = row._id;
  editText.value = row.question;
  editError.value = '';
  log('normal', `opened the editor on ${row._id} holding ${JSON.stringify(row.question)} (source: the pencil on that row)`);
}

function cancelEdit(source = 'the Cancel button on that row') {
  log('normal', `closed the editor open on ${editingId.value} with nothing written (source: ${source})`);
  editingId.value = null;
  editText.value = '';
  editError.value = '';
}

/**
 * Rewrites a question's text (KOL-186) — the write this panel used to send
 * readers elsewhere for. `renameOpenQuestion` sends `question` alone, so a
 * status somebody else resolved while the editor was open cannot ride along
 * with the text, and the row is replaced with **what came back**: this panel's
 * rule for every write, because the server is the one that decides (it could
 * normalize or refuse the text).
 *
 * The same text written again is not a request: `PUT` would answer 200 and a
 * `question:updated` frame would go out to every other tab, saying a question
 * changed when nothing did.
 */
async function commitEdit(row) {
  const text = editText.value.trim();
  if (!text || pendingId.value) return;
  if (text === row.question) {
    log('light', `wrote nothing for ${row._id}: the text is unchanged (source: the Save button on that row)`);
    return cancelEdit('the text being unchanged');
  }
  pendingId.value = row._id;
  editError.value = '';
  try {
    const saved = await renameOpenQuestion(row._id, text);
    const savedRow = asRow(saved);
    rows.value = rows.value.map((r) => (r._id === savedRow._id ? savedRow : r));
    syncInserts(savedRow._id, savedRow);
    editingId.value = null;
    editText.value = '';
    log('light', `updated ${row._id}: question ${JSON.stringify(row.question)} → ${JSON.stringify(savedRow.question)} (source: the pencil on that row)`);
    log('verbose', `server returned ${JSON.stringify(saved)}`);
    // The entity on screen behind this overlay may be one of this question's
    // own, and it is still rendering the text this write replaced.
    emit('written', { question: saved, entry_ids: savedRow.entities.map((e) => e._id) });
  } catch (err) {
    // The editor stays open holding the typed text (KOL-156); the row keeps the
    // text the server still has. Nothing landed, so the layout is told nothing.
    editError.value = err.status === 401 ? WRITE_SESSION_EXPIRED : err.message;
    log('light', `rewriting ${row._id} to ${JSON.stringify(text)} failed: ${err.status ?? 'no status'} ${err.message} (source: the pencil on that row)`);
  } finally {
    pendingId.value = null;
  }
}

/** Opens the row's Delete / Keep choice and puts the keyboard on Delete. */
async function askDelete(row) {
  if (pendingId.value) return;
  confirmingId.value = row._id;
  writeError.value = '';
  log('normal', `asked whether to delete ${row._id} (source: the ✕ on that row)`);
  await nextTick();
  confirmButton?.focus();
}

function cancelDelete(source = 'the Keep button on that row') {
  log('normal', `kept ${confirmingId.value} (source: ${source})`);
  confirmingId.value = null;
  confirmButton = null;
}

/**
 * Deletes a question from the list that asked it (KOL-186). Until this, a
 * question asked by mistake from here could be resolved and never removed from
 * the screen that asked it — and `DELETE` was reachable only from an entity's
 * header, which a question attached to nothing has none of.
 *
 * The answer is a 204, so there is nothing to render: the row leaves the list
 * and leaves `localInserts` with it (a page of the walk fetched before the
 * delete would otherwise paint it back). The layout is told in the shape of the
 * `question:deleted` frame every *other* tab is getting — the id, the row as it
 * was, and the entities it was linked to, which is what decides whether the
 * detail panel under this overlay just lost a question.
 */
async function removeQuestion(row) {
  if (pendingId.value) return;
  // The guard lives here and not only in the template: nothing may delete a
  // question the reader was not asked about, so an unconfirmed call asks.
  if (confirmingId.value !== row._id) return askDelete(row);
  const links = row.entities.map((e) => e._id);
  pendingId.value = row._id;
  writeError.value = '';
  try {
    await deleteOpenQuestion(row._id);
    rows.value = rows.value.filter((r) => r._id !== row._id);
    syncInserts(row._id);
    confirmingId.value = null;
    confirmButton = null;
    if (editingId.value === row._id) cancelEdit('the row being deleted');
    if (relinkingId.value === row._id) cancelRelink('the row being deleted');
    log('light', `deleted ${row._id}: the whole question ${JSON.stringify(row.question)} on [${links.join(', ') || 'no entity'}] (source: the confirmed Delete on that row)`);
    emit('written', {
      questionId: row._id,
      question: { _id: row._id, question: row.question, status: row.status },
      entry_ids: links,
    });
  } catch (err) {
    // The choice stays open on the row the error names, so the retry is one
    // click away and no other row has quietly become armed.
    writeError.value = err.status === 401 ? WRITE_SESSION_EXPIRED : err.message;
    log('light', `deleting ${row._id} failed: ${err.status ?? 'no status'} ${err.message} (source: the confirmed Delete on that row)`);
  } finally {
    pendingId.value = null;
  }
}

/**
 * Moves a question to the entities picked for it — the write that was missing:
 * `setOpenQuestionEntries` had no caller anywhere under `client/src`, so a
 * question's links were fixed by whichever entity was open when it was asked.
 *
 * `PUT` syncs the back-links on both ends, and the row is replaced with what
 * came back (populated there, so the titles are the server's own). Emptying the
 * links is refused for the same reason the add is.
 */
async function commitRelink(row) {
  if (pendingId.value) return;
  const chosen = relinkSelection.value.map((e) => String(e._id));
  if (!chosen.length) {
    relinkError.value = NEEDS_AN_ENTITY;
    log('light', `refused to unlink ${row._id} from everything (source: the entity picker on that row)`);
    return;
  }
  const before = row.entities.map((e) => e._id);
  pendingId.value = row._id;
  relinkError.value = '';
  try {
    const saved = await setOpenQuestionEntries(row._id, chosen);
    const savedRow = asRow(saved);
    rows.value = rows.value.map((r) => (r._id === savedRow._id ? savedRow : r));
    syncInserts(savedRow._id, savedRow);
    relinkingId.value = null;
    relinkSelection.value = [];
    log('light', `updated ${row._id}: entities [${before.join(', ')}] → [${savedRow.entities.map((e) => e._id).join(', ')}] (source: the entity picker on that row)`);
    log('verbose', `server returned ${JSON.stringify(saved)}`);
    // Either end may be the entity on screen behind this overlay: one lost the
    // question, the other gained it, and both counts are stale until a refetch.
    emit('written', { question: saved, entry_ids: savedRow.entities.map((e) => e._id) });
  } catch (err) {
    // The picker stays open holding what was chosen; the row keeps its links.
    relinkError.value = err.status === 401 ? WRITE_SESSION_EXPIRED : err.message;
    log('light', `relinking ${row._id} to [${chosen.join(', ')}] failed: ${err.status ?? 'no status'} ${err.message} (source: the entity picker on that row)`);
  } finally {
    pendingId.value = null;
  }
}

/**
 * Resolve or reopen, in place. The row is replaced with **what came back**: the
 * server decides what the write did, and `setOpenQuestionStatus` sends `status`
 * alone so a stale question text on screen cannot ride along with it (KOL-104).
 *
 * A question that no longer matches the pill that is down leaves the list — it
 * is no longer part of the answer to the query this panel is showing.
 *
 * And the layout is told, the way the add and the relink tell it (KOL-182): the
 * server leaves this tab out of its own `question:*` frames, so the status the
 * detail panel under the overlay is rendering — the open count on its header
 * and the question's own badge — is the status before this write until the
 * refetch `written` asks for. Every other tab was repainted by the frame.
 */
async function toggleStatus(row) {
  if (pendingId.value) return;
  const next = row.status === 'resolved' ? 'open' : 'resolved';
  pendingId.value = row._id;
  writeError.value = '';
  try {
    const saved = await setOpenQuestionStatus(row._id, next);
    const savedRow = asRow(saved);
    if (matchesFilter(savedRow.status)) {
      rows.value = rows.value.map((r) => (r._id === savedRow._id ? savedRow : r));
      syncInserts(savedRow._id, savedRow);
      log('light', `updated ${row._id}: status ${row.status} → ${savedRow.status} (source: the status badge on that row)`);
    } else {
      rows.value = rows.value.filter((r) => r._id !== savedRow._id);
      syncInserts(savedRow._id);
      closeRowControlsIfGone();
      log('light', `updated ${row._id}: status ${row.status} → ${savedRow.status}, and dropped from the list (source: the status badge on that row; the "${status.value}" filter no longer matches it)`);
    }
    log('verbose', `server returned ${JSON.stringify(saved)}`);
    // Whichever entity is on screen behind this overlay may be one of this
    // question's own, and it is still counting it under the old status.
    emit('written', { question: saved, entry_ids: savedRow.entities.map((e) => e._id) });
    log('light', `told the layout ${row._id} is now "${savedRow.status}" on [${savedRow.entities.map((e) => e._id).join(', ')}] (source: the status badge on that row)`);
  } catch (err) {
    writeError.value = err.status === 401
      ? 'Your session has expired. Sign in again to change a question.'
      : err.message;
    log('light', `changing the status of ${row._id} to ${next} failed: ${err.status ?? 'no status'} ${err.message} (source: the status badge on that row)`);
  } finally {
    pendingId.value = null;
  }
}

/**
 * A `question:*` frame from another tab or an AI client, applied to the list
 * without a request (KOL-116's payload is what makes that possible: the row,
 * plus the bare ids it links to).
 *
 * The frame is applied **against the pill that is down**, which is the only way
 * this list can stay the answer to the query it ran: a question resolved
 * elsewhere leaves an "Open" list, one reopened joins it, and the newest-first
 * order the route answers in puts a created question at the top — its `_id` is
 * the largest, and `_id` descending is the route's sort.
 *
 * @param {'question:created'|'question:updated'|'question:deleted'} frame
 * @param {{ question?: object, questionId?: string, entry_ids?: string[] }} payload
 */
function applyFrame(frame, payload = {}) {
  const id = String(payload.questionId ?? payload.question?._id ?? '');
  if (!id) {
    log('light', `dropped a ${frame} frame naming no question (source: the /events stream)`);
    return;
  }
  const held = rows.value.some((r) => r._id === id);

  if (frame === 'question:deleted') {
    if (!held) return log('normal', `${frame} for ${id}: not listed here, nothing to drop (source: the /events stream)`);
    rows.value = rows.value.filter((r) => r._id !== id);
    syncInserts(id);
    closeRowControlsIfGone();
    return log('light', `dropped ${id} from the list (source: a ${frame} frame)`);
  }

  if (!payload.question) {
    log('light', `dropped a ${frame} frame for ${id} carrying no row (source: the /events stream)`);
    return;
  }
  const row = asRow(payload.question, payload.entry_ids);
  log('verbose', `${frame} frame for ${id}: ${JSON.stringify(payload.question)} on [${(payload.entry_ids ?? []).join(', ')}]`);

  if (!matchesFilter(row.status)) {
    if (!held) return log('normal', `${frame} for ${id}: status "${row.status}" is outside the "${status.value}" filter (source: the /events stream)`);
    rows.value = rows.value.filter((r) => r._id !== id);
    syncInserts(id);
    closeRowControlsIfGone();
    return log('light', `dropped ${id} from the list: its status is now "${row.status}", outside the "${status.value}" filter (source: a ${frame} frame)`);
  }

  if (held) {
    rows.value = rows.value.map((r) => (r._id === id ? row : r));
    syncInserts(id, row);
    return log('light', `moved ${id} in place: status "${row.status}", ${row.entities.length} entity(ies) (source: a ${frame} frame)`);
  }
  // Newest first, so a question this list has not seen goes to the top. On a
  // `question:updated` that means one whose status just joined the filter.
  rows.value = [row, ...rows.value];
  log('light', `added ${id} at the top of the list: status "${row.status}" (source: a ${frame} frame)`);
}

onMounted(() => load('the open-question panel opening'));

defineExpose({ applyFrame, reload });
</script>

<style scoped>
/* The same layer family as the graph overlay, one step over it: both are
   full-view overlays inside the layout, and the Escape order in WikiLayout is
   this stacking order (settings is 600, the cheatsheet 700). */
.oq-panel {
  position: absolute;
  inset: 0;
  z-index: 550;
  display: flex;
  flex-direction: column;
  background: #0a0a0a;
}

.oq-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid #1e1e1e;
  background: #0f0f0f;
}

.oq-panel-title { font-size: 13px; font-weight: 600; color: #ccc; }
.oq-stats { margin-left: auto; font-size: 11px; color: #555; }

.oq-panel-close {
  flex-shrink: 0;
  background: none;
  border: none;
  color: #666;
  font-size: 14px;
  cursor: pointer;
  padding: 2px 4px;
}
.oq-panel-close:hover { color: #ccc; }

.oq-filters { display: flex; gap: 5px; }

.oq-pill {
  padding: 3px 10px;
  font-size: 11px;
  color: #888;
  background: #161616;
  border: 1px solid #262626;
  border-radius: 999px;
  cursor: pointer;
  user-select: none;
}
.oq-pill:hover { color: #ccc; }
.oq-pill.active { color: #0a0a0a; background: #9aa7b4; border-color: #9aa7b4; }

.oq-error {
  margin: 0;
  padding: 8px 16px;
  font-size: 12px;
  color: #e07070;
  background: #1c1212;
  border-bottom: 1px solid #3a2020;
}

.oq-load-failed {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  font-size: 12px;
  line-height: 1.4;
  color: #e0c070;
  background: #1a1508;
  border-bottom: 1px solid #332a10;
}

.oq-scroll { flex: 1; min-height: 0; overflow-y: auto; }

.oq-rows { list-style: none; margin: 0; padding: 8px 0; display: flex; flex-direction: column; }

.oq-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid #141414;
}
.oq-row:hover { background: #101010; }
.oq-row-resolved .oq-question { color: #666; text-decoration: line-through; }

.oq-status {
  flex: 0 0 auto;
  margin-top: 1px;
  padding: 2px 8px;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #c9a227;
  background: #1a1508;
  border: 1px solid #332a10;
  border-radius: 999px;
}
.oq-row-resolved .oq-status { color: #6a8a6a; background: #0f1a0f; border-color: #1e331e; }

.oq-status-btn { cursor: pointer; font-family: inherit; }
.oq-status-btn:hover:not(:disabled) { filter: brightness(1.4); }
.oq-status-btn:disabled { opacity: 0.4; cursor: default; }

.oq-row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }

.oq-question {
  font-size: 13px;
  line-height: 1.5;
  color: #d0d0d0;
  text-align: left;
}
.oq-question-btn {
  padding: 0;
  background: none;
  border: none;
  font-family: inherit;
  cursor: pointer;
}
.oq-question-btn:hover { color: #fff; }

.oq-attached { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }

.oq-entity {
  padding: 1px 7px;
  font-size: 11px;
  font-family: inherit;
  color: #8a9aa8;
  background: #121a20;
  border: 1px solid #1e2a33;
  border-radius: 4px;
  cursor: pointer;
}
.oq-entity:hover { color: #cfe0ec; border-color: #2e4150; }

.oq-unattached { font-size: 11px; font-style: italic; color: #555; }

.oq-empty {
  padding: 40px 20px;
  color: #444;
  font-size: 13px;
  text-align: center;
}
.oq-empty-title { margin: 0 0 6px; color: #888; font-size: 14px; font-weight: 600; }
.oq-empty-body { margin: 0 auto 14px; max-width: 320px; color: #555; line-height: 1.5; }

.oq-btn {
  flex-shrink: 0;
  padding: 5px 10px;
  background: none;
  border: 1px solid #2a2a2a;
  border-radius: 6px;
  color: #aaa;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}
.oq-btn:hover:not(:disabled) { background: #1a1a1a; }
.oq-btn:disabled { opacity: 0.4; cursor: default; }
.oq-btn-primary { color: #0a0a0a; background: #9aa7b4; border-color: #9aa7b4; }
.oq-btn-primary:hover:not(:disabled) { background: #b0bcc8; }
.oq-btn-danger { color: #e07070; border-color: #5a2a2a; }
.oq-btn-danger:hover:not(:disabled) { background: #2a1a1a; }

/* The add form, under the toolbar and over the list (KOL-173). */
.oq-add {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid #1e1e1e;
  background: #0d0d0d;
}
.oq-add-text { flex: 2 1 240px; font-size: 12px; }
.oq-add-picker { flex: 1 1 200px; }

.oq-form-error { flex-basis: 100%; margin: 0; font-size: 12px; color: #e07070; }

.oq-relink-form { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; }
.oq-relink-picker { flex: 1 1 220px; }

/* The editor that replaces the question text on a row (KOL-186). */
.oq-edit-form { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.oq-edit-text { flex: 1 1 260px; min-width: 0; font-size: 13px; }

.oq-relink,
.oq-action {
  padding: 1px 7px;
  font-size: 11px;
  font-family: inherit;
  color: #6a7a88;
  background: none;
  border: 1px dashed #26323a;
  border-radius: 4px;
  cursor: pointer;
}
.oq-relink:hover:not(:disabled),
.oq-action:hover:not(:disabled) { color: #cfe0ec; border-color: #2e4150; }
.oq-relink:disabled,
.oq-action:disabled { opacity: 0.5; cursor: default; }

/* The pencil's svg sits on the text baseline without this. */
.oq-action { display: inline-flex; align-items: center; line-height: 1.4; }
.oq-action-danger:hover:not(:disabled) { color: #e07070; border-color: #5a2a2a; }

.oq-confirm { font-size: 11px; color: #e07070; align-self: center; }
</style>
