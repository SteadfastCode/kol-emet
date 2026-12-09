<template>
  <div class="draft-list">
    <div class="draft-head">
      <p class="draft-note">
        Every draft this workspace has generated. Nothing here has touched the graph unless its
        row says so — a draft is a set of proposed changes, and reviewing one picks up exactly
        where it was left.
      </p>
      <button type="button" class="btn-sm primary" @click="$emit('new-draft')">New draft</button>
    </div>

    <!-- A walk that stopped partway leaves a list that looks finished — the
         spinner is cleared after the first page — so it says so, with the
         retry that finishes it. The sentence is in its own span so the rows it
         is counting are not inside the thing announcing them. -->
    <div v-if="loadError" class="draft-load-failed" role="status">
      <span class="draft-error">{{ loadError.message }}<template v-if="loadError.loaded"> Showing {{ loadError.loaded }} draft{{ loadError.loaded === 1 ? '' : 's' }}.</template></span>
      <button type="button" class="mini" @click="reload('the Retry button on the failed-load notice')">Retry</button>
    </div>

    <p v-if="loading" class="draft-note">Loading drafts…</p>
    <template v-else>
      <!-- Only when the walk actually finished: an empty list and a lost page
           look identical, and this sentence would be a lie about the second. -->
      <p v-if="!drafts.length && !loadError" class="draft-empty">
        No drafts yet. Paste or import some notes and the first one will be waiting here.
      </p>
      <ul v-else-if="drafts.length" class="draft-rows">
        <li v-for="(d, i) in drafts" :key="d._id" class="draft-row">
          <div class="draft-info">
            <span class="draft-title">{{ titleOf(d) }}</span>
            <span class="draft-meta">
              {{ when(d) }} · {{ producerLabel(d) }} ·
              <span class="draft-status" :class="`is-${d.status}`">{{ statusLabel(d) }}</span>
            </span>
            <span class="draft-counts">{{ tallyOf(d) }}</span>
            <!-- A failed run's own sentence, which is the only thing this row can
                 offer: there is no draft behind it to open. -->
            <span v-if="d.status === 'failed'" class="draft-why">{{ failureOf(d) }}</span>
          </div>

          <div class="draft-actions">
            <template v-if="confirmingId === d._id">
              <span class="draft-confirm">Discard this draft?</span>
              <button
                :ref="(el) => { if (el) confirmButton = el; }"
                type="button" class="mini danger"
                title="It stops being listed; it is not deleted"
                :disabled="busyId === d._id"
                @click="discard(d, i)"
              >{{ busyId === d._id ? 'Discarding…' : 'Discard' }}</button>
              <button
                type="button" class="mini"
                :disabled="busyId === d._id"
                @click="cancelDiscard"
              >Keep</button>
            </template>
            <template v-else>
              <button
                v-if="openable(d)"
                type="button" class="mini"
                :disabled="busyId === d._id"
                @click="open(d, i)"
              >{{ d.status === 'applied' ? 'View' : 'Review' }}</button>
              <!-- Not openable, and said as what it is rather than as a greyed
                   Review: a run still going has no items yet, and a failed one
                   never will. -->
              <span v-else class="draft-pending">{{ d.status === 'generating' ? 'Still running' : 'Nothing to review' }}</span>
              <button
                v-if="canWrite && d.status !== 'generating'"
                type="button" class="mini"
                title="Stop listing this draft"
                @click="askDiscard(d, i)"
              >Discard</button>
            </template>
          </div>

          <!-- Beside the row it was refused on, not above the list: the row is
               where the choice that follows a refusal is made. -->
          <p v-if="rowErrors[d._id]" class="draft-error draft-row-error" role="alert">
            {{ rowErrors[d._id] }}
          </p>
        </li>
      </ul>
    </template>
  </div>
</template>

<script setup>
import { ref, onMounted, nextTick } from 'vue';
import { listDrafts, discardDraft, DRAFT_PAGE_SIZE } from '../../api/drafts.js';

/**
 * The drafts list — the generator overlay's first stage (KOL-160).
 *
 * The generating screen has always promised "Closing this panel won't cancel
 * it — the draft will be waiting in your list", and the applied screen
 * "{n} failed. Reopen the draft to see why." There was no list and no way
 * back: `GET /drafts` and `DELETE /drafts/:id` were finished and wrapped in
 * `api/drafts.js`, and nothing called either. A review interrupted by a closed
 * tab, a reload or a generation that outlived its connection was unreachable,
 * a half-reviewed draft could never be finished, and nothing could discard one.
 *
 * The rows are rendered in the order the route sends them — newest first,
 * `discarded` excluded. Deliberately not re-sorted here: the order is the
 * server's (`sort({ _id: -1 })`), and a second copy of that rule in the client
 * is a copy that can disagree with it.
 *
 * **Not a one-page view** (KOL-172). The route served 50 rows and said nothing
 * about the 51st, and this component rendered whatever arrived: a workspace that
 * had generated 51 times could not reach its oldest draft — not to review it,
 * not to finish a half-reviewed one, not to discard it — and nothing on screen
 * said a row was missing. The rows do not age out on their own either; `DELETE`
 * is a soft discard precisely because the row is the training corpus. So it
 * walks pages exactly as the sidebar walks entities
 * (`composables/useEntities.js`) and the question panel walks questions
 * (`OpenQuestionPanel.vue`): append, paint after the *first* page, and a page
 * that fails keeps what arrived and says so, because a walk that stops halfway
 * leaves a list indistinguishable from a complete one.
 *
 * `GET /drafts` projects away `items`, the source text and the raw model output
 * — the list view only needs counts — so a row shows exactly what that
 * projection leaves: when it was made, what produced it, its status, the
 * denormalised `counts`, and (for a failed run) `diagnostics.error`, which is
 * a sentence written for the person whose run it was and never a caught
 * error's own text.
 *
 * Three things a row deliberately does NOT offer:
 *
 *   - **Review on a `generating` or `failed` row.** There is nothing behind
 *     either: a run in flight has no items yet, and a failed one never will.
 *     The lazy sweep in `GET /drafts` ages a run abandoned for ten minutes into
 *     `failed`, which is the honest answer to a generation whose stream is
 *     gone — not something to resume.
 *   - **Discard on a `generating` row.** `POST /drafts` finishes the run after
 *     a client disconnect and saves the document with `status = 'ready'`, so a
 *     discard sent mid-run would be overwritten by the generation that is still
 *     paying for itself — the row would come back. It becomes discardable as
 *     soon as it settles, by the sweep if nothing else.
 *   - **Discard at all, without `canWrite`.** `/drafts` sits behind
 *     `requireWriteRole`, which lets a `viewer` read and refuses every unsafe
 *     method with `403 NOT_WORKSPACE_EDITOR`, so the control would be a button
 *     that only ever fails (KOL-150). The list itself stays readable.
 *
 * Discarding asks first, inline on the row — the shape EntityHeader's open
 * questions and PasskeySettings use — because the row is the only thing left of
 * a session that has ended, and a mis-click takes the whole review with it.
 * It is a soft `status: 'discarded'`: the row is the training corpus and is
 * never removed by this route.
 *
 * Tiered debug logging: set localStorage.DRAFT_LOG_LEVEL to
 * off | light | normal | verbose (default light). This is the one surface whose
 * entire content is a session that has already ended, so the light tier names
 * the row a change came from and not just the id:
 *   light   — every draft opened and every discard sent from here and how it
 *             ended, naming the row it came from, plus every failed page with
 *             how many rows were already on screen when it failed
 *   normal  — light, plus each load and page that landed with the source that
 *             asked for it, every page discarded because a newer load took the
 *             list, and what a finished load held, by status
 *   verbose — normal, plus every row listed
 */

const props = defineProps({
  canWrite: { type: Boolean, default: true },
});
const emit = defineEmits(['open', 'new-draft']);

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('DRAFT_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[configured] ?? LEVELS.light) >= LEVELS[level]) console.log(`[drafts:${level}] ${msg}`);
}

const drafts    = ref([]);
const loading   = ref(true);
/** `{ message, loaded }` when a page of the walk failed, null otherwise. */
const loadError = ref(null);
/**
 * Which `load` run owns `drafts`. A load is several requests and two things
 * start one — the mount and the retry — so two can overlap; without this the
 * slower run's later pages would append onto the faster run's list and the same
 * draft would be listed twice.
 */
let loadToken = 0;
/** The id of the row whose Discard is asking, or null. One asks at a time. */
const confirmingId = ref(null);
/** The id of the discard in flight, or null. */
const busyId = ref(null);
/** Refusals, by draft id — rendered on the row they were refused on. */
const rowErrors = ref({});

/**
 * The Discard of the row being confirmed, so the keyboard can reach it: the
 * button that had focus is the one the confirmation replaces, and without this
 * the focus falls to the body.
 */
let confirmButton = null;

const SESSION_EXPIRED = 'Your session has expired. Sign in again to discard a draft.';
const SESSION_EXPIRED_LOAD = 'Your session has expired. Sign in again to see your drafts.';
/** A first page that failed: there is nothing on screen to qualify. */
const LOAD_FAILED = 'Could not load your drafts.';
/** A later page that failed: the rows that did arrive are worth keeping. */
const PARTIAL_LOAD_FAILED = 'Some of this workspace’s drafts could not be loaded.';

const PRODUCERS = {
  'braindump':        'notes',
  'docker-compose':   'docker-compose',
  'openapi':          'OpenAPI',
  'kubernetes':       'Kubernetes',
  'sql-schema':       'SQL schema',
  'package-manifest': 'package manifest',
};

const STATUSES = {
  generating:        'generating',
  ready:             'ready to review',
  failed:            'failed',
  applied:           'added to your wiki',
  partially_applied: 'partly added',
};

/** The filename a producer stored, or the opening words of a braindump. */
function titleOf(d) {
  return d.title?.trim() || 'Untitled draft';
}

function producerLabel(d) {
  const producer = d.source?.producer;
  return PRODUCERS[producer] ?? producer ?? 'unknown source';
}

function statusLabel(d) {
  return STATUSES[d.status] ?? d.status;
}

function when(d) {
  const at = new Date(d.createdAt);
  return Number.isNaN(at.getTime()) ? 'date unknown' : at.toLocaleString();
}

/** What a failed run said about itself, in its own stored sentence. */
function failureOf(d) {
  return d.diagnostics?.error || 'The run did not finish, and did not say why.';
}

/**
 * A row leads back into `DraftReview` only when there is a draft behind it to
 * review. `partially_applied` counts: that is exactly the half-finished review
 * this list exists to reach.
 */
function openable(d) {
  return d.status === 'ready' || d.status === 'partially_applied' || d.status === 'applied';
}

/** The counts the route is projected for, in the review's own vocabulary. */
function tallyOf(d) {
  const c = d.counts ?? {};
  const keeping = (c.accepted ?? 0) + (c.edited ?? 0);
  const parts = [`${c.proposed ?? 0} proposed`];
  if (c.pending)  parts.push(`${c.pending} still to decide`);
  if (keeping)    parts.push(`${keeping} keeping`);
  if (c.rejected) parts.push(`${c.rejected} skipped`);
  if (c.applied)  parts.push(`${c.applied} added`);
  if (c.failed)   parts.push(`${c.failed} failed to add`);
  if (c.dropped)  parts.push(`${c.dropped} left out`);
  return parts.join(' · ');
}

/** `row 2 of 5` — which row a change came from, which is the point of the log. */
const rowRef = (d, i) => `row ${i + 1} of ${drafts.value.length}, "${titleOf(d)}" (${d._id}, ${d.status})`;

/** What a finished load holds, by status — the one line worth a tier of its own. */
function logWhatLanded(source, pageNo) {
  const byStatus = drafts.value.reduce((acc, d) => {
    acc[d.status] = (acc[d.status] ?? 0) + 1;
    return acc;
  }, {});
  const summary = Object.entries(byStatus).map(([s, n]) => `${n} ${s}`).join(', ') || 'none';
  log('normal', `${drafts.value.length} draft(s) listed over ${pageNo} page(s) — ${summary} (source: ${source})`);
  drafts.value.forEach((d, i) => log('verbose', `${rowRef(d, i)} made ${d.createdAt} from ${producerLabel(d)} — ${tallyOf(d)}`));
}

/**
 * The workspace's drafts, a page at a time.
 *
 * Shaped on `loadEntities` (`composables/useEntities.js`): append, clear
 * `loading` after the first page so the list paints while the rest arrives, and
 * record a failed page instead of throwing — there is no caller above to catch
 * one, and the rows that did arrive are the only way back into a review that
 * was interrupted.
 *
 * A server from before KOL-172's cursor answers the bare array however it is
 * asked; the client and the API deploy independently (Netlify and Railway), so
 * a browser on this build can be talking to an older API. Then the array is the
 * whole answer and there is nothing to page.
 */
async function load(source = 'GET /drafts on the list opening') {
  const token = ++loadToken;
  loading.value = true;
  loadError.value = null;
  const collected = [];
  let after = null;
  let pageNo = 0;

  try {
    do {
      const page = await listDrafts({ limit: DRAFT_PAGE_SIZE, after });
      if (token !== loadToken) {
        log('normal', `discarded page ${pageNo + 1} of the load from ${source}: a newer load owns the list`);
        return;
      }
      pageNo += 1;

      if (Array.isArray(page)) {
        drafts.value = page;
        loading.value = false;
        log('normal', `load from ${source}: an unpaged bare array of ${page.length} draft(s) — an API from before the page cursor`);
        logWhatLanded(source, pageNo);
        return;
      }

      collected.push(...page.items);
      // Replaced rather than mutated, so the list repaints on the new array.
      drafts.value = [...collected];
      loading.value = false;
      after = page.nextAfter;
      log('normal', `load from ${source}: page ${pageNo} brought ${page.items.length} draft(s), ${collected.length} on screen, next ${after ?? '(none)'}`);
    } while (after);

    logWhatLanded(source, pageNo);
  } catch (err) {
    if (token !== loadToken) {
      log('normal', `ignored a failed page ${pageNo + 1} from the load from ${source}: a newer load owns the list (${err.message})`);
      return;
    }
    // What is on screen, which is not always what this walk collected: a retry
    // whose own first page fails leaves the previous walk's rows up, and
    // "Could not load your drafts" would be a sentence contradicted by the
    // list under it.
    const onScreen = collected.length || drafts.value.length;
    let message = onScreen ? PARTIAL_LOAD_FAILED : LOAD_FAILED;
    if (err.status === 401) message = SESSION_EXPIRED_LOAD;
    loadError.value = { message, loaded: onScreen };
    log('light', `load from ${source} failed on page ${pageNo + 1} with ${onScreen} draft(s) on screen: ${err.status ?? 'no status'} ${err.message}`);
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

/** Awaitable, and named, so the retry says what asked for the walk. */
function reload(source) {
  return load(source);
}

function open(d, i) {
  log('light', `opening draft ${d._id} for review (source: ${d.status === 'applied' ? 'View' : 'Review'} on ${rowRef(d, i)})`);
  emit('open', String(d._id));
}

async function askDiscard(d, i) {
  confirmingId.value = d._id;
  rowErrors.value = { ...rowErrors.value, [d._id]: undefined };
  log('normal', `asking before discarding (source: Discard on ${rowRef(d, i)})`);
  await nextTick();
  confirmButton?.focus?.();
}

function cancelDiscard() {
  confirmingId.value = null;
  confirmButton = null;
}

async function discard(d, i) {
  const where = rowRef(d, i);
  busyId.value = d._id;
  try {
    await discardDraft(d._id);
    log('light', `discarded draft ${d._id} — soft, the row stays in the corpus (source: Discard confirmed on ${where})`);
    // Dropped from the list rather than refetched, for the same reason the
    // server would stop listing it: it is `discarded` now.
    drafts.value = drafts.value.filter(row => row._id !== d._id);
    confirmingId.value = null;
    confirmButton = null;
  } catch (err) {
    log('light', `discarding draft ${d._id} failed: ${err.status ?? 'no status'} ${err.message} (source: Discard confirmed on ${where})`);
    let message = err.message;
    if (err.status === 401) message = SESSION_EXPIRED;
    else if (err.status === 403) message = 'You can read this workspace but not change it, so this draft cannot be discarded.';
    else if (err.status === 404) message = 'That draft is already gone. Reopen this list to refresh it.';
    rowErrors.value = { ...rowErrors.value, [d._id]: message };
    // The confirmation closes but the row stays, with the reason beside it:
    // the row is what the next choice is made on.
    confirmingId.value = null;
    confirmButton = null;
  } finally {
    busyId.value = null;
  }
}

onMounted(() => load('GET /drafts on the list opening'));
</script>

<style scoped>
.draft-list { display: flex; flex-direction: column; gap: 12px; }

.draft-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.draft-note { margin: 0; max-width: 62ch; font-size: 13px; line-height: 1.55; color: #888; }
.draft-empty { margin: 32px 0 0; text-align: center; font-size: 13px; line-height: 1.6; color: #666; }
.draft-error { margin: 0; font-size: 12px; line-height: 1.5; color: #e07070; }
.draft-row-error { flex: 1 0 100%; }

.draft-load-failed {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  background: #1a1210;
  border: 1px solid #3a2420;
  border-radius: 8px;
}

.draft-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }

.draft-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 12px;
  background: #111;
  border: 1px solid #1e1e1e;
  border-radius: 8px;
}

.draft-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.draft-title {
  font-size: 14px; color: #ccc;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.draft-meta   { font-size: 12px; color: #777; }
.draft-counts { font-size: 11px; color: #666; }
.draft-why    { font-size: 11px; line-height: 1.5; color: #c08a30; }

.draft-status.is-ready             { color: #6a9a5a; }
.draft-status.is-generating        { color: #6a8ab5; }
.draft-status.is-failed            { color: #c07070; }
.draft-status.is-partially_applied { color: #c08a30; }

.draft-actions { flex-shrink: 0; display: flex; align-items: center; gap: 6px; }
.draft-confirm { font-size: 12px; color: #c9a227; }
.draft-pending { font-size: 11px; color: #555; }

.mini {
  flex-shrink: 0;
  padding: 6px 10px;
  background: none;
  border: 1px solid #2a2a2a;
  border-radius: 6px;
  color: #aaa;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
}
.mini:hover:not(:disabled) { background: #1a1a1a; }
.mini:disabled { opacity: 0.4; cursor: default; }
.mini.danger { border-color: #4a2020; color: #e0a0a0; }
.mini.danger:hover:not(:disabled) { background: #2a1616; }
</style>
