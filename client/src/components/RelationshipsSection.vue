<template>
  <div class="relationships-section">
    <div class="section-header">
      <span class="section-label">Relationships</span>
      <button v-if="canEdit && !addingNew && !addToGroupId" class="add-btn" @click="startAdd">+ Add</button>
    </div>

    <!-- Existing relationships -->
    <template v-for="group in topLevelGroups" :key="group._id">

      <!-- Group label row — always show when canEdit so actions are accessible -->
      <div v-if="group.label || canEdit" class="group-label-row">
        <template v-if="editingGroupId === group._id">
          <LabelSuggestInput
            v-model="groupLabelDraft"
            class="group-label-input"
            :options="groupLabels"
            :preferred="preferredNames('group', soleCoMemberId(group))"
            placeholder="Group label (optional)"
            aria-label="Group label"
          />
          <div class="row-actions" style="margin-top: 4px;">
            <button class="btn-sm" @click="cancelGroupEdit">Cancel</button>
            <button class="btn-sm primary" :disabled="groupLabelSaving" @click="saveGroupLabel(group._id)">
              <span v-if="groupLabelSaving" class="spinner" /><span v-else>Save</span>
            </button>
          </div>
        </template>
        <template v-else>
          <span class="group-label-text">{{ group.label || '' }}</span>
          <div v-if="canEdit" class="group-label-actions">
            <button class="icon-btn" title="Edit group label" @click="startGroupEdit(group)">✎</button>
            <button class="icon-btn" title="Add member to group" @click="startAddToGroup(group._id)">+</button>
            <button class="icon-btn" title="Link sub-group" @click="startLinkSubGroup(group._id)">⤵</button>
            <button class="icon-btn danger" title="Delete group" @click="confirmDeleteGroup(group)">✕</button>
          </div>
        </template>
      </div>

      <!-- Unified member rows: entity members and collapsed sub-group refs in members array order -->
      <template v-for="item in displayMembers(group)" :key="item.key">

        <!-- Entity member: edit row -->
        <div v-if="item.type === 'entity' && editingKey === rowKey(group._id, item.coMember.refId)" class="rel-edit-row">
          <LabelSuggestInput
            v-model="editDraft.label"
            class="member-label-input"
            :options="memberRoles"
            :preferred="preferredNames('member', item.coMember.refId)"
            placeholder="Label (optional)"
            aria-label="Member label"
          />
          <textarea
            v-model="editDraft.notes"
            class="block-textarea"
            placeholder="Notes (optional)"
            rows="2"
          />
          <div class="row-actions">
            <button class="btn-sm" @click="cancelEdit">Cancel</button>
            <button class="btn-sm primary" :disabled="editSaving" @click="saveEdit(group, item.coMember.refId)">
              <span v-if="editSaving" class="spinner" /><span v-else>Save</span>
            </button>
          </div>
        </div>

        <!-- Entity member: view row -->
        <div
          v-else-if="item.type === 'entity'"
          class="rel-row"
          :class="{
            'drag-src':  canEdit && drag.groupId === String(group._id) && drag.srcId  === String(item.coMember.refId),
            'drag-over': canEdit && drag.groupId === String(group._id) && drag.overId === String(item.coMember.refId) && drag.srcId !== String(item.coMember.refId),
          }"
          :draggable="canEdit ? 'true' : 'false'"
          @dragstart="canEdit && onDragStart($event, group._id, item.coMember.refId)"
          @dragover="onDragOver($event, group._id, item.coMember.refId)"
          @dragleave="onDragLeave"
          @dragend="onDragEnd"
          @drop="onDrop($event, group, item.coMember.refId)"
        >
          <span v-if="canEdit" class="drag-handle">⠿</span>
          <span class="rel-label">{{ item.coMember.resolvedLabel || '—' }}</span>
          <span
            class="rel-target wiki-link"
            @click="followLink(item.coMember.ref._id, item.coMember.ref.title)"
          >{{ item.coMember.ref.title }}</span>
          <div class="rel-row-actions">
            <button
              v-if="canEdit"
              class="icon-btn"
              title="Edit"
              @click="startEdit(group, item.coMember.refId)"
            >✎</button>
            <button
              v-if="canEdit"
              class="icon-btn danger"
              title="Remove"
              @click="removeRelationship(group, item.coMember.refId)"
            >✕</button>
          </div>
        </div>

        <!-- Collapsed sub-group reference row -->
        <div
          v-else-if="item.type === 'subgroup'"
          class="rel-row subgroup-ref-row"
          :class="{
            'drag-src':  canEdit && drag.groupId === String(group._id) && drag.srcId  === String(item.groupId),
            'drag-over': canEdit && drag.groupId === String(group._id) && drag.overId === String(item.groupId) && drag.srcId !== String(item.groupId),
          }"
          :draggable="canEdit ? 'true' : 'false'"
          @dragstart="canEdit && onDragStart($event, group._id, item.groupId)"
          @dragover="onDragOver($event, group._id, item.groupId)"
          @dragleave="onDragLeave"
          @dragend="onDragEnd"
          @drop="onDrop($event, group, item.groupId)"
        >
          <span v-if="canEdit" class="drag-handle">⠿</span>
          <span class="rel-label">{{ pluralize(item.linkLabel) }}</span>
          <span class="rel-target subgroup-ref-name">{{ item.groupLabel || '(group)' }}</span>
          <div class="rel-row-actions">
            <button
              v-if="canEdit"
              class="icon-btn danger"
              title="Unlink sub-group"
              @click="unlinkSubGroup(group._id, item.groupId)"
            >✕</button>
          </div>
        </div>

      </template>

      <!-- Expanded sub-group trees (labeled sub-groups, viewer not a member) -->
      <template v-for="sub in (group.expandedSubGroups ?? [])" :key="sub.groupId">
        <div class="subgroup-tree-header">
          <span class="subgroup-tree-name">{{ sub.groupLabel || '(group)' }}</span>
          <div class="group-label-actions">
            <button
              v-if="canEdit"
              class="icon-btn danger"
              title="Unlink sub-group"
              @click="unlinkSubGroup(group._id, sub.groupId)"
            >✕</button>
          </div>
        </div>
        <div
          v-for="m in sub.members"
          :key="String(m.refId)"
          class="rel-row subgroup-member-row"
        >
          <span class="rel-label">{{ m.resolvedLabel || '—' }}</span>
          <span
            class="rel-target wiki-link"
            @click="followLink(m.ref._id, m.ref.title)"
          >{{ m.ref.title }}</span>
        </div>
      </template>


      <!-- Unlabeled sub-group links (edit-only management row) -->
      <div v-if="canEdit && groupRefs(group).some(r => !r.label)" class="subgroups-row">
        <span class="subgroups-label">sub-groups:</span>
        <template v-for="sub in groupRefs(group).filter(r => !r.label)" :key="String(sub.refId)">
          <span class="subgroup-chip">
            {{ sub.ref?.label || '(unlabeled group)' }}
            <button
              class="icon-btn chip-remove"
              title="Unlink sub-group"
              @click="unlinkSubGroup(group._id, sub.refId)"
            >✕</button>
          </span>
        </template>
      </div>

      <!-- Link sub-group form -->
      <div v-if="linkSubGroupParentId === group._id" class="rel-add-form">
        <div class="form-field">
          <label class="field-label">Sub-group to link</label>
          <input
            v-model="linkSubGroupSearch"
            class="input input-sm"
            placeholder="Search groups by label…"
            @input="filterSubGroupTargets(group)"
          />
          <div v-if="linkSubGroupResults.length" class="target-dropdown">
            <div
              v-for="g in linkSubGroupResults"
              :key="g._id"
              class="target-option"
              @click="selectSubGroupTarget(g)"
            >{{ g.label || '(unlabeled group)' }}</div>
          </div>
          <div v-if="linkSubGroupTargetId" class="selected-target">
            ✓ {{ linkSubGroupTargetLabel }}
            <button class="icon-btn" @click="clearSubGroupTarget">✕</button>
          </div>
        </div>
        <div class="form-field">
          <label class="field-label">Link label <span class="field-hint">(optional — if set, sub-group shows as a row; if omitted, members merge into parent)</span></label>
          <LabelSuggestInput
            v-model="linkSubGroupLinkLabel"
            class="subgroup-link-label-input"
            :options="memberRoles"
            placeholder="e.g. Inhabitant (singular)"
            aria-label="Link label"
          />
        </div>
        <div class="row-actions">
          <button class="btn-sm" @click="cancelLinkSubGroup">Cancel</button>
          <button
            class="btn-sm primary"
            :disabled="linkSubGroupSaving || !linkSubGroupTargetId"
            @click="saveLinkSubGroup(group._id)"
          >
            <span v-if="linkSubGroupSaving" class="spinner" /><span v-else>Link</span>
          </button>
        </div>
      </div>

      <!-- Add-to-group form -->
      <div v-if="addToGroupId === group._id" class="rel-add-form">
        <div class="form-field">
          <label class="field-label">New member</label>
          <input
            v-model="addToGroupForm.targetSearch"
            class="input input-sm"
            placeholder="Search entries…"
            @input="filterAddToGroupTargets(group)"
          />
          <div v-if="addToGroupResults.length" class="target-dropdown">
            <div
              v-for="e in addToGroupResults"
              :key="e._id"
              class="target-option"
              @click="selectAddToGroupTarget(e)"
            >{{ e.title }}</div>
          </div>
          <div v-if="addToGroupForm.targetId" class="selected-target">
            ✓ {{ addToGroupForm.targetTitle }}
            <button class="icon-btn" @click="clearAddToGroupTarget">✕</button>
          </div>
        </div>

        <div class="form-field">
          <label class="field-label">Their label</label>
          <LabelSuggestInput
            v-model="addToGroupForm.label"
            class="add-member-label-input"
            :options="memberRoles"
            :preferred="preferredNames('member', addToGroupForm.targetId)"
            placeholder="e.g. sibling (optional)"
            aria-label="New member's label"
          />
        </div>

        <div class="form-field">
          <label class="field-label">Notes</label>
          <textarea v-model="addToGroupForm.notes" class="block-textarea" placeholder="Optional" rows="2" />
        </div>

        <div class="row-actions">
          <button class="btn-sm" @click="cancelAddToGroup">Cancel</button>
          <button
            class="btn-sm primary"
            :disabled="addToGroupSaving || !addToGroupForm.targetId"
            @click="saveAddToGroup"
          >
            <span v-if="addToGroupSaving" class="spinner" /><span v-else>Add</span>
          </button>
        </div>
      </div>

    </template>

    <!-- Empty state -->
    <div v-if="!topLevelGroups.length && !addingNew" class="rel-empty">
      No relationships yet.
    </div>

    <!-- Add new relationship form -->
    <div v-if="addingNew" class="rel-add-form">
      <div class="form-field">
        <label class="field-label">Target</label>
        <input
          v-model="newForm.targetSearch"
          class="input input-sm"
          placeholder="Search entries…"
          @input="filterTargets"
        />
        <div v-if="targetResults.length" class="target-dropdown">
          <div
            v-for="e in targetResults"
            :key="e._id"
            class="target-option"
            @click="selectTarget(e)"
          >{{ e.title }}</div>
        </div>
        <div v-if="newForm.targetId" class="selected-target">
          ✓ {{ newForm.targetTitle }}
          <button class="icon-btn" @click="clearTarget">✕</button>
        </div>
      </div>

      <div class="form-row">
        <div class="form-field">
          <label class="field-label">Your label</label>
          <LabelSuggestInput
            v-model="newForm.myLabel"
            class="new-my-label-input"
            :options="memberRoles"
            :preferred="preferredNames('member', newForm.targetId)"
            placeholder="e.g. father"
            aria-label="Your label"
          />
        </div>
        <div class="form-field">
          <label class="field-label">Their label</label>
          <LabelSuggestInput
            v-model="newForm.theirLabel"
            class="new-their-label-input"
            :options="memberRoles"
            :preferred="preferredNames('member', newForm.targetId)"
            placeholder="e.g. son"
            aria-label="Their label"
          />
        </div>
      </div>

      <div class="form-field">
        <label class="field-label">Group label</label>
        <LabelSuggestInput
          v-model="newForm.groupLabel"
          class="new-group-label-input"
          :options="groupLabels"
          :preferred="preferredNames('group', newForm.targetId)"
          placeholder="e.g. parentage (optional)"
          aria-label="Group label for the new relationship"
        />
      </div>

      <div class="form-field">
        <label class="field-label">Notes</label>
        <textarea v-model="newForm.notes" class="block-textarea" placeholder="Optional" rows="2" />
      </div>

      <div class="row-actions">
        <button class="btn-sm" @click="cancelAdd">Cancel</button>
        <button
          class="btn-sm primary"
          :disabled="addSaving || !newForm.targetId"
          @click="saveNew"
        >
          <span v-if="addSaving" class="spinner" /><span v-else>Add</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, inject, onMounted, watch } from 'vue';
import { createGroup, updateGroupLabel, addMember, updateMember, removeMember, reorderMembers, deleteGroup, addSubGroup, removeSubGroup } from '../api/relationshipGroups.js';
import { getRelationshipTypes } from '../api/relationshipTypes.js';
import LabelSuggestInput from './LabelSuggestInput.vue';

const props = defineProps({
  entity: Object,
  /**
   * Whether the relationship graph can be written from here. Every control in
   * this section is behind it — `+ Add`, the group-label row, the per-member
   * pencil and ✕, drag-to-reorder, the sub-group chips and both add forms —
   * and nothing that reads is: the groups, their members and their labels
   * render either way.
   *
   * `EntityDetail` passes the page's `canWrite` (KOL-150), which is false for a
   * `viewer` — the nine `/relationship-groups` writes are unsafe methods, so
   * `requireWriteRole` refuses each of them with `403 NOT_WORKSPACE_EDITOR` —
   * and for a deleted entity's snapshot. It was hardcoded `true` until then,
   * which is why a viewer was shown all of it.
   */
  canEdit: Boolean,
});
const emit = defineEmits(['refresh']);

const entities = inject('entities', ref([]));
const followLink = inject('followLink', () => {});

/* ── The workspace's label vocabulary ─────────────────────────────────────────
 * `/relationship-types` is the vocabulary every label field in this section now
 * offers (KOL-159). Until then it had **no client caller at all**: the types
 * `workspaceSeeder.js` puts in every new workspace — and of which it says
 * "without them the relationship picker is empty and the core feature of the
 * product looks broken on first use" — were read only by the generator, while
 * the person who owns them typed every label free-hand and the graph collected
 * `owns`, `Owns` and `owned by` as three unrelated labels.
 *
 * Split by `scope`, because a relationship carries labels in two places and
 * they are different vocabularies: a GROUP is a "Marriage", a MEMBER of it is a
 * "Wife". So a group-label field is never offered a member role, and the model
 * has carried the discriminator for exactly this since it was added.
 *
 * The fetch is **best-effort and once per mount**: a workspace's vocabulary is
 * small enough to arrive whole, filtering a list already in hand is what makes
 * a keystroke free, and if the request fails there is simply no list — every
 * field still saves what was typed into it. The section is remounted with each
 * entity, which is what keeps the list current without a shared store.
 *
 * Once per mount is also what made this list go stale (KOL-184). A type added,
 * renamed or removed while the panel stands open left every field here offering
 * a word that is gone and missing the one just added — the `owns`/`Owns` drift
 * the vocabulary exists to prevent, arriving through the one screen built to
 * manage it. So the layout hands this section each change as it happens
 * (`relationshipTypeChange`, injected below): the three `relationship-type:*`
 * frames from another tab, and the Settings screen's own writes in *this* tab,
 * which is excluded from its own frames and is the tab with the panel open
 * behind the overlay. Both arrive in one shape and are **patched into the list
 * in hand, never refetched** — the frame carries the whole row for exactly
 * that, and a request per write would put the network back on the path a
 * keystroke reads.
 *
 * A change for a row this section never loaded (a failed first fetch, a frame
 * that crossed a mount) is applied anyway: a create or a rename appends, a
 * delete finds nothing and leaves the list alone. The list is a suggestion
 * either way — a typed label that matches nothing still saves verbatim.
 */

const relationshipTypes = ref([]);

const LABEL_LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function vocabLog(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('RELATIONSHIP_TYPE_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LABEL_LEVELS[configured] ?? LABEL_LEVELS.light) >= LABEL_LEVELS[level]) {
    console.log(`[relationshipTypes/section:${level}] ${msg}`);
  }
}

onMounted(async () => {
  try {
    const fetched = await getRelationshipTypes();
    relationshipTypes.value = Array.isArray(fetched) ? fetched : [];
    vocabLog('normal', `loaded ${relationshipTypes.value.length} relationship type(s) for the label fields (source: GET /relationship-types on mount)`);
    vocabLog('verbose', `vocabulary: ${relationshipTypes.value.map(t => `${t.name} (${t.scope})`).join(', ') || '(none)'}`);
  } catch (err) {
    vocabLog('light', `GET /relationship-types failed, so this section offers no label suggestions (typed labels still save): ${err.status ?? 'no status'} ${err.message}`);
  }
});

/**
 * The layout's one channel for a vocabulary write, whichever tab made it
 * (KOL-184): `{ kind, relationshipType, relationshipTypeId?, from?, to?, source }`.
 * Injected with a default so this section mounts on its own — in a test, or
 * anywhere outside `WikiLayout` — with no list to keep current and no error.
 */
const relationshipTypeChange = inject('relationshipTypeChange', ref(null));

watch(relationshipTypeChange, (change) => {
  if (change) applyVocabularyChange(change);
});

/** Patches the list in hand from one change. No request: the row is in the payload. */
function applyVocabularyChange({ kind, relationshipType, relationshipTypeId, from, source }) {
  const id = String(relationshipTypeId ?? relationshipType?._id ?? '');
  const where = source ?? 'an unnamed source';

  if (!id) {
    vocabLog('light', `ignored a relationship-type ${kind} naming no row (source: ${where})`);
    return;
  }

  if (kind === 'deleted') {
    const before = relationshipTypes.value.length;
    relationshipTypes.value = relationshipTypes.value.filter(t => String(t?._id) !== id);
    vocabLog('light', `dropped relationship type ${id} from the label fields${before === relationshipTypes.value.length ? ' — it was not in this section\'s list' : ''} (source: ${where})`);
    return;
  }

  if (kind !== 'created' && kind !== 'updated') {
    vocabLog('light', `ignored an unknown relationship-type change "${kind}" for ${id} (source: ${where})`);
    return;
  }

  // `created` and `updated` are one operation on a list keyed by id: a rename of
  // a row this section never loaded has to appear, and a create it somehow
  // already holds must not appear twice.
  const held = relationshipTypes.value.some(t => String(t?._id) === id);
  relationshipTypes.value = held
    ? relationshipTypes.value.map(t => (String(t?._id) === id ? { ...t, ...relationshipType } : t))
    : [...relationshipTypes.value, { ...relationshipType }];
  vocabLog('light', `${held ? 'patched' : 'added'} relationship type ${id} in the label fields${kind === 'updated' && from ? `, renamed from "${from}"` : ''} (source: ${where})`);
  vocabLog('verbose', `vocabulary: ${relationshipTypes.value.map(t => `${t.name} (${t.scope})`).join(', ') || '(none)'}`);
}

/** The names a GROUP label can take — "Marriage", "Depends on". */
const groupLabels = computed(() => namesWithScope('group'));

/**
 * The names a MEMBER's label can take — "Wife", "Dependency". `member` is the
 * model's default, so a row with no scope at all belongs here.
 */
const memberRoles = computed(() => namesWithScope('member'));

function namesWithScope(scope) {
  return typesWithScope(scope)
    .map(t => t?.name)
    .filter(name => typeof name === 'string' && name.trim());
}

function typesWithScope(scope) {
  return relationshipTypes.value
    .filter(t => (scope === 'group' ? t?.scope === 'group' : t?.scope !== 'group'));
}

/* ── Ranking by the entity-type pair ──────────────────────────────────────────
 * A relationship type has carried `sourceCategory` and `targetCategory` since
 * the registry shipped, and until KOL-189 nothing read them: every label field
 * here was handed the whole half of the vocabulary its `scope` selected, in the
 * order the route answered in, so linking a *Service* to a *Team* offered
 * `Wife` and `Marriage` with the same weight as `owned-by`.
 *
 * Two decisions:
 *
 *   **Rank, never hide.** The matching words go into `LabelSuggestInput`'s
 *   `preferred` band and the rest are still offered below it. Hiding a
 *   mismatched word would stop a legitimate link the vocabulary has no row for,
 *   which is the opposite of what a suggestion list is for — the same reasoning
 *   that keeps these fields text inputs rather than selects (KOL-159).
 *
 *   **One ordered pair per field: this entity → the entity being linked.**
 *   Directionality and inverse names are their own problem, so "their label" is
 *   ranked against the same pair "your label" is rather than its reverse: the
 *   field that *is* about a second entity is ranked, and nothing invents which
 *   end of a word belongs where. A field with no second entity — a sub-group
 *   link, a group label on a group with several co-members, either form before
 *   a target is picked — passes nothing and keeps the flat ordering it had.
 *
 * The category of the entity being linked comes from the injected entity list,
 * not from the member row: `relationshipResolver.js` populates each member's
 * `ref` with `.select('title')`, so a row knows the title and not the category,
 * and no server file is touched for this. An entity the list does not hold is
 * one more unknown pair — flat ordering, not an empty field.
 */

/** The category of an entity this section can see, or null when it cannot. */
function categoryOf(entityId) {
  const id = String(entityId ?? '');
  if (!id) return null;
  if (id === String(props.entity?._id)) return props.entity?.category ?? null;
  const found = (entities.value ?? []).find(e => String(e?._id) === id);
  return found?.category ?? null;
}

/** Whether a type's pair matches this ordered pair; `null` on a side is any. */
function matchesPair(type, source, target) {
  const from = type?.sourceCategory ?? null;
  const to   = type?.targetCategory ?? null;
  return (from === null || from === source) && (to === null || to === target);
}

/**
 * The names of `scope` whose pair matches *this entity → the entity `otherId`
 * names*, for `LabelSuggestInput`'s `preferred` band. Empty when either
 * category is unknown: with no pair to rank against, today's flat ordering is
 * the honest answer, and an empty band is exactly that.
 */
function preferredNames(scope, otherId) {
  const source = props.entity?.category ?? null;
  const target = categoryOf(otherId);
  if (!source || !target) return [];
  const names = typesWithScope(scope)
    .filter(t => matchesPair(t, source, target))
    .map(t => t?.name)
    .filter(name => typeof name === 'string' && name.trim());
  vocabLog('verbose', `${scope} labels preferred for ${source} → ${target}: ${names.join(', ') || '(none; the vocabulary names no type for this pair)'}`);
  return names;
}

/**
 * The one entity co-member of `group`, when it has exactly one — a group label
 * on a two-member group is about an ordered pair, and on a larger one it is
 * not about any single pair, so that one ranks flat.
 */
function soleCoMemberId(group) {
  const others = coMembersOf(group);
  return others.length === 1 ? others[0].refId : null;
}

// ─── Pluralization ────────────────────────────────────────────────────────────

function pluralize(word) {
  if (!word) return word;
  if (/(?:s|sh|ch|x|z)$/i.test(word)) return word + 'es';
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  return word + 's';
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Map: childGroupId (string) → { parentId, linkLabel }
const subGroupLinkMap = computed(() => {
  const map = new Map();
  for (const group of (props.entity.relationships ?? [])) {
    for (const m of (group.members ?? []).filter(m => m.refModel === 'RelationshipGroup')) {
      map.set(String(m.refId), { parentId: String(group._id), linkLabel: m.label });
    }
  }
  return map;
});

// Show a group at top level if:
//   - it is not referenced as a sub-group at all, OR
//   - it IS a sub-group but the link has a label (viewer is in both; show both)
const topLevelGroups = computed(() =>
  (props.entity.relationships ?? []).filter(g => {
    const linkInfo = subGroupLinkMap.value.get(String(g._id));
    return !linkInfo || !!linkInfo.linkLabel;
  })
);

// Shorthand: group-ref entries in a group's members array
function groupRefs(group) {
  return (group.members ?? []).filter(m => m.refModel === 'RelationshipGroup');
}

// For a given parent group, return the sub-group members that have a label
// AND the viewer is in that sub-group (collapsed ref rows).
function collapsedSubGroupRefs(group) {
  return groupRefs(group)
    .filter(m => {
      if (!m.label) return false;
      return (props.entity.relationships ?? []).some(g => String(g._id) === String(m.refId));
    })
    .map(m => {
      const sg = (props.entity.relationships ?? []).find(g => String(g._id) === String(m.refId));
      return { groupId: m.refId, linkLabel: m.label, groupLabel: sg?.label || null };
    });
}

// Set of entity refIds that belong to collapsed sub-groups (hidden from direct display).
function collapsedMemberIds(group) {
  const ids = new Set();
  for (const m of groupRefs(group)) {
    if (!m.label) continue;
    const sg = (props.entity.relationships ?? []).find(g => String(g._id) === String(m.refId));
    if (!sg) continue; // viewer not in this sub-group
    for (const sgm of (sg.members ?? [])) {
      if (sgm.refModel === 'Entity') ids.add(String(sgm.refId));
    }
  }
  return ids;
}

function coMembersOf(group) {
  const collapsed = collapsedMemberIds(group);
  return (group.members ?? []).filter(m => {
    if (m.refModel !== 'Entity') return false;
    const mid = String(m.refId);
    return mid !== String(props.entity._id) && !collapsed.has(mid);
  });
}

// Returns entity members and collapsed sub-group refs interleaved in members array order.
function displayMembers(group) {
  const collapsed = collapsedMemberIds(group);
  const items = [];
  for (const m of (group.members ?? [])) {
    if (m.refModel === 'Entity') {
      const mid = String(m.refId);
      if (mid === String(props.entity._id) || collapsed.has(mid)) continue;
      items.push({ type: 'entity', key: `e:${mid}`, coMember: m });
    } else if (m.refModel === 'RelationshipGroup' && m.label) {
      const isViewerInSubGroup = (props.entity.relationships ?? []).some(g => String(g._id) === String(m.refId));
      if (!isViewerInSubGroup) continue; // expanded tree — rendered separately
      const sg = (props.entity.relationships ?? []).find(g => String(g._id) === String(m.refId));
      items.push({ type: 'subgroup', key: `g:${String(m.refId)}`, groupId: m.refId, linkLabel: m.label, groupLabel: sg?.label || null });
    }
  }
  return items;
}

function rowKey(groupId, coMemberId) {
  return `${groupId}:${coMemberId}`;
}

// ─── Group label edit ─────────────────────────────────────────────────────────

const editingGroupId  = ref(null);
const groupLabelDraft = ref('');
const groupLabelSaving = ref(false);

function startGroupEdit(group) {
  groupLabelDraft.value = group.label ?? '';
  editingGroupId.value = group._id;
}

function cancelGroupEdit() { editingGroupId.value = null; }

async function saveGroupLabel(groupId) {
  groupLabelSaving.value = true;
  try {
    await updateGroupLabel(groupId, groupLabelDraft.value || null);
    editingGroupId.value = null;
    emit('refresh');
  } finally {
    groupLabelSaving.value = false;
  }
}

async function confirmDeleteGroup(group) {
  if (!window.confirm('Delete this entire relationship group? This cannot be undone.')) return;
  await deleteGroup(group._id);
  emit('refresh');
}

// ─── Add member to existing group ────────────────────────────────────────────

const addToGroupId      = ref(null);
const addToGroupSaving  = ref(false);
const addToGroupForm    = ref({ targetId: null, targetTitle: '', targetSearch: '', label: '', notes: '' });
const addToGroupResults = ref([]);

function startAddToGroup(groupId) { addToGroupId.value = groupId; }

function cancelAddToGroup() {
  addToGroupId.value = null;
  addToGroupForm.value = { targetId: null, targetTitle: '', targetSearch: '', label: '', notes: '' };
  addToGroupResults.value = [];
}

function filterAddToGroupTargets(group) {
  const q = addToGroupForm.value.targetSearch.toLowerCase();
  if (!q) { addToGroupResults.value = []; return; }
  const existingIds = new Set(
    (group.members ?? []).filter(m => m.refModel === 'Entity').map(m => String(m.refId))
  );
  addToGroupResults.value = (entities.value ?? [])
    .filter(e => e.title.toLowerCase().includes(q) && !existingIds.has(String(e._id)))
    .slice(0, 8);
}

function selectAddToGroupTarget(e) {
  addToGroupForm.value.targetId = e._id;
  addToGroupForm.value.targetTitle = e.title;
  addToGroupForm.value.targetSearch = e.title;
  addToGroupResults.value = [];
}

function clearAddToGroupTarget() {
  addToGroupForm.value.targetId = null;
  addToGroupForm.value.targetTitle = '';
  addToGroupForm.value.targetSearch = '';
}

async function saveAddToGroup() {
  if (!addToGroupForm.value.targetId) return;
  addToGroupSaving.value = true;
  try {
    await addMember(addToGroupId.value, {
      entityId: addToGroupForm.value.targetId,
      label:    addToGroupForm.value.label || null,
      notes:    addToGroupForm.value.notes || null,
    });
    cancelAddToGroup();
    emit('refresh');
  } finally {
    addToGroupSaving.value = false;
  }
}

// ─── Edit existing member ─────────────────────────────────────────────────────

const editingKey = ref(null);
const editDraft  = ref({ label: '', notes: '' });
const editSaving = ref(false);

function startEdit(group, coMemberId) {
  const coMember = group.members.find(
    m => m.refModel === 'Entity' && String(m.refId) === String(coMemberId)
  );
  editDraft.value = { label: coMember?.label ?? '', notes: coMember?.notes ?? '' };
  editingKey.value = rowKey(group._id, coMemberId);
}

function cancelEdit() { editingKey.value = null; }

async function saveEdit(group, coMemberId) {
  editSaving.value = true;
  try {
    await updateMember(group._id, coMemberId, {
      label: editDraft.value.label || null,
      notes: editDraft.value.notes || null,
    });
    editingKey.value = null;
    emit('refresh');
  } finally {
    editSaving.value = false;
  }
}

// ─── Remove ───────────────────────────────────────────────────────────────────

async function removeRelationship(group, memberId) {
  await removeMember(group._id, memberId);
  emit('refresh');
}

// ─── Drag-to-reorder ─────────────────────────────────────────────────────────

const drag = ref({ groupId: null, srcId: null, overId: null });

function onDragStart(e, groupId, entityId) {
  drag.value = { groupId: String(groupId), srcId: String(entityId), overId: null };
  e.dataTransfer.effectAllowed = 'move';
}

function onDragOver(e, groupId, entityId) {
  if (drag.value.groupId !== String(groupId)) return;
  e.preventDefault();
  drag.value.overId = String(entityId);
}

function onDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) drag.value.overId = null;
}

function onDragEnd() {
  drag.value = { groupId: null, srcId: null, overId: null };
}

async function onDrop(e, group, targetRefId) {
  e.preventDefault();
  const { groupId, srcId } = drag.value;
  onDragEnd();
  const targetId = String(targetRefId);
  if (!srcId || String(groupId) !== String(group._id) || srcId === targetId) return;

  const allRefs = group.members.map(m => ({ refId: String(m.refId), refModel: m.refModel }));
  const fromIdx = allRefs.findIndex(m => m.refId === srcId);
  const toIdx   = allRefs.findIndex(m => m.refId === targetId);
  if (fromIdx === -1 || toIdx === -1) return;

  const [moved] = allRefs.splice(fromIdx, 1);
  allRefs.splice(toIdx, 0, moved);

  await reorderMembers(group._id, allRefs);
  emit('refresh');
}

// ─── Link / unlink sub-group ─────────────────────────────────────────────────

const linkSubGroupParentId    = ref(null);
const linkSubGroupSearch      = ref('');
const linkSubGroupResults     = ref([]);
const linkSubGroupTargetId    = ref(null);
const linkSubGroupTargetLabel = ref('');
const linkSubGroupLinkLabel   = ref('');
const linkSubGroupSaving      = ref(false);

function startLinkSubGroup(groupId) {
  linkSubGroupParentId.value  = groupId;
  linkSubGroupSearch.value    = '';
  linkSubGroupResults.value   = [];
  linkSubGroupTargetId.value  = null;
  linkSubGroupLinkLabel.value = '';
}

function cancelLinkSubGroup() {
  linkSubGroupParentId.value  = null;
  linkSubGroupLinkLabel.value = '';
}

function clearSubGroupTarget() {
  linkSubGroupTargetId.value   = null;
  linkSubGroupTargetLabel.value = '';
  linkSubGroupSearch.value     = '';
}

function filterSubGroupTargets(currentGroup) {
  const q = linkSubGroupSearch.value.toLowerCase();
  if (!q) { linkSubGroupResults.value = []; return; }
  const existingSubIds = new Set(groupRefs(currentGroup).map(m => String(m.refId)));
  linkSubGroupResults.value = (props.entity.relationships ?? [])
    .filter(g =>
      String(g._id) !== String(currentGroup._id) &&
      !existingSubIds.has(String(g._id)) &&
      (g.label ?? '').toLowerCase().includes(q)
    )
    .slice(0, 8);
}

function selectSubGroupTarget(g) {
  linkSubGroupTargetId.value    = g._id;
  linkSubGroupTargetLabel.value = g.label || '(unlabeled group)';
  linkSubGroupSearch.value      = g.label || '';
  linkSubGroupResults.value     = [];
}

async function saveLinkSubGroup(parentGroupId) {
  if (!linkSubGroupTargetId.value) return;
  linkSubGroupSaving.value = true;
  try {
    await addSubGroup(parentGroupId, linkSubGroupTargetId.value, linkSubGroupLinkLabel.value || null);
    cancelLinkSubGroup();
    emit('refresh');
  } finally {
    linkSubGroupSaving.value = false;
  }
}

async function unlinkSubGroup(parentGroupId, subGroupId) {
  if (!window.confirm('Unlink this sub-group? Members not already in the parent group will be re-added to it.')) return;
  await removeSubGroup(parentGroupId, subGroupId);
  emit('refresh');
}

// ─── Add new ─────────────────────────────────────────────────────────────────

const addingNew = ref(false);
const addSaving = ref(false);
const newForm = ref({ targetId: null, targetTitle: '', targetSearch: '', myLabel: '', theirLabel: '', groupLabel: '', notes: '' });
const targetResults = ref([]);

function startAdd() { addingNew.value = true; }

function cancelAdd() {
  addingNew.value = false;
  resetForm();
}

function resetForm() {
  newForm.value = { targetId: null, targetTitle: '', targetSearch: '', myLabel: '', theirLabel: '', groupLabel: '', notes: '' };
  targetResults.value = [];
}

function filterTargets() {
  const q = newForm.value.targetSearch.toLowerCase();
  if (!q) { targetResults.value = []; return; }
  targetResults.value = (entities.value ?? [])
    .filter(e => e.title.toLowerCase().includes(q) && e._id !== props.entity._id)
    .slice(0, 8);
}

function selectTarget(e) {
  newForm.value.targetId = e._id;
  newForm.value.targetTitle = e.title;
  newForm.value.targetSearch = e.title;
  targetResults.value = [];
}

function clearTarget() {
  newForm.value.targetId = null;
  newForm.value.targetTitle = '';
  newForm.value.targetSearch = '';
}

async function saveNew() {
  if (!newForm.value.targetId) return;
  addSaving.value = true;
  try {
    await createGroup({
      label: newForm.value.groupLabel || null,
      members: [
        { entityId: props.entity._id, label: newForm.value.myLabel || null, notes: newForm.value.notes || null },
        { entityId: newForm.value.targetId, label: newForm.value.theirLabel || null },
      ],
    });
    cancelAdd();
    emit('refresh');
  } finally {
    addSaving.value = false;
  }
}
</script>

<style scoped>
.relationships-section {
  padding: 0 24px 24px;
  margin-top: 8px;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid #1a1a1a;
}

.section-label {
  font-size: 14px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #555;
  font-weight: 600;
}

.add-btn {
  font-size: 11px;
  color: #4f6a8a;
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 4px;
}
.add-btn:hover { color: #7ab4f5; }

.group-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 8px 0 2px;
  min-height: 20px;
}

.group-label-text {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #754219;
}

.group-label-actions {
  display: flex;
  gap: 0;
  opacity: 0;
  transition: opacity 0.1s;
}
.group-label-row:hover .group-label-actions { opacity: 1; }

.rel-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid #141414;
}

.drag-handle {
  color: #2a2a2a;
  cursor: grab;
  font-size: 14px;
  padding-right: 2px;
  user-select: none;
  flex-shrink: 0;
}
.rel-row:hover .drag-handle { color: #444; }
.rel-row.drag-src  { opacity: 0.35; }
.rel-row.drag-over { border-top: 2px solid #4f6a8a; margin-top: -1px; }

.rel-label {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #1e2a3a;
  color: #7ab4f5;
  border: 1px solid #2a4a6a;
  white-space: nowrap;
  min-width: 24px;
  text-align: center;
}

.rel-target {
  font-size: 13px;
  color: #e0e0e0;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rel-target.wiki-link {
  color: #7ab4f5;
  cursor: pointer;
}
.rel-target.wiki-link:hover { text-decoration: underline; }

.rel-row-actions {
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.1s;
}
.rel-row:hover .rel-row-actions { opacity: 1; }

.icon-btn {
  background: none;
  border: none;
  color: #444;
  cursor: pointer;
  font-size: 12px;
  padding: 2px 4px;
  border-radius: 4px;
}
.icon-btn:hover { color: #aaa; }
.icon-btn.danger:hover { color: #e07070; }

.rel-empty {
  font-size: 12px;
  color: #333;
  padding: 6px 0;
}

/* Edit row */
.rel-edit-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 0;
  border-bottom: 1px solid #1e1e1e;
}

.row-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}

/* Add form */
.rel-add-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 0 4px;
  border-top: 1px solid #1e1e1e;
  margin-top: 4px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.form-row {
  display: flex;
  gap: 8px;
}
.form-row .form-field { flex: 1; }

.field-label {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #444;
}

.input-sm {
  font-size: 12px;
  padding: 5px 8px;
}

/* Each label field is now a LabelSuggestInput, whose root is the box its
   suggestion list is positioned against (KOL-159). The root takes the place the
   bare input had in each layout; `.group-label-row` is the one of them that
   lays its children out in a row, so the field has to claim the space there. */
.group-label-row .group-label-input { flex: 1; min-width: 0; }

.block-textarea {
  width: 100%;
  background: #0e0e0e;
  border: 1px solid #333;
  border-radius: 7px;
  color: #e0e0e0;
  font-family: inherit;
  font-size: 12px;
  padding: 6px 8px;
  resize: vertical;
  box-sizing: border-box;
}
.block-textarea:focus { outline: none; border-color: #555; }

.target-dropdown {
  background: #1a1a1a;
  border: 1px solid #333;
  border-radius: 7px;
  margin-top: 2px;
  max-height: 160px;
  overflow-y: auto;
}
.target-option {
  padding: 7px 10px;
  font-size: 13px;
  cursor: pointer;
  color: #ccc;
}
.target-option:hover { background: #252525; }

.selected-target {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #6dca6d;
  margin-top: 2px;
}

/* Expanded sub-group tree — header */
.subgroup-tree-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 6px 0 2px;
  padding-left: 4px;
  min-height: 18px;
}

.subgroup-tree-name {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #4a6a4a;
}

.subgroup-tree-header .group-label-actions {
  opacity: 0;
  transition: opacity 0.1s;
}
.subgroup-tree-header:hover .group-label-actions { opacity: 1; }

/* Expanded sub-group tree — indented member rows */
.subgroup-member-row {
  padding-left: 16px;
  border-left: 1px solid #1e2e1e;
  margin-left: 4px;
}

/* Collapsed sub-group reference row */
.subgroup-ref-row .rel-target.subgroup-ref-name {
  font-style: italic;
  color: #888;
  cursor: default;
}
.subgroup-ref-row .rel-target.subgroup-ref-name:hover { text-decoration: none; }

/* Unlabeled sub-group chips (edit-only management row) */
.subgroups-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px 0 5px;
  font-size: 11px;
  color: #444;
}

.subgroups-label {
  color: #3a3a3a;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.subgroup-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  background: #1a1a1a;
  border: 1px solid #2a2a2a;
  border-radius: 999px;
  padding: 1px 6px 1px 8px;
  font-size: 11px;
  color: #666;
}

.chip-remove {
  font-size: 10px;
  padding: 0 2px;
  color: #333;
}
.chip-remove:hover { color: #e07070; }

.field-hint {
  font-size: 9px;
  color: #444;
  text-transform: none;
  letter-spacing: 0;
  margin-left: 4px;
}
</style>
