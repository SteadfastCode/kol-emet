/**
 * The drafts list — the generator overlay's first stage (KOL-160), over the real client API
 * module. fetch is stubbed rather than api/drafts.js mocked, so what is pinned here is the routes
 * the list calls — method and path — and what it does with their answers. `GET /drafts`' own rules
 * (newest first, `discarded` excluded, the lazy sweep that ages a stuck `generating` row into
 * `failed`) and `DELETE /drafts/:id`' soft discard are the server's and are unchanged by this item.
 *
 * What this exists to stop coming back: the generating screen promised "the draft will be waiting
 * in your list" and the applied screen "{n} failed. Reopen the draft to see why.", and there was
 * neither a list nor a way back in — `listDrafts` and `discardDraft` were wrapped in
 * `api/drafts.js` and called by nothing.
 *
 * Falsification: re-sort the rows here and the newest-first case fails on the order the route sent;
 * drop the `canWrite` guard and the viewer case finds a Discard; delete the row from the list on a
 * refused discard and the refusal case loses the row it has to report on; offer Review on a
 * `generating` row and that case fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import DraftList from './DraftList.vue';
import DraftReview from './DraftReview.vue';
import GeneratorOverlay from './GeneratorOverlay.vue';

/** The projected shape `GET /drafts` sends: no `items`, no `source.text`. */
const draft = (over = {}) => ({
  _id: 'd1',
  title: 'Tamsin runs the salvage yard out on the Rift Verge.',
  status: 'ready',
  createdAt: '2026-11-20T09:30:00.000Z',
  source: { producer: 'braindump', producerVersion: 'braindump@1', droppedSpans: [] },
  counts: { proposed: 7, accepted: 0, edited: 0, rejected: 0, pending: 7, dropped: 0, applied: 0, failed: 0 },
  diagnostics: { dropReasons: [], parsedVia: ['json'] },
  ...over,
});

const NEWEST = draft({
  _id: 'd-newest', title: 'docker-compose.yml', status: 'ready',
  createdAt: '2026-11-22T14:00:00.000Z',
  source: { producer: 'docker-compose', producerVersion: 'compose@1', droppedSpans: [] },
  counts: { proposed: 4, accepted: 1, edited: 0, rejected: 1, pending: 2, dropped: 1, applied: 0, failed: 0 },
});
const MIDDLE = draft({
  _id: 'd-middle', title: 'The Conductor keeps the key on a chain.', status: 'partially_applied',
  createdAt: '2026-11-21T08:00:00.000Z',
  counts: { proposed: 6, accepted: 2, edited: 1, rejected: 0, pending: 3, dropped: 0, applied: 2, failed: 1 },
});
const OLDEST = draft({ _id: 'd-oldest', createdAt: '2026-11-20T09:30:00.000Z' });

/** `{ 'METHOD /path': (init) => [status, body] }`, answered by the stubbed fetch. */
let routes;
/** Every request made, as `{ key, body }` with key `'METHOD /path'`. */
let calls;

beforeEach(() => {
  // The list logs at the light tier by default; what is asserted here is the rows, not the console.
  // The coverage pane inside the review does too, and the overlay group below mounts it.
  localStorage.setItem('DRAFT_LOG_LEVEL', 'off');
  localStorage.setItem('SOURCE_COVERAGE_LOG_LEVEL', 'off');
  calls = [];
  routes = {};
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`;
    calls.push({ key, body: init.body });
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    const [status, body] = routes[key](init);
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: '',
      json: async () => body,
    };
  }));
});

afterEach(() => {
  localStorage.removeItem('DRAFT_LOG_LEVEL');
  localStorage.removeItem('SOURCE_COVERAGE_LOG_LEVEL');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mountList(listed = [NEWEST, MIDDLE, OLDEST], { canWrite = true } = {}) {
  // A copy per answer: a refused discard marks the row it came from, and the
  // fixtures are shared between cases.
  routes['GET /drafts'] = () => [200, listed.map((d) => ({ ...d }))];
  const wrapper = mount(DraftList, { props: { canWrite } });
  await flushPromises();
  return wrapper;
}

const rows = (wrapper) => wrapper.findAll('.draft-row');
const rowFor = (wrapper, title) => {
  const found = rows(wrapper).find((li) => li.get('.draft-title').text() === title);
  if (!found) throw new Error(`no row titled "${title}"`);
  return found;
};
const button = (within, text) => {
  const found = within.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no "${text}" button`);
  return found;
};
const hasButton = (within, text) => within.findAll('button').some((b) => b.text() === text);

describe('DraftList', () => {
  it('renders a row per draft, in the order GET /drafts sent them, with its counts and status', async () => {
    const wrapper = await mountList();

    expect(calls.map((c) => c.key)).toEqual(['GET /drafts']);
    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual([
      'docker-compose.yml',
      'The Conductor keeps the key on a chain.',
      'Tamsin runs the salvage yard out on the Rift Verge.',
    ]);

    // Newest first is the route's order (`sort({ createdAt: -1 })`), rendered as it arrived.
    const newest = rowFor(wrapper, 'docker-compose.yml');
    expect(newest.get('.draft-meta').text()).toContain(new Date(NEWEST.createdAt).toLocaleString());
    // Source: the filename a producer stored, and which producer read it.
    expect(newest.get('.draft-meta').text()).toContain('docker-compose');
    expect(newest.get('.draft-status').text()).toBe('ready to review');
    expect(newest.get('.draft-counts').text())
      .toBe('4 proposed · 2 still to decide · 1 keeping · 1 skipped · 1 left out');

    const middle = rowFor(wrapper, 'The Conductor keeps the key on a chain.');
    expect(middle.get('.draft-status').text()).toBe('partly added');
    expect(middle.get('.draft-counts').text())
      .toBe('6 proposed · 3 still to decide · 3 keeping · 2 added · 1 failed to add');
    // A braindump names what produced it rather than a file it never had.
    expect(middle.get('.draft-meta').text()).toContain('notes');
  });

  it('opens a row by the id that row carries, and not the one above it', async () => {
    const wrapper = await mountList();

    await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Review').trigger('click');

    expect(wrapper.emitted('open')).toEqual([['d-middle']]);
    // Opening reads nothing itself; DraftReview does, with the id it was handed.
    expect(calls.map((c) => c.key)).toEqual(['GET /drafts']);
  });

  it('discards the row it was pressed on, behind a confirm, and no other', async () => {
    routes['DELETE /drafts/d-middle'] = () => [204, null];
    const wrapper = await mountList();

    // The Discard asks; it does not discard.
    await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Discard').trigger('click');
    expect(calls.map((c) => c.key)).toEqual(['GET /drafts']);
    expect(rowFor(wrapper, 'The Conductor keeps the key on a chain.').get('.draft-confirm').text())
      .toBe('Discard this draft?');

    await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Discard').trigger('click');
    await flushPromises();

    expect(calls.map((c) => c.key)).toEqual(['GET /drafts', 'DELETE /drafts/d-middle']);
    // Dropped from the list, not refetched — and only that one.
    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual([
      'docker-compose.yml',
      'Tamsin runs the salvage yard out on the Rift Verge.',
    ]);
  });

  it('keeps the row when the confirm is declined', async () => {
    const wrapper = await mountList();

    await button(rowFor(wrapper, 'docker-compose.yml'), 'Discard').trigger('click');
    await button(rowFor(wrapper, 'docker-compose.yml'), 'Keep').trigger('click');

    expect(calls.map((c) => c.key)).toEqual(['GET /drafts']);
    expect(rows(wrapper)).toHaveLength(3);
    expect(hasButton(rowFor(wrapper, 'docker-compose.yml'), 'Keep')).toBe(false);
    expect(hasButton(rowFor(wrapper, 'docker-compose.yml'), 'Review')).toBe(true);
  });

  it('leaves a refused discard’s row on screen with the reason beside it', async () => {
    routes['DELETE /drafts/d-newest'] = () => [403, { error: 'Not an editor of this workspace' }];
    const wrapper = await mountList();

    await button(rowFor(wrapper, 'docker-compose.yml'), 'Discard').trigger('click');
    await button(rowFor(wrapper, 'docker-compose.yml'), 'Discard').trigger('click');
    await flushPromises();

    // The row is where the choice that follows a refusal is made, so it stays.
    expect(rows(wrapper)).toHaveLength(3);
    const row = rowFor(wrapper, 'docker-compose.yml');
    expect(row.get('.draft-row-error').text())
      .toBe('You can read this workspace but not change it, so this draft cannot be discarded.');
    expect(row.get('.draft-row-error').attributes('role')).toBe('alert');
    // On that row and no other.
    expect(wrapper.findAll('.draft-row-error')).toHaveLength(1);
    // And it is reviewable still, with the confirmation closed.
    expect(hasButton(row, 'Review')).toBe(true);
    expect(hasButton(row, 'Keep')).toBe(false);
  });

  it('offers no review on a generating row, and no discard either — the run is still paying for itself', async () => {
    const running = draft({ _id: 'd-running', title: 'half a page of notes', status: 'generating', counts: { proposed: 0 } });
    const wrapper = await mountList([running, OLDEST]);

    const row = rowFor(wrapper, 'half a page of notes');
    expect(row.get('.draft-status').text()).toBe('generating');
    expect(hasButton(row, 'Review')).toBe(false);
    expect(hasButton(row, 'View')).toBe(false);
    expect(row.get('.draft-pending').text()).toBe('Still running');
    // A discard sent mid-run would be overwritten by the generation's own save.
    expect(hasButton(row, 'Discard')).toBe(false);
    // The row below it is unaffected.
    expect(hasButton(rowFor(wrapper, OLDEST.title), 'Discard')).toBe(true);
  });

  it('shows a failed row as failed, with its stored sentence and nothing to review', async () => {
    const broken = draft({
      _id: 'd-broken', title: 'a long evening of worldbuilding', status: 'failed',
      counts: { proposed: 0 },
      diagnostics: {
        error: 'Generation did not complete (interrupted or timed out).',
        errorCode: 'GENERATION_INTERRUPTED',
      },
    });
    const wrapper = await mountList([broken]);

    const row = rowFor(wrapper, 'a long evening of worldbuilding');
    expect(row.get('.draft-status').text()).toBe('failed');
    expect(row.get('.draft-why').text()).toBe('Generation did not complete (interrupted or timed out).');
    expect(hasButton(row, 'Review')).toBe(false);
    expect(row.get('.draft-pending').text()).toBe('Nothing to review');
    // A finished row, so it can be cleared away.
    expect(hasButton(row, 'Discard')).toBe(true);
  });

  it('offers View rather than Review on a draft that has already landed', async () => {
    const landed = draft({
      _id: 'd-landed', title: 'openapi.json', status: 'applied',
      counts: { proposed: 3, accepted: 3, pending: 0, applied: 3 },
    });
    const wrapper = await mountList([landed]);

    const row = rowFor(wrapper, 'openapi.json');
    expect(row.get('.draft-status').text()).toBe('added to your wiki');
    await button(row, 'View').trigger('click');
    expect(wrapper.emitted('open')).toEqual([['d-landed']]);
  });

  it('says so, and offers the way out, for a workspace that has never generated', async () => {
    const wrapper = await mountList([]);

    expect(rows(wrapper)).toHaveLength(0);
    expect(wrapper.get('.draft-empty').text())
      .toBe('No drafts yet. Paste or import some notes and the first one will be waiting here.');
    await button(wrapper, 'New draft').trigger('click');
    expect(wrapper.emitted('new-draft')).toHaveLength(1);
  });

  it('offers no discard control at all where canWrite is false, and still lists and opens', async () => {
    const wrapper = await mountList([NEWEST, MIDDLE, OLDEST], { canWrite: false });

    expect(rows(wrapper)).toHaveLength(3);
    expect(wrapper.findAll('button').filter((b) => b.text() === 'Discard')).toHaveLength(0);
    // A viewer is a reader of this workspace, not a locked door: the drafts are still readable.
    await button(rowFor(wrapper, 'docker-compose.yml'), 'Review').trigger('click');
    expect(wrapper.emitted('open')).toEqual([['d-newest']]);
  });

  it('says a failed load failed rather than showing an empty list', async () => {
    routes['GET /drafts'] = () => [500, { error: 'nope' }];
    const wrapper = mount(DraftList);
    await flushPromises();

    expect(wrapper.find('.draft-empty').exists()).toBe(false);
    expect(wrapper.get('.draft-error').text()).toBe('Could not load your drafts.');
  });

  it('names a draft and the row it came from at the light tier', async () => {
    localStorage.setItem('DRAFT_LOG_LEVEL', 'light');
    const lines = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg) => lines.push(String(msg)));
    try {
      routes['DELETE /drafts/d-middle'] = () => [204, null];
      const wrapper = await mountList();

      await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Review').trigger('click');
      const opened = lines.find((l) => l.includes('opening draft'));
      expect(opened).toContain('d-middle');
      expect(opened).toContain('row 2 of 3');
      expect(opened).toContain('Review on');

      lines.length = 0;
      await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Discard').trigger('click');
      await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Discard').trigger('click');
      await flushPromises();
      const discarded = lines.find((l) => l.includes('discarded draft'));
      expect(discarded).toContain('d-middle');
      expect(discarded).toContain('row 2 of 3');

      // The list load itself is above the light tier — one line per open is noise at `light`.
      expect(lines.some((l) => l.includes('draft(s) listed'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * The overlay's own wiring: the list is its first stage, and a row's id is what reaches
 * `DraftReview`. What the review itself does with a draft is pinned in SourceCoverage.test.js;
 * what is pinned here is that the overlay opens on the list rather than on the braindump, and that
 * the id a row supplies — not the one a stream just produced — is the one the review loads.
 */
describe('GeneratorOverlay', () => {
  const ALLOWANCE = {
    grantedMicros: 3_500_000, spentMicros: 0, remainingMicros: 3_500_000,
    exhausted: false, granted: '$3.50', spent: '$0.00', remaining: '$3.50',
  };

  /** The full document `GET /drafts/:id` returns — no items, so the review has nothing to card. */
  const full = (id) => ({
    _id: id, status: 'partially_applied', items: [],
    source: { producer: 'braindump', text: '', droppedSpans: [] },
    counts: { proposed: 0, dropped: 0 },
    diagnostics: { dropReasons: [] },
  });

  async function openOverlay(listed = [NEWEST, MIDDLE, OLDEST]) {
    routes['GET /drafts/quota'] = () => [200, ALLOWANCE];
    routes['GET /drafts'] = () => [200, listed.map((d) => ({ ...d }))];
    const wrapper = mount(GeneratorOverlay);
    await flushPromises();
    return wrapper;
  }

  it('opens on the drafts list, not on the braindump', async () => {
    const wrapper = await openOverlay();

    expect(wrapper.get('.gen-title').text()).toBe('Drafts');
    expect(wrapper.findComponent(DraftList).exists()).toBe(true);
    expect(wrapper.find('textarea').exists()).toBe(false);
    // Nothing to go back to from the list itself.
    expect(wrapper.find('.gen-back').exists()).toBe(false);
  });

  it('opens DraftReview on the id of the row that was pressed, and comes back to the list', async () => {
    routes['GET /drafts/d-middle'] = () => [200, full('d-middle')];
    const wrapper = await openOverlay();

    await button(rowFor(wrapper, 'The Conductor keeps the key on a chain.'), 'Review').trigger('click');
    await flushPromises();

    const review = wrapper.findComponent(DraftReview);
    expect(review.exists()).toBe(true);
    expect(review.props('draftId')).toBe('d-middle');
    expect(calls.map((c) => c.key)).toContain('GET /drafts/d-middle');

    // Back to the list, which refetches because it remounts.
    await wrapper.get('.gen-back').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(DraftReview).exists()).toBe(false);
    expect(rows(wrapper)).toHaveLength(3);
    expect(calls.filter((c) => c.key === 'GET /drafts')).toHaveLength(2);
  });

  it('reaches the braindump from the list, with the allowance line still on it', async () => {
    const wrapper = await openOverlay([]);

    await button(wrapper, 'New draft').trigger('click');
    await flushPromises();

    expect(wrapper.get('.gen-title').text()).toBe('New draft');
    expect(wrapper.find('textarea').exists()).toBe(true);
    // The allowance is read as the overlay opens and still shown where it was.
    expect(wrapper.get('.meter').text()).toContain('$3.50 left');
  });
});
