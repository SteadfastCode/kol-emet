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
} = vi.hoisted(() => ({
  getOpenQuestionPage: vi.fn(),
  setOpenQuestionStatus: vi.fn(),
  createOpenQuestion: vi.fn(),
  setOpenQuestionEntries: vi.fn(),
}));
vi.mock('../api/openQuestions.js', () => ({
  QUESTION_PAGE_SIZE: 200,
  getOpenQuestionPage,
  setOpenQuestionStatus,
  createOpenQuestion,
  setOpenQuestionEntries,
  getOpenQuestion: vi.fn(),
  renameOpenQuestion: vi.fn(),
  deleteOpenQuestion: vi.fn(),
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
