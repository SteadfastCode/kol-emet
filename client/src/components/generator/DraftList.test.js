/**
 * The drafts list — the generator overlay's first stage (KOL-160), over the real client API
 * module. fetch is stubbed rather than api/drafts.js mocked, so what is pinned here is the routes
 * the list calls — method, path and query — and what it does with their answers. `GET /drafts`' own
 * rules (newest first, `discarded` excluded, the lazy sweep that ages a stuck `generating` row into
 * `failed`, the cursor itself) and `DELETE /drafts/:id`' soft discard are the server's, and are
 * pinned in `server/tests/http/drafts.test.js`.
 *
 * What this exists to stop coming back: the generating screen promised "the draft will be waiting
 * in your list" and the applied screen "{n} failed. Reopen the draft to see why.", and there was
 * neither a list nor a way back in — `listDrafts` and `discardDraft` were wrapped in
 * `api/drafts.js` and called by nothing.
 *
 * And, since KOL-172, that the list is **not a one-page view**. The route served 50 rows and said
 * nothing about the 51st, so a workspace that had generated 51 times could not reach its oldest
 * draft — not to review it, not to finish a half-reviewed one, not to discard it — and nothing on
 * screen said a row was missing. A list built by concatenation can paint only the first page, repeat
 * a row across the boundary or drop one, and every symptom reads as "that draft is not in the
 * workspace", so the pages have to be seen to **add up**: that is what no server test can see.
 *
 * Falsification: re-sort the rows here and the newest-first case fails on the order the route sent;
 * drop the `canWrite` guard and the viewer case finds a Discard; delete the row from the list on a
 * refused discard and the refusal case loses the row it has to report on; offer Review on a
 * `generating` row and that case fails; return only the last page from the walk and the first paging
 * case fails; throw away the rows that arrived when a later page fails and the partial case loses
 * them; drop the notice and a half-walked list is indistinguishable from a complete one.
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
const FOURTH = draft({
  _id: 'd-fourth', title: 'schema.sql', status: 'applied',
  createdAt: '2026-11-19T11:00:00.000Z',
  source: { producer: 'sql-schema', producerVersion: 'sql@1', droppedSpans: [] },
  counts: { proposed: 5, accepted: 5, pending: 0, applied: 5 },
});
const FIFTH = draft({
  _id: 'd-fifth', title: 'the very first evening of notes', status: 'ready',
  createdAt: '2026-11-18T20:15:00.000Z',
});
/** Five rows, newest first — the order the route answers in, across three pages of two. */
const FIVE = [NEWEST, MIDDLE, OLDEST, FOURTH, FIFTH];
const FIVE_TITLES = FIVE.map((d) => d.title);

/**
 * `{ 'METHOD /path': (init, url) => [status, body] }`, answered by the stubbed fetch. A handler may
 * return a promise, so a case can hold a page open and assert what is on screen mid-walk.
 */
let routes;
/** Every request made, as `{ key, search, body }` with key `'METHOD /path'`. */
let calls;

beforeEach(() => {
  // The list logs at the light tier by default; what is asserted here is the rows, not the console.
  // The coverage pane inside the review does too, and the overlay group below mounts it.
  localStorage.setItem('DRAFT_LOG_LEVEL', 'off');
  localStorage.setItem('SOURCE_COVERAGE_LOG_LEVEL', 'off');
  calls = [];
  routes = {};
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const parsed = new URL(url, 'http://localhost');
    const key = `${init.method ?? 'GET'} ${parsed.pathname}`;
    calls.push({ key, search: parsed.search, body: init.body });
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    const [status, body] = await routes[key](init, parsed);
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

/**
 * The route, as a handler: it reads `?limit=` and `?after=` off the request and answers
 * `{ items, nextAfter }` over `listed`, which is the keyset contract rather than a slice count.
 * `pageSize` is the server's own cap — a page is never longer than it, whatever was asked for — so
 * a case forces a multi-page walk by lowering it rather than by listing 51 fixtures.
 *
 * A copy per answer: a refused discard marks the row it came from, and the fixtures are shared
 * between cases.
 */
function pageRoute(listed, { pageSize = 50 } = {}) {
  return (init, url) => {
    const asked = Number(url.searchParams.get('limit'));
    const after = url.searchParams.get('after');
    const size = Math.min(Number.isFinite(asked) && asked > 0 ? asked : listed.length, pageSize);
    const start = after ? listed.findIndex((d) => d._id === after) + 1 : 0;
    const items = listed.slice(start, start + size);
    const nextAfter = items.length && start + items.length < listed.length ? items[items.length - 1]._id : null;
    return [200, { items: items.map((d) => ({ ...d })), nextAfter }];
  };
}

async function mountList(listed = [NEWEST, MIDDLE, OLDEST], { canWrite = true, pageSize = 50 } = {}) {
  routes['GET /drafts'] = pageRoute(listed, { pageSize });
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

/**
 * The walk. A workspace that has generated more than one page's worth is the ordinary case this
 * list could not serve at all: the route stopped at 50 and said nothing about the 51st.
 */
describe('DraftList paging', () => {
  it('ends a three-page walk with every draft listed once, in the order the route sent them', async () => {
    const wrapper = await mountList(FIVE, { pageSize: 2 });

    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES);
    // Nothing repeated across either boundary, which is the symptom that reads as a missing draft.
    expect(rows(wrapper)).toHaveLength(5);

    expect(calls.map((c) => c.key)).toEqual(['GET /drafts', 'GET /drafts', 'GET /drafts']);
    // Page one carries no cursor; each later page sends the previous page's `nextAfter` verbatim —
    // a bare id, which is this route's whole sort key. The limit asked for is the client's page
    // size throughout; what made this a three-page walk is the *server's* cap, which is the only
    // thing that decides how long a page is (`?limit=9999` is clamped, not refused).
    expect(calls.map((c) => c.search)).toEqual([
      '?limit=50',
      '?limit=50&after=d-middle',
      '?limit=50&after=d-fourth',
    ]);
  });

  it('paints the first page while the rest is still arriving, and appends the second at the end', async () => {
    const base = pageRoute(FIVE, { pageSize: 2 });
    let release;
    let page = 0;
    routes['GET /drafts'] = (init, url) => {
      page += 1;
      if (page !== 2) return base(init, url);
      return new Promise((resolve) => { release = resolve; });
    };

    const wrapper = mount(DraftList);
    await flushPromises();

    // Page two has not resolved: this is the list mid-walk — rows, not "Loading drafts…".
    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES.slice(0, 2));
    expect(wrapper.text()).not.toContain('Loading drafts…');
    expect(wrapper.find('.draft-empty').exists()).toBe(false);

    release([200, { items: [OLDEST, FOURTH].map((d) => ({ ...d })), nextAfter: 'd-fourth' }]);
    await flushPromises();

    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES);
    expect(rows(wrapper)).toHaveLength(5);
  });

  it('keeps the drafts that arrived when a later page fails, says so, and finishes on the retry', async () => {
    const base = pageRoute(FIVE, { pageSize: 2 });
    let page = 0;
    const failOn = new Set([2]);
    routes['GET /drafts'] = (init, url) => {
      page += 1;
      if (failOn.has(page)) return [500, { error: 'nope' }];
      return base(init, url);
    };

    const walked = mount(DraftList);
    await flushPromises();

    // The two rows that did arrive are the only way back into a review that was interrupted, so
    // they stay — and the list says it is short, because otherwise it reads as complete.
    expect(rows(walked).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES.slice(0, 2));
    const notice = walked.get('.draft-load-failed').text();
    expect(notice).toContain('Some of this workspace’s drafts could not be loaded.');
    expect(notice).toContain('Showing 2 drafts.');

    failOn.clear();
    await button(walked.get('.draft-load-failed'), 'Retry').trigger('click');
    await flushPromises();

    expect(rows(walked).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES);
    expect(walked.find('.draft-load-failed').exists()).toBe(false);
  });

  it('discards a row only a later page brought, and leaves the rest of the walked list alone', async () => {
    routes['DELETE /drafts/d-fifth'] = () => [204, null];
    const wrapper = await mountList(FIVE, { pageSize: 2 });
    expect(rows(wrapper)).toHaveLength(5);

    await button(rowFor(wrapper, FIFTH.title), 'Discard').trigger('click');
    await button(rowFor(wrapper, FIFTH.title), 'Discard').trigger('click');
    await flushPromises();

    // Dropped from the list rather than re-walked — the server would stop listing it too.
    expect(calls.filter((c) => c.key === 'GET /drafts')).toHaveLength(3);
    expect(calls.at(-1).key).toBe('DELETE /drafts/d-fifth');
    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES.slice(0, 4));
  });

  it('takes the bare array an API from before the cursor answers with', async () => {
    // The client and the API deploy independently (Netlify and Railway), so this build can be
    // talking to an older one. Then the array is the whole answer and there is nothing to page.
    routes['GET /drafts'] = () => [200, FIVE.map((d) => ({ ...d }))];
    const wrapper = mount(DraftList);
    await flushPromises();

    expect(rows(wrapper).map((li) => li.get('.draft-title').text())).toEqual(FIVE_TITLES);
    expect(calls.filter((c) => c.key === 'GET /drafts')).toHaveLength(1);
  });

  it('names each page and a failed one at the tiers that carry them', async () => {
    localStorage.setItem('DRAFT_LOG_LEVEL', 'normal');
    const lines = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg) => lines.push(String(msg)));
    try {
      const base = pageRoute(FIVE, { pageSize: 2 });
      let page = 0;
      routes['GET /drafts'] = (init, url) => {
        page += 1;
        if (page === 3) return [500, { error: 'nope' }];
        return base(init, url);
      };
      mount(DraftList);
      await flushPromises();

      // Every page that landed says what it brought and what it hands out next, so a boundary that
      // drops a row leaves a trace: nothing else about this list survives the session.
      expect(lines.some((l) => l.includes('page 1 brought 2 draft(s), 2 on screen, next d-middle'))).toBe(true);
      expect(lines.some((l) => l.includes('page 2 brought 2 draft(s), 4 on screen, next d-fourth'))).toBe(true);
      // And the failure names the source that asked for the walk, not just the status.
      const failed = lines.find((l) => l.includes('failed on page 3'));
      expect(failed).toContain('4 draft(s) on screen');
      expect(failed).toContain('the list opening');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('DraftList', () => {
  it('renders a row per draft, in the order GET /drafts sent them, with its counts and status', async () => {
    const wrapper = await mountList();

    expect(calls.map((c) => c.key)).toEqual(['GET /drafts']);
    // `?limit=` is what opts into the envelope at all; page one carries no cursor.
    expect(calls[0].search).toBe('?limit=50');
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

    // "No drafts yet" would be a claim about the workspace, and this request cannot make one.
    expect(wrapper.find('.draft-empty').exists()).toBe(false);
    expect(wrapper.get('.draft-error').text()).toBe('Could not load your drafts.');
    // Nothing arrived, so there is nothing to count — and a retry to offer.
    expect(wrapper.get('.draft-load-failed').text()).not.toContain('Showing');
    expect(hasButton(wrapper, 'Retry')).toBe(true);
  });

  it('says so, rather than nothing, when the session expired mid-load', async () => {
    routes['GET /drafts'] = () => [401, { error: 'Unauthorized' }];
    const wrapper = mount(DraftList);
    await flushPromises();

    expect(wrapper.get('.draft-error').text())
      .toBe('Your session has expired. Sign in again to see your drafts.');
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
    routes['GET /drafts'] = pageRoute(listed);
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
