/**
 * The workspace-wide open-question panel (KOL-152).
 *
 * `GET /open-questions` has answered the whole workspace's questions newest-first, with `?status=`
 * and a bare-id cursor, since KOL-092, and `getOpenQuestionPage` has wrapped it since KOL-104 with
 * no caller at all — questions were reachable one entity at a time. What is pinned here is the
 * four properties that view has to have and that no server test can see:
 *
 *   The pages **add up**. A list built by concatenation can paint only the first page, repeat a
 *   row across the boundary or drop one, and every symptom reads as "that question is not in the
 *   workspace".
 *
 *   The status pills **re-query the route**. The route filters by status; a filter applied to the
 *   rows already here would answer "the open questions among the pages this tab happens to hold",
 *   which is a different sentence — and wrong as soon as the walk is still running.
 *
 *   A `question:*` frame **moves the list without a request**. KOL-116's payload carries the row
 *   and its links precisely so a listener does not have to refetch, and a refetch here would be a
 *   walk of the whole collection per frame.
 *
 *   A **viewer** gets no resolve control: `PUT /open-questions/:id` is refused for them with
 *   403 NOT_WORKSPACE_EDITOR (KOL-150).
 *
 * Falsification: return only the last page from the walk and the first case fails; filter `rows`
 * in the template instead of reloading and the pill cases fail (the second asserts the request,
 * the third that no row was filtered out of a page the server already narrowed); call `load` from
 * `applyFrame` and the frame cases fail on the request they did not need.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import OpenQuestionPanel from './OpenQuestionPanel.vue';

const {
  getOpenQuestionPage, setOpenQuestionStatus, createOpenQuestion, setOpenQuestionEntries,
  renameOpenQuestion, deleteOpenQuestion,
} = vi.hoisted(() => ({
  getOpenQuestionPage: vi.fn(),
  setOpenQuestionStatus: vi.fn(),
  createOpenQuestion: vi.fn(),
  setOpenQuestionEntries: vi.fn(),
  renameOpenQuestion: vi.fn(),
  deleteOpenQuestion: vi.fn(),
}));
vi.mock('../api/openQuestions.js', () => ({
  QUESTION_PAGE_SIZE: 200,
  getOpenQuestionPage,
  setOpenQuestionStatus,
  createOpenQuestion,
  setOpenQuestionEntries,
  renameOpenQuestion,
  deleteOpenQuestion,
  getOpenQuestion: vi.fn(),
}));

/**
 * What the route answers: `entry_ids` populated with `title` and `category`
 * (`lib/scopedPopulate.js`), and `_id` descending — newest first.
 */
const question = (id, text, status = 'open', entities = [{ _id: 'e1', title: 'Boiler Room', category: 'Worlds' }]) => ({
  _id: id, question: text, status, entry_ids: entities,
  createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
});

const PAGE_1 = [
  question('q1', 'Who stokes the boiler?'),
  question('q2', 'How fast does the train run?', 'open', [{ _id: 'e2', title: 'Alder Street', category: 'Worlds' }]),
];
const PAGE_2 = [question('q3', 'Where does the northern line end?')];

const ENTITIES = [
  { _id: 'e1', title: 'Boiler Room', category: 'Worlds' },
  { _id: 'e2', title: 'Alder Street', category: 'Worlds' },
  { _id: 'e9', title: 'Coupling Rod', category: 'Lore & Mechanics' },
];

const open = (props = {}) => mount(OpenQuestionPanel, { props: { entities: ENTITIES, ...props } });

const texts = (wrapper) => wrapper.findAll('.oq-question').map((q) => q.text());
const statuses = (wrapper) => wrapper.findAll('.oq-status').map((s) => s.text());
const pill = (wrapper, label) => wrapper.findAll('.oq-pill').find((p) => p.text() === label);

/** The entity chips on one row, as the panel named them. */
const chipsOf = (row) => row.findAll('.oq-entity').map((c) => c.text());
const rowAt = (wrapper, i) => wrapper.findAll('.oq-row')[i];

const addForm = (wrapper) => wrapper.get('form.oq-add');
const addText = (wrapper) => wrapper.get('.oq-add-text');

/**
 * Names an entity in a picker the way a reader does: type enough of its title, then Enter, which
 * takes the top suggestion. The list is only ever open while the field has focus.
 */
async function pickEntity(picker, query) {
  const field = picker.get('.entity-picker-input');
  await field.trigger('focus');
  await field.setValue(query);
  await field.trigger('keydown.enter');
}

/** The chips a picker is holding — its value, which is not the text in the box. */
const chosenIn = (picker) => picker.findAll('.entity-picker-chip-title').map((c) => c.text());

beforeEach(() => {
  // The panel logs every frame and every write at the light tier by default, and the picker logs
  // every pick. Off here: these cases assert the list, not the console.
  localStorage.setItem('OPEN_QUESTION_PANEL_LOG_LEVEL', 'off');
  localStorage.setItem('ENTITY_PICKER_LOG_LEVEL', 'off');
  getOpenQuestionPage.mockReset();
  setOpenQuestionStatus.mockReset();
  createOpenQuestion.mockReset();
  setOpenQuestionEntries.mockReset();
  renameOpenQuestion.mockReset();
  deleteOpenQuestion.mockReset();
});

describe('OpenQuestionPanel paging', () => {
  it('ends a two-page walk with every question listed once, in the order the route sent them', async () => {
    getOpenQuestionPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: 'q2' })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null });

    const wrapper = open();
    await flushPromises();

    expect(texts(wrapper)).toEqual([
      'Who stokes the boiler?',
      'How fast does the train run?',
      'Where does the northern line end?',
    ]);
    expect(getOpenQuestionPage).toHaveBeenCalledTimes(2);
    // The first request asks for no status at all, and the second sends the first page's cursor
    // back verbatim — a bare id, which is this route's whole sort key.
    expect(getOpenQuestionPage.mock.calls[0][0]).toEqual({ status: null, limit: 200, after: null });
    expect(getOpenQuestionPage.mock.calls[1][0]).toEqual({ status: null, limit: 200, after: 'q2' });
  });

  it('paints the first page while the rest is still arriving, and appends the second at the end', async () => {
    let releasePage2;
    getOpenQuestionPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: 'q2' })
      .mockReturnValueOnce(new Promise((resolve) => { releasePage2 = resolve; }));

    const wrapper = open();
    await flushPromises();

    // Page 2 has not resolved: this is the panel mid-walk — rows, not "Loading…".
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
    expect(wrapper.find('.oq-empty').exists()).toBe(false);

    releasePage2({ items: PAGE_2, nextAfter: null });
    await flushPromises();

    expect(texts(wrapper)).toEqual([
      'Who stokes the boiler?',
      'How fast does the train run?',
      'Where does the northern line end?',
    ]);
    // Nothing repeated and nothing dropped across the boundary.
    expect(wrapper.findAll('.oq-row')).toHaveLength(3);
  });

  it('keeps the questions that arrived when a page fails, says so, and finishes on the retry', async () => {
    getOpenQuestionPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: 'q2' })
      .mockRejectedValueOnce(Object.assign(new Error('500 Internal Server Error'), { status: 500 }));

    const wrapper = open();
    await flushPromises();

    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
    const notice = wrapper.get('.oq-load-failed').text();
    expect(notice).toContain('could not be loaded');
    expect(notice).toContain('Showing 2 questions');

    getOpenQuestionPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: 'q2' })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null });

    await wrapper.get('.oq-load-failed button').trigger('click');
    await flushPromises();

    expect(texts(wrapper)).toHaveLength(3);
    expect(wrapper.find('.oq-load-failed').exists()).toBe(false);
  });

  it('takes the bare array an API from before the page cap answers with', async () => {
    // The client and the API deploy independently, so this build can be talking to an older one.
    getOpenQuestionPage.mockResolvedValueOnce([...PAGE_1, ...PAGE_2]);

    const wrapper = open();
    await flushPromises();

    expect(texts(wrapper)).toHaveLength(3);
    expect(getOpenQuestionPage).toHaveBeenCalledTimes(1);
  });
});

describe('OpenQuestionPanel status filter', () => {
  it('asks the route again instead of narrowing the page already in the browser', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const wrapper = open();
    await flushPromises();
    expect(texts(wrapper)).toHaveLength(2);

    // The server's answer to `?status=resolved` — a question that was never in the list above.
    getOpenQuestionPage.mockResolvedValueOnce({
      items: [question('q7', 'Does the line reach the coast?', 'resolved')],
      nextAfter: null,
    });

    await pill(wrapper, 'Resolved').trigger('click');
    await flushPromises();

    // A second request, carrying the filter — not a filter applied to what was already here.
    expect(getOpenQuestionPage).toHaveBeenCalledTimes(2);
    expect(getOpenQuestionPage.mock.calls[1][0]).toEqual({ status: 'resolved', limit: 200, after: null });
    // And the rows are the server's answer, which a browser-side filter over the first two could
    // never have produced.
    expect(texts(wrapper)).toEqual(['Does the line reach the coast?']);
  });

  it('shows every row the route sent for a filter, without re-checking their status itself', async () => {
    // A filter re-applied here would be a second copy of the route's rule, free to disagree with
    // it. So a page answered for `?status=open` is listed as it arrived.
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const wrapper = open();
    await flushPromises();

    getOpenQuestionPage.mockResolvedValueOnce({
      items: [question('q1', 'Who stokes the boiler?'), question('q8', 'Who drives it?', 'resolved')],
      nextAfter: null,
    });
    await pill(wrapper, 'Open').trigger('click');
    await flushPromises();

    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'Who drives it?']);
  });

  it('does not re-query when the pill that is already down is pressed again', async () => {
    getOpenQuestionPage.mockResolvedValue({ items: PAGE_1, nextAfter: null });
    const wrapper = open();
    await flushPromises();

    await pill(wrapper, 'All').trigger('click');
    await flushPromises();

    expect(getOpenQuestionPage).toHaveBeenCalledTimes(1);
  });

  it('offers to clear a filter that matched nothing, rather than reading as an empty workspace', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const wrapper = open();
    await flushPromises();

    getOpenQuestionPage.mockResolvedValueOnce({ items: [], nextAfter: null });
    await pill(wrapper, 'Resolved').trigger('click');
    await flushPromises();

    expect(wrapper.get('.oq-empty-title').text()).toBe('No resolved questions');

    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    await wrapper.get('.oq-empty button').trigger('click');
    await flushPromises();

    expect(getOpenQuestionPage.mock.calls.at(-1)[0]).toEqual({ status: null, limit: 200, after: null });
    expect(texts(wrapper)).toHaveLength(2);
  });
});

describe('OpenQuestionPanel empty workspace', () => {
  it('reads as an empty state, not an empty list', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: [], nextAfter: null });

    const wrapper = open();
    await flushPromises();

    expect(wrapper.findAll('.oq-row')).toHaveLength(0);
    expect(wrapper.get('.oq-empty-title').text()).toBe('Nothing unanswered here');
    // It says what would put a question here — from an entity, or from an AI client.
    expect(wrapper.get('.oq-empty-body').text()).toMatch(/entity/i);
    // And it is not the filtered nothing: there is no filter to clear.
    expect(wrapper.find('.oq-empty button').exists()).toBe(false);
  });
});

describe('OpenQuestionPanel rows', () => {
  it('opens the entity a question is attached to', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const wrapper = open();
    await flushPromises();

    await wrapper.findAll('.oq-question')[1].trigger('click');

    expect(wrapper.emitted('open-entry')).toEqual([['e2', 'Alder Street']]);
  });

  it('names every entity a question is attached to, each its own way in', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({
      items: [question('q4', 'Which of them owns the shed?', 'open', [
        { _id: 'e1', title: 'Boiler Room', category: 'Worlds' },
        { _id: 'e9', title: 'Coupling Rod', category: 'Lore & Mechanics' },
      ])],
      nextAfter: null,
    });
    const wrapper = open();
    await flushPromises();

    const chips = wrapper.findAll('.oq-entity');
    expect(chips.map((c) => c.text())).toEqual(['Boiler Room', 'Coupling Rod']);

    await chips[1].trigger('click');
    expect(wrapper.emitted('open-entry')).toEqual([['e9', 'Coupling Rod']]);
  });

  it('says so when a question is attached to no entity at all', async () => {
    // `POST /open-questions` takes an empty `entry_ids`, and the server drops ids outside the
    // workspace — so this row exists, and this panel is the only place it is visible.
    getOpenQuestionPage.mockResolvedValueOnce({
      items: [question('q5', 'Whose idea was the second engine?', 'open', [])],
      nextAfter: null,
    });
    const wrapper = open();
    await flushPromises();

    expect(wrapper.get('.oq-unattached').text()).toMatch(/not attached/i);
    expect(wrapper.find('.oq-entity').exists()).toBe(false);
    // Nothing to open, so the question is text rather than a button.
    await wrapper.get('.oq-question').trigger('click');
    expect(wrapper.emitted('open-entry')).toBeUndefined();
  });
});

describe('OpenQuestionPanel resolve and reopen', () => {
  it('writes status alone and shows what came back', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    setOpenQuestionStatus.mockResolvedValueOnce(question('q1', 'Who stokes the boiler?', 'resolved'));
    const wrapper = open();
    await flushPromises();

    await wrapper.findAll('.oq-status-btn')[0].trigger('click');
    await flushPromises();

    expect(setOpenQuestionStatus).toHaveBeenCalledWith('q1', 'resolved');
    expect(statuses(wrapper)).toEqual(['resolved', 'open']);
    // In place: the other row is untouched and nothing was refetched.
    expect(texts(wrapper)).toHaveLength(2);
    expect(getOpenQuestionPage).toHaveBeenCalledTimes(1);
  });

  it('reopens a resolved question', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({
      items: [question('q7', 'Does the line reach the coast?', 'resolved')], nextAfter: null,
    });
    setOpenQuestionStatus.mockResolvedValueOnce(question('q7', 'Does the line reach the coast?', 'open'));
    const wrapper = open();
    await flushPromises();

    await wrapper.get('.oq-status-btn').trigger('click');
    await flushPromises();

    expect(setOpenQuestionStatus).toHaveBeenCalledWith('q7', 'open');
    expect(statuses(wrapper)).toEqual(['open']);
  });

  /**
   * KOL-182. The write this panel exists for is the one that was not telling the layout: the add
   * and the relink emit `written`, `toggleStatus` did not, so the detail panel under the overlay
   * kept counting a resolved question as open — in every tab but the one that resolved it, the
   * `question:updated` frame had already repainted it.
   *
   * Falsification: drop the emit and these two fail; emit a row of the panel's own making rather
   * than the server's and the payload assertions fail.
   */
  it('tells the layout a question was resolved, so the entity under the overlay repaints', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const resolved = question('q1', 'Who stokes the boiler?', 'resolved');
    setOpenQuestionStatus.mockResolvedValueOnce(resolved);
    const wrapper = open();
    await flushPromises();

    await wrapper.findAll('.oq-status-btn')[0].trigger('click');
    await flushPromises();

    // Frame-shaped, like the add's and the relink's: the row the server answered with, and the
    // bare ids it is linked to. That is what the layout's rule for a frame reads.
    expect(wrapper.emitted('written')).toEqual([[{ question: resolved, entry_ids: ['e1'] }]]);
  });

  it('tells it the same way when a question is reopened', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({
      items: [question('q7', 'Does the line reach the coast?', 'resolved')], nextAfter: null,
    });
    const reopened = question('q7', 'Does the line reach the coast?', 'open', [
      { _id: 'e2', title: 'Alder Street', category: 'Worlds' },
    ]);
    setOpenQuestionStatus.mockResolvedValueOnce(reopened);
    const wrapper = open();
    await flushPromises();

    await wrapper.get('.oq-status-btn').trigger('click');
    await flushPromises();

    expect(wrapper.emitted('written')).toEqual([[{ question: reopened, entry_ids: ['e2'] }]]);
  });

  it('drops a row that the filter on screen no longer matches', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const wrapper = open();
    await flushPromises();
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    await pill(wrapper, 'Open').trigger('click');
    await flushPromises();

    const resolved = question('q1', 'Who stokes the boiler?', 'resolved');
    setOpenQuestionStatus.mockResolvedValueOnce(resolved);
    await wrapper.findAll('.oq-status-btn')[0].trigger('click');
    await flushPromises();

    // An "Open" list is the answer to `?status=open`, and this question is no longer part of it.
    expect(texts(wrapper)).toEqual(['How fast does the train run?']);
    expect(getOpenQuestionPage).toHaveBeenCalledTimes(2);
    // The row leaving this list is not the write failing: the entity under the overlay still has
    // to hear about it (KOL-182).
    expect(wrapper.emitted('written')).toEqual([[{ question: resolved, entry_ids: ['e1'] }]]);
  });

  it('keeps the rows on screen when a write is refused, and says what the server said', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    setOpenQuestionStatus.mockRejectedValueOnce(
      Object.assign(new Error('NOT_WORKSPACE_EDITOR'), { status: 403 }),
    );
    const wrapper = open();
    await flushPromises();

    await wrapper.findAll('.oq-status-btn')[0].trigger('click');
    await flushPromises();

    expect(wrapper.get('.oq-error').text()).toContain('NOT_WORKSPACE_EDITOR');
    // Above the list, not instead of it: the row is where the retry is.
    expect(texts(wrapper)).toHaveLength(2);
    expect(statuses(wrapper)).toEqual(['open', 'open']);
    // And the layout is told nothing: nothing landed, so there is nothing to repaint (KOL-182).
    expect(wrapper.emitted('written')).toBeUndefined();
  });

  it('gives a viewer no resolve control at all', async () => {
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    const wrapper = open({ canWrite: false });
    await flushPromises();

    // The status is still readable — that is the point of the list — but there is nothing to
    // press: `PUT /open-questions/:id` is refused for a viewer with 403 NOT_WORKSPACE_EDITOR.
    expect(statuses(wrapper)).toEqual(['open', 'open']);
    expect(wrapper.find('.oq-status-btn').exists()).toBe(false);
    // And the rows still open their entities: nothing that reads is gated.
    await wrapper.findAll('.oq-question')[0].trigger('click');
    expect(wrapper.emitted('open-entry')).toEqual([['e1', 'Boiler Room']]);
  });
});

/**
 * The three `question:*` frames (KOL-116), handed in by the layout. The payload carries the row
 * *and* the bare ids it links to, which is exactly enough to move the list without a request —
 * and a refetch here would be a walk of the whole collection per frame.
 */
describe('OpenQuestionPanel live frames', () => {
  const panel = async (items = PAGE_1, props = {}) => {
    getOpenQuestionPage.mockResolvedValueOnce({ items, nextAfter: null });
    const wrapper = open(props);
    await flushPromises();
    getOpenQuestionPage.mockClear();
    return wrapper;
  };

  it('moves a row on question:updated, with no refetch', async () => {
    const wrapper = await panel();

    wrapper.vm.applyFrame('question:updated', {
      question: { _id: 'q1', question: 'Who stokes the boiler, exactly?', status: 'resolved' },
      entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(texts(wrapper)).toEqual(['Who stokes the boiler, exactly?', 'How fast does the train run?']);
    expect(statuses(wrapper)).toEqual(['resolved', 'open']);
    // The frame's `entry_ids` are bare ids; the entity is named from the list the layout holds.
    expect(wrapper.findAll('.oq-entity')[0].text()).toBe('Boiler Room');
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
  });

  it('removes a row on question:deleted, with no refetch', async () => {
    const wrapper = await panel();

    wrapper.vm.applyFrame('question:deleted', {
      questionId: 'q2',
      question: { _id: 'q2', question: 'How fast does the train run?', status: 'open' },
      entry_ids: [],
    });
    await wrapper.vm.$nextTick();

    expect(texts(wrapper)).toEqual(['Who stokes the boiler?']);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
  });

  it('puts a question created elsewhere at the top, where the route would have it', async () => {
    const wrapper = await panel();

    wrapper.vm.applyFrame('question:created', {
      question: { _id: 'q9', question: 'And who signs for the coal?', status: 'open' },
      entry_ids: ['e9'],
    });
    await wrapper.vm.$nextTick();

    // Newest first: `_id` descending is this route's sort, and a new `_id` is the largest.
    expect(texts(wrapper)[0]).toBe('And who signs for the coal?');
    expect(wrapper.findAll('.oq-row')).toHaveLength(3);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
  });

  it('applies a frame against the filter on screen: a resolve leaves an Open list', async () => {
    const wrapper = await panel();
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    await pill(wrapper, 'Open').trigger('click');
    await flushPromises();
    getOpenQuestionPage.mockClear();

    wrapper.vm.applyFrame('question:updated', {
      question: { _id: 'q1', question: 'Who stokes the boiler?', status: 'resolved' },
      entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(texts(wrapper)).toEqual(['How fast does the train run?']);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
  });

  it('and a reopen elsewhere joins it', async () => {
    const wrapper = await panel([question('q2', 'How fast does the train run?')]);
    getOpenQuestionPage.mockResolvedValueOnce({ items: [question('q2', 'How fast does the train run?')], nextAfter: null });
    await pill(wrapper, 'Open').trigger('click');
    await flushPromises();
    getOpenQuestionPage.mockClear();

    wrapper.vm.applyFrame('question:updated', {
      question: { _id: 'q7', question: 'Does the line reach the coast?', status: 'open' },
      entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(texts(wrapper)).toEqual(['Does the line reach the coast?', 'How fast does the train run?']);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
  });

  it('ignores a frame about a question outside the filter it does not hold', async () => {
    const wrapper = await panel();
    getOpenQuestionPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null });
    await pill(wrapper, 'Open').trigger('click');
    await flushPromises();

    wrapper.vm.applyFrame('question:updated', {
      question: { _id: 'q7', question: 'Does the line reach the coast?', status: 'resolved' },
      entry_ids: ['e1'],
    });
    wrapper.vm.applyFrame('question:deleted', { questionId: 'q7', entry_ids: [] });
    await wrapper.vm.$nextTick();

    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
  });

  it('names an entity the sidebar has not loaded rather than dropping the way in to it', async () => {
    const wrapper = await panel(PAGE_1, { entities: [] });

    wrapper.vm.applyFrame('question:created', {
      question: { _id: 'q9', question: 'And who signs for the coal?', status: 'open' },
      entry_ids: ['e-unknown'],
    });
    await wrapper.vm.$nextTick();

    const chip = wrapper.findAll('.oq-entity')[0];
    expect(chip.text()).toBe('An entity');
    await chip.trigger('click');
    expect(wrapper.emitted('open-entry')).toEqual([['e-unknown', 'An entity']]);
  });
});

/**
 * Asking a question from the list of what is unanswered, and moving one (KOL-173).
 *
 * Until this, a question's entity links were **write-once**, fixed by whichever entity happened to
 * be open when it was asked: `createOpenQuestion` was called from one entity's header with that
 * entity's id, and `setOpenQuestionEntries` had no caller anywhere under `client/src`. So "the
 * graph does not know X" could only be recorded from inside one entity, a question about two
 * entities could name one, and a question the generator attached to the wrong entity could never
 * be moved. The route had taken `{ question, entry_ids }` and synced the back-links on both sides
 * the whole time.
 *
 * What is pinned here is the part no server test can see:
 *
 *   The row that goes on the list is **the one the server answered with**. `entry_ids` outside the
 *   workspace are dropped silently rather than stored, so the response is the only honest account
 *   of what was linked — rendering the request would show a link that does not exist.
 *
 *   A question **attached to nothing is refused in the form**, before the request. The route would
 *   take it; the row it made would be readable from this one list and nowhere else.
 *
 *   A refused write **leaves the form as it was**, with the server's own sentence beside it: what
 *   has to be fixed is in the form, and the question should not have to be typed again.
 *
 *   Neither write **refetches**. The list already holds the answer.
 *
 * Falsification: insert the typed row instead of the answered one and the dropped-id cases fail;
 * send the add with no entity and the refusal case fails on the request it made; clear the form in
 * the `catch` and the refused cases fail on the text they no longer hold.
 */
describe('OpenQuestionPanel asking a question', () => {
  const ready = async (items = PAGE_1, props = {}) => {
    getOpenQuestionPage.mockResolvedValueOnce({ items, nextAfter: null });
    const wrapper = open(props);
    await flushPromises();
    getOpenQuestionPage.mockClear();
    return wrapper;
  };

  it('posts the trimmed question with the ids picked, and lists the row that came back', async () => {
    const wrapper = await ready();
    // `POST` answers the document it created — `entry_ids` unpopulated, bare ids.
    createOpenQuestion.mockResolvedValueOnce({
      _id: 'q10', question: 'Who owns the shed?', status: 'open', entry_ids: ['e9'],
    });

    await addText(wrapper).setValue('  Who owns the shed?  ');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Coupling');
    await addForm(wrapper).trigger('submit');
    await flushPromises();

    expect(createOpenQuestion).toHaveBeenCalledWith({
      question: 'Who owns the shed?', entry_ids: ['e9'],
    });
    // Newest first, so it goes where the route would have it, and its entity is named from the
    // list the layout holds — the answer's ids are bare.
    expect(texts(wrapper)[0]).toBe('Who owns the shed?');
    expect(chipsOf(rowAt(wrapper, 0))).toEqual(['Coupling Rod']);
    expect(wrapper.findAll('.oq-row')).toHaveLength(3);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();

    // The form is empty again, both halves of it.
    expect(addText(wrapper).element.value).toBe('');
    expect(chosenIn(wrapper.get('.oq-add-picker'))).toEqual([]);
  });

  it('lists what the server said was linked, not what was picked', async () => {
    const wrapper = await ready();
    // Two picked; the server kept one. An id outside the workspace is dropped rather than stored,
    // and there is nothing in the refusal to say so — the answer is the only account there is.
    createOpenQuestion.mockResolvedValueOnce({
      _id: 'q10', question: 'Which of them owns the shed?', status: 'open', entry_ids: ['e1'],
    });

    await addText(wrapper).setValue('Which of them owns the shed?');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Boiler');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Coupling');
    expect(chosenIn(wrapper.get('.oq-add-picker'))).toEqual(['Boiler Room', 'Coupling Rod']);

    await addForm(wrapper).trigger('submit');
    await flushPromises();

    expect(createOpenQuestion.mock.calls[0][0].entry_ids).toEqual(['e1', 'e9']);
    expect(chipsOf(rowAt(wrapper, 0))).toEqual(['Boiler Room']);
  });

  it('refuses a question attached to nothing, in the form, before any request', async () => {
    const wrapper = await ready();

    await addText(wrapper).setValue('Whose idea was the second engine?');
    await addForm(wrapper).trigger('submit');
    await flushPromises();

    expect(createOpenQuestion).not.toHaveBeenCalled();
    expect(wrapper.get('.oq-add .oq-form-error').text()).toMatch(/at least one entity/i);
    // The typed question is still there, so naming an entity is all that is left to do.
    expect(addText(wrapper).element.value).toBe('Whose idea was the second engine?');
    expect(wrapper.findAll('.oq-row')).toHaveLength(2);
  });

  it('keeps the question and the entity picked when the write is refused, and says what the server said', async () => {
    const wrapper = await ready();
    createOpenQuestion.mockRejectedValueOnce(
      Object.assign(new Error('NOT_WORKSPACE_EDITOR'), { status: 403 }),
    );

    await addText(wrapper).setValue('Who owns the shed?');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Coupling');
    await addForm(wrapper).trigger('submit');
    await flushPromises();

    expect(wrapper.get('.oq-add .oq-form-error').text()).toContain('NOT_WORKSPACE_EDITOR');
    expect(addText(wrapper).element.value).toBe('Who owns the shed?');
    expect(chosenIn(wrapper.get('.oq-add-picker'))).toEqual(['Coupling Rod']);
    // Nothing was listed, and the questions that were there are untouched.
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
  });

  it('tells the layout, so the entity under the overlay repaints', async () => {
    const wrapper = await ready();
    const created = { _id: 'q10', question: 'Who owns the shed?', status: 'open', entry_ids: ['e9'] };
    createOpenQuestion.mockResolvedValueOnce(created);

    await addText(wrapper).setValue('Who owns the shed?');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Coupling');
    await addForm(wrapper).trigger('submit');
    await flushPromises();

    // Frame-shaped, because the layout's rule for a frame is the rule here: the server leaves this
    // tab out of its own `question:*` frames, so nothing else would say the entity on screen has
    // just gained a question.
    expect(wrapper.emitted('written')).toEqual([[{ question: created, entry_ids: ['e9'] }]]);
  });

  it('keeps a question asked mid-walk on the list when the next page lands', async () => {
    let releasePage2;
    getOpenQuestionPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: 'q2' })
      .mockReturnValueOnce(new Promise((resolve) => { releasePage2 = resolve; }));
    createOpenQuestion.mockResolvedValueOnce({
      _id: 'q10', question: 'Who owns the shed?', status: 'open', entry_ids: ['e9'],
    });

    const wrapper = open();
    await flushPromises();

    await addText(wrapper).setValue('Who owns the shed?');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Coupling');
    await addForm(wrapper).trigger('submit');
    await flushPromises();
    expect(texts(wrapper)[0]).toBe('Who owns the shed?');

    // The page was fetched before the question existed, so it cannot carry it — and a walk that
    // painted over it would leave an add that looks like it failed.
    releasePage2({ items: PAGE_2, nextAfter: null });
    await flushPromises();

    expect(texts(wrapper)).toEqual([
      'Who owns the shed?',
      'Who stokes the boiler?',
      'How fast does the train run?',
      'Where does the northern line end?',
    ]);
  });

  it('gives a viewer no form at all', async () => {
    const wrapper = await ready(PAGE_1, { canWrite: false });

    expect(wrapper.find('form.oq-add').exists()).toBe(false);
    expect(wrapper.find('.entity-picker-input').exists()).toBe(false);
  });
});

/**
 * Moving a question already asked (KOL-173) — the other half of the same gap. `PUT` syncs the
 * back-links on both ends, so this is the only way a question attached to the wrong entity, or to
 * one of the two it is about, is ever corrected.
 *
 * Falsification: seed the picker from nothing and the first case fails on the entity it does not
 * hold; apply `relinkSelection` instead of the answer and the dropped-id case fails; close the
 * picker in the `catch` and the refused case fails.
 */
describe('OpenQuestionPanel relinking a question', () => {
  const ready = async (items = PAGE_1, props = {}) => {
    getOpenQuestionPage.mockResolvedValueOnce({ items, nextAfter: null });
    const wrapper = open(props);
    await flushPromises();
    getOpenQuestionPage.mockClear();
    return wrapper;
  };

  /** Opens the picker on a row, seeded with the entities that row names. */
  const openPicker = async (wrapper, i) => {
    await wrapper.findAll('button[title="Change entities"]')[i].trigger('click');
    return wrapper.get('.oq-relink-picker');
  };

  it('replaces a question’s entities with the ones the server answered with', async () => {
    const wrapper = await ready();
    const moved = question('q1', 'Who stokes the boiler?', 'open', [
      { _id: 'e9', title: 'Coupling Rod', category: 'Lore & Mechanics' },
    ]);
    setOpenQuestionEntries.mockResolvedValueOnce(moved);

    const picker = await openPicker(wrapper, 0);
    // Seeded with what it is linked to now, which is what makes this a *move* rather than a write
    // over whatever the reader happens to name.
    expect(chosenIn(picker)).toEqual(['Boiler Room']);

    await picker.get('.entity-picker-drop').trigger('click');
    await pickEntity(picker, 'Coupling');
    await wrapper.get('form.oq-relink-form').trigger('submit');
    await flushPromises();

    expect(setOpenQuestionEntries).toHaveBeenCalledWith('q1', ['e9']);
    expect(chipsOf(rowAt(wrapper, 0))).toEqual(['Coupling Rod']);
    expect(wrapper.find('.oq-relink-form').exists()).toBe(false);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
    // Both ends are stale in the detail panel underneath: one lost it, the other gained it.
    expect(wrapper.emitted('written')).toEqual([[{ question: moved, entry_ids: ['e9'] }]]);
  });

  it('adds a second entity to a question that belongs to two', async () => {
    const wrapper = await ready();
    setOpenQuestionEntries.mockResolvedValueOnce(question('q1', 'Who stokes the boiler?', 'open', [
      { _id: 'e1', title: 'Boiler Room', category: 'Worlds' },
      { _id: 'e9', title: 'Coupling Rod', category: 'Lore & Mechanics' },
    ]));

    const picker = await openPicker(wrapper, 0);
    await pickEntity(picker, 'Coupling');
    await wrapper.get('form.oq-relink-form').trigger('submit');
    await flushPromises();

    expect(setOpenQuestionEntries).toHaveBeenCalledWith('q1', ['e1', 'e9']);
    expect(chipsOf(rowAt(wrapper, 0))).toEqual(['Boiler Room', 'Coupling Rod']);
  });

  it('refuses to unlink a question from everything, before any request', async () => {
    const wrapper = await ready();

    const picker = await openPicker(wrapper, 0);
    await picker.get('.entity-picker-drop').trigger('click');
    await wrapper.get('form.oq-relink-form').trigger('submit');
    await flushPromises();

    expect(setOpenQuestionEntries).not.toHaveBeenCalled();
    expect(wrapper.get('.oq-relink-form .oq-form-error').text()).toMatch(/at least one entity/i);
    expect(wrapper.find('.oq-relink-form').exists()).toBe(true);
  });

  it('keeps the picker open with what was chosen when the write is refused', async () => {
    const wrapper = await ready();
    setOpenQuestionEntries.mockRejectedValueOnce(
      Object.assign(new Error('Cast to ObjectId failed'), { status: 400 }),
    );

    const picker = await openPicker(wrapper, 0);
    await pickEntity(picker, 'Coupling');
    await wrapper.get('form.oq-relink-form').trigger('submit');
    await flushPromises();

    expect(wrapper.get('.oq-relink-form .oq-form-error').text()).toContain('Cast to ObjectId failed');
    expect(chosenIn(wrapper.get('.oq-relink-picker'))).toEqual(['Boiler Room', 'Coupling Rod']);
    // The row keeps the links it has until a write lands, and the other row is untouched.
    expect(chipsOf(rowAt(wrapper, 1))).toEqual(['Alder Street']);
    expect(wrapper.emitted('written')).toBeUndefined();
  });

  it('closes a picker open on a row a frame has just taken off the list', async () => {
    const wrapper = await ready();
    await openPicker(wrapper, 0);

    wrapper.vm.applyFrame('question:deleted', { questionId: 'q1', entry_ids: ['e1'] });
    await wrapper.vm.$nextTick();

    // There is nothing left to write those entities to.
    expect(wrapper.find('.oq-relink-form').exists()).toBe(false);
    expect(texts(wrapper)).toEqual(['How fast does the train run?']);
  });

  it('gives a viewer no way to move a question', async () => {
    const wrapper = await ready(PAGE_1, { canWrite: false });

    expect(wrapper.find('button[title="Change entities"]').exists()).toBe(false);
    // The links are still readable, and still a way in to the entity.
    expect(chipsOf(rowAt(wrapper, 0))).toEqual(['Boiler Room']);
  });
});

/**
 * Rewriting and deleting a question from the list that reads it (KOL-186).
 *
 * The entity header had both verbs; this panel had neither, although `renameOpenQuestion` and
 * `deleteOpenQuestion` were written and the routes answered. So a typo in a question asked *from
 * this panel* was fixed by hunting down an entity it happened to be attached to, a question asked
 * by mistake could be resolved but never removed from the screen that asked it, and a question
 * attached to nothing — reachable from this list and nowhere else in the product — could be
 * neither.
 *
 * What is pinned here is what no server test can see:
 *
 *   The row shows **what came back**, not what was typed. This panel's rule for its other writes,
 *   and the server is the one that decides: it could normalize or refuse the text.
 *
 *   A refused edit **keeps the typed text in the open editor** (KOL-156). An editor wrongly left
 *   open costs a click on Cancel; one wrongly closed costs everything typed into it.
 *
 *   The ✕ **asks**. `DELETE /open-questions/:id` is permanent — no ChangeLog, no rollback route —
 *   so a mis-click destroys the question outright.
 *
 *   Both writes **name their source** at the light tier: a row that changed or vanished leaves no
 *   other trace, because this collection keeps no history anywhere.
 *
 * Falsification: render `editText` instead of the answer and the first case fails; close the editor
 * in the `catch` and the refused case fails on the text it no longer holds; delete straight from
 * the ✕ and the confirmation cases fail on the request they did not ask about; leave the deleted id
 * in `localInserts` and the mid-walk case fails when the next page paints it back.
 */
describe('OpenQuestionPanel rewriting a question', () => {
  const ready = async (items = PAGE_1, props = {}) => {
    getOpenQuestionPage.mockResolvedValueOnce({ items, nextAfter: null });
    const wrapper = open(props);
    await flushPromises();
    getOpenQuestionPage.mockClear();
    return wrapper;
  };

  /** Opens the editor on a row, the way a reader does. */
  const openEditor = async (wrapper, i) => {
    await wrapper.findAll('button[title="Edit question"]')[i].trigger('click');
    return wrapper.get('.oq-edit-text');
  };

  const editor = (wrapper) => wrapper.get('.oq-edit-text');
  const submitEdit = (wrapper) => wrapper.get('form.oq-edit-form').trigger('submit');
  const cancelEdit = (wrapper) => wrapper.findAll('.oq-edit-form .oq-btn')[0].trigger('click');

  it('sends the trimmed text alone and lists the question the server answered with', async () => {
    const wrapper = await ready();
    // Not the text that was typed: `PUT` answers the stored document, and only that is the question.
    const saved = question('q1', 'Who stokes the boiler, exactly?');
    renameOpenQuestion.mockResolvedValueOnce(saved);

    const field = await openEditor(wrapper, 0);
    // Seeded with what the row says now, so a rewrite is an edit and not a retype.
    expect(field.element.value).toBe('Who stokes the boiler?');

    await field.setValue('  who stokes the boiler?  ');
    await submitEdit(wrapper);
    await flushPromises();

    // `question` alone — a body built from the row would carry a status somebody else may own.
    expect(renameOpenQuestion).toHaveBeenCalledWith('q1', 'who stokes the boiler?');
    expect(texts(wrapper)).toEqual(['Who stokes the boiler, exactly?', 'How fast does the train run?']);
    expect(wrapper.find('.oq-edit-form').exists()).toBe(false);
    // In place: the other row is untouched and nothing was refetched.
    expect(chipsOf(rowAt(wrapper, 0))).toEqual(['Boiler Room']);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
    // And the entity under the overlay is still rendering the text this write replaced.
    expect(wrapper.emitted('written')).toEqual([[{ question: saved, entry_ids: ['e1'] }]]);
  });

  it('keeps the typed text in the open editor when the write is refused', async () => {
    const wrapper = await ready();
    renameOpenQuestion.mockRejectedValueOnce(
      Object.assign(new Error('NOT_WORKSPACE_EDITOR'), { status: 403 }),
    );

    const field = await openEditor(wrapper, 0);
    await field.setValue('Who stokes it, then?');
    await submitEdit(wrapper);
    await flushPromises();

    // Beside the editor it was refused in: what has to be fixed is in the editor.
    expect(wrapper.get('.oq-edit-form .oq-form-error').text()).toContain('NOT_WORKSPACE_EDITOR');
    expect(editor(wrapper).element.value).toBe('Who stokes it, then?');
    // Nothing landed, so the layout is told nothing and the row keeps the text the server has.
    expect(wrapper.emitted('written')).toBeUndefined();
    await cancelEdit(wrapper);
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
  });

  it('writes nothing when the text is unchanged', async () => {
    const wrapper = await ready();

    const field = await openEditor(wrapper, 0);
    await field.setValue('  Who stokes the boiler?  ');
    await submitEdit(wrapper);
    await flushPromises();

    // A `PUT` would answer 200 and broadcast `question:updated` to every other tab, saying a
    // question changed when nothing did.
    expect(renameOpenQuestion).not.toHaveBeenCalled();
    expect(wrapper.find('.oq-edit-form').exists()).toBe(false);
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
    expect(wrapper.emitted('written')).toBeUndefined();
  });

  it('refuses to empty a question’s text', async () => {
    const wrapper = await ready();

    const field = await openEditor(wrapper, 0);
    await field.setValue('   ');
    await submitEdit(wrapper);
    await flushPromises();

    expect(renameOpenQuestion).not.toHaveBeenCalled();
    // The editor stays open: an empty question is not a question, and nothing was written.
    expect(wrapper.find('.oq-edit-form').exists()).toBe(true);
  });

  it('is mutually exclusive with an open picker and an armed ✕: one write at a time', async () => {
    const wrapper = await ready();

    // The picker replaces that row's whole control line, so its own pencil is already out of
    // reach — the editor that opens below is on the *other* row, and the picker closes anyway.
    await wrapper.findAll('button[title="Change entities"]')[0].trigger('click');
    expect(wrapper.find('.oq-relink-form').exists()).toBe(true);

    await openEditor(wrapper, 0);
    expect(wrapper.find('.oq-relink-form').exists()).toBe(false);

    // The edited row's controls are gone while its editor is open, so Cancel is the way back. The
    // row that had the picker is whole again.
    expect(rowAt(wrapper, 1).find('button[title="Edit question"]').exists()).toBe(false);
    expect(rowAt(wrapper, 1).find('button[title="Change entities"]').exists()).toBe(false);
    expect(rowAt(wrapper, 0).find('button[title="Change entities"]').exists()).toBe(true);

    await cancelEdit(wrapper);
    expect(rowAt(wrapper, 1).find('button[title="Change entities"]').exists()).toBe(true);

    // And an armed ✕ goes the same way: rewriting a question is not deleting it.
    await wrapper.findAll('button[title="Delete question"]')[0].trigger('click');
    expect(wrapper.find('.oq-confirm').exists()).toBe(true);
    await wrapper.findAll('button[title="Edit question"]')[0].trigger('click');
    expect(wrapper.find('.oq-confirm').exists()).toBe(false);
    expect(deleteOpenQuestion).not.toHaveBeenCalled();
  });

  it('closes an editor open on a row a frame has just taken off the list', async () => {
    const wrapper = await ready();
    await openEditor(wrapper, 0);

    wrapper.vm.applyFrame('question:deleted', { questionId: 'q1', entry_ids: ['e1'] });
    await wrapper.vm.$nextTick();

    // There is no question left to `PUT` that text to.
    expect(wrapper.find('.oq-edit-form').exists()).toBe(false);
    expect(texts(wrapper)).toEqual(['How fast does the train run?']);
  });

  it('gives a viewer no pencil at all', async () => {
    const wrapper = await ready(PAGE_1, { canWrite: false });

    // `PUT /open-questions/:id` is refused for a viewer with 403 NOT_WORKSPACE_EDITOR.
    expect(wrapper.find('button[title="Edit question"]').exists()).toBe(false);
    expect(wrapper.find('.oq-edit-text').exists()).toBe(false);
    // The question is still readable, and still a way in to its entity.
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
  });

  it('says what it rewrote, and where that came from, at the light tier', async () => {
    const wrapper = await ready();
    renameOpenQuestion.mockResolvedValueOnce(question('q1', 'Who stokes the boiler, exactly?'));
    localStorage.setItem('OPEN_QUESTION_PANEL_LOG_LEVEL', 'light');
    const logged = [];
    vi.spyOn(console, 'log').mockImplementation((line) => logged.push(line));

    const field = await openEditor(wrapper, 0);
    await field.setValue('Who stokes the boiler, exactly?');
    await submitEdit(wrapper);
    await flushPromises();

    const line = logged.find((l) => l.includes('updated q1'));
    expect(line).toContain('[questionPanel:light]');
    // Both sides of the rewrite, because nothing else keeps either: no ChangeLog, no rollback.
    expect(line).toContain('"Who stokes the boiler?" → "Who stokes the boiler, exactly?"');
    expect(line).toContain('(source: the pencil on that row)');
  });
});

describe('OpenQuestionPanel deleting a question', () => {
  const ready = async (items = PAGE_1, props = {}) => {
    getOpenQuestionPage.mockResolvedValueOnce({ items, nextAfter: null });
    const wrapper = open(props);
    await flushPromises();
    getOpenQuestionPage.mockClear();
    return wrapper;
  };

  const askDelete = (wrapper, i) => wrapper.findAll('button[title="Delete question"]')[i].trigger('click');
  const choice = (wrapper, label) => wrapper.findAll('.oq-row .oq-btn').find((b) => b.text().startsWith(label));

  it('asks before it deletes, and deletes nothing when the choice is dismissed', async () => {
    const wrapper = await ready();

    await askDelete(wrapper, 0);

    // The ✕ asks; it does not delete. This collection writes no ChangeLog and has no rollback
    // route, so a mis-click would destroy the question outright.
    expect(deleteOpenQuestion).not.toHaveBeenCalled();
    expect(wrapper.get('.oq-confirm').text()).toMatch(/permanently/i);
    // Inline, so the question is still on screen beside the choice.
    expect(texts(wrapper)[0]).toBe('Who stokes the boiler?');

    await choice(wrapper, 'Keep').trigger('click');

    expect(deleteOpenQuestion).not.toHaveBeenCalled();
    expect(wrapper.find('.oq-confirm').exists()).toBe(false);
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
    expect(wrapper.emitted('written')).toBeUndefined();
  });

  it('drops the row on a confirmed delete and tells the layout the question is gone', async () => {
    const wrapper = await ready();
    deleteOpenQuestion.mockResolvedValueOnce(null);

    await askDelete(wrapper, 0);
    await choice(wrapper, 'Delete').trigger('click');
    await flushPromises();

    expect(deleteOpenQuestion).toHaveBeenCalledWith('q1');
    expect(texts(wrapper)).toEqual(['How fast does the train run?']);
    expect(getOpenQuestionPage).not.toHaveBeenCalled();
    // Shaped like the `question:deleted` frame every *other* tab is getting (KOL-116): the id, the
    // row as it was, and the entities whose panels just lost it — 204 carries nothing to render.
    expect(wrapper.emitted('written')).toEqual([[{
      questionId: 'q1',
      question: { _id: 'q1', question: 'Who stokes the boiler?', status: 'open' },
      entry_ids: ['e1'],
    }]]);
  });

  it('keeps the row and the choice when the delete is refused', async () => {
    const wrapper = await ready();
    deleteOpenQuestion.mockRejectedValueOnce(
      Object.assign(new Error('NOT_WORKSPACE_EDITOR'), { status: 403 }),
    );

    await askDelete(wrapper, 0);
    await choice(wrapper, 'Delete').trigger('click');
    await flushPromises();

    expect(wrapper.get('.oq-error').text()).toContain('NOT_WORKSPACE_EDITOR');
    // The retry is still one click away, and no other row has quietly become armed.
    expect(wrapper.findAll('.oq-confirm')).toHaveLength(1);
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);
    expect(wrapper.emitted('written')).toBeUndefined();
  });

  it('keeps a question deleted mid-walk off the list when the next page lands', async () => {
    let releasePage2;
    getOpenQuestionPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: 'q2' })
      .mockReturnValueOnce(new Promise((resolve) => { releasePage2 = resolve; }));
    createOpenQuestion.mockResolvedValueOnce({
      _id: 'q10', question: 'Who owns the shed?', status: 'open', entry_ids: ['e9'],
    });
    deleteOpenQuestion.mockResolvedValueOnce(null);

    const wrapper = open();
    await flushPromises();

    // Asked here, so it is held outside the walk's own accumulator — and deleting it has to clear
    // it from there too, or the next page that lands paints it back.
    await addText(wrapper).setValue('Who owns the shed?');
    await pickEntity(wrapper.get('.oq-add-picker'), 'Coupling');
    await addForm(wrapper).trigger('submit');
    await flushPromises();
    expect(texts(wrapper)[0]).toBe('Who owns the shed?');

    await askDelete(wrapper, 0);
    await choice(wrapper, 'Delete').trigger('click');
    await flushPromises();
    expect(texts(wrapper)).toEqual(['Who stokes the boiler?', 'How fast does the train run?']);

    releasePage2({ items: PAGE_2, nextAfter: null });
    await flushPromises();

    expect(texts(wrapper)).toEqual([
      'Who stokes the boiler?',
      'How fast does the train run?',
      'Where does the northern line end?',
    ]);
  });

  it('gives a viewer no ✕ at all', async () => {
    const wrapper = await ready(PAGE_1, { canWrite: false });

    // `DELETE /open-questions/:id` is refused for a viewer with 403 NOT_WORKSPACE_EDITOR.
    expect(wrapper.find('button[title="Delete question"]').exists()).toBe(false);
    expect(wrapper.find('.oq-confirm').exists()).toBe(false);
  });

  it('names the question it destroyed, and where that came from, at the light tier', async () => {
    const wrapper = await ready();
    deleteOpenQuestion.mockResolvedValueOnce(null);
    localStorage.setItem('OPEN_QUESTION_PANEL_LOG_LEVEL', 'light');
    const logged = [];
    vi.spyOn(console, 'log').mockImplementation((line) => logged.push(line));

    await askDelete(wrapper, 0);
    await choice(wrapper, 'Delete').trigger('click');
    await flushPromises();

    const line = logged.find((l) => l.includes('deleted q1'));
    expect(line).toContain('[questionPanel:light]');
    // The whole question, because after this there is nowhere left that holds it.
    expect(line).toContain('"Who stokes the boiler?"');
    expect(line).toContain('(source: the confirmed Delete on that row)');
  });
});
