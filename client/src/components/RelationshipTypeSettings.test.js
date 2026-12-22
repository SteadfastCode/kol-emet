/**
 * The Relationship types group in Settings (KOL-159), over the real client API module. `fetch` is
 * stubbed rather than `api/relationshipTypes.js` mocked, so what is pinned here is the routes the
 * group calls — method, path and body — and what it does with their answers.
 *
 * Why this screen exists: `workspaceSeeder.js` says of the relationship types it puts in every new
 * workspace that "without them the relationship picker is empty and the core feature of the product
 * looks broken on first use". `/relationship-types` had all four verbs and **no client caller at
 * all** — no `client/src/api/relationshipTypes.js`, and the string `relationship-types` appeared
 * nowhere under `client/src` — so a template's vocabulary sat in the database where its owner could
 * neither read it nor add to it, while the generator read it to name every edge it proposed.
 *
 * Four properties, each of which was the hole:
 *
 *   **`scope` is a field on the screen.** The add form and the rename form both carry it, because
 *   the suggestion lists filter on it: a type in the wrong scope is a type offered in the wrong
 *   place. The server had to learn to read it first — `POST` and `PUT` destructured three fields
 *   and not this one — so a group label created from here is the write that was impossible.
 *
 *   **A failed load is not an empty vocabulary.** "This workspace has no relationship types" is a
 *   claim about the workspace, and must not be made about a request that failed; the error keeps a
 *   Retry, for a viewer as much as for an editor.
 *
 *   **Every refusal is shown beside the row it is about** (KOL-150's rule), and a clash names the
 *   row that holds the name — with its scope, because the clash is deliberately across scopes, so
 *   the taker is as often as not in the half of the list the user is not looking at. "Relationship
 *   type already exists" said the name was taken and left them to find the taker, while the 409 had
 *   carried that row as `existing` all along (KOL-171). Every other refusal is the server's own
 *   words. The row goes on showing its stored name and scope — a screen showing the new name beside
 *   an error reads as a change that landed — and the editor stays open with what was typed
 *   (KOL-156).
 *
 *   **The near-duplicate `warning` is a warning.** `POST` creates the type *and* says a similar
 *   name exists, which is the drift this screen exists to stop ("Owns" beside "owned by"), so
 *   rendering it as an error would claim the opposite of what happened.
 *
 *   **The entity-type pair is editable** (KOL-189). `sourceCategory` and `targetCategory` had been
 *   on the model since the registry shipped and both writes accepted them; this screen only
 *   *rendered* the pair, so the only values any workspace had were the ones its template seeded and
 *   nobody could change one or set it on a type they added. Two selects per row now do, over the
 *   shared entity-type registry (`useEntityTypes`, the list the Entity types group above reads and
 *   patches — not a second fetch). `any` is a real `null`, because `''` is not an entity type in
 *   any workspace and the route holds a category to the registry with `runValidators`; a stored
 *   name the registry no longer holds is offered as a **disabled** option, so a pair that has
 *   drifted renders as what the row actually says instead of being silently re-pointed.
 *
 * The server's own rules — the 400 on a bad scope with nothing written, the cross-scope 409, the
 * cross-tenant 404s — are in server/tests/http/relationshipTypes.test.js. Where the group sits in
 * Settings is in WikiLayout.test.js. The suggestion lists it feeds are in
 * RelationshipsSection.test.js.
 *
 * Falsification: drop `scope` from the add body and the group-label case fails; show a failed load
 * as an empty list and that case loses its Retry; close the editor on a refusal and the refused
 * rename loses its input; render the `warning` in `.rtype-error` and that case fails; drop the
 * `canWrite` gate and the viewer case fails; render `err.message` alone for a 409 and both clash
 * cases fail, while reading `existing` without a guard turns the 409 that carries none into a
 * sentence about `undefined`, which the fallback case catches. For the pair: bind `any` to `''`
 * and the cleared-half case fails on the body it sends; compare the draft against the raw stored
 * value instead of `?? null` and an untouched row patches both halves; leave a stored name out of
 * the options and the drifted-pair case loses the value off the screen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

import RelationshipTypeSettings from './RelationshipTypeSettings.vue';
import { useEntityTypes } from '../composables/useEntityTypes.js';

/** A seeded worldbuilding vocabulary: one group label, two member roles. */
const MARRIAGE = { _id: 'r1', name: 'Marriage', scope: 'group', sourceCategory: null, targetCategory: null };
const WIFE     = { _id: 'r2', name: 'Wife',     scope: 'member', sourceCategory: 'Characters', targetCategory: 'Characters' };
/** No `scope` at all — the shape every pre-KOL-159 create left behind. */
const CREW     = { _id: 'r3', name: 'Crew of' };
/**
 * A pair naming an entity type this workspace does not have. Only one way in today — the
 * rename cascade in `routes/entityTypes.js` carries a renamed type onto both halves — but the
 * screen cannot assume it: an import, a seed from an older template or a cascade that was
 * refused part-way all leave a row saying something the registry cannot confirm.
 */
const SIGNALS  = { _id: 'r7', name: 'Signals to', scope: 'member', sourceCategory: 'Signal Boxes', targetCategory: 'Worlds' };

/** The workspace's entity types, as the shared registry holds them. */
const ENTITY_TYPES = [
  { _id: 't1', name: 'Characters', icon: null, color: {}, order: 0 },
  { _id: 't2', name: 'Worlds',     icon: null, color: {}, order: 1 },
];

/** `{ 'METHOD /path': (init) => [status, body] }`, answered by the stubbed fetch. */
let routes;
/** Every request made, as `{ key, body }` with key `'METHOD /path'`. */
let calls;

const { loadEntityTypes } = useEntityTypes();

beforeEach(async () => {
  localStorage.setItem('RELATIONSHIP_TYPE_LOG_LEVEL', 'off');
  localStorage.setItem('ENTITY_TYPE_LOG_LEVEL', 'off');
  calls = [];
  routes = { 'GET /relationship-types': () => [200, [MARRIAGE, WIFE, CREW]] };
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`;
    calls.push({ key, body: init.body });
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    const [status, body] = routes[key](init);
    return { ok: status >= 200 && status < 300, status, statusText: '', json: async () => body };
  }));

  // The entity-type registry the category selects read is module-level and shared with the
  // Entity types group above — `WikiLayout` loads it, this screen never fetches it. Each case
  // starts from a known list, loaded the one way the product loads it.
  routes['GET /entity-types'] = () => [200, ENTITY_TYPES];
  await loadEntityTypes('a test');
  delete routes['GET /entity-types'];
  calls = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Mounts and waits for the load the group makes on mount. */
const open = async (props = {}) => {
  const wrapper = mount(RelationshipTypeSettings, { props });
  await flushPromises();
  return wrapper;
};

const button = (wrapper, text, within = wrapper) => {
  const found = within.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no "${text}" button`);
  return found;
};

/** The row whose stored name is `name`. */
const itemFor = (wrapper, name) => {
  const found = wrapper.findAll('.rtype-item')
    .find((li) => li.find('.rtype-name').exists() && li.get('.rtype-name').text() === name);
  if (found) return found;
  // Mid-rename the name is in the input, so fall back to the open editor's row.
  const editing = wrapper.findAll('.rtype-item').find((li) => li.find('.rtype-edit').exists());
  if (editing) return editing;
  throw new Error(`no row for relationship type "${name}"`);
};

/** The words one of a row's selects is offering, in order. */
const options = (within, selector) => within.findAll(`${selector} option`).map((o) => o.text());

const names = (wrapper) => wrapper.findAll('.rtype-item .rtype-name').map((n) => n.text());
const scopes = (wrapper) => wrapper.findAll('.rtype-item .rtype-scope').map((s) => s.text());

describe('RelationshipTypeSettings', () => {
  it('loads the vocabulary on mount and lists group labels before member roles', async () => {
    const wrapper = await open();

    expect(calls.map((c) => c.key)).toEqual(['GET /relationship-types']);
    expect(names(wrapper)).toEqual(['Marriage', 'Crew of', 'Wife']);
    // A row with no `scope` at all is a member role: that is the model's default, and
    // the vocabulary every pre-KOL-159 create landed in.
    expect(scopes(wrapper)).toEqual(['Group label', 'Member role', 'Member role']);
  });

  it('adds a GROUP-scoped type — the write no client could make — and appends the row', async () => {
    routes['POST /relationship-types'] = () => [201, { _id: 'r4', name: 'Depends on', scope: 'group' }];
    const wrapper = await open();

    await wrapper.get('.rtype-add input').setValue('  Depends on  ');
    await wrapper.get('.rtype-add select').setValue('group');
    await wrapper.get('.rtype-add').trigger('submit');
    await flushPromises();

    // `scope` goes on every create: the server defaults to 'member', so a group label
    // picked in this form would otherwise quietly become a member role.
    expect(calls.at(-1)).toEqual({
      key: 'POST /relationship-types',
      body: JSON.stringify({ name: 'Depends on', scope: 'group' }),
    });
    expect(names(wrapper)).toContain('Depends on');
    expect(itemFor(wrapper, 'Depends on').get('.rtype-scope').text()).toBe('Group label');
    expect(wrapper.get('.rtype-add input').element.value).toBe('');
    expect(wrapper.find('.rtype-error').exists()).toBe(false);
  });

  it('adds a member role when that is what the form says, with the name trimmed', async () => {
    routes['POST /relationship-types'] = () => [201, { _id: 'r5', name: 'Dependency', scope: 'member' }];
    const wrapper = await open();

    await wrapper.get('.rtype-add input').setValue(' Dependency ');
    await wrapper.get('.rtype-add').trigger('submit');
    await flushPromises();

    expect(JSON.parse(calls.at(-1).body)).toEqual({ name: 'Dependency', scope: 'member' });
    expect(itemFor(wrapper, 'Dependency').get('.rtype-scope').text()).toBe('Member role');
  });

  it('renders the near-duplicate warning as a warning beside the row that WAS created', async () => {
    routes['POST /relationship-types'] = () => [201, {
      _id: 'r6', name: 'Owns', scope: 'group', warning: 'Similar types exist: owned by',
    }];
    const wrapper = await open();

    await wrapper.get('.rtype-add input').setValue('Owns');
    await wrapper.get('.rtype-add').trigger('submit');
    await flushPromises();

    expect(names(wrapper)).toContain('Owns');
    expect(itemFor(wrapper, 'Owns').get('.rtype-warning').text()).toBe('Similar types exist: owned by');
    expect(wrapper.find('.rtype-error').exists()).toBe(false);
  });

  it('a name another scope already holds is 409 naming that row, without adding one', async () => {
    routes['POST /relationship-types'] = () => [409, { error: 'Relationship type already exists', existing: WIFE }];
    const wrapper = await open();

    await wrapper.get('.rtype-add input').setValue('wife');
    await wrapper.get('.rtype-add select').setValue('group');
    await wrapper.get('.rtype-add').trigger('submit');
    await flushPromises();

    // The 409 carried the taker as `existing` all along (KOL-171), and it is the half of the list
    // this user is not looking at: a group label was asked for and a member role holds the name.
    // Its *stored* spelling, too — "wife" was typed, and the check is case-insensitive.
    expect(wrapper.get('.rtype-error').text()).toBe('"Wife", a member role, already holds that name.');
    expect(names(wrapper)).toEqual(['Marriage', 'Crew of', 'Wife']);
    // Nothing was created, so the form keeps what was typed to be fixed (KOL-156).
    expect(wrapper.get('.rtype-add input').element.value).toBe('wife');
  });

  it('renames through PUT /relationship-types/:id with only the field that changed', async () => {
    routes['PUT /relationship-types/r2'] = () => [200, { ...WIFE, name: 'Spouse' }];
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
    await itemFor(wrapper, 'Wife').get('.rtype-edit input').setValue('Spouse');
    await itemFor(wrapper, 'Wife').get('.rtype-edit').trigger('submit');
    await flushPromises();

    expect(calls.at(-1)).toEqual({
      key: 'PUT /relationship-types/r2',
      body: JSON.stringify({ name: 'Spouse' }),
    });
    expect(names(wrapper)).toContain('Spouse');
    expect(names(wrapper)).not.toContain('Wife');
  });

  it('moves a type between scopes, which is what repairs a row created before the route read scope', async () => {
    routes['PUT /relationship-types/r3'] = (init) => [200, { ...CREW, ...JSON.parse(init.body) }];
    const wrapper = await open();

    // `Crew of` arrived with no scope, so it is listed as a member role; it is a group label.
    await button(wrapper, 'Rename', itemFor(wrapper, 'Crew of')).trigger('click');
    await itemFor(wrapper, 'Crew of').get('.rtype-edit select').setValue('group');
    await itemFor(wrapper, 'Crew of').get('.rtype-edit').trigger('submit');
    await flushPromises();

    expect(JSON.parse(calls.at(-1).body)).toEqual({ scope: 'group' });
    expect(itemFor(wrapper, 'Crew of').get('.rtype-scope').text()).toBe('Group label');
    // Group labels sort first, so the repaired row moved up.
    expect(names(wrapper)).toEqual(['Crew of', 'Marriage', 'Wife']);
  });

  it('a save with nothing changed asks for nothing', async () => {
    const wrapper = await open();
    const before = calls.length;

    await button(wrapper, 'Rename', itemFor(wrapper, 'Marriage')).trigger('click');
    await itemFor(wrapper, 'Marriage').get('.rtype-edit').trigger('submit');
    await flushPromises();

    expect(calls.length).toBe(before);
  });

  // ─── The entity-type pair (KOL-189) ────────────────────────────────────────────────────────────

  it('offers each half of the pair as `any` and the workspace\'s entity types, showing the stored one', async () => {
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
    const row = itemFor(wrapper, 'Wife');

    // The shared registry, in its own order — and `any` first, which is the `null` the model
    // stores for "this type links anything to anything".
    expect(options(row, '.rtype-select-source')).toEqual(['any', 'Characters', 'Worlds']);
    expect(options(row, '.rtype-select-target')).toEqual(['any', 'Characters', 'Worlds']);
    expect(row.get('.rtype-select-source').element.value).toBe('Characters');
    // Reading the registry is not a fetch: `useEntityTypes` is the list the Entity types group
    // above already holds, so the vocabulary load on mount is still the only request this
    // screen makes, rename form open or not.
    expect(calls.map((c) => c.key)).toEqual(['GET /relationship-types']);
  });

  it('shows a row with no pair as `any` on both sides', async () => {
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Marriage')).trigger('click');
    const row = itemFor(wrapper, 'Marriage');

    // `any` binds a real `null`, so Vue renders the option with no `value` attribute at all and
    // the DOM reports its text. What the `null` has to be is in the body of the save below.
    expect(row.get('.rtype-select-source').element.value).toBe('any');
    expect(row.get('.rtype-select-target').element.value).toBe('any');
  });

  it('saves a pair with exactly the two fields it changed, and hands the row on', async () => {
    routes['PUT /relationship-types/r1'] = (init) => [200, { ...MARRIAGE, ...JSON.parse(init.body) }];
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Marriage')).trigger('click');
    await itemFor(wrapper, 'Marriage').get('.rtype-select-source').setValue('Characters');
    await itemFor(wrapper, 'Marriage').get('.rtype-select-target').setValue('Worlds');
    await itemFor(wrapper, 'Marriage').get('.rtype-edit').trigger('submit');
    await flushPromises();

    // The name and the scope were not touched, so they are not in the patch: the route takes a
    // partial body and a field it does not receive is a field it does not write.
    expect(calls.at(-1)).toEqual({
      key: 'PUT /relationship-types/r1',
      body: JSON.stringify({ sourceCategory: 'Characters', targetCategory: 'Worlds' }),
    });
    expect(itemFor(wrapper, 'Marriage').get('.rtype-meta').text()).toBe('Characters → Worlds');
    // The same shape `relationship-type:updated` carries, so the panel open behind this overlay
    // repaints from it without a refetch (KOL-184) — the pair included.
    expect(wrapper.emitted('changed').at(-1)[0].relationshipType)
      .toMatchObject({ _id: 'r1', sourceCategory: 'Characters', targetCategory: 'Worlds' });
  });

  it('clears one half to `any` as null, never as an empty string', async () => {
    routes['PUT /relationship-types/r2'] = (init) => [200, { ...WIFE, ...JSON.parse(init.body) }];
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
    await itemFor(wrapper, 'Wife').get('.rtype-select-source').setValue('any');
    await itemFor(wrapper, 'Wife').get('.rtype-edit').trigger('submit');
    await flushPromises();

    // `''` is not an entity type in any workspace, and the route holds a category to the
    // registry with `runValidators` — so an empty-string "any" would be a refused write.
    expect(calls.at(-1).body).toBe('{"sourceCategory":null}');
    expect(JSON.parse(calls.at(-1).body)).toEqual({ sourceCategory: null });
    expect(itemFor(wrapper, 'Wife').get('.rtype-meta').text()).toBe('any → Characters');
  });

  it('a refused pair keeps what was chosen on screen, in the server\'s own words', async () => {
    routes['PUT /relationship-types/r2'] = () => [400, { error: '"Worlds" is not an entity type in this workspace' }];
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
    await itemFor(wrapper, 'Wife').get('.rtype-select-target').setValue('Worlds');
    await itemFor(wrapper, 'Wife').get('.rtype-edit').trigger('submit');
    await flushPromises();

    const row = itemFor(wrapper, 'Wife');
    expect(row.get('.rtype-error').text()).toBe('"Worlds" is not an entity type in this workspace');
    // The editor stays open with the choice that was refused, to be fixed rather than retyped
    // (KOL-156) — the same handling the rename has.
    expect(row.get('.rtype-select-target').element.value).toBe('Worlds');

    // And nothing landed: the stored row still reads the pair it was loaded with.
    await button(wrapper, 'Cancel', row).trigger('click');
    expect(itemFor(wrapper, 'Wife').get('.rtype-meta').text()).toBe('Characters → Characters');
  });

  it('still renders a stored category the registry no longer holds, as one that cannot be chosen', async () => {
    routes['GET /relationship-types'] = () => [200, [SIGNALS]];
    routes['PUT /relationship-types/r7'] = (init) => [200, { ...SIGNALS, ...JSON.parse(init.body) }];
    const wrapper = await open();

    expect(itemFor(wrapper, 'Signals to').get('.rtype-meta').text()).toBe('Signal Boxes → Worlds');

    await button(wrapper, 'Rename', itemFor(wrapper, 'Signals to')).trigger('click');
    const source = itemFor(wrapper, 'Signals to').get('.rtype-select-source');

    // The row's own value is what the row says, so it is shown — and shown as unselectable,
    // because the route would refuse it: a select bound to a value not among its options
    // renders blank, and the next save from the row would re-point the pair at whatever was
    // left selected instead.
    expect(options(itemFor(wrapper, 'Signals to'), '.rtype-select-source'))
      .toEqual(['any', 'Signal Boxes', 'Characters', 'Worlds']);
    expect(source.element.value).toBe('Signal Boxes');
    expect(source.findAll('option').find((o) => o.text() === 'Signal Boxes').attributes('disabled'))
      .toBeDefined();

    // Changing the *other* half leaves the drifted one exactly where it was.
    await itemFor(wrapper, 'Signals to').get('.rtype-select-target').setValue('Characters');
    await itemFor(wrapper, 'Signals to').get('.rtype-edit').trigger('submit');
    await flushPromises();

    expect(JSON.parse(calls.at(-1).body)).toEqual({ targetCategory: 'Characters' });
    expect(itemFor(wrapper, 'Signals to').get('.rtype-meta').text()).toBe('Signal Boxes → Characters');
  });

  it('a refused rename names the row holding the name, and its scope', async () => {
    routes['PUT /relationship-types/r2'] = () => [409, { error: 'Relationship type already exists', existing: MARRIAGE }];
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
    await itemFor(wrapper, 'Wife').get('.rtype-edit input').setValue('Marriage');
    await itemFor(wrapper, 'Wife').get('.rtype-edit').trigger('submit');
    await flushPromises();

    const row = itemFor(wrapper, 'Wife');
    expect(row.get('.rtype-scope').text()).toBe('Member role');
    // "Relationship type already exists" is a dead end on a screen whose two vocabularies are
    // listed apart: the sentence names the taker and which of the two it is in (KOL-171).
    expect(row.get('.rtype-error').text()).toBe('"Marriage", a group label, already holds that name.');
    // The editor stays open with what was typed (KOL-156), and the list is untouched.
    expect(row.get('.rtype-edit input').element.value).toBe('Marriage');
    expect(names(wrapper)).not.toContain('Marriage: Wife');
    expect(wrapper.findAll('.rtype-item')).toHaveLength(3);
  });

  it('a 409 that carries no row falls back to the sentence the server sent', async () => {
    // An older server, or a body that failed to parse. Better the sentence that arrived than one
    // built around an `existing` that is not there, which would name `undefined` as the taker.
    routes['PUT /relationship-types/r2'] = () => [409, { error: 'Relationship type already exists' }];
    const wrapper = await open();

    await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
    await itemFor(wrapper, 'Wife').get('.rtype-edit input').setValue('Marriage');
    await itemFor(wrapper, 'Wife').get('.rtype-edit').trigger('submit');
    await flushPromises();

    const row = itemFor(wrapper, 'Wife');
    expect(row.get('.rtype-error').text()).toBe('Relationship type already exists');
    expect(row.get('.rtype-edit input').element.value).toBe('Marriage');
  });

  it('leaves every refusal that is not a name clash in the server\'s own words', async () => {
    // Only the 409 is rewritten (KOL-171). Each of these already names what the caller needs, and
    // a screen that paraphrased them would lose the scopes, the id and the count they carry. The
    // 413 slot is in `messageFor`'s table though no refusal here gives one today.
    const refusals = [
      [400, 'scope must be one of: group, member'],
      [404, 'Not found'],
      [413, '"Wife" is the member role of too many relationships'],
    ];

    for (const [status, error] of refusals) {
      routes['PUT /relationship-types/r2'] = () => [status, { error }];
      const wrapper = await open();

      await button(wrapper, 'Rename', itemFor(wrapper, 'Wife')).trigger('click');
      await itemFor(wrapper, 'Wife').get('.rtype-edit input').setValue('Spouse');
      await itemFor(wrapper, 'Wife').get('.rtype-edit').trigger('submit');
      await flushPromises();

      expect(itemFor(wrapper, 'Wife').get('.rtype-error').text()).toBe(error);
    }
  });

  it('a refused write names the write gate when the role is the reason', async () => {
    routes['DELETE /relationship-types/r1'] = () => [403, { error: 'NOT_WORKSPACE_EDITOR' }];
    const wrapper = await open();

    await button(wrapper, 'Remove', itemFor(wrapper, 'Marriage')).trigger('click');
    await button(wrapper, 'Remove', itemFor(wrapper, 'Marriage')).trigger('click');
    await flushPromises();

    const row = itemFor(wrapper, 'Marriage');
    expect(row.get('.rtype-error').text())
      .toBe('You do not have permission to change this workspace\'s relationship types.');
    expect(names(wrapper)).toContain('Marriage');
  });

  it('removes through DELETE /relationship-types/:id, but only after the action is confirmed', async () => {
    routes['DELETE /relationship-types/r1'] = () => [204, null];
    const wrapper = await open();
    const before = calls.length;

    await button(wrapper, 'Remove', itemFor(wrapper, 'Marriage')).trigger('click');
    expect(calls.length).toBe(before);           // arming it is not the removal

    await button(wrapper, 'Remove', itemFor(wrapper, 'Marriage')).trigger('click');
    await flushPromises();

    expect(calls.at(-1).key).toBe('DELETE /relationship-types/r1');
    expect(names(wrapper)).toEqual(['Crew of', 'Wife']);
  });

  it('a failed load is an error with a Retry, not an empty vocabulary', async () => {
    routes['GET /relationship-types'] = () => [500, { error: 'nope' }];
    const wrapper = await open();

    expect(wrapper.get('.rtype-error').text()).toContain('Could not load the relationship types.');
    expect(wrapper.text()).not.toContain('No relationship types yet.');
    expect(wrapper.findAll('.rtype-item')).toHaveLength(0);

    routes['GET /relationship-types'] = () => [200, [MARRIAGE]];
    await button(wrapper, 'Retry').trigger('click');
    await flushPromises();

    expect(names(wrapper)).toEqual(['Marriage']);
    expect(wrapper.find('.rtype-error').exists()).toBe(false);
  });

  it('says a workspace has no vocabulary only when the load said so', async () => {
    routes['GET /relationship-types'] = () => [200, []];
    const wrapper = await open();

    expect(wrapper.text()).toContain('No relationship types yet.');
    expect(wrapper.find('.rtype-error').exists()).toBe(false);
  });

  it('gives a viewer the list and no write control at all', async () => {
    const wrapper = await open({ canWrite: false });

    expect(names(wrapper)).toEqual(['Marriage', 'Crew of', 'Wife']);
    expect(wrapper.find('.rtype-add').exists()).toBe(false);
    expect(wrapper.findAll('button')).toHaveLength(0);
    // Reading the vocabulary is not a write: the load still happened, and nothing else did.
    expect(calls.map((c) => c.key)).toEqual(['GET /relationship-types']);
  });
});
