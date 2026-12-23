/**
 * The category pills and card colours in the sidebar, over the real useEntityTypes composable and
 * client API module. fetch is stubbed rather than api/entityTypes.js mocked, so what is pinned here
 * is that the list comes from GET /entity-types, in the order the server sends it, and that a
 * category the registry lacks still gets a colour. VirtualList is stubbed to render every item:
 * jsdom has no layout, so the real one would window the list down to nothing.
 *
 * The second group is the search result's "matched in text" line (KOL-068). The search box asks the
 * server, which matches block markdown as well as title and summary, so a result can be on screen
 * for a reason that appears nowhere on its card — and a result with no visible reason is the thing
 * this line exists to prevent. `useFilters` decides which rows get it (see its own tests); what is
 * pinned here is that the sidebar renders it, on those rows only, without swallowing the click that
 * opens the entity. The same group covers the capped-result line (KOL-082), for the same reason:
 * the request now asks for the first N matches rather than every one, and a truncated set that says
 * nothing is a search presenting a page as its answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import EntitySidebar from './EntitySidebar.vue';
import { useEntityTypes } from '../composables/useEntityTypes.js';
import { useSelection } from '../composables/useSelection.js';

// Server order (`order`, then name) — deliberately not alphabetical, so a client that sorted would fail.
const TYPES = [
  { _id: 't1', name: 'Worlds',     icon: null, color: { bg: '#9FE1CB', text: '#085041' }, order: 0 },
  { _id: 't2', name: 'Characters', icon: null, color: { bg: '#B5D4F4', text: '#0C447C' }, order: 1 },
  { _id: 't3', name: 'Starships',  icon: null, color: { bg: null, text: null },           order: 2 },
];

const ENTITIES = [
  { _id: 'e1', title: 'Earth',   category: 'Worlds',  summary: '', tags: [] },
  { _id: 'e2', title: 'Old one', category: 'Retired', summary: '', tags: [] },
];

const VirtualListStub = {
  props: ['items'],
  template: '<div><div v-for="(item, index) in items" :key="index"><slot :item="item" :index="index" /></div></div>',
};

let calls;

beforeEach(async () => {
  localStorage.setItem('ENTITY_TYPE_LOG_LEVEL', 'off');
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`);
    return new Response(JSON.stringify(TYPES), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  await useEntityTypes().loadEntityTypes('test');
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const mountSidebar = (props = {}) => mount(EntitySidebar, {
  props: { entities: ENTITIES, activeCat: 'All', activeTag: null, searchQuery: '', loading: false, ...props },
  global: { stubs: { VirtualList: VirtualListStub } },
});

const badgeFor = (wrapper, title) =>
  wrapper.findAll('.sidebar-card').find((c) => c.find('.card-title').text() === title).get('.entity-cat');

describe('EntitySidebar categories', () => {
  it('renders a pill per fetched entity type, in the order GET /entity-types returned them', async () => {
    const wrapper = mountSidebar();
    await flushPromises();

    expect(calls).toEqual(['GET /entity-types']);
    expect(wrapper.findAll('.cat-pills .pill').map((p) => p.text())).toEqual(['All', 'Worlds', 'Characters', 'Starships']);
  });

  it("paints a registered category with the registry's colours", async () => {
    const wrapper = mountSidebar();
    await flushPromises();

    const style = badgeFor(wrapper, 'Earth').element.style;
    expect(style.background).toBe('rgb(159, 225, 203)'); // #9FE1CB
    expect(style.color).toBe('rgb(8, 80, 65)');          // #085041
  });

  it('paints a category the registry lacks with the fallback colours', async () => {
    const wrapper = mountSidebar();
    await flushPromises();

    const badge = badgeFor(wrapper, 'Old one');
    expect(badge.text()).toBe('Retired');
    expect(badge.element.style.background).toBe('rgb(51, 51, 51)'); // #333
    expect(badge.element.style.color).toBe('rgb(170, 170, 170)');   // #aaa
  });

  it('falls back per colour for a registered type that has none', () => {
    const { styleFor } = useEntityTypes();
    expect(styleFor('Starships')).toEqual({ bg: '#333', color: '#aaa' });
    expect(styleFor('Characters')).toEqual({ bg: '#B5D4F4', color: '#0C447C' });
  });
});

/**
 * A search result set as `useFilters` hands it over: `matchedInText` on the row whose term was in
 * neither its title nor its summary, absent on the one it could be read off.
 */
const RESULTS = [
  { _id: 'r1', title: 'Boiler Room', category: 'Worlds', summary: 'Holds the boiler.', tags: [] },
  { _id: 'r2', title: 'Coupling Rod', category: 'Worlds', summary: 'Holds the wheels in step.', tags: [], matchedInText: true },
];

const cardFor = (wrapper, title) =>
  wrapper.findAll('.result-row').find((r) => r.find('.card-title').text() === title);

describe('EntitySidebar search results', () => {
  it("gives the row that matched only in a block the 'matched in text' line, and no other row", async () => {
    const wrapper = mountSidebar({ entities: RESULTS, searchQuery: 'boiler' });
    await flushPromises();

    expect(cardFor(wrapper, 'Coupling Rod').get('.matched-in-text').text()).toBe('matched in text');
    expect(cardFor(wrapper, 'Boiler Room').find('.matched-in-text').exists()).toBe(false);
  });

  it('leaves the line off every row when nothing is searched', async () => {
    const wrapper = mountSidebar();
    await flushPromises();

    expect(wrapper.find('.matched-in-text').exists()).toBe(false);
  });

  it('still opens the entity when the marked row is clicked', async () => {
    const wrapper = mountSidebar({ entities: RESULTS, searchQuery: 'boiler' });
    await flushPromises();

    await cardFor(wrapper, 'Coupling Rod').get('.sidebar-card').trigger('click');

    expect(wrapper.emitted('select')).toEqual([['r2', 'Coupling Rod']]);
  });

  it('says a query is out while one is, on the count line', async () => {
    const wrapper = mountSidebar({ entities: RESULTS, searchQuery: 'boiler', searching: true });
    await flushPromises();

    expect(wrapper.get('.entity-count').text()).toBe('2 entities \u00b7 searching\u2026');

    await wrapper.setProps({ searching: false });
    expect(wrapper.get('.entity-count').text()).toBe('2 entities');
  });

  // A search asks for the first `SEARCH_RESULT_LIMIT` matches (KOL-082), so for a common term the
  // rows on screen are a page of the matches. The count line above counts those rows and knows
  // nothing of the rest; unsaid, that reads as the whole answer.
  it('says how many matches the server held back when it capped the set', async () => {
    const wrapper = mountSidebar({
      entities: RESULTS,
      searchQuery: 'a',
      searchTruncation: { returned: 200, total: 1284 },
    });
    await flushPromises();

    const capped = wrapper.get('.search-capped').text();
    expect(capped).toContain('First 200 of 1284 matches');
    expect(capped).toContain('narrow the search');
  });

  it('says nothing about a cap when the server sent every match', async () => {
    const wrapper = mountSidebar({ entities: RESULTS, searchQuery: 'boiler', searchTruncation: null });
    await flushPromises();

    expect(wrapper.find('.search-capped').exists()).toBe(false);
  });
});

/**
 * The failed-load notice (KOL-083). The load walks the workspace a page at a time and the spinner
 * is gone after the first page (KOL-067), so a page that fails on the way leaves a truncated list
 * with nothing on screen to say so — the count line above it counts what arrived and presents it as
 * the workspace. `useEntities` records the failure (see its own tests); what is pinned here is that
 * the sidebar shows it, offers the way back, and does not mistake a workspace that failed to load
 * for one with nothing in it.
 *
 * Falsification: drop the `loadError` branch and the first two cases fail; put the empty-workspace
 * state back in front of it and the third shows "Create your first entity" over a failed load.
 */
describe('EntitySidebar failed load', () => {
  const PARTIAL = { message: 'Part of your workspace could not be loaded.', status: 500, loaded: 400, total: 1284, source: 'WikiLayout mount' };

  it('says how much of the workspace is actually listed', async () => {
    const wrapper = mountSidebar({ loadError: PARTIAL });
    await flushPromises();

    const failed = wrapper.get('.load-failed').text();
    expect(failed).toContain('Part of your workspace could not be loaded.');
    expect(failed).toContain('Showing 400 of 1284 entities');
  });

  it('offers a retry, and asks for one when it is pressed', async () => {
    const wrapper = mountSidebar({ loadError: PARTIAL });
    await flushPromises();

    await wrapper.get('.load-failed button').trigger('click');

    expect(wrapper.emitted('retry-load')).toHaveLength(1);
  });

  it('does not read a workspace that failed to load as an empty one', async () => {
    const wrapper = mountSidebar({ entities: [], loadError: { ...PARTIAL, loaded: 0, total: null } });
    await flushPromises();

    expect(wrapper.get('.empty-title').text()).toBe('Your workspace did not load');
    expect(wrapper.text()).not.toContain('Create your first entity');

    await wrapper.get('.list-empty button').trigger('click');
    expect(wrapper.emitted('retry-load')).toHaveLength(1);
  });

  it('says nothing when the load walked the whole workspace', async () => {
    const wrapper = mountSidebar({ loadError: null });
    await flushPromises();

    expect(wrapper.find('.load-failed').exists()).toBe(false);
  });

  it('still shows an empty workspace as empty', async () => {
    const wrapper = mountSidebar({ entities: [], loadError: null });
    await flushPromises();

    expect(wrapper.get('.empty-title').text()).toBe('Your wiki is empty');
  });
});

/**
 * `+ New`, under the role gate (KOL-150).
 *
 * `POST /entities` is refused for a `viewer` with `403 NOT_WORKSPACE_EDITOR`, so the two ways in to
 * a new entity — the header's `+ New` and the empty state's "Create your first entity" — opened an
 * editor whose Save could not land. `WikiLayout` derives `can-write` from the role and hands it
 * here; the default is true, so a caller that does not know the role shows them.
 *
 * `Draft` joined them (KOL-162). It sat two lines under `+ New` and was ungated, while `/drafts` is
 * mounted behind `requireWriteRole` — so a viewer opened the generator, pasted a document, waited
 * out a minute of generation and was refused at the Apply. The list behind that button is a read,
 * but nothing a viewer can reach puts a draft in it.
 *
 * Nothing that *reads* is gated: the search box, the pills, the count and every card stay, and so
 * does the retry on a failed load.
 *
 * Falsification: drop either `v-if` and the viewer case fails on the control it still renders.
 */
describe('EntitySidebar write controls', () => {
  const newEntity = (wrapper) => wrapper.findAll('.header-actions button').find((b) => b.text() === '+ New');

  it('offers + New by default, and to an editor or an owner', async () => {
    for (const props of [{}, { canWrite: true }]) {
      const wrapper = mountSidebar(props);
      await flushPromises();

      expect(newEntity(wrapper)).toBeTruthy();
      await newEntity(wrapper).trigger('click');
      expect(wrapper.emitted('new-entry')).toHaveLength(1);
      wrapper.unmount();
    }
  });

  it('offers no + New to a viewer, and leaves everything that reads alone', async () => {
    const wrapper = mountSidebar({ canWrite: false });
    await flushPromises();

    expect(newEntity(wrapper)).toBeUndefined();
    expect(wrapper.find('.search-input').exists()).toBe(true);
    expect(wrapper.findAll('.cat-pills .pill').map((p) => p.text())).toEqual(['All', 'Worlds', 'Characters', 'Starships']);
    expect(wrapper.findAll('.sidebar-card')).toHaveLength(ENTITIES.length);
  });

  const draft = (wrapper) => wrapper.findAll('.header-actions button').find((b) => b.text() === 'Draft');

  it('offers Draft by default, and to an editor or an owner', async () => {
    for (const props of [{}, { canWrite: true }]) {
      const wrapper = mountSidebar(props);
      await flushPromises();

      expect(draft(wrapper)).toBeTruthy();
      await draft(wrapper).trigger('click');
      expect(wrapper.emitted('generate')).toHaveLength(1);
      wrapper.unmount();
    }
  });

  it('offers no Draft to a viewer, and leaves every header button that reads', async () => {
    const wrapper = mountSidebar({ canWrite: false });
    await flushPromises();

    expect(draft(wrapper)).toBeUndefined();
    // The graph button carries an SVG and no text, hence the filter; everything else stays.
    expect(wrapper.findAll('.header-actions button').map((b) => b.text()).filter(Boolean))
      .toEqual(['Questions', 'AI', 'Settings', 'Sign out']);
  });

  it('tells a viewer why an empty workspace is empty instead of offering to fill it', async () => {
    const wrapper = mountSidebar({ entities: [], loadError: null, canWrite: false });
    await flushPromises();

    expect(wrapper.get('.empty-title').text()).toBe('Your wiki is empty');
    expect(wrapper.find('.empty-actions').exists()).toBe(false);
    expect(wrapper.get('.empty-body').text()).toContain('read-only');

    // And still offers both to anyone who can act on them.
    const writable = mountSidebar({ entities: [], loadError: null });
    await flushPromises();
    expect(writable.findAll('.empty-actions button').map((b) => b.text()))
      .toEqual(['Create your first entity', 'Or paste in some notes']);
  });
});

/**
 * Tagging several entities at once (KOL-192).
 *
 * The sidebar list is virtualized, so the ticks cannot live in the row component — a card
 * scrolled out of view and back would come back unticked. They live in `useSelection`, which is
 * module-level state shared with the layout, which is why every test here resets it first.
 *
 * What is pinned: the ticks, the count and Clear; the form held out of reach until there is both a
 * selection and a tag to write; the request the Apply actually sends; the `tags-applied` emit the
 * layout repaints its list from (the writing tab is excluded from its own `entity:updated` frames,
 * so the response is the only account of the write it gets); a refusal keeping both the ticks and
 * what was typed, and saying what went wrong in the server's own words; and no checkbox at all for
 * a viewer, for whom `POST /tags/bulk` is a 403 at the mount.
 *
 * Falsification: hold the ticks in `SidebarCard` and the shared-count assertions fail; clear the
 * selection on a refusal and that case fails; drop the `@click.stop` on the checkbox and ticking a
 * row would also open it.
 */
const SELECTABLE = [
  { _id: 'e1', title: 'Earth',   category: 'Worlds',     summary: 'A world.',   tags: ['train'] },
  { _id: 'e2', title: 'Caboose', category: 'Worlds',     summary: 'The rear.',  tags: [] },
  { _id: 'e3', title: 'Driver',  category: 'Characters',  summary: 'Drives it.', tags: ['crew'] },
];

const VOCABULARY = ['crew', 'steam', 'train'];

describe('EntitySidebar bulk tagging', () => {
  let posted;

  beforeEach(async () => {
    localStorage.setItem('SELECTION_LOG_LEVEL', 'off');
    useSelection().resetSelection('a test');
    posted = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const { pathname } = new URL(url, 'http://localhost');
      const method = init.method ?? 'GET';
      if (pathname === '/entity-types') {
        return new Response(JSON.stringify(TYPES), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (pathname === '/tags' && method === 'GET') {
        return new Response(JSON.stringify(VOCABULARY), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (pathname === '/tags/bulk') {
        posted.push(JSON.parse(init.body));
        return bulkResponse();
      }
      throw new Error(`unexpected request: ${method} ${pathname}`);
    }));
  });

  afterEach(() => {
    useSelection().resetSelection('a test');
  });

  // Overridden per test, so each one decides what the route answers.
  let bulkResponse = () => new Response(JSON.stringify({ add: [], remove: [], updated: [], unchanged: [], notFound: [] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } });

  const mountSelectable = (props = {}) => mountSidebar({ entities: SELECTABLE, ...props });
  const selectButton = (wrapper) => wrapper.findAll('.header-actions button').find((b) => ['Select', 'Done'].includes(b.text()));
  const checkboxes = (wrapper) => wrapper.findAll('.row-check');
  const applyButton = (wrapper) => wrapper.findAll('.selection-form button').find((b) => ['Apply', 'Saving…'].includes(b.text()));

  /** Mounts, turns selection mode on, and ticks the rows named by title. */
  async function selected(titles, props = {}) {
    const wrapper = mountSelectable(props);
    await flushPromises();
    await selectButton(wrapper).trigger('click');
    await flushPromises();
    for (const title of titles) {
      const index = SELECTABLE.findIndex((e) => e.title === title);
      await checkboxes(wrapper)[index].setValue(true);
    }
    await flushPromises();
    return wrapper;
  }

  it('ticks rows, counts them, and Clear drops every tick while staying in selection mode', async () => {
    const wrapper = await selected(['Earth', 'Driver']);

    expect(wrapper.get('.selection-count').text()).toContain('2 selected');
    expect(checkboxes(wrapper).map((c) => c.element.checked)).toEqual([true, false, true]);

    // Unticking is the same control.
    await checkboxes(wrapper)[0].setValue(false);
    await flushPromises();
    expect(wrapper.get('.selection-count').text()).toContain('1 selected');

    const clear = wrapper.findAll('.selection-top button').find((b) => b.text() === 'Clear');
    await clear.trigger('click');
    await flushPromises();

    expect(wrapper.get('.selection-count').text()).toContain('0 selected');
    expect(checkboxes(wrapper).map((c) => c.element.checked)).toEqual([false, false, false]);
    expect(wrapper.find('.selection-bar').exists()).toBe(true);
  });

  it('holds the form out of reach until something is selected and a tag is typed', async () => {
    const wrapper = mountSelectable();
    await flushPromises();
    await selectButton(wrapper).trigger('click');
    await flushPromises();

    const [addField, removeField] = wrapper.findAll('.selection-input');
    expect(addField.element.disabled).toBe(true);
    expect(removeField.element.disabled).toBe(true);
    expect(applyButton(wrapper).element.disabled).toBe(true);
    expect(wrapper.get('.selection-note').text()).toContain('Tick the entities');

    await checkboxes(wrapper)[1].setValue(true);
    await flushPromises();
    expect(addField.element.disabled).toBe(false);
    // A selection alone is still not a write: there is nothing to add or remove yet.
    expect(applyButton(wrapper).element.disabled).toBe(true);

    await addField.setValue('rail');
    expect(applyButton(wrapper).element.disabled).toBe(false);
  });

  it('offers the workspace vocabulary GET /tags serves, not the tags on the loaded rows', async () => {
    const wrapper = mountSelectable();
    await flushPromises();
    await selectButton(wrapper).trigger('click');
    await flushPromises();

    expect(wrapper.findAll('#bulk-tag-vocabulary option').map((o) => o.attributes('value'))).toEqual(VOCABULARY);
  });

  it('sends the ticked ids with the parsed tags, and emits what came back for the layout to repaint from', async () => {
    const updated = [
      { _id: 'e1', title: 'Earth',  category: 'Worlds',     summary: 'A world.',   tags: ['rail'] },
      { _id: 'e3', title: 'Driver', category: 'Characters', summary: 'Drives it.', tags: ['crew', 'rail'] },
    ];
    bulkResponse = () => new Response(
      JSON.stringify({ add: ['rail'], remove: ['train'], updated, unchanged: [], notFound: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

    const wrapper = await selected(['Earth', 'Driver']);
    await wrapper.findAll('.selection-input')[0].setValue(' rail , rail ');
    await wrapper.findAll('.selection-input')[1].setValue('train');
    await applyButton(wrapper).trigger('submit');
    await flushPromises();

    // Trimmed and de-duplicated here as the route trims, so a doubled word is one tag.
    expect(posted).toEqual([{ entityIds: ['e1', 'e3'], add: ['rail'], remove: ['train'] }]);
    expect(wrapper.emitted('tags-applied')).toHaveLength(1);
    expect(wrapper.emitted('tags-applied')[0][0]).toEqual(updated);

    // The fields are emptied, the ticks are kept — the same set is what the report is about.
    expect(wrapper.findAll('.selection-input').map((i) => i.element.value)).toEqual(['', '']);
    expect(wrapper.get('.selection-count').text()).toContain('2 selected');
  });

  it('reports what the write actually did rather than a bare "saved"', async () => {
    bulkResponse = () => new Response(
      JSON.stringify({ add: ['rail'], remove: [], updated: [{ _id: 'e2', title: 'Caboose', tags: ['rail'] }], unchanged: ['e1'], notFound: ['e3'] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

    const wrapper = await selected(['Earth', 'Caboose', 'Driver']);
    await wrapper.findAll('.selection-input')[0].setValue('rail');
    await applyButton(wrapper).trigger('submit');
    await flushPromises();

    const note = wrapper.get('.selection-note[role="status"]').text();
    expect(note).toContain('+rail');
    expect(note).toContain('1 entity updated');
    expect(note).toContain('1 already as asked');
    expect(note).toContain('1 no longer in this workspace');
  });

  it("keeps the selection and what was typed when the write is refused, and says so in the server's words", async () => {
    bulkResponse = () => new Response(
      JSON.stringify({ error: '201 entities named; one bulk tag write may change at most 200.' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );

    const wrapper = await selected(['Earth', 'Caboose']);
    await wrapper.findAll('.selection-input')[0].setValue('rail');
    await applyButton(wrapper).trigger('submit');
    await flushPromises();

    expect(wrapper.get('.selection-error').text()).toBe('201 entities named; one bulk tag write may change at most 200.');
    expect(wrapper.emitted('tags-applied')).toBeUndefined();
    expect(wrapper.get('.selection-count').text()).toContain('2 selected');
    expect(wrapper.findAll('.selection-input')[0].element.value).toBe('rail');
  });

  it('says a 403 in its own words rather than passing the status code on', async () => {
    bulkResponse = () => new Response(JSON.stringify({ error: 'NOT_WORKSPACE_EDITOR' }),
      { status: 403, headers: { 'Content-Type': 'application/json' } });

    const wrapper = await selected(['Earth']);
    await wrapper.findAll('.selection-input')[0].setValue('rail');
    await applyButton(wrapper).trigger('submit');
    await flushPromises();

    expect(wrapper.get('.selection-error').text()).toContain('read-only');
    expect(wrapper.get('.selection-count').text()).toContain('1 selected');
  });

  it('keeps a tick whose row a filter change took off screen, and says how many are not in view', async () => {
    const wrapper = await selected(['Earth', 'Driver']);

    // The pills narrow what the layout hands down; the ticks are of entities, not of rows.
    await wrapper.setProps({ entities: [SELECTABLE[0]], activeCat: 'Worlds' });
    await flushPromises();

    expect(wrapper.get('.selection-count').text()).toContain('2 selected');
    expect(wrapper.get('.selection-count').text()).toContain('1 not in this view');
    expect(checkboxes(wrapper)).toHaveLength(1);
    expect(checkboxes(wrapper)[0].element.checked).toBe(true);
  });

  it('leaving selection mode drops the bar, the ticks and the fields', async () => {
    const wrapper = await selected(['Earth']);
    await wrapper.findAll('.selection-input')[0].setValue('rail');

    await selectButton(wrapper).trigger('click');
    await flushPromises();

    expect(wrapper.find('.selection-bar').exists()).toBe(false);
    expect(checkboxes(wrapper)).toHaveLength(0);
    expect(useSelection().selectedCount.value).toBe(0);

    // And re-opening it starts from nothing rather than from the last set.
    await selectButton(wrapper).trigger('click');
    await flushPromises();
    expect(wrapper.get('.selection-count').text()).toContain('0 selected');
    expect(wrapper.findAll('.selection-input').map((i) => i.element.value)).toEqual(['', '']);
  });

  it('offers a viewer no Select, no checkbox and no bar', async () => {
    const wrapper = mountSelectable({ canWrite: false });
    await flushPromises();

    expect(selectButton(wrapper)).toBeUndefined();
    expect(checkboxes(wrapper)).toHaveLength(0);
    expect(wrapper.find('.selection-bar').exists()).toBe(false);
  });

  it('ticking a row does not also open it', async () => {
    const wrapper = await selected([]);
    await checkboxes(wrapper)[0].trigger('click');
    await flushPromises();

    expect(wrapper.emitted('select')).toBeUndefined();
  });
});
