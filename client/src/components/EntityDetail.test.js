/**
 * The history list on an entity's page, and the entity-type picker a version
 * saved under a since-renamed type needs (KOL-059).
 *
 * fetch is stubbed rather than api/entities.js mocked, as in TagSettings.test.js,
 * so what is pinned here is the routes the section calls — method, path and
 * body — and what it does with their answers. The point of the picker is that
 * the choice is made before the click: `GET /entities/:id/history` marks the
 * entries that need one, and the row for one of those sends
 * `{ category }` to `POST /entities/:id/rollback/:logId`.
 *
 * The server's own rules — the 409, what it names, and what it refuses to
 * write — are in server/tests/http/rollback.test.js.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import EntityDetail from './EntityDetail.vue';
import BlockList from './BlockList.vue';
import RelationshipsSection from './RelationshipsSection.vue';

const ENTITY = {
  _id: 'e1',
  title: 'The Engine',
  category: 'People',
  summary: 'fixture',
  tags: [],
  blocks: [],
  relationships: [],
  open_questions: [],
};

/** Two entries: the older one was saved under a type the workspace lost. */
const STALE = {
  _id: 'log-stale',
  changeType: 'updated',
  actorLabel: 'daniel@example.test',
  createdAt: '2026-10-01T10:00:00.000Z',
  changes: { fieldsChanged: ['title'], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  snapshot: { title: 'Older', category: 'Characters' },
  snapshotCategoryMissing: true,
};
const FINE = {
  _id: 'log-fine',
  changeType: 'updated',
  actorLabel: 'daniel@example.test',
  createdAt: '2026-10-02T10:00:00.000Z',
  changes: { fieldsChanged: ['summary'], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  snapshot: { title: 'Newer', category: 'People' },
};

/** The workspace's types, as `GET /entity-types` answers them. */
const TYPES = [
  { _id: 't1', name: 'People', order: 0, color: { bg: '#111', text: '#eee' } },
  { _id: 't2', name: 'Worlds', order: 1, color: { bg: '#222', text: '#eee' } },
];

/** `{ 'METHOD /path': (init) => [status, body] }`, answered by the stubbed fetch. */
let routes;
/** Every request made, as `{ key, body }` with key `'METHOD /path'`. */
let calls;

beforeEach(() => {
  localStorage.setItem('HISTORY_LOG_LEVEL', 'off');
  localStorage.setItem('ENTITY_TYPE_LOG_LEVEL', 'off');
  calls = [];
  routes = {
    'GET /entity-types': () => [200, TYPES],
    'GET /entities/e1/history': () => [200, [FINE, { ...STALE }]],
  };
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

const button = (within, text) => {
  const found = within.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no "${text}" button`);
  return found;
};

/** Mounts the page, loads the workspace's types, and opens the history section. */
async function openHistory(props = {}) {
  const { loadEntityTypes } = await import('../composables/useEntityTypes.js').then((m) => m.useEntityTypes());
  await loadEntityTypes('EntityDetail.test.js');

  const wrapper = mount(EntityDetail, {
    props: { entity: ENTITY, loading: false, breadcrumbs: [], ...props },
    global: { stubs: { BreadcrumbBar: true, EntityHeader: true, BlockList: true, RelationshipsSection: true } },
  });
  await flushPromises();
  await button(wrapper, 'History').trigger('click');
  await flushPromises();
  return wrapper;
}

/**
 * The history row whose summary line reads `what` — the two fixtures changed
 * different fields, so that is what tells them apart on screen. Found by
 * rendered text rather than by log id: the ids are not in the DOM, and a test
 * that reached into the component's state would pass with nothing rendered.
 */
const rowFor = (wrapper, what) => {
  const found = wrapper.findAll('.history-item').find((li) => li.get('.history-what').text() === what);
  if (!found) throw new Error(`no history row reading "${what}"`);
  return found;
};

describe('EntityDetail history', () => {
  it('asks for nothing until the history section is opened', async () => {
    mount(EntityDetail, {
      props: { entity: ENTITY, loading: false, breadcrumbs: [] },
      global: { stubs: { BreadcrumbBar: true, EntityHeader: true, BlockList: true, RelationshipsSection: true } },
    });
    await flushPromises();
    expect(calls.filter((c) => c.key.includes('/history'))).toHaveLength(0);
  });

  it('renders an entity-type picker, from the workspace\'s types, on a row whose snapshot type is gone', async () => {
    const wrapper = await openHistory();

    expect(calls.map((c) => c.key)).toContain('GET /entities/e1/history');

    const stale = rowFor(wrapper, 'title');
    const picker = stale.get('select.history-category');
    expect(picker.findAll('option').map((o) => o.text())).toEqual(['Choose a type…', 'People', 'Worlds']);
    expect(stale.text()).toContain('Characters');

    // And only that row: an entry whose type is still there restores directly.
    expect(rowFor(wrapper, 'summary').find('select.history-category').exists()).toBe(false);
  });

  it('will not restore a stale row until a type is chosen, then sends the choice', async () => {
    const wrapper = await openHistory();
    const stale = rowFor(wrapper, 'title');

    expect(button(stale, 'Restore').attributes('disabled')).toBeDefined();

    routes['POST /entities/e1/rollback/log-stale'] = () => [200, { ...ENTITY, title: 'Older' }];
    await stale.get('select.history-category').setValue('Worlds');
    await button(stale, 'Restore').trigger('click');
    await flushPromises();

    const sent = calls.find((c) => c.key === 'POST /entities/e1/rollback/log-stale');
    expect(JSON.parse(sent.body)).toEqual({ category: 'Worlds' });
    expect(wrapper.emitted('refresh')).toHaveLength(1);
  });

  it('restores a row that needs no choice without naming a category', async () => {
    const wrapper = await openHistory();
    routes['POST /entities/e1/rollback/log-fine'] = () => [200, { ...ENTITY, title: 'Newer' }];

    await button(rowFor(wrapper, 'summary'), 'Restore').trigger('click');
    await flushPromises();

    const sent = calls.find((c) => c.key === 'POST /entities/e1/rollback/log-fine');
    expect(JSON.parse(sent.body)).toEqual({});
    expect(wrapper.emitted('refresh')).toHaveLength(1);
  });

  it('grows a picker from a 409 for a type that went while the list was on screen', async () => {
    // The server did not flag it, so the row offered a plain Restore.
    routes['GET /entities/e1/history'] = () => [200, [{ ...FINE }]];
    const wrapper = await openHistory();
    expect(rowFor(wrapper, 'summary').find('select.history-category').exists()).toBe(false);

    routes['POST /entities/e1/rollback/log-fine'] = () => [409, {
      error: 'This version was saved under "People", which is no longer an entity type in this workspace.',
      snapshotCategory: 'People',
      availableCategories: ['Folk'],
    }];
    await button(rowFor(wrapper, 'summary'), 'Restore').trigger('click');
    await flushPromises();

    const row = rowFor(wrapper, 'summary');
    expect(row.get('select.history-category').findAll('option').map((o) => o.text()))
      .toEqual(['Choose a type…', 'Folk']);
    expect(wrapper.get('.history-error').text()).toContain('no longer an entity type');
    expect(wrapper.emitted('refresh')).toBeUndefined();
  });
});

/**
 * The open-question section on an entity's page (KOL-104).
 *
 * `EntityHeader` is deliberately *not* stubbed here, unlike in the history
 * cases above: the section lives in the header, and what is worth pinning is
 * that the panel's own entity id reaches `entry_ids` — a header mounted on its
 * own could not show that. fetch is stubbed the same way, so these pin the
 * routes the section calls (method, path and body) and what it renders from
 * their answers.
 *
 * The server's own rules — which `entry_ids` it keeps, the back-links, the 404
 * for a foreign id — are in server/tests/http/openQuestions.test.js.
 */

const QUESTIONS = [
  { _id: 'q1', question: 'Who stokes it on the night run?', status: 'open' },
  { _id: 'q2', question: 'How long is the northern line?', status: 'resolved' },
];

/**
 * Mounts the page with the real header, so the open-question section renders.
 * `opts` reaches `mount` — the one case that asserts about focus needs
 * `attachTo`, since a detached tree has no `document.activeElement`.
 */
async function openPanel(entity = { ...ENTITY, open_questions: QUESTIONS }, opts = {}) {
  const { loadEntityTypes } = await import('../composables/useEntityTypes.js').then((m) => m.useEntityTypes());
  await loadEntityTypes('EntityDetail.test.js');

  const wrapper = mount(EntityDetail, {
    props: { entity, loading: false, breadcrumbs: [] },
    global: { stubs: { BreadcrumbBar: true, BlockList: true, RelationshipsSection: true } },
    ...opts,
  });
  await flushPromises();
  return wrapper;
}

/** The rendered question rows, as `{ status, text }` in order. */
const rows = (wrapper) => wrapper.findAll('.oq-item').map((li) => ({
  status: li.get('.oq-badge').text(),
  text: li.get('.oq-text').text(),
}));

/** The row whose text is `text`. Found by what is on screen, not by index. */
const questionRow = (wrapper, text) => {
  const found = wrapper.findAll('.oq-item')
    .find((li) => li.find('.oq-text').exists() && li.get('.oq-text').text() === text);
  if (!found) throw new Error(`no question row reading "${text}"`);
  return found;
};

/** The one row with its text open in the inline editor. */
const editingRow = (wrapper) => {
  const found = wrapper.findAll('.oq-item').find((li) => li.find('.oq-edit').exists());
  if (!found) throw new Error('no question row is being edited');
  return found;
};

const addField = (wrapper) => wrapper.get('input[aria-label="Add a question"]');

describe('EntityDetail open questions', () => {
  beforeEach(() => {
    localStorage.setItem('OPEN_QUESTION_LOG_LEVEL', 'off');
  });

  it('renders the questions it was given and counts only the open ones', async () => {
    const wrapper = await openPanel();

    expect(rows(wrapper)).toEqual([
      { status: 'open', text: 'Who stokes it on the night run?' },
      { status: 'resolved', text: 'How long is the northern line?' },
    ]);
    // Two questions, one answered: the badge is 1, not 2.
    expect(wrapper.get('.oq-count').text()).toBe('1');
    // Reading them asks for nothing — they arrive populated on the entity.
    expect(calls.filter((c) => c.key.includes('/open-questions'))).toHaveLength(0);
  });

  it('posts a new question once, with the open entity id, and renders what came back', async () => {
    const wrapper = await openPanel();
    routes['POST /open-questions'] = () => [201, {
      _id: 'q3',
      // The server's version of it, which is what has to appear on the list.
      question: 'Where does the coal come from?',
      status: 'open',
      entry_ids: ['e1'],
    }];

    await addField(wrapper).setValue('  Where does the coal come from?  ');
    await wrapper.get('form.oq-add').trigger('submit');
    await flushPromises();

    const posts = calls.filter((c) => c.key === 'POST /open-questions');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body)).toEqual({
      question: 'Where does the coal come from?',
      entry_ids: ['e1'],
    });

    expect(rows(wrapper).map((r) => r.text)).toContain('Where does the coal come from?');
    expect(wrapper.get('.oq-count').text()).toBe('2');
    expect(addField(wrapper).element.value).toBe('');
  });

  it('resolving sends status and no other field', async () => {
    const wrapper = await openPanel();
    routes['PUT /open-questions/q1'] = () => [200, { ...QUESTIONS[0], status: 'resolved' }];

    await questionRow(wrapper, 'Who stokes it on the night run?').get('.oq-badge-btn').trigger('click');
    await flushPromises();

    const sent = calls.filter((c) => c.key === 'PUT /open-questions/q1');
    expect(sent).toHaveLength(1);
    // Not the text, not entry_ids: a resolve that carried the row it was
    // clicked from could overwrite a rename somebody else made.
    expect(JSON.parse(sent[0].body)).toEqual({ status: 'resolved' });

    expect(questionRow(wrapper, 'Who stokes it on the night run?').text()).toContain('resolved');
    expect(wrapper.find('.oq-count').exists()).toBe(false);
  });

  it('reopening a resolved question sends status open', async () => {
    const wrapper = await openPanel();
    routes['PUT /open-questions/q2'] = () => [200, { ...QUESTIONS[1], status: 'open' }];

    await questionRow(wrapper, 'How long is the northern line?').get('.oq-badge-btn').trigger('click');
    await flushPromises();

    expect(JSON.parse(calls.find((c) => c.key === 'PUT /open-questions/q2').body)).toEqual({ status: 'open' });
    expect(wrapper.get('.oq-count').text()).toBe('2');
  });

  it('an inline rename sends the text alone and renders the saved text', async () => {
    const wrapper = await openPanel();
    routes['PUT /open-questions/q1'] = (init) => [200, {
      ...QUESTIONS[0],
      question: JSON.parse(init.body).question,
    }];

    const row = questionRow(wrapper, 'Who stokes it on the night run?');
    await row.get('button[title="Edit question"]').trigger('click');
    await editingRow(wrapper).get('.oq-edit').setValue('Who stokes it?');
    await button(editingRow(wrapper), 'Save').trigger('click');
    await flushPromises();

    expect(JSON.parse(calls.find((c) => c.key === 'PUT /open-questions/q1').body)).toEqual({
      question: 'Who stokes it?',
    });
    expect(rows(wrapper).map((r) => r.text)).toEqual(['Who stokes it?', 'How long is the northern line?']);
    expect(wrapper.find('input[aria-label="Question text"]').exists()).toBe(false);
  });

  it('a refused create leaves the list as it was and says so', async () => {
    const wrapper = await openPanel();
    const before = rows(wrapper);
    routes['POST /open-questions'] = () => [400, { error: 'Question is required' }];

    await addField(wrapper).setValue('Something the server will refuse');
    await wrapper.get('form.oq-add').trigger('submit');
    await flushPromises();

    // Not on the list: what is rendered is what came back, and nothing did.
    expect(rows(wrapper)).toEqual(before);
    expect(wrapper.get('.oq-error').text()).toBe('Question is required');
    // The typed text stays put, so the retry is a click and not a retype.
    expect(addField(wrapper).element.value).toBe('Something the server will refuse');
  });

  it('a refused resolve leaves the status and the count alone and says so', async () => {
    const wrapper = await openPanel();
    routes['PUT /open-questions/q1'] = () => [403, { error: 'Read-only access' }];

    await questionRow(wrapper, 'Who stokes it on the night run?').get('.oq-badge-btn').trigger('click');
    await flushPromises();

    expect(rows(wrapper)).toEqual([
      { status: 'open', text: 'Who stokes it on the night run?' },
      { status: 'resolved', text: 'How long is the northern line?' },
    ]);
    expect(wrapper.get('.oq-count').text()).toBe('1');
    expect(wrapper.get('.oq-error').text()).toBe('Read-only access');
  });

  // ─── Deleting asks first (KOL-115) ─────────────────────────────────────────
  //
  // `DELETE /open-questions/:id` is the one write in this section with nothing
  // behind it: the collection records no ChangeLog and has no rollback route,
  // so a question deleted by a mis-click is gone. The ✕ asks; only the Delete
  // it opens calls the route.

  const deletesSent = () => calls.filter((c) => c.key.startsWith('DELETE /open-questions'));

  it('a single click on the ✕ sends nothing and offers the choice on that row', async () => {
    const wrapper = await openPanel(undefined, { attachTo: document.body });
    routes['DELETE /open-questions/q2'] = () => [204, null];

    await questionRow(wrapper, 'How long is the northern line?').get('button[title="Delete question"]').trigger('click');
    await flushPromises();

    expect(deletesSent()).toEqual([]);
    const row = questionRow(wrapper, 'How long is the northern line?');
    expect(row.text()).toContain('Delete permanently?');
    // The ✕ it replaced is where the keyboard was, so the answer has to be
    // reachable without tabbing back from the top of the page.
    expect(document.activeElement).toBe(button(row, 'Delete').element);
    // Nothing else on the armed row can be hit by accident meanwhile.
    expect(row.find('button[title="Edit question"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('Keep leaves the question, the list and the ✕ exactly as they were', async () => {
    const wrapper = await openPanel();
    const before = rows(wrapper);
    routes['DELETE /open-questions/q2'] = () => [204, null];

    await questionRow(wrapper, 'How long is the northern line?').get('button[title="Delete question"]').trigger('click');
    await button(questionRow(wrapper, 'How long is the northern line?'), 'Keep').trigger('click');
    await flushPromises();

    expect(deletesSent()).toEqual([]);
    expect(rows(wrapper)).toEqual(before);
    const row = questionRow(wrapper, 'How long is the northern line?');
    expect(row.text()).not.toContain('Delete permanently?');
    expect(row.find('button[title="Delete question"]').exists()).toBe(true);
  });

  it('a confirmed delete answering 204 removes exactly one row', async () => {
    const wrapper = await openPanel();
    routes['DELETE /open-questions/q2'] = () => [204, null];

    await questionRow(wrapper, 'How long is the northern line?').get('button[title="Delete question"]').trigger('click');
    await button(questionRow(wrapper, 'How long is the northern line?'), 'Delete').trigger('click');
    await flushPromises();

    expect(rows(wrapper)).toEqual([{ status: 'open', text: 'Who stokes it on the night run?' }]);
    expect(deletesSent()).toHaveLength(1);
  });

  it('a second ✕ moves the choice rather than arming two rows at once', async () => {
    const wrapper = await openPanel();

    await questionRow(wrapper, 'How long is the northern line?').get('button[title="Delete question"]').trigger('click');
    await questionRow(wrapper, 'Who stokes it on the night run?').get('button[title="Delete question"]').trigger('click');
    await flushPromises();

    expect(questionRow(wrapper, 'How long is the northern line?').text()).not.toContain('Delete permanently?');
    expect(questionRow(wrapper, 'Who stokes it on the night run?').text()).toContain('Delete permanently?');
    expect(deletesSent()).toEqual([]);

    // Opening any editor ends the choice: rewriting a question is a different
    // intention from deleting one.
    await questionRow(wrapper, 'How long is the northern line?').get('button[title="Edit question"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('.oq-list').text()).not.toContain('Delete permanently?');
  });

  it('a refused delete keeps the row and leaves the choice open to retry', async () => {
    const wrapper = await openPanel();
    const answers = [[404, { error: 'Open question not found' }], [204, null]];
    routes['DELETE /open-questions/q2'] = () => answers.shift();

    await questionRow(wrapper, 'How long is the northern line?').get('button[title="Delete question"]').trigger('click');
    await button(questionRow(wrapper, 'How long is the northern line?'), 'Delete').trigger('click');
    await flushPromises();

    expect(wrapper.get('.oq-error').text()).toBe('Open question not found');
    expect(rows(wrapper)).toHaveLength(2);
    const row = questionRow(wrapper, 'How long is the northern line?');
    expect(row.text()).toContain('Delete permanently?');

    // Still one click away, and still only that row's.
    await button(row, 'Delete').trigger('click');
    await flushPromises();
    expect(deletesSent()).toHaveLength(2);
    expect(rows(wrapper)).toEqual([{ status: 'open', text: 'Who stokes it on the night run?' }]);
  });

  it('offers no controls on a snapshot, and still shows the questions', async () => {
    const wrapper = await openPanel();
    const live = wrapper.findAll('.oq-badge-btn').length;
    expect(live).toBe(2);

    const snapshot = mount(EntityDetail, {
      props: {
        entity: { ...ENTITY, open_questions: QUESTIONS },
        loading: false,
        breadcrumbs: [],
        canWrite: false,
      },
      global: { stubs: { BreadcrumbBar: true, BlockList: true, RelationshipsSection: true } },
    });
    await flushPromises();

    expect(rows(snapshot).map((r) => r.text)).toEqual(QUESTIONS.map((q) => q.question));
    expect(snapshot.findAll('.oq-badge-btn')).toHaveLength(0);
    expect(snapshot.find('form.oq-add').exists()).toBe(false);
  });
});

/**
 * The role gate on an entity's page (KOL-150).
 *
 * `canWrite` has been a prop since KOL-104 and gated exactly one thing — the open-question
 * section — while the block editor and every relationship control were handed a hardcoded
 * `:can-edit="true"` and Edit, Delete entity and Restore were gated on nothing at all. So a
 * `viewer`, whose every unsafe method the server refuses with `403 NOT_WORKSPACE_EDITOR`, was shown
 * the whole page as writable. `WikiLayout` derives the flag from the role once and hands it down
 * (WikiLayout.test.js); what is pinned here is that the page obeys it.
 *
 * The other half of the promise matters as much: a viewer is a *reader*. Everything those controls
 * act on — the header, the blocks, the relationships, the questions, the history — still renders.
 *
 * Falsification: put either `:can-edit="true"` back and the read-only case fails; gate the history
 * *list* instead of the Restore button on it and the last case fails.
 */
describe('EntityDetail write controls', () => {
  const PAGE = { ...ENTITY, open_questions: QUESTIONS };

  async function mountPage(props = {}) {
    const { loadEntityTypes } = await import('../composables/useEntityTypes.js').then((m) => m.useEntityTypes());
    await loadEntityTypes('EntityDetail.test.js');

    const wrapper = mount(EntityDetail, {
      props: { entity: PAGE, loading: false, breadcrumbs: [], ...props },
      global: { stubs: { BreadcrumbBar: true, BlockList: true, RelationshipsSection: true } },
    });
    await flushPromises();
    return wrapper;
  }

  const editHeader = (wrapper) => wrapper.find('button[title="Edit header"]');
  const deleteEntity = (wrapper) => wrapper.findAll('button').find((b) => b.text() === 'Delete entity');

  it('offers every write control when the page can be written', async () => {
    const wrapper = await mountPage();           // the prop defaults to true

    expect(editHeader(wrapper).exists()).toBe(true);
    expect(deleteEntity(wrapper)).toBeTruthy();
    expect(wrapper.find('form.oq-add').exists()).toBe(true);
    expect(wrapper.findComponent(BlockList).props('canEdit')).toBe(true);
    expect(wrapper.findComponent(RelationshipsSection).props('canEdit')).toBe(true);
  });

  it('offers none of them when it cannot, and still renders everything they act on', async () => {
    const wrapper = await mountPage({ canWrite: false });

    expect(editHeader(wrapper).exists()).toBe(false);
    expect(deleteEntity(wrapper)).toBeUndefined();
    expect(wrapper.find('form.oq-add').exists()).toBe(false);
    expect(wrapper.findComponent(BlockList).props('canEdit')).toBe(false);
    expect(wrapper.findComponent(RelationshipsSection).props('canEdit')).toBe(false);

    // A reader still reads: the title, the questions, the blocks and the relationships are all here.
    expect(wrapper.get('.entity-title').text()).toBe(ENTITY.title);
    expect(rows(wrapper).map((r) => r.text)).toEqual(QUESTIONS.map((q) => q.question));
    expect(wrapper.findComponent(BlockList).props('blocks')).toEqual(PAGE.blocks);
    expect(wrapper.findComponent(RelationshipsSection).props('entity')).toMatchObject({ _id: PAGE._id });
  });

  it('keeps the history list for a reader and takes the Restore off its rows', async () => {
    const wrapper = await openHistory({ canWrite: false });

    // The list is a read (`GET /entities/:id/history`) and stays, both rows of it.
    expect(wrapper.findAll('.history-item')).toHaveLength(2);
    // The restore is a write (`POST .../rollback/:logId`), and so is the picker that feeds it.
    expect(wrapper.findAll('button').filter((b) => b.text() === 'Restore')).toHaveLength(0);
    expect(wrapper.find('.history-category').exists()).toBe(false);
  });
});

/**
 * The four block writes this page makes (KOL-156, KOL-178).
 *
 * All four are the same request — `onSaved(id, { blocks })`, the whole new
 * array — because `PUT /entities/:id` replaces `blocks` wholesale. The reorder
 * is the one added last: `BlockList` has already renumbered `order` into the
 * new sequence by the time it arrives here, because the server sorts by `order`
 * before renumbering and would otherwise throw array position away, so this
 * page's job is only to put it on the open entity and hand back the answer.
 *
 * Each handler **returns** that answer (`true` only if the entity was written),
 * which is what lets a block's editor stay open over a refused save and the
 * list put a refused order back.
 *
 * Falsification: drop `@reorder-blocks` from the template and the first case
 * fails with no handler to call; swallow the result in any handler and that
 * path's case fails on the answer.
 */
describe('EntityDetail block writes', () => {
  const BLOCKS = [
    { _id: 'b1', type: 'text', order: 0, data: { markdown: 'The stored paragraph.' } },
    { _id: 'b2', type: 'attribute', order: 1, data: { label: 'Gauge', value: '1435 mm' } },
  ];
  const PAGE = { ...ENTITY, blocks: BLOCKS };

  async function mountPage(onSaved = vi.fn(async () => true)) {
    const { loadEntityTypes } = await import('../composables/useEntityTypes.js').then((m) => m.useEntityTypes());
    await loadEntityTypes('EntityDetail.test.js');

    const wrapper = mount(EntityDetail, {
      props: { entity: PAGE, loading: false, breadcrumbs: [], onSaved },
      global: { stubs: { BreadcrumbBar: true, EntityHeader: true, BlockList: true, RelationshipsSection: true } },
    });
    await flushPromises();
    return { wrapper, onSaved, list: wrapper.findComponent(BlockList) };
  }

  it('hands a reorder up as one whole-blocks write on the open entity', async () => {
    const { onSaved, list } = await mountPage();
    // What `BlockList` sends after a drop: every block, renumbered.
    const reordered = [{ ...BLOCKS[1], order: 0 }, { ...BLOCKS[0], order: 1 }];

    await expect(list.props('onReorderBlocks')(reordered)).resolves.toBe(true);

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith('e1', { blocks: reordered });
  });

  it('reports a refused reorder back to the list, which is what puts the order back', async () => {
    const { list } = await mountPage(vi.fn(async () => false));

    await expect(list.props('onReorderBlocks')([...BLOCKS])).resolves.toBe(false);
  });

  it('leaves the per-block save, the delete and the add sending the whole array', async () => {
    const { onSaved, list } = await mountPage();

    // Save: the edited block in place, the other one untouched.
    await expect(list.props('onSaveBlock')({ ...BLOCKS[0], data: { markdown: 'Rewritten.' } })).resolves.toBe(true);
    expect(onSaved).toHaveBeenLastCalledWith('e1', {
      blocks: [{ ...BLOCKS[0], data: { markdown: 'Rewritten.' } }, BLOCKS[1]],
    });

    // Delete: that block gone from the array, the rest as stored.
    await list.vm.$emit('delete-block', 'b1');
    expect(onSaved).toHaveBeenLastCalledWith('e1', { blocks: [BLOCKS[1]] });

    // Add: appended, with the `order` the list gave it.
    const fresh = { type: 'quote', order: 2, data: { text: 'All aboard.', attribution: '' } };
    await list.vm.$emit('add-block', fresh);
    expect(onSaved).toHaveBeenLastCalledWith('e1', { blocks: [...BLOCKS, fresh] });

    expect(onSaved).toHaveBeenCalledTimes(3);
  });
});
