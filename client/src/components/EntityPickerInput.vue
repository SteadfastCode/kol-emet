<template>
  <div class="entity-picker">
    <ul v-if="selected.length" class="entity-picker-chosen">
      <li v-for="entity in selected" :key="entity._id" class="entity-picker-chip">
        <span class="entity-picker-chip-title">{{ entity.title }}</span>
        <button
          type="button"
          class="entity-picker-drop"
          :title="`Not about ${entity.title}`"
          :aria-label="`Not about ${entity.title}`"
          :disabled="disabled"
          @click.stop="drop(entity, 'the ✕ on its chip')"
        >✕</button>
      </li>
    </ul>

    <div class="entity-picker-field">
      <input
        :value="query"
        class="input entity-picker-input"
        type="text"
        :placeholder="placeholder"
        :aria-label="ariaLabel"
        :disabled="disabled"
        role="combobox"
        autocomplete="off"
        aria-autocomplete="list"
        :aria-controls="listId"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-activedescendant="activeOptionId"
        @click.stop
        @input="onInput($event.target.value)"
        @focus="focused = true"
        @blur="focused = false"
        @keydown.down="onArrow($event, 1)"
        @keydown.up="onArrow($event, -1)"
        @keydown.enter="onEnter"
        @keydown.esc="onEscape"
      />
      <ul v-if="open" :id="listId" class="entity-picker-suggest" role="listbox">
        <li
          v-for="(entity, i) in suggestions"
          :id="optionId(i)"
          :key="entity._id"
          class="entity-picker-option"
          :class="{ active: i === activeIndex }"
          role="option"
          :aria-selected="i === activeIndex"
          @mousedown.prevent="choose(entity, 'click')"
        >
          <span class="entity-picker-option-title">{{ entity.title }}</span>
          <span v-if="entity.category" class="entity-picker-option-cat">{{ entity.category }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, useId } from 'vue';

/**
 * An entity picker over the list the layout already holds (KOL-173).
 *
 * Every open question is attached to entities — `entry_ids` — and until now
 * that link could only be written once, by whichever entity's panel the
 * question happened to be asked from: the workspace-wide panel could create
 * nothing (no picker), and `setOpenQuestionEntries` had no caller anywhere
 * under `client/src`. So "the graph does not know X" could only be recorded
 * from inside one entity, a question about two entities could name one, and a
 * question an agent attached to the wrong entity could never be moved. This is
 * the control both of those gaps needed, in one place: the add form on
 * `OpenQuestionPanel.vue`, the relink on one of its rows, and the relink beside
 * the pencil in `EntityHeader.vue`.
 *
 * It is the **suggestion pattern of `LabelSuggestInput.vue`**, over entities
 * rather than a label vocabulary, and the differences are all consequences of
 * that:
 *
 *   **The list is a constraint here, not a hint.** A label the workspace has no
 *   word for is how the next word gets in, so that field saves whatever was
 *   typed; an entity id is not something a reader can invent, and the server
 *   silently drops an id that is not in the workspace. So only an entity *taken
 *   from the list* can be chosen, and the value of this field is the chosen
 *   entities rather than the text in the box.
 *
 *   **It holds several.** A question can belong to two entities — that is half
 *   of why relinking had to exist — so the chosen ones stay on screen as chips,
 *   each droppable, and the box goes back to empty after each pick.
 *
 *   **It costs no request.** `entities` is the list the layout already loaded
 *   for the sidebar, handed down (the panel takes it as a prop, the header
 *   injects the same `entities` ref `RelationshipsSection` injects), so the
 *   common case — picking an entity that is already on screen — sends nothing.
 *
 * What it keeps from `LabelSuggestInput` verbatim: prefix matches before
 * substring matches, case-insensitively, capped; the ARIA combobox wiring
 * (the input owns the list, arrows move the active option, Enter takes it);
 * Escape closing the list *only*, and not propagating, because the panel this
 * field sits in also closes on Escape and the list is the nearer of the two;
 * and the list only ever open while the field has focus.
 *
 * Enter with no option active is the one rule that had to change. There it
 * belongs to the form, because the typed text *is* the value. Here the typed
 * text is not the value, so an Enter that fell through would submit the add
 * form while the reader was halfway through naming the entity, creating the
 * question with whatever had been chosen before. So Enter takes the top
 * suggestion — the best prefix match, the row an arrow key would reach first —
 * and only falls through to the form when the box is empty.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * localStorage.ENTITY_PICKER_LOG_LEVEL = off | light | normal | verbose
 * (default light). What is written is the ids, and nothing on screen after the
 * fact says which pick put one in the row — a chip looks the same whether it
 * was clicked, typed, seeded from the question's existing links or left over
 * from a previous row.
 *   light   — every change to the chosen set, naming the field, what made the
 *             change (a click, the keyboard, the ✕ on a chip) and the set it
 *             changed from
 *   normal  — light, plus the list opening and closing
 *   verbose — normal, plus the matches computed for each keystroke
 */

const props = defineProps({
  /**
   * The entities chosen, as `{ _id, title }` — the field's value. An array
   * rather than one entity because a question can belong to several.
   */
  selected: { type: Array, default: () => [] },
  /**
   * The workspace's entities to offer, `{ _id, title, category }` as the
   * sidebar's list holds them. Empty — including because the walk that loads it
   * failed — leaves a field that shows the chips it was seeded with and offers
   * nothing, which is the honest answer: there is no list to pick from.
   */
  entities: { type: Array, default: () => [] },
  placeholder: { type: String, default: 'Add an entity' },
  /** Names the field in the log lines and to a screen reader. */
  ariaLabel: { type: String, required: true },
  disabled: { type: Boolean, default: false },
});

const emit = defineEmits(['update:selected']);

const MAX_SUGGESTIONS = 8;
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('ENTITY_PICKER_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[configured] ?? LEVELS.light) >= LEVELS[level]) {
    console.log(`[entityPicker:${level}] ${msg}`);
  }
}

/** What is in the box — a query over `entities`, never part of the value. */
const query = ref('');
const focused = ref(false);
const dismissed = ref(false);
const activeIndex = ref(-1);

// Unique per field: a relink field and the add form's field can be on screen
// together, and aria-controls has to point at the right list.
const listId = useId();
const optionId = (i) => `${listId}-option-${i}`;

const chosenIds = computed(() => new Set(props.selected.map((e) => String(e._id))));

/**
 * Prefix matches first, then substring, case-insensitively — `LabelSuggestInput`'s
 * order, which puts what was most likely meant at the top. An entity already
 * chosen is dropped: offering it back is a row that does nothing.
 */
const suggestions = computed(() => {
  const q = query.value.trim().toLowerCase();
  const prefix = [];
  const substring = [];
  for (const entity of props.entities) {
    const title = entity?.title;
    if (typeof title !== 'string' || !title.trim()) continue;
    if (chosenIds.value.has(String(entity._id))) continue;
    const at = title.toLowerCase().indexOf(q);
    if (at < 0) continue;
    (at === 0 ? prefix : substring).push(entity);
  }
  return [...prefix, ...substring].slice(0, MAX_SUGGESTIONS);
});

const open = computed(() => focused.value && !dismissed.value && suggestions.value.length > 0);

const activeOptionId = computed(() =>
  (open.value && activeIndex.value >= 0) ? optionId(activeIndex.value) : null);

function onInput(value) {
  dismissed.value = false;
  activeIndex.value = -1;
  query.value = value;
  log('verbose', `"${props.ariaLabel}" typed "${value}" → ${suggestions.value.map((e) => e.title).join(', ') || '(no match)'}`);
}

function onArrow(event, delta) {
  const count = suggestions.value.length;
  if (!count) return;
  event.preventDefault();
  // An arrow key reopens a list Escape closed, the way a native combobox does.
  if (dismissed.value) {
    dismissed.value = false;
    log('normal', `"${props.ariaLabel}" list reopened by an arrow key`);
  }
  activeIndex.value = activeIndex.value < 0
    ? (delta > 0 ? 0 : count - 1)
    : (activeIndex.value + delta + count) % count;
}

/**
 * Takes the active option, or the top one when the reader has typed but not
 * moved — see the note above: the text in the box is not the value, so an Enter
 * that reached the form would submit without the entity being named.
 */
function onEnter(event) {
  if (!open.value) return;
  const entity = suggestions.value[activeIndex.value >= 0 ? activeIndex.value : 0];
  if (!entity) return;
  event.preventDefault();
  choose(entity, 'keyboard');
}

function onEscape(event) {
  if (!open.value) return;
  event.preventDefault();
  // The panel this field sits in also closes on Escape, so the key must not do
  // two things at once: closing the list is the nearer of the two.
  event.stopPropagation();
  dismissed.value = true;
  activeIndex.value = -1;
  log('normal', `"${props.ariaLabel}" list closed by Escape`);
}

/** Describes a chosen set for the log, which is where the ids are visible. */
const describe = (rows) => rows.map((e) => `${e.title} (${e._id})`).join(', ') || '(none)';

/** Adds `entity` to the chosen set and empties the box, ready for the next. */
function choose(entity, source) {
  const previous = props.selected;
  if (chosenIds.value.has(String(entity._id))) return;
  query.value = '';
  activeIndex.value = -1;
  dismissed.value = false;
  emit('update:selected', [...previous, { _id: String(entity._id), title: entity.title }]);
  log('light', `"${props.ariaLabel}" gained ${entity.title} (${entity._id}) by a ${source} suggestion: was ${describe(previous)}`);
}

function drop(entity, source) {
  const previous = props.selected;
  emit('update:selected', previous.filter((e) => String(e._id) !== String(entity._id)));
  log('light', `"${props.ariaLabel}" lost ${entity.title} (${entity._id}) by ${source}: was ${describe(previous)}`);
}
</script>

<style scoped>
.entity-picker { display: flex; flex-direction: column; gap: 5px; min-width: 0; }

.entity-picker-chosen {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.entity-picker-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 4px 1px 7px;
  font-size: 11px;
  color: #8a9aa8;
  background: #121a20;
  border: 1px solid #1e2a33;
  border-radius: 4px;
}

.entity-picker-drop {
  background: none;
  border: none;
  padding: 0 2px;
  color: #5a6a78;
  font-size: 10px;
  font-family: inherit;
  cursor: pointer;
}
.entity-picker-drop:hover:not(:disabled) { color: #e07070; }
.entity-picker-drop:disabled { cursor: default; opacity: 0.5; }

.entity-picker-field { position: relative; min-width: 0; }
.entity-picker-input { width: 100%; font-size: 12px; }

.entity-picker-suggest {
  position: absolute;
  z-index: 5;
  top: calc(100% + 2px);
  left: 0;
  right: 0;
  margin: 0;
  padding: 4px;
  list-style: none;
  max-height: 200px;
  overflow-y: auto;
  background: #161616;
  border: 1px solid #333;
  border-radius: 7px;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45);
}

.entity-picker-option {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #888;
  padding: 5px 8px;
  border-radius: 5px;
  cursor: pointer;
}
.entity-picker-option:hover,
.entity-picker-option.active { background: #222; color: #e0e0e0; }

.entity-picker-option-cat { flex-shrink: 0; font-size: 10px; color: #555; }
</style>
