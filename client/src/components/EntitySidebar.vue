<template>
  <div class="entity-list">
    <!-- Header -->
    <div class="list-header">
      <div class="header-top">
        <span class="site-title">Kol Emet</span>
        <div class="header-actions">
          <!-- Hidden for a viewer (KOL-150): `POST /entities` is refused with
               403 NOT_WORKSPACE_EDITOR, so this used to open an editor whose
               Save could not land. -->
          <button v-if="canWrite" class="btn-sm primary" @click="$emit('new-entry')">+ New</button>
          <!-- Selection mode (KOL-192): the one way to act on several entities at once. Behind
               `canWrite` like `+ New` two lines up and for the same reason — `POST /tags/bulk` and
               `POST /entities/bulk-category` and `POST /entities/bulk-delete` are all mounted
               behind `requireWriteRole`, so every write it leads to is a 403 for a viewer, and a
               checkbox that cannot be acted on is a control that lies. -->
          <button
            v-if="canWrite"
            class="btn-sm"
            :class="{ active: selecting }"
            :title="selecting ? 'Leave selection mode' : 'Select several entities to tag, re-type or delete at once'"
            @click="toggleSelecting"
          >{{ selecting ? 'Done' : 'Select' }}</button>
          <button
            class="btn-sm btn-icon"
            :class="{ active: graphOpen }"
            title="Relationship Graph"
            @click="$emit('graph')"
          >
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="14" height="14">
              <circle cx="4"  cy="10" r="2"/>
              <circle cx="16" cy="4"  r="2"/>
              <circle cx="16" cy="16" r="2"/>
              <circle cx="10" cy="10" r="2"/>
              <line x1="6"  y1="10" x2="8"  y2="10"/>
              <line x1="12" y1="10" x2="14" y2="5"/>
              <line x1="12" y1="10" x2="14" y2="15"/>
            </svg>
          </button>
          <!-- The workspace's open questions (KOL-152): what the graph does not know yet, in one
               place rather than one entity at a time. The `q` key opens the same panel. -->
          <button
            class="btn-sm"
            :class="{ active: questionsOpen }"
            title="Open questions in this workspace ( q )"
            @click="$emit('questions')"
          >Questions</button>
          <!-- Hidden for a viewer too (KOL-162), two lines under the `+ New` KOL-150 gated:
               `/drafts` is mounted behind `requireWriteRole`, so a generation is a 403 and so is
               the Apply at the end of one — and the generator is a long way to find that out, a
               pasted document and a minute of waiting first. The list behind this button is a
               read, but nothing a viewer can reach puts a draft in it. -->
          <button v-if="canWrite" class="btn-sm" title="Generate a draft from notes" @click="$emit('generate')">Draft</button>
          <button class="btn-sm" title="AI Chat" @click="$emit('chat')">AI</button>
          <button class="btn-sm" @click="$emit('settings')">Settings</button>
          <button class="btn-sm" @click="$emit('logout')">Sign out</button>
        </div>
      </div>

      <div class="search-row">
        <input
          ref="searchInput"
          :value="searchQuery"
          class="search-input"
          placeholder="Search entries… ( / )"
          @input="$emit('search', $event.target.value)"
        />
        <!-- The `?` key opens the same sheet, but a key you have to guess is a key nobody
             presses — so the sheet has a button too, beside the one shortcut the UI already
             names (KOL-072). -->
        <button
          class="btn-sm shortcut-hint"
          type="button"
          title="Keyboard shortcuts ( ? )"
          aria-label="Keyboard shortcuts"
          @click="$emit('shortcuts')"
        >?</button>
      </div>

      <div class="cat-pills">
        <span
          v-for="cat in ['All', ...categoryNames]"
          :key="cat"
          class="pill"
          :class="{ active: (activeCat === cat || (cat === 'All' && !activeCat)) && !activeTag }"
          @click="$emit('set-cat', cat)"
        >{{ cat }}</span>
        <span v-if="activeTag" class="pill active" @click="$emit('clear-tag')">#{{ activeTag }} ✕</span>
      </div>

      <!-- The count and the list's order share a row (KOL-198). The order control is here, above
           the list and under the filters, because it is the same kind of thing as the pills — a
           statement about which rows are shown and in what order — and because the list below is
           virtualized, so a control inside the scroll area would scroll away from what it orders.

           Two buttons rather than a `<select>`: there are exactly two orders, and a two-way choice
           where both options fit is one press rather than two. `aria-pressed` is what carries the
           state to a screen reader; the group has a label of its own, because "A–Z" and "Recent"
           read as nothing on their own. -->
      <div class="count-row">
        <span class="entity-count">
          {{ entities.length }} entities<span v-if="searching"> · searching…</span>
        </span>
        <div class="list-order" role="group" aria-label="Order the list">
          <button
            v-for="option in SORT_OPTIONS"
            :key="option.value"
            type="button"
            class="order-btn"
            :class="{ active: sort === option.value }"
            :aria-pressed="sort === option.value"
            :title="option.title"
            @click="$emit('set-sort', option.value)"
          >{{ option.label }}</button>
        </div>
      </div>

      <!-- A search asks for the first `SEARCH_RESULT_LIMIT` matches and no more
           (KOL-082): an unbounded `?q=` serialized a whole workspace on the one
           event loop every tenant shares, for a single typed letter. The cap is
           the fix; this line is what keeps it honest. Without it the count
           above would present the first page of 1,284 matches as the answer,
           and the pills would narrow that page while looking like they narrow
           the search. -->
      <div v-if="searchTruncation" class="search-capped">
        First {{ searchTruncation.returned }} of {{ searchTruncation.total }} matches —
        narrow the search to see the rest.
      </div>

      <!-- The load walks the workspace a page at a time and the spinner is gone
           after the first one (KOL-067), so a page that fails halfway leaves a
           list that looks finished: the count above it reads as the whole
           workspace (KOL-083). This line is the count's other caveat — what is
           actually there, out of what there is — and the retry is the way back
           to a whole list. Stated about the walk rather than about the rows on
           screen, because the pills and the search box narrow those. -->
      <div v-if="loadError" class="load-failed">
        <span>
          {{ loadError.message }}
          <template v-if="loadError.loaded">
            Showing {{ loadError.loaded }}<template v-if="loadError.total"> of {{ loadError.total }}</template> entities.
          </template>
        </span>
        <button class="btn-sm" @click="$emit('retry-load')">Retry</button>
      </div>
    </div>

    <!-- The selection bar (KOL-192): what is ticked, a way to untick it all, and the writes that
         act on the set — tags (KOL-192), the entity type (KOL-196) and the delete (KOL-202). Above the list rather than inside it, because the list is
         virtualized — a bar in the scroll area would scroll away from the rows it describes —
         and because the count is of *ticked* rows, which is not the same as the rows on screen:
         a filter change keeps the selection (see useSelection.js), so some of what is counted
         here may be filtered out of the list below. -->
    <div v-if="selecting" class="selection-bar">
      <div class="selection-top">
        <span class="selection-count">
          {{ selectedCount }} selected<span v-if="selectedCount && hiddenSelectedCount"> · {{ hiddenSelectedCount }} not in this view</span>
        </span>
        <button class="btn-sm" :disabled="!selectedCount || applying" @click="clearSelection('the sidebar\'s Clear')">Clear</button>
      </div>

      <form class="selection-form" @submit.prevent="submitTags">
        <input
          v-model="addInput"
          class="selection-input"
          type="text"
          list="bulk-tag-vocabulary"
          placeholder="Add tags (comma separated)"
          aria-label="Tags to add to the selected entities"
          :disabled="!selectedCount || applying"
        />
        <input
          v-model="removeInput"
          class="selection-input"
          type="text"
          list="bulk-tag-vocabulary"
          placeholder="Remove tags"
          aria-label="Tags to remove from the selected entities"
          :disabled="!selectedCount || applying"
        />
        <!-- The workspace's whole vocabulary, not the tags on the loaded rows: the list is paged
             and the search is capped, so the rows in the browser are not all the rows. -->
        <datalist id="bulk-tag-vocabulary">
          <option v-for="tag in vocabulary" :key="tag" :value="tag" />
        </datalist>
        <button type="submit" class="btn-sm primary" :disabled="!canApply">
          {{ pending === 'tags' ? 'Saving…' : 'Apply' }}
        </button>
      </form>

      <!-- The category picker (KOL-196), beside the tag fields and not instead of them: entity
           types are per-workspace now, so a type added to a workspace that already holds three
           hundred entities leaves every one of them on the type it was created with, and the only
           way to move them was one detail panel at a time. Over the registry `useEntityTypes`
           already holds — the same list the pills above are drawn from — so the picker can only
           offer a name the write would accept; the server checks it again either way, because this
           copy can be a type behind another tab's rename. -->
      <form class="selection-form" @submit.prevent="submitCategory">
        <select
          v-model="categoryInput"
          class="selection-input selection-select"
          aria-label="Entity type to move the selected entities to"
          :disabled="!selectedCount || applying || !categoryNames.length"
        >
          <option value="">Change type…</option>
          <option v-for="name in categoryNames" :key="name" :value="name">{{ name }}</option>
        </select>
        <button type="submit" class="btn-sm" :disabled="!canApplyCategory">
          {{ pending === 'category' ? 'Moving…' : 'Move' }}
        </button>
      </form>

      <!-- Deleting the selection (KOL-202), the third of the bar's writes and the one that asks
           first. The bar is the confirmation surface: it already carries the count, so the
           question can name it, and the answer is two buttons in the row the Delete was pressed
           in rather than a `window.confirm` — the same shape `PasskeySettings` and the open
           question rows use. Nothing is sent until the second press; `submitDelete` checks that
           again, so the guard is not only in the template.

           The way back is Settings → Recently deleted (KOL-060): every deleted entity keeps its
           own `ChangeLog` row, so each one is restorable on its own exactly as a single delete
           is, which is what this question is allowed to promise. -->
      <div class="selection-form selection-danger">
        <template v-if="confirmingDelete">
          <span class="selection-confirm" role="alert">
            Delete {{ selectedCount }} {{ selectedCount === 1 ? 'entity' : 'entities' }}?
            {{ selectedCount === 1 ? 'It goes' : 'They go' }} to Recently deleted.
          </span>
          <button
            type="button"
            class="btn-sm danger"
            :disabled="!selectedCount || applying"
            @click="submitDelete"
          >{{ pending === 'delete' ? 'Deleting…' : 'Delete' }}</button>
          <button type="button" class="btn-sm" :disabled="applying" @click="keepSelected">Keep</button>
        </template>
        <button
          v-else
          type="button"
          class="btn-sm danger"
          title="Delete the selected entities"
          :disabled="!selectedCount || applying"
          @click="askDelete"
        >Delete…</button>
      </div>

      <!-- The report comes before the "tick something" hint, not after it: a delete drops the
           ticks it acted on (the ids name nothing now), so the one write whose report matters
           most is the one that leaves the count at zero. -->
      <p v-if="applyError" class="selection-error" role="alert">{{ applyError }}</p>
      <!-- An entity that already carried every tag asked for is reported `unchanged` by the
           route and written nothing for, which makes a re-press free — and makes a bare "saved"
           a lie about what happened. So the bar says which of the three it was. -->
      <p v-else-if="lastResult" class="selection-note" role="status">{{ resultMessage }}</p>
      <p v-else-if="!selectedCount" class="selection-note">Tick the entities you want to tag, re-type or delete.</p>
    </div>

    <!-- Entity list -->
    <div v-if="loading" class="list-empty">Loading…</div>
    <VirtualList v-else-if="entities.length" :items="entities">
      <template #default="{ item }">
        <!-- The search asks the server, which matches block markdown as well as
             title and summary, so a row can be here for a reason that is
             nowhere on the card. `matchedInText` is useFilters saying exactly
             that, and this line is the reason made visible — no result without
             one. Overlaid rather than stacked: the row is a fixed height the
             virtual list measures with, and a third line would push the
             summary out of it. -->
        <div class="result-row" :class="{ selectable: selecting }">
          <!-- The tick is in the row and not in `SidebarCard`, and the state it reads is in
               `useSelection` and not in either: the list is virtualized, so a card is created and
               destroyed as the list scrolls and state held in one would be lost on the way past.
               `.stop` because the row around it opens the entity. -->
          <input
            v-if="selecting"
            class="row-check"
            type="checkbox"
            :checked="selectedSet.has(String(item._id))"
            :aria-label="`Select ${item.title}`"
            :disabled="applying"
            @click.stop
            @change="toggleSelected(item._id, 'a checkbox in the sidebar')"
          />
          <SidebarCard
            :entity="item"
            :selected="item._id === selectedId"
            @select="$emit('select', $event, item.title)"
          />
          <span v-if="item.matchedInText" class="matched-in-text">matched in text</span>
        </div>
      </template>
    </VirtualList>
    <!-- A filtered-to-nothing view and a genuinely empty workspace need
         different responses: one wants the filter cleared, the other wants a
         way to start. -->
    <div v-else-if="isFiltered" class="list-empty">
      <p class="empty-title">No matches</p>
      <p class="empty-body">Nothing here matches your current search or filters.</p>
      <button class="btn-sm" @click="$emit('reset-filters')">Clear filters</button>
    </div>
    <!-- Nothing arrived *and* the load failed: an empty workspace and a
         workspace whose first page never came back are the same screen
         otherwise, and "create your first entity" is the wrong advice for the
         second one. -->
    <div v-else-if="loadError" class="list-empty">
      <p class="empty-title">Your workspace did not load</p>
      <p class="empty-body">{{ loadError.message }}</p>
      <button class="btn-sm primary" @click="$emit('retry-load')">Try again</button>
    </div>
    <!-- An empty workspace a reader cannot fill is a different screen (KOL-150):
         "create one" is advice a viewer cannot take, and both buttons below
         lead to a write the server refuses. -->
    <div v-else class="list-empty">
      <p class="empty-title">Your wiki is empty</p>
      <p v-if="canWrite" class="empty-body">
        Entities are the nodes of your graph — characters, worlds, organizations.
        Create one, then link them together to build the map.
      </p>
      <p v-else class="empty-body">
        Nothing has been added here yet. Your role in this workspace is read-only,
        so whoever invited you is the one to ask.
      </p>
      <div v-if="canWrite" class="empty-actions">
        <button class="btn-sm primary" @click="$emit('new-entry')">Create your first entity</button>
        <button class="btn-sm" @click="$emit('generate')">Or paste in some notes</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import VirtualList from './VirtualList.vue';
import SidebarCard from './SidebarCard.vue';
import { useEntityTypes } from '../composables/useEntityTypes.js';
import { useSelection } from '../composables/useSelection.js';
import { ENTITY_SORT_TITLE, ENTITY_SORT_UPDATED, ENTITY_SORT_DEFAULT } from '../api/entities.js';

/**
 * The orders the list can be read in (KOL-198), in the order the buttons sit.
 *
 * The values are `ENTITY_SORTS` from api/entities.js, which are the wire values
 * `GET /entities?sort=` takes — imported rather than retyped, so the button and
 * the request cannot drift apart. The labels are short because the list pane is
 * 320px wide while a detail panel is open; the `title` is where the sentence is.
 */
const SORT_OPTIONS = [
  { value: ENTITY_SORT_TITLE, label: 'A–Z', title: 'Order the list alphabetically by title' },
  { value: ENTITY_SORT_UPDATED, label: 'Recent', title: 'Order the list by what changed most recently' },
];

const props = defineProps({
  entities: Array,
  activeCat: String,
  activeTag: String,
  searchQuery: String,
  selectedId: String,
  loading: Boolean,
  searching: Boolean,
  /**
   * `{ returned, total }` from useFilters when the server capped the result
   * set, null otherwise. Not derivable here: `entities` is already narrowed by
   * the pills, so its length is neither what the server sent nor what matched.
   */
  searchTruncation: Object,
  /**
   * `{ message, loaded, total }` from useEntities when a page of the paged
   * load failed, null otherwise (KOL-083). Not derivable here: `entities` is
   * what survived the walk *and* the filters, so neither its length nor its
   * emptiness says whether the workspace finished loading.
   */
  loadError: Object,
  graphOpen: Boolean,
  /** Whether the open-question panel is the overlay on screen (KOL-152). */
  questionsOpen: Boolean,
  /**
   * Whether this session may write in the workspace (KOL-150). `WikiLayout`
   * derives it from the role on `GET /workspace`; true while that is still
   * unknown, false for a `viewer`. It gates the two ways in to a new entity —
   * `+ New` and the empty state's "Create your first entity" — the generator's
   * entry point beside them (`Draft`, KOL-162), and nothing that reads: the
   * search, the pills and every card stay.
   *
   * Default true, so a caller that does not know the role shows the controls
   * rather than hiding them; the server is the gate either way.
   */
  canWrite: { type: Boolean, default: true },
  /**
   * The order the loaded list is in — one of `SORT_OPTIONS`' values (KOL-198).
   * It is the server's order, held in `useEntities` with the list it orders, so
   * it arrives as a prop and leaves as `set-sort` rather than living here: the
   * press has to re-walk the workspace, which this component does not do.
   *
   * Defaulted to the alphabetical default, so a caller that does not pass it
   * shows the order the route answers rather than no order at all.
   */
  sort: { type: String, default: ENTITY_SORT_DEFAULT },
});

// The workspace's entity types, in registry order; WikiLayout loads them.
const { names: categoryNames } = useEntityTypes();

// `entities` is already filtered, so an empty list alone can't distinguish
// "no content" from "no matches" — the active filters are what separates them.
const isFiltered = computed(() =>
  Boolean(props.searchQuery?.trim()) ||
  Boolean(props.activeTag) ||
  (props.activeCat && props.activeCat !== 'All')
);

/**
 * `tags-applied` and `category-applied` each carry the `updated` array their
 * route answered with — `POST /tags/bulk` and `POST /entities/bulk-category`
 * respectively — holding each changed entity as it now is. The layout patches
 * its list from them rather than refetching: the writing tab is left out of its
 * own `entity:updated` frames, so these responses are the only account of the
 * write it will get, and a refetch would cost a walk of the workspace to learn
 * what is already in hand. Two events and not one, because the layout logs
 * which write it patched from and "a bulk tag write" is the wrong name for a
 * re-type.
 */
const emit = defineEmits(['search', 'set-cat', 'set-tag', 'clear-tag', 'select', 'new-entry', 'logout', 'settings', 'chat', 'graph', 'questions', 'reset-filters', 'generate', 'shortcuts', 'retry-load', 'tags-applied', 'category-applied', 'entities-deleted', 'set-sort']);

// ─── Tagging several entities at once (KOL-192) ──────────────────────────────
// The ticks, the tag vocabulary and the write all live in `useSelection`; see
// that file for why the state is not in the row. What is here is the form over
// it — two comma-separated fields against the workspace's vocabulary, which is
// deliberately simpler than the editor's own suggestion list (EntityEditor.vue
// ranks prefix before substring against the token after the last comma): that
// list is not an extracted component, and extracting it is not this item.
const {
  selecting, selectedSet, selectedCount, vocabulary, applying, applyError, lastResult,
  openSelection, closeSelection, toggleSelected, clearSelection, applyTags, applyCategory, applyDelete,
} = useSelection();

const addInput = ref('');
const removeInput = ref('');

/**
 * The entity type the picker is on, or '' for its placeholder (KOL-196).
 * Deliberately not pre-filled with the selection's own category: the ticked
 * rows can be on several types, and a picker that showed one of them would
 * read as a statement about all of them.
 */
const categoryInput = ref('');

/**
 * Which of the bar's three writes has one in flight, or null. `applying` from
 * the composable says *that* one is — every control is disabled while any of
 * them runs, since they act on the same ticks — and this says *which*, so only
 * the button that was pressed reads "Saving…".
 */
const pending = ref(null);

/**
 * Whether the Delete has been pressed once and is waiting to be confirmed
 * (KOL-202). The delete is the one write here that cannot be undone by
 * repeating it the other way, so it asks first, in the bar itself: the question
 * names the count, which is the number on screen one line above it.
 *
 * It is dropped whenever the selection changes, below — a question asked about
 * twelve entities must not be answered against thirteen.
 */
const confirmingDelete = ref(false);

/** `"a, b , ,c"` → `['a', 'b', 'c']`, trimmed and de-duplicated as the route trims. */
function parseTags(raw) {
  const out = [];
  for (const part of String(raw ?? '').split(',')) {
    const tag = part.trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

const addTags = computed(() => parseTags(addInput.value));
const removeTags = computed(() => parseTags(removeInput.value));

const canApply = computed(() =>
  Boolean(selectedCount.value) && !applying.value && (addTags.value.length > 0 || removeTags.value.length > 0)
);

const canApplyCategory = computed(() =>
  Boolean(selectedCount.value) && !applying.value && Boolean(categoryInput.value)
);

/**
 * How many ticked rows are not in the list below. The selection survives a
 * filter change on purpose, so the count in the bar is of ticked entities and
 * not of ticked *rows on screen* — a bar that said "12 selected" over a list
 * holding three of them, with nothing to explain the gap, would read as a bug.
 */
const hiddenSelectedCount = computed(() => {
  const visible = new Set((props.entities ?? []).map((e) => String(e._id)));
  let hidden = 0;
  for (const id of selectedSet.value) if (!visible.has(id)) hidden += 1;
  return hidden;
});

/** What the bar says after a write that landed — never a bare "saved". */
const resultMessage = computed(() => {
  const r = lastResult.value;
  if (!r) return '';
  // The delete reads differently from the other two: there is no "already as
  // asked" outcome, and what a reader wants next is the way back.
  if (r.kind === 'delete') {
    const parts = [`${r.changed} ${r.changed === 1 ? 'entity' : 'entities'} deleted`];
    if (r.notFound) parts.push(`${r.notFound} no longer in this workspace`);
    return `${parts.join(', ')} — restore from Settings → Recently deleted.`;
  }
  const what = r.kind === 'category'
    ? `→ ${r.category}`
    : [...r.add.map((t) => `+${t}`), ...r.remove.map((t) => `-${t}`)].join(' ');
  const parts = [`${r.changed} ${r.changed === 1 ? 'entity' : 'entities'} updated`];
  if (r.unchanged) parts.push(`${r.unchanged} already as asked`);
  if (r.notFound) parts.push(`${r.notFound} no longer in this workspace`);
  return `${what} — ${parts.join(', ')}.`;
});

function toggleSelecting() {
  if (selecting.value) {
    closeSelection("the sidebar's Done");
    addInput.value = '';
    removeInput.value = '';
    categoryInput.value = '';
    confirmingDelete.value = false;
  } else {
    openSelection("the sidebar's Select");
  }
}

/**
 * The bar's own log line, on the composable's switch
 * (`localStorage.SELECTION_LOG_LEVEL`, default `light`) rather than a second
 * one: a reader turning the selection up wants the whole bar, and the state
 * here — an armed-then-dropped confirmation — is only legible beside the ticks
 * the composable logs. Written at the `normal` tier, which is where that file
 * puts selection mode opening, closing and each clear.
 */
const SELECTION_LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function selectionLog(msg) {
  let setting = null;
  try { setting = localStorage.getItem('SELECTION_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((SELECTION_LEVELS[setting] ?? SELECTION_LEVELS.light) >= SELECTION_LEVELS.normal) {
    console.log(`[selection:normal] ${msg}`);
  }
}

/**
 * A changed selection drops the delete confirmation. The question on screen
 * names a count, so a tick added or dropped after it was asked would leave the
 * reader confirming a sentence that is no longer true — and `Clear`, which
 * takes the count to zero, would otherwise leave an armed Delete behind it.
 */
watch(selectedCount, (now, before) => {
  // Not while the delete it confirmed is in flight: that write drops the ticks
  // itself, and this is about a reader changing the set under the question.
  if (!confirmingDelete.value || pending.value === 'delete') return;
  confirmingDelete.value = false;
  selectionLog(`the delete confirmation was dropped: the selection went from ${before} to ${now} (source: a tick, or Clear, while it was armed)`);
});

async function submitTags() {
  if (!canApply.value) return;
  pending.value = 'tags';
  const res = await applyTags(
    { add: addTags.value, remove: removeTags.value },
    "the sidebar's bulk tag form",
  );
  pending.value = null;
  // A refusal keeps both the ticks and what was typed: the next move is either
  // to change the tags or to deselect a few, and both need what is already
  // there. `applyError` is on screen under the form, from the composable.
  if (!res) return;
  addInput.value = '';
  removeInput.value = '';
  emit('tags-applied', res.updated ?? []);
}

async function submitCategory() {
  if (!canApplyCategory.value) return;
  pending.value = 'category';
  const res = await applyCategory(categoryInput.value, "the sidebar's bulk category picker");
  pending.value = null;
  // A refusal keeps the ticks *and* the type that was chosen, for the reason
  // the tag form keeps what was typed: a 403 on a read-only role and a 400 on
  // a type another tab has since renamed are both answered by changing one
  // thing, not by starting the selection again.
  if (!res) return;
  categoryInput.value = '';
  emit('category-applied', res.updated ?? []);
}

// ─── Deleting several entities at once (KOL-202) ─────────────────────────────

/** Arms the Delete, putting the question and its two answers in the bar. */
function askDelete() {
  if (!selectedCount.value || applying.value) return;
  confirmingDelete.value = true;
  selectionLog(`asked whether to delete ${selectedCount.value} selected entit${selectedCount.value === 1 ? 'y' : 'ies'} (source: the sidebar's Delete)`);
}

/** Answers the question with "no": the ticks stay and nothing is sent. */
function keepSelected() {
  confirmingDelete.value = false;
  selectionLog(`the delete was declined; the ${selectedCount.value} tick(s) are kept (source: the sidebar's Keep)`);
}

/**
 * Deletes the selection — only ever from the confirmed Delete. The guard lives
 * here as well as in the template, because nothing may delete a dozen entities
 * on one press: an unarmed call arms it instead of acting on it.
 */
async function submitDelete() {
  if (!selectedCount.value || applying.value) return;
  if (!confirmingDelete.value) return askDelete();

  pending.value = 'delete';
  const res = await applyDelete("the sidebar's confirmed Delete");
  pending.value = null;
  confirmingDelete.value = false;
  // A refusal keeps the ticks, as both forms above do, so the next move — sign
  // in again, or deselect a few — acts on the set already made. It does *not*
  // keep the confirmation: the question has to be asked again, since the
  // reader's attention has moved to the error under it.
  if (!res) return;
  // The ticks are already dropped (useSelection.js): these ids name nothing
  // now. The layout drops the rows they named.
  emit('entities-deleted', res.deleted ?? []);
}

// The `/` shortcut lives in the layout (one global key listener for the app),
// so it needs a way in here. Exposing the move rather than the element keeps
// the input private, and keeps the layout out of the business of querying for
// a DOM node it does not own.
const searchInput = ref(null);
function focusSearch() {
  searchInput.value?.focus();
}
defineExpose({ focusSearch });
</script>

<style scoped>
.entity-list {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #0f0f0f;
  overflow: hidden;
}

.list-header {
  flex-shrink: 0;
  padding: 14px 20px 10px;
  border-bottom: 1px solid #1e1e1e;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.site-title {
  font-size: 15px;
  font-weight: 700;
  color: #e0e0e0;
  letter-spacing: 0.01em;
}

/* Wraps rather than overflowing: the row holds seven controls once Questions is
   among them, and the list view is 320px wide while a detail panel is open. */
.header-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

/* The search box and the shortcut hint share the row; the box takes what is left. */
.search-row {
  display: flex;
  align-items: stretch;
  gap: 6px;
}

.shortcut-hint {
  flex: 0 0 auto;
  width: 30px;
  padding: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.search-input {
  flex: 1;
  min-width: 0;
  padding: 8px 12px;
  font-size: 13px;
  border-radius: 8px;
  border: 1px solid #2a2a2a;
  background: #161616;
  color: #e0e0e0;
  font-family: inherit;
  box-sizing: border-box;
}
.search-input:focus { outline: none; border-color: #444; }
.search-input::placeholder { color: #444; }

.cat-pills {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

/* The count and the order buttons on one line, with the buttons at the end. */
.count-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.entity-count {
  font-size: 11px;
  color: #3a3a3a;
}

/* A segmented pair: one border around both, a hairline between them, so the
   two read as one choice rather than as two unrelated buttons. */
.list-order {
  display: flex;
  flex: 0 0 auto;
  border: 1px solid #2a2a2a;
  border-radius: 6px;
  overflow: hidden;
}

.order-btn {
  padding: 2px 8px;
  border: none;
  background: #161616;
  color: #666;
  font-family: inherit;
  font-size: 11px;
  line-height: 1.6;
  cursor: pointer;
}
.order-btn + .order-btn { border-left: 1px solid #2a2a2a; }
.order-btn:hover { color: #aaa; }
.order-btn.active { background: #242424; color: #e0e0e0; }
.order-btn:focus-visible { outline: 1px solid #555; outline-offset: -1px; }

/* Brighter than the count it follows: it is a caveat on that count, and a
   caveat nobody reads is the same as not having one. */
.search-capped {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.4;
  color: #8a7a4a;
}

/* A failed load is louder than a capped search: the capped search still
   answered the question that was asked, this did not. */
.load-failed {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 6px;
  padding: 6px 8px;
  border: 1px solid #5a2a2a;
  border-radius: 6px;
  background: #1c1212;
  font-size: 11px;
  line-height: 1.4;
  color: #d08a8a;
}
.load-failed button { flex: 0 0 auto; }

/* ─── The selection bar and its ticks (KOL-192) ───────────────────────────── */

.selection-bar {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 20px;
  border-bottom: 1px solid #1e1e1e;
  background: #121212;
}

.selection-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.selection-count { font-size: 12px; color: #aaa; }

/* Wraps, because the list pane can be a quarter of a narrow window (KOL-190). */
.selection-form { display: flex; flex-wrap: wrap; gap: 6px; }

.selection-input {
  flex: 1 1 110px;
  min-width: 0;
  padding: 6px 10px;
  font-size: 12px;
  border-radius: 6px;
  border: 1px solid #2a2a2a;
  background: #0b0b0b;
  color: #ccc;
  font-family: inherit;
  box-sizing: border-box;
}
/* The picker is an input in the same row, so it takes the input's box; the
   arrow and the dark popup are the browser's, which is what keeps it usable
   with a keyboard without a listbox of our own. */
.selection-select { flex: 1 1 140px; cursor: pointer; color-scheme: dark; }
.selection-select:disabled { cursor: default; }

.selection-input:focus { outline: none; border-color: #444; }
.selection-input::placeholder { color: #4a4a4a; }
.selection-input:disabled { opacity: 0.4; }

/* The delete row (KOL-202). Its own row under the two forms rather than beside
   them: a destructive button next to an Apply is a button pressed by accident,
   and the question it arms needs the width of the pane to be read. */
.selection-danger { align-items: center; }
.selection-confirm {
  flex: 1 1 140px;
  font-size: 11px;
  line-height: 1.4;
  color: #e07070;
}

.selection-note  { margin: 0; font-size: 11px; line-height: 1.4; color: #777; }
.selection-error { margin: 0; font-size: 11px; line-height: 1.4; color: #e07070; }

.result-row { position: relative; }

/* Only in selection mode: the card keeps the whole row otherwise, and the
   absolutely positioned "matched in text" line is measured against it. */
.result-row.selectable { display: flex; align-items: center; }
.result-row.selectable .sidebar-card { flex: 1; min-width: 0; padding-left: 10px; }

.row-check {
  flex: 0 0 auto;
  width: 15px;
  height: 15px;
  margin: 0 0 0 18px;
  accent-color: #e0e0e0;
  cursor: pointer;
}
.row-check:disabled { cursor: default; opacity: 0.4; }

/* Sits over the end of the summary line, which is already ellipsized, so the
   row keeps the height the virtual list estimates. Not clickable: the card
   underneath owns the whole row. */
.matched-in-text {
  position: absolute;
  right: 20px;
  bottom: 10px;
  padding: 0 4px;
  font-size: 10px;
  font-style: italic;
  color: #6a6a6a;
  background: #0f0f0f;
  pointer-events: none;
}
.sidebar-card.selected + .matched-in-text,
.result-row:hover .matched-in-text { background: #141414; }

/* Entry list scroll area */
.list-scroll {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}

.list-empty {
  padding: 40px 20px;
  color: #444;
  font-size: 13px;
  text-align: center;
}

.empty-title {
  margin: 0 0 6px;
  color: #888;
  font-size: 14px;
  font-weight: 600;
}

.empty-actions { display: flex; flex-direction: column; gap: 6px; align-items: center; }

.empty-body {
  margin: 0 auto 14px;
  max-width: 260px;
  color: #555;
  line-height: 1.5;
}
</style>
