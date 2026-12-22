<template>
  <div class="label-suggest-field">
    <input
      :value="modelValue"
      :class="inputClass"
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
      @input="onInput($event.target.value)"
      @focus="focused = true"
      @blur="focused = false"
      @keydown.down="onArrow($event, 1)"
      @keydown.up="onArrow($event, -1)"
      @keydown.enter="onEnter"
      @keydown.esc="onEscape"
    />
    <ul v-if="open" :id="listId" class="label-suggest" role="listbox">
      <li
        v-for="(name, i) in suggestions"
        :id="optionId(i)"
        :key="name"
        class="label-suggest-option"
        :class="{ active: i === activeIndex }"
        role="option"
        :aria-selected="i === activeIndex"
        @mousedown.prevent="choose(name, 'click')"
      >{{ name }}</li>
    </ul>
  </div>
</template>

<script setup>
import { computed, ref, useId } from 'vue';

/**
 * A label field with the workspace's vocabulary behind it (KOL-159).
 *
 * `/relationship-types` has held a workspace's label vocabulary since the first
 * template was written — `workspaceSeeder.js` says of the types it inserts that
 * "without them the relationship picker is empty and the core feature of the
 * product looks broken on first use" — and there was no picker. Every label on
 * a relationship group or one of its members was typed free-hand, so a graph
 * accumulated `owns`, `Owns` and `owned by` as three unrelated labels while the
 * vocabulary that would have named them sat in the database, read by the
 * generator and offered to nobody.
 *
 * This is the **tag-suggestion pattern of `EntityEditor.vue`**, lifted to a
 * component because `RelationshipsSection.vue` has seven label fields and they
 * are not all the same vocabulary: `scope` decides which half each one offers,
 * so a group label is never offered a member role. The parent filters and hands
 * the already-right list down as `options`.
 *
 * Three properties it keeps from the tag field, each deliberate:
 *
 *   **A typed label that matches nothing still saves verbatim.** The list is a
 *   suggestion, never a constraint: the vocabulary is the workspace's own and a
 *   label it has no word for yet is exactly how the next word gets in. So this
 *   is a plain text input with a list beside it, not a select, and `options`
 *   being empty — including because the fetch behind it failed — leaves a field
 *   that works.
 *
 *   **Keyboard-navigable and dismissible**, as the ARIA combobox pattern wants:
 *   the input owns the list, the list owns the options, arrows move the active
 *   option, Enter takes it, Escape closes the list *only* (an arrow key reopens
 *   it, the way a native combobox does). Escape stops propagating so it closes
 *   the list rather than the panel the field is in.
 *
 *   **The list is only ever open while the field has focus**, so no two of the
 *   seven can be open at once and a form with several of them is readable.
 *
 * A fourth, added with the entity-type pair (KOL-189): **`preferred` is a band,
 * not a filter.** A relationship type carries `sourceCategory` and
 * `targetCategory`, and the parent knows the ordered pair of entities a given
 * field is about, so it can say which of the words belong to that pair. Those
 * come first and the rest still come — hiding a mismatched word would stop a
 * legitimate link the vocabulary has no row for, which is the opposite of what
 * a suggestion list is for. The band is applied **before** the
 * prefix-then-substring order above, so a typed prefix still wins inside each
 * band rather than across them, and a parent that cannot work out the pair
 * passes nothing and gets exactly the ordering this field always had.
 *
 * Tiered debug logging: set localStorage.RELATIONSHIP_TYPE_LOG_LEVEL to
 * off | light | normal | verbose (default light) — the same key the settings
 * group and the server route read.
 *   light   — every change the list makes to a field, naming the field, what
 *             made the change (click or keyboard), which band the word came
 *             from and the old value
 *   normal  — light, plus the list opening and closing
 *   verbose — normal, plus the matches computed for each keystroke, and the
 *             preferred band they were ranked against
 */

const props = defineProps({
  modelValue: { type: String, default: '' },
  /** The vocabulary to offer, already filtered to this field's `scope`. */
  options: { type: Array, default: () => [] },
  /**
   * The names of `options` that belong to this field's ordered entity-type pair
   * (KOL-189) — offered first, never alone. Matched case-insensitively against
   * `options`; names it does not hold are ignored. Empty means "the pair is not
   * known here", which is this field's original flat ordering.
   */
  preferred: { type: Array, default: () => [] },
  placeholder: { type: String, default: '' },
  /** Names the field in the log lines and to a screen reader. */
  ariaLabel: { type: String, required: true },
  /** The classes the bare `<input>` carried before it gained a list. */
  inputClass: { type: String, default: 'input input-sm' },
  disabled: { type: Boolean, default: false },
});

const emit = defineEmits(['update:modelValue']);

const MAX_SUGGESTIONS = 8;
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function log(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('RELATIONSHIP_TYPE_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[configured] ?? LEVELS.light) >= LEVELS[level]) {
    console.log(`[labelSuggest:${level}] ${msg}`);
  }
}

const focused     = ref(false);
const dismissed   = ref(false);
const activeIndex = ref(-1);

// Unique per field: seven of these can be on screen at once, and
// aria-controls has to point at the right list.
const listId = useId();
const optionId = (i) => `${listId}-option-${i}`;

/** The lower-cased `preferred` names, for a case-insensitive band test. */
const preferredSet = computed(() => new Set(
  props.preferred
    .filter(name => typeof name === 'string' && name.trim())
    .map(name => name.toLowerCase()),
));

/** Whether `name` is in this field's preferred band. */
function isPreferred(name) {
  return preferredSet.value.has(String(name).toLowerCase());
}

/**
 * Prefix matches first, then substring, case-insensitively — the tag field's
 * order, which puts what was most likely meant at the top. The name the field
 * already holds is dropped: offering the value back is a row that does nothing.
 *
 * Four buckets rather than two since KOL-189: `preferred` splits the matches
 * into the words that belong to this field's entity-type pair and the rest, and
 * that split is applied **before** the prefix-then-substring order — so a typed
 * prefix still wins inside each band, and a word the pair does not name is
 * ranked down rather than hidden. With no `preferred` the first two buckets are
 * empty and this is exactly the two-bucket order it always was.
 */
const suggestions = computed(() => {
  const query = props.modelValue.trim().toLowerCase();
  const buckets = [[], [], [], []];   // preferred prefix, preferred substring, then the rest
  for (const name of props.options) {
    if (typeof name !== 'string' || !name.trim()) continue;
    const lower = name.toLowerCase();
    if (lower === query) continue;
    const at = lower.indexOf(query);
    if (at < 0) continue;
    buckets[(preferredSet.value.has(lower) ? 0 : 2) + (at === 0 ? 0 : 1)].push(name);
  }
  return buckets.flat().slice(0, MAX_SUGGESTIONS);
});

const open = computed(() => focused.value && !dismissed.value && suggestions.value.length > 0);

const activeOptionId = computed(() =>
  (open.value && activeIndex.value >= 0) ? optionId(activeIndex.value) : null);

function onInput(value) {
  dismissed.value = false;
  activeIndex.value = -1;
  emit('update:modelValue', value);
  log('verbose', `"${props.ariaLabel}" typed "${value}" → ${suggestions.value.join(', ') || '(no match)'}${props.preferred.length ? ` (preferred band: ${props.preferred.join(', ')})` : ' (no preferred band: this field\'s entity-type pair is not known)'}`);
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

function onEnter(event) {
  // Only when an option is active: otherwise Enter is the key that submits
  // whatever form the field is in, and must stay that.
  if (!open.value || activeIndex.value < 0) return;
  event.preventDefault();
  choose(suggestions.value[activeIndex.value], 'keyboard');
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

/** Replaces the field with `name` — the whole field, since it holds one label. */
function choose(name, source) {
  const previous = props.modelValue;
  activeIndex.value = -1;
  dismissed.value = false;
  emit('update:modelValue', name);
  // The band is part of *where the change came from*: a word taken out of the
  // preferred band is the entity-type pair doing its job, and one taken from
  // below it is the pair being overruled, which is the case worth seeing.
  const band = props.preferred.length ? `${isPreferred(name) ? 'preferred' : 'unranked'} ` : '';
  log('light', `"${props.ariaLabel}" set by a ${band}${source} suggestion "${name}": "${previous}" -> "${name}"`);
}
</script>

<style scoped>
.label-suggest-field { position: relative; }
.label-suggest-field input { width: 100%; }

.label-suggest {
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

.label-suggest-option {
  font-size: 12px;
  color: #888;
  padding: 5px 8px;
  border-radius: 5px;
  cursor: pointer;
}
.label-suggest-option:hover,
.label-suggest-option.active { background: #222; color: #e0e0e0; }
</style>
