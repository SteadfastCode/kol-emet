/**
 * The label fields in the relationships section, and the vocabulary now behind them (KOL-159).
 * Over the real client API modules, with `fetch` stubbed, so what is pinned here is the route the
 * section reads the vocabulary from and the bodies its writes send.
 *
 * Why these lists exist: `server/src/lib/workspaceSeeder.js` says of the relationship types it puts
 * in every new workspace that "without them the relationship picker is empty and the core feature
 * of the product looks broken on first use". There was no picker. Every label on a group or one of
 * its members was typed free-hand into a field offering an example placeholder and nothing else, so
 * a graph accumulated `owns`, `Owns` and `owned by` as three unrelated labels while the vocabulary
 * that would have named them sat in the database — read by the generator to name its edges, and
 * offered to nobody.
 *
 * Four properties:
 *
 *   **`scope` decides which half a field offers.** A relationship carries labels in two places and
 *   they are different vocabularies — a GROUP is a "Marriage", a MEMBER of it is a "Wife" — so a
 *   group-label field is never offered a member role and vice versa. A row with no `scope` at all
 *   (every create before KOL-159 taught the route to read one) is a member role, which is the
 *   model's default.
 *
 *   **A typed label that matches nothing still saves verbatim.** The list is a suggestion, never a
 *   constraint: the vocabulary is the workspace's own, and a label it has no word for yet is how
 *   the next word gets in.
 *
 *   **Keyboard-navigable and dismissible**, the ARIA combobox pattern the tag field already uses
 *   (`EntityEditor.vue`): arrows move the active option, Enter takes it, Escape closes the list and
 *   an arrow reopens it.
 *
 *   **The fetch is best-effort.** A failed `GET /relationship-types` leaves fields with no list,
 *   and every one of them still saves what was typed — a vocabulary that cannot be loaded must not
 *   cost a user the label they are writing.
 *
 *   **A write elsewhere reaches these fields** (KOL-184). Once per mount is what made this list go
 *   stale: a label added, renamed or removed while the panel stands open left every field here
 *   offering a word that is gone and missing the one just added — the `owns`/`Owns` drift the
 *   vocabulary exists to prevent. The layout hands the section each change through the injected
 *   `relationshipTypeChange`, both for the three `relationship-type:*` frames from another tab and
 *   for the Settings screen's own writes in *this* one (it is excluded from its own frames), and
 *   the section **patches the list in hand** — the payload carries the whole row for exactly that,
 *   and a request per write would put the network back on the path a keystroke reads.
 *
 * What the section already did — the groups, the members, the drag-to-reorder, the sub-group
 * nesting and the `canEdit` gate — is not re-pinned here; `server/tests/http/` covers the nine
 * writes and KOL-150 covers the gate.
 *
 * Falsification: drop the `scope` filter and the first two cases offer each other's words; make the
 * field a select and the verbatim case fails; stop stopping Escape's propagation and the dismiss
 * case closes something else; let the failed fetch throw and the last case fails on mount; drop the
 * `relationshipTypeChange` watcher and every case in the last group fails with the list it had on
 * mount; refetch on a change instead of patching and the "without a request" assertions fail.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';

import RelationshipsSection from './RelationshipsSection.vue';

/**
 * Two group labels, two member roles, and a row with no scope at all — in the
 * order `GET /relationship-types` answers in, which is by name across both
 * scopes. The section offers each half in the order it arrives, so the lists
 * below are alphabetical because the route's are.
 */
const VOCABULARY = [
  { _id: 'r4', name: 'Husband',    scope: 'member' },
  { _id: 'r1', name: 'Marriage',   scope: 'group' },
  { _id: 'r2', name: 'Parentage',  scope: 'group' },
  // No `scope`: the shape every create left behind before the route read one.
  { _id: 'r5', name: 'Ward of' },
  { _id: 'r3', name: 'Wife',       scope: 'member' },
];

const BOB  = { _id: 'e2', title: 'Bob' };
const CARA = { _id: 'e3', title: 'Cara' };

/** Alice, married to Bob — one group, two entity members. */
const ENTITY = () => ({
  _id: 'e1',
  title: 'Alice',
  relationships: [{
    _id: 'g1',
    label: 'Marriage',
    members: [
      { refId: 'e1', refModel: 'Entity', label: 'Wife', resolvedLabel: 'Wife', ref: { _id: 'e1', title: 'Alice' } },
      { refId: 'e2', refModel: 'Entity', label: 'Husband', resolvedLabel: 'Husband', ref: BOB },
    ],
  }],
});

let routes;
let calls;

beforeEach(() => {
  localStorage.setItem('RELATIONSHIP_TYPE_LOG_LEVEL', 'off');
  vocabularyChange = ref(null);
  calls = [];
  routes = { 'GET /relationship-types': () => [200, VOCABULARY] };
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`;
    calls.push({ key, body: init.body });
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    const [status, body] = routes[key](init);
    return { ok: status >= 200 && status < 300, status, statusText: '', json: async () => body };
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/**
 * The layout's vocabulary-change channel (KOL-184), provided below so the last
 * group can push one the way `WikiLayout` does — from a `relationship-type:*`
 * frame, or from the Settings group's `changed` in this same tab.
 */
let vocabularyChange;

/**
 * Mounts the section as `EntityDetail` does, and waits for the vocabulary load.
 *
 * `list` is the workspace's entity list, injected the way `WikiLayout` provides it. It is where
 * the ranking below reads a linked entity's **category** from: a member row carries only the
 * title, because `relationshipResolver.js` populates each member's `ref` with `.select('title')`,
 * and KOL-189 touches no server file.
 */
const open = async (entity = ENTITY(), list = [BOB, CARA]) => {
  const wrapper = mount(RelationshipsSection, {
    props: { entity, canEdit: true },
    global: {
      provide: {
        entities: ref(list),
        followLink: () => {},
        relationshipTypeChange: vocabularyChange,
      },
    },
  });
  await flushPromises();
  return wrapper;
};

const iconButton = (wrapper, title) => {
  const found = wrapper.findAll('button').find((b) => b.attributes('title') === title);
  if (!found) throw new Error(`no button titled "${title}"`);
  return found;
};

const button = (wrapper, text, within = wrapper) => {
  const found = within.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no "${text}" button`);
  return found;
};

/** The words a field is offering right now, in the order it offers them. */
const offered = (wrapper, fieldClass) =>
  wrapper.findAll(`.${fieldClass} .label-suggest-option`).map((o) => o.text());

/** Focuses a field so its list can open, as a user clicking into it would. */
const focus = async (wrapper, fieldClass) => {
  const input = wrapper.get(`.${fieldClass} input`);
  await input.trigger('focus');
  return input;
};

describe('RelationshipsSection label suggestions', () => {
  it('reads the vocabulary once on mount', async () => {
    await open();
    expect(calls.map((c) => c.key)).toEqual(['GET /relationship-types']);
  });

  it('offers a group-label field only the GROUP-scoped names', async () => {
    const wrapper = await open();

    await iconButton(wrapper, 'Edit group label').trigger('click');
    await focus(wrapper, 'group-label-input');

    // The field holds "Marriage", which is the only name matching it and is not
    // offered back: a row that would set the field to what it already says.
    expect(offered(wrapper, 'group-label-input')).toEqual([]);

    await wrapper.get('.group-label-input input').setValue('');
    expect(offered(wrapper, 'group-label-input')).toEqual(['Marriage', 'Parentage']);
    // Never a member role — the two are different vocabularies.
    expect(offered(wrapper, 'group-label-input')).not.toContain('Wife');
    expect(offered(wrapper, 'group-label-input')).not.toContain('Ward of');
  });

  it('offers a member field only the MEMBER-scoped names, a row with no scope among them', async () => {
    const wrapper = await open();

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');

    // The route sorts by name, and `member` is every row whose scope is not 'group' —
    // including `Ward of`, which has no scope at all.
    expect(offered(wrapper, 'add-member-label-input')).toEqual(['Husband', 'Ward of', 'Wife']);
    expect(offered(wrapper, 'add-member-label-input')).not.toContain('Marriage');
  });

  it('offers both ends of a new relationship member roles, and its group label group labels', async () => {
    const wrapper = await open();

    await button(wrapper, '+ Add').trigger('click');

    await focus(wrapper, 'new-my-label-input');
    expect(offered(wrapper, 'new-my-label-input')).toEqual(['Husband', 'Ward of', 'Wife']);

    await focus(wrapper, 'new-their-label-input');
    expect(offered(wrapper, 'new-their-label-input')).toEqual(['Husband', 'Ward of', 'Wife']);

    await focus(wrapper, 'new-group-label-input');
    expect(offered(wrapper, 'new-group-label-input')).toEqual(['Marriage', 'Parentage']);
  });

  it('filters as the field is typed, prefix matches first', async () => {
    const wrapper = await open();

    await iconButton(wrapper, 'Add member to group').trigger('click');
    const input = await focus(wrapper, 'add-member-label-input');
    await input.setValue('w');

    // 'Wife' and 'Ward of' start with it; 'Husband' does not match at all.
    expect(offered(wrapper, 'add-member-label-input')).toEqual(['Ward of', 'Wife']);
  });

  it('takes a suggestion by keyboard, and sends exactly that word', async () => {
    routes['POST /relationship-groups/g1/members'] = () => [200, {}];
    const wrapper = await open();

    await iconButton(wrapper, 'Add member to group').trigger('click');
    const form = wrapper.get('.rel-add-form');
    await form.get('input.input-sm').setValue('Cara');
    await form.get('.target-option').trigger('click');

    const input = await focus(wrapper, 'add-member-label-input');
    await input.setValue('w');
    await input.trigger('keydown', { key: 'ArrowDown' });   // Ward of
    await input.trigger('keydown', { key: 'ArrowDown' });   // Wife
    await input.trigger('keydown', { key: 'Enter' });

    expect(wrapper.get('.add-member-label-input input').element.value).toBe('Wife');

    await button(wrapper, 'Add').trigger('click');
    await flushPromises();

    expect(JSON.parse(calls.at(-1).body)).toEqual({
      members: [{ entityId: 'e3', label: 'Wife', notes: null }],
    });
  });

  it('Escape closes the list without closing anything else, and an arrow reopens it', async () => {
    const wrapper = await open();

    await iconButton(wrapper, 'Add member to group').trigger('click');
    const input = await focus(wrapper, 'add-member-label-input');
    expect(offered(wrapper, 'add-member-label-input').length).toBeGreaterThan(0);

    const escape = { key: 'Escape' };
    await input.trigger('keydown', escape);
    expect(offered(wrapper, 'add-member-label-input')).toEqual([]);
    // The form the field is in is still open: Escape closed the nearer of the two.
    expect(wrapper.find('.add-member-label-input').exists()).toBe(true);

    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(offered(wrapper, 'add-member-label-input').length).toBeGreaterThan(0);
  });

  it('saves a label the vocabulary has no word for, verbatim', async () => {
    routes['POST /relationship-groups/g1/members'] = () => [200, {}];
    const wrapper = await open();

    await iconButton(wrapper, 'Add member to group').trigger('click');
    const form = wrapper.get('.rel-add-form');
    await form.get('input.input-sm').setValue('Cara');
    await form.get('.target-option').trigger('click');

    const input = await focus(wrapper, 'add-member-label-input');
    await input.setValue('co-pilot of');
    // Nothing matches it, so there is no list to get in the way...
    expect(offered(wrapper, 'add-member-label-input')).toEqual([]);

    await button(wrapper, 'Add').trigger('click');
    await flushPromises();

    // ...and the word goes to the server exactly as it was typed. This is how the
    // next entry in the vocabulary gets written in the first place.
    expect(JSON.parse(calls.at(-1).body)).toEqual({
      members: [{ entityId: 'e3', label: 'co-pilot of', notes: null }],
    });
  });

  it('a new relationship sends the group label and both ends as typed', async () => {
    routes['POST /relationship-groups'] = () => [201, {}];
    const wrapper = await open();

    await button(wrapper, '+ Add').trigger('click');
    const form = wrapper.get('.rel-add-form');
    await form.get('input.input-sm').setValue('Cara');
    await form.get('.target-option').trigger('click');

    // One taken from the list, one typed: both reach the server the same way.
    const mine = await focus(wrapper, 'new-my-label-input');
    await mine.setValue('Wif');
    await wrapper.get('.new-my-label-input .label-suggest-option').trigger('mousedown');
    await wrapper.get('.new-their-label-input input').setValue('bondsman');
    await wrapper.get('.new-group-label-input input').setValue('Marriage');

    await button(wrapper, 'Add').trigger('click');
    await flushPromises();

    expect(JSON.parse(calls.at(-1).body)).toEqual({
      label: 'Marriage',
      members: [
        { entityId: 'e1', label: 'Wife', notes: null },
        { entityId: 'e3', label: 'bondsman' },
      ],
    });
  });

  it('a failed vocabulary load leaves every field working, with no list', async () => {
    routes['GET /relationship-types'] = () => [500, { error: 'nope' }];
    routes['PATCH /relationship-groups/g1'] = () => [200, {}];
    const wrapper = await open();

    await iconButton(wrapper, 'Edit group label').trigger('click');
    const input = await focus(wrapper, 'group-label-input');
    expect(offered(wrapper, 'group-label-input')).toEqual([]);

    await input.setValue('Betrothal');
    await button(wrapper, 'Save').trigger('click');
    await flushPromises();

    expect(calls.at(-1)).toEqual({
      key: 'PATCH /relationship-groups/g1',
      body: JSON.stringify({ label: 'Betrothal' }),
    });
  });
});

/**
 * A vocabulary write made somewhere else, while this section is on screen (KOL-184).
 *
 * The list is loaded once, in `onMounted`, and nothing here ever fetched it again — so a label
 * added, renamed or removed elsewhere left every field in this section offering a word that is gone
 * and missing the one just added, with only a reload to repair it. Two sources, one shape: the
 * three `relationship-type:*` frames for a write in another tab, and the Settings group's `changed`
 * for a write in *this* tab, which the server excludes from its own frames and which is the tab with
 * this panel open behind the overlay.
 *
 * The thing asserted throughout is **no request**: the payload carries the whole row for exactly
 * that reason, and a fetch per write would put the network back on the path a keystroke reads.
 */
describe('RelationshipsSection vocabulary changes', () => {
  /** What `WikiLayout` sets on the provided ref — the frame's payload plus the kind and a source. */
  const push = async (wrapper, change) => {
    vocabularyChange.value = { source: 'a test', ...change };
    await wrapper.vm.$nextTick();
  };

  /** Every request this section has made, so a case can assert nothing was added. */
  const requests = () => calls.map((c) => c.key);

  it('offers a member role added by a relationship-type:created frame, without a request', async () => {
    const wrapper = await open();
    expect(requests()).toEqual(['GET /relationship-types']);

    await push(wrapper, {
      kind: 'created',
      relationshipType: { _id: 'r9', name: 'Bondsman of', scope: 'member' },
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');
    expect(offered(wrapper, 'add-member-label-input')).toContain('Bondsman of');
    // The row's scope decides the field: a member role is never offered as a group label.
    await iconButton(wrapper, 'Edit group label').trigger('click');
    await wrapper.get('.group-label-input input').setValue('');
    expect(offered(wrapper, 'group-label-input')).not.toContain('Bondsman of');

    expect(requests()).toEqual(['GET /relationship-types'], 'patched from the frame, not refetched');
  });

  it('offers a group label added by a frame in the group-label field', async () => {
    const wrapper = await open();

    await push(wrapper, {
      kind: 'created',
      relationshipType: { _id: 'r8', name: 'Betrothal', scope: 'group' },
    });

    await iconButton(wrapper, 'Edit group label').trigger('click');
    await focus(wrapper, 'group-label-input');
    await wrapper.get('.group-label-input input').setValue('');
    // Appended, not re-sorted: the section offers each half in the order it holds it, and
    // what it holds is the route's order with this tab's own patches after it.
    expect(offered(wrapper, 'group-label-input')).toEqual(['Marriage', 'Parentage', 'Betrothal']);
  });

  it('stops offering the old word and offers the new one after a rename frame', async () => {
    const wrapper = await open();

    await push(wrapper, {
      kind: 'updated',
      relationshipType: { _id: 'r3', name: 'Spouse', scope: 'member' },
      from: 'Wife',
      to: 'Spouse',
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');
    const words = offered(wrapper, 'add-member-label-input');
    expect(words).toContain('Spouse');
    // The whole point: "Wife" is what this tab was still suggesting.
    expect(words).not.toContain('Wife');
    expect(requests()).toEqual(['GET /relationship-types']);
  });

  it('follows a word that moved between scopes', async () => {
    const wrapper = await open();

    // `Parentage` was a group label; the rename put it in the other vocabulary.
    await push(wrapper, {
      kind: 'updated',
      relationshipType: { _id: 'r2', name: 'Parent of', scope: 'member' },
      from: 'Parentage',
      to: 'Parent of',
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');
    expect(offered(wrapper, 'add-member-label-input')).toContain('Parent of');

    await iconButton(wrapper, 'Edit group label').trigger('click');
    await focus(wrapper, 'group-label-input');
    await wrapper.get('.group-label-input input').setValue('');
    expect(offered(wrapper, 'group-label-input')).toEqual(['Marriage']);
  });

  it('stops offering a word a relationship-type:deleted frame retired', async () => {
    const wrapper = await open();

    await push(wrapper, {
      kind: 'deleted',
      relationshipTypeId: 'r4',
      relationshipType: { _id: 'r4', name: 'Husband', scope: 'member' },
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');
    // A suggested label for a type the workspace no longer has is the drift this
    // vocabulary exists to stop, offered by the screen built to manage it.
    expect(offered(wrapper, 'add-member-label-input')).toEqual(['Ward of', 'Wife']);
    expect(requests()).toEqual(['GET /relationship-types']);
  });

  it('takes a Settings write in this same tab, which no frame reaches', async () => {
    // `RelationshipTypeSettings` emits `changed` in exactly this shape, and the layout hands it
    // straight on: the server excludes the writing tab from its own frames, and this is the tab
    // with the panel open behind the Settings overlay.
    const wrapper = await open();

    await push(wrapper, {
      kind: 'created',
      relationshipType: { _id: 'r7', name: 'Sworn to', scope: 'member' },
      source: 'Settings → Relationship types (created)',
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');
    expect(offered(wrapper, 'add-member-label-input')).toEqual(['Husband', 'Ward of', 'Wife', 'Sworn to']);
    expect(requests()).toEqual(['GET /relationship-types']);
  });

  it('a change naming a row this section never loaded still lands', async () => {
    // A failed first fetch, or a frame that crossed a mount: the list is a suggestion either way,
    // so a rename of an unknown row appends rather than being dropped.
    routes['GET /relationship-types'] = () => [500, { error: 'nope' }];
    const wrapper = await open();

    await push(wrapper, {
      kind: 'updated',
      relationshipType: { _id: 'rX', name: 'Steward of', scope: 'member' },
      from: 'Stewardship',
      to: 'Steward of',
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    await focus(wrapper, 'add-member-label-input');
    expect(offered(wrapper, 'add-member-label-input')).toEqual(['Steward of']);
  });

  it('still saves a typed label the patched vocabulary has no word for, verbatim', async () => {
    routes['POST /relationship-groups/g1/members'] = () => [200, {}];
    const wrapper = await open();

    await push(wrapper, {
      kind: 'created',
      relationshipType: { _id: 'r9', name: 'Bondsman of', scope: 'member' },
    });

    await iconButton(wrapper, 'Add member to group').trigger('click');
    const form = wrapper.get('.rel-add-form');
    await form.get('input.input-sm').setValue('Cara');
    await form.get('.target-option').trigger('click');

    const input = await focus(wrapper, 'add-member-label-input');
    await input.setValue('co-pilot of');
    expect(offered(wrapper, 'add-member-label-input')).toEqual([]);

    await button(wrapper, 'Add').trigger('click');
    await flushPromises();

    // The list is a suggestion and never a constraint, patched or not: this is still
    // how the next entry in the vocabulary gets written in the first place.
    expect(JSON.parse(calls.at(-1).body)).toEqual({
      members: [{ entityId: 'e3', label: 'co-pilot of', notes: null }],
    });
  });
});

/**
 * Ranking the suggestions by the entity-type pair (KOL-189).
 *
 * `RelationshipType` has carried `sourceCategory` and `targetCategory` since the registry shipped
 * and **nothing read them**: every field here was handed the whole half of the vocabulary its
 * `scope` selected, in the order the route answered in, so linking a *Service* to a *Team* offered
 * `Wife` and `Marriage` with the same weight as `owned-by`. KOL-159's own Decision Log entry named
 * this as its one deliberate omission.
 *
 * Three properties:
 *
 *   **Rank, never hide.** Every word the `scope` selected is still offered, below the band. The
 *   word a workspace has no row for yet is how the next row gets written, and a list that hid a
 *   mismatched one would stop a legitimate link — the same reasoning that keeps these fields text
 *   inputs rather than selects. Every case below asserts the *whole* list, for that reason.
 *
 *   **One ordered pair per field: this entity → the entity being linked.** Directionality and
 *   inverse names are their own problem, so "their label" is ranked against the same pair "your
 *   label" is rather than its reverse. A `null` on either side of a type's pair matches anything.
 *
 *   **An unknown pair is the flat ordering, not an empty field.** A field with no second entity —
 *   a group label on a group with several co-members, either form before a target is picked — and
 *   an entity whose category this section cannot see both fall back to the order the route gave.
 *
 * Falsification: filter on the pair instead of ranking by it and every "still offered" assertion
 * fails; rank a group label on a crowded group by one of its co-members and the flat half of that
 * case fails; read the category off `item.coMember.ref` and the first case fails, because the
 * server populates a member ref with the title alone; treat an unknown category as a wildcard and
 * the two fallback cases order themselves by a pair they cannot know.
 */
describe('RelationshipsSection pair ranking', () => {
  /**
   * A software-architecture workspace's vocabulary, in the order `GET /relationship-types`
   * answers in (by name, across both scopes) — so a case that expects another order is seeing
   * the ranking and not the route.
   */
  const PAIRED = [
    { _id: 'p1', name: 'depends-on', scope: 'member', sourceCategory: 'Services',   targetCategory: 'Services' },
    { _id: 'p2', name: 'Marriage',   scope: 'group',  sourceCategory: 'Characters', targetCategory: 'Characters' },
    { _id: 'p3', name: 'owned-by',   scope: 'member', sourceCategory: 'Services',   targetCategory: 'Teams' },
    { _id: 'p4', name: 'Ownership',  scope: 'group',  sourceCategory: 'Services',   targetCategory: 'Teams' },
    // `any` on the source side: a Team staffs anything.
    { _id: 'p5', name: 'staffed-by', scope: 'member', sourceCategory: null,         targetCategory: 'Teams' },
    { _id: 'p6', name: 'Wife',       scope: 'member', sourceCategory: 'Characters', targetCategory: 'Characters' },
  ];

  /** The order the route gave, which is what an unranked field offers. */
  const ROUTE_ORDER = ['depends-on', 'owned-by', 'staffed-by', 'Wife'];

  const PLATFORM = { _id: 's2', title: 'Platform Team', category: 'Teams' };
  const LEDGER   = { _id: 's3', title: 'Ledger',        category: 'Services' };

  /** A Service with one co-member, the Team that owns it. Its labels are blank, so nothing filters. */
  const SERVICE = () => ({
    _id: 's1',
    title: 'Gateway',
    category: 'Services',
    relationships: [{
      _id: 'g1',
      label: null,
      members: [
        { refId: 's1', refModel: 'Entity', label: null, resolvedLabel: null, ref: { _id: 's1', title: 'Gateway' } },
        // Title only, exactly as the server answers: the category comes from the entity list.
        { refId: 's2', refModel: 'Entity', label: null, resolvedLabel: null, ref: { _id: 's2', title: 'Platform Team' } },
      ],
    }],
  });

  beforeEach(() => {
    routes['GET /relationship-types'] = () => [200, PAIRED];
  });

  it('offers a Service → Team member field `owned-by` above `Wife`, and still offers `Wife`', async () => {
    const wrapper = await open(SERVICE(), [PLATFORM, LEDGER]);

    await iconButton(wrapper, 'Edit').trigger('click');
    await focus(wrapper, 'member-label-input');

    // `owned-by` is Services → Teams and `staffed-by` is any → Teams, so both name this pair;
    // `depends-on` (Services → Services) and `Wife` (Characters → Characters) do not, and are
    // ranked below rather than dropped. The route's own order was ROUTE_ORDER.
    expect(offered(wrapper, 'member-label-input'))
      .toEqual(['owned-by', 'staffed-by', 'depends-on', 'Wife']);
  });

  it('counts a `null` on one side of a pair as a match for anything there', async () => {
    // A World linked to a Team. Nothing in this vocabulary pairs those two except `staffed-by`,
    // whose source side is `any`.
    const wrapper = await open({ ...SERVICE(), category: 'Worlds' }, [PLATFORM, LEDGER]);

    await iconButton(wrapper, 'Edit').trigger('click');
    await focus(wrapper, 'member-label-input');

    expect(offered(wrapper, 'member-label-input'))
      .toEqual(['staffed-by', 'depends-on', 'owned-by', 'Wife']);
  });

  it('ranks a group label by the pair when the group has one co-member, and flat when it has more', async () => {
    const wrapper = await open(SERVICE(), [PLATFORM, LEDGER]);

    await iconButton(wrapper, 'Edit group label').trigger('click');
    await focus(wrapper, 'group-label-input');
    // `Ownership` is this pair; `Marriage` is not, and the route named it first.
    expect(offered(wrapper, 'group-label-input')).toEqual(['Ownership', 'Marriage']);

    // With a second co-member the group is not about any one ordered pair, so it ranks flat
    // rather than by whichever member happens to be first.
    const crowded = SERVICE();
    crowded.relationships[0].members.push({
      refId: 's3', refModel: 'Entity', label: null, resolvedLabel: null, ref: { _id: 's3', title: 'Ledger' },
    });
    const wider = await open(crowded, [PLATFORM, LEDGER]);

    await iconButton(wider, 'Edit group label').trigger('click');
    await focus(wider, 'group-label-input');
    expect(offered(wider, 'group-label-input')).toEqual(['Marriage', 'Ownership']);
  });

  it('ranks the new-relationship form once a target is picked, and not before', async () => {
    const wrapper = await open(SERVICE(), [PLATFORM, LEDGER]);

    await button(wrapper, '+ Add').trigger('click');
    await focus(wrapper, 'new-their-label-input');
    // No target yet, so there is no pair to rank against.
    expect(offered(wrapper, 'new-their-label-input')).toEqual(ROUTE_ORDER);

    const form = wrapper.get('.rel-add-form');
    await form.get('input.input-sm').setValue('Platform');
    await form.get('.target-option').trigger('click');

    await focus(wrapper, 'new-their-label-input');
    expect(offered(wrapper, 'new-their-label-input'))
      .toEqual(['owned-by', 'staffed-by', 'depends-on', 'Wife']);
    // "Your label" is ranked against the same pair, not its reverse: inverse names and
    // directionality are deliberately not this item's.
    await focus(wrapper, 'new-my-label-input');
    expect(offered(wrapper, 'new-my-label-input'))
      .toEqual(['owned-by', 'staffed-by', 'depends-on', 'Wife']);
    // And the group label of the new relationship is that same pair, one field over.
    await focus(wrapper, 'new-group-label-input');
    expect(offered(wrapper, 'new-group-label-input')).toEqual(['Ownership', 'Marriage']);
  });

  it('still ranks the band above a prefix match outside it as the field is typed', async () => {
    const wrapper = await open(SERVICE(), [PLATFORM, LEDGER]);

    await iconButton(wrapper, 'Edit').trigger('click');
    const input = await focus(wrapper, 'member-label-input');
    await input.setValue('d');

    // `depends-on` *starts* with the typed letter and the two banded words only contain it, and
    // the band still leads: it is applied before the prefix-then-substring order rather than
    // after it, which is what makes the pair mean anything once a field has been typed in.
    // (That the prefix rule still holds *inside* each band is pinned in LabelSuggestInput.test.js.)
    expect(offered(wrapper, 'member-label-input')).toEqual(['owned-by', 'staffed-by', 'depends-on']);
  });

  it('falls back to the route order for a linked entity whose category it cannot see', async () => {
    // A page of entities that does not reach the co-member, or an entity list that failed to
    // load. The field must offer the vocabulary it has, not nothing and not a guessed pair.
    const wrapper = await open(SERVICE(), []);

    await iconButton(wrapper, 'Edit').trigger('click');
    await focus(wrapper, 'member-label-input');

    expect(offered(wrapper, 'member-label-input')).toEqual(ROUTE_ORDER);
  });

  it('falls back to the route order for an entity with no category of its own', async () => {
    const { category, ...uncategorised } = SERVICE();
    const wrapper = await open(uncategorised, [PLATFORM, LEDGER]);

    await iconButton(wrapper, 'Edit').trigger('click');
    await focus(wrapper, 'member-label-input');

    expect(offered(wrapper, 'member-label-input')).toEqual(ROUTE_ORDER);
  });

  it('still saves a label the pair does not name, verbatim', async () => {
    routes['PATCH /relationship-groups/g1/members/s2'] = () => [200, {}];
    const wrapper = await open(SERVICE(), [PLATFORM, LEDGER]);

    await iconButton(wrapper, 'Edit').trigger('click');
    const input = await focus(wrapper, 'member-label-input');
    await input.setValue('Wife');

    await button(wrapper, 'Save').trigger('click');
    await flushPromises();

    // The vocabulary is advice, not a constraint: a label that contradicts the pair is saved as
    // typed, because refusing one would be a product decision this item did not make.
    expect(JSON.parse(calls.at(-1).body)).toEqual({ label: 'Wife', notes: null });
  });
});
