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

      <div class="entity-count">
        {{ entities.length }} entities<span v-if="searching"> · searching…</span>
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
        <div class="result-row">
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
import { computed, ref } from 'vue';
import VirtualList from './VirtualList.vue';
import SidebarCard from './SidebarCard.vue';
import { useEntityTypes } from '../composables/useEntityTypes.js';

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

defineEmits(['search', 'set-cat', 'set-tag', 'clear-tag', 'select', 'new-entry', 'logout', 'settings', 'chat', 'graph', 'questions', 'reset-filters', 'generate', 'shortcuts', 'retry-load']);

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

.entity-count {
  font-size: 11px;
  color: #3a3a3a;
}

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

.result-row { position: relative; }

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
