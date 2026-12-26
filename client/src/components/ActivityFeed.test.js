/**
 * The "Activity" group in Settings (KOL-163), over the real client API module. fetch is stubbed
 * rather than api/activity.js mocked, so what is pinned here is the route the group calls — method,
 * path and query string — and what it does with the answers. The server's own rules (the ordering,
 * the cursor, the projection without snapshots, the tenancy, the filters) are in
 * server/tests/http/activity.test.js; where the group sits in Settings is in WikiLayout.test.js.
 *
 * What these cases pin, and why each is here rather than taken on trust:
 *
 *   A row says who, what, which entity and when. `actorLabel` is the only name the trail has —
 *   `actorId` is an id — and a generated write's label reads "… via Generator", which is exactly
 *   the row a reader is looking for and the one a summary built from `changeType` alone would lose.
 *   `changes` has no names for blocks, only orders, so blocks are counted and fields are named.
 *
 *   A generated row names its producer and its draft. That back-reference is the difference
 *   between "an agent changed this" and "this agent run, which somebody approved, changed this",
 *   and it is the product's whole positioning.
 *
 *   A row opens its entity — unless the trail says that entity is gone, which a `deleted` row is
 *   not the only sign of: the `created` and `updated` rows of a deleted entity are the same dead
 *   end, and used to be buttons (KOL-175). The rule is the newest loaded row per entity, so an
 *   entity deleted and restored is openable again, and the `deleted` row stays text either way —
 *   it sits one group above the Recently deleted list that does put it back.
 *
 *   `Load older changes` sends the previous page's `nextAfter` verbatim and appends, so nothing is
 *   served twice across the boundary and the cursor cannot be re-sent once it is spent.
 *
 *   The horizon is stated, both before the first page lands and from whatever the server says on
 *   it — an empty feed in a quiet workspace and an empty feed in an old one are otherwise the same
 *   screen. Since KOL-019 the server's answer is the workspace's own retention and may be `null`,
 *   which is a different sentence rather than a missing number.
 *
 *   The light-tier line about unopenable rows counts the page it names and no more (KOL-179), while
 *   still *deciding* on the whole feed — the delete that kills a row is above it, so it can sit on
 *   an earlier page. The two scopes are easy to collapse into one and the collapse is invisible
 *   until a second page lands, which is why each half has a case of its own here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ActivityFeed from './ActivityFeed.vue';
import { ACTIVITY_HORIZON_DAYS } from '../api/activity.js';

const BOILER_UPDATE = {
  _id: 'log-boiler', entityId: 'ent-boiler', entityTitle: 'Boiler Room',
  changeType: 'updated', actorLabel: 'rider@example.test', actorType: 'user',
  changes: { fieldsChanged: ['summary'], blocksAdded: [{ type: 'text', order: 0 }], blocksUpdated: [], blocksDeleted: [] },
  createdAt: '2026-11-28T09:30:00.000Z',
};
/**
 * A second delete, so a page can leave the rows of more than one entity dead. Newer than the
 * `updated` row above, as a delete above the rows it kills always is.
 */
const BOILER_DELETE = {
  _id: 'log-boiler-delete', entityId: 'ent-boiler', entityTitle: 'Boiler Room',
  changeType: 'deleted', actorLabel: 'owner@example.test', actorType: 'user',
  changes: { fieldsChanged: [], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  createdAt: '2026-11-29T09:00:00.000Z',
};
const COUPLING_CREATE = {
  _id: 'log-coupling', entityId: 'ent-coupling', entityTitle: 'Coupling Rod',
  changeType: 'created', actorLabel: 'rider@example.test via AI', actorType: 'mcp',
  changes: { fieldsChanged: [], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  createdAt: '2026-11-27T11:00:00.000Z',
};
const SIGNAL_DELETE = {
  _id: 'log-signal', entityId: 'ent-signal', entityTitle: 'Signal Box',
  changeType: 'deleted', actorLabel: 'owner@example.test', actorType: 'user',
  changes: { fieldsChanged: [], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  createdAt: '2026-11-26T08:00:00.000Z',
};
/**
 * The rows the delete above kills (KOL-175). The trail keeps every change an entity ever had,
 * so the entity `SIGNAL_DELETE` removed also has the `created` row that made it — and that row
 * named a live entity when it was written and names a 404 now.
 */
const SIGNAL_CREATE = {
  _id: 'log-signal-create', entityId: 'ent-signal', entityTitle: 'Signal Box',
  changeType: 'created', actorLabel: 'owner@example.test', actorType: 'user',
  changes: { fieldsChanged: [], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  createdAt: '2026-11-20T08:00:00.000Z',
};
/** A restore recreates the entity at its original id and records this, newer than the delete. */
const SIGNAL_RESTORED = {
  _id: 'log-signal-restore', entityId: 'ent-signal', entityTitle: 'Signal Box',
  changeType: 'created', actorLabel: 'owner@example.test', actorType: 'user',
  changes: { fieldsChanged: [], blocksAdded: [], blocksUpdated: [], blocksDeleted: [] },
  createdAt: '2026-11-29T08:00:00.000Z',
};
const STOKER_GENERATED = {
  _id: 'log-stoker', entityId: 'ent-stoker', entityTitle: 'The Night Stoker',
  changeType: 'updated', actorLabel: 'rider@example.test via Generator', actorType: 'generator',
  origin: { kind: 'draft', draftId: '6b0ddd51d9195d9ad4365752', itemId: 'item-1', producer: 'braindump' },
  changes: { fieldsChanged: ['tags'], blocksAdded: [], blocksUpdated: [{ type: 'text', order: 1 }], blocksDeleted: [{ type: 'quote', order: 2 }] },
  createdAt: '2026-11-25T14:00:00.000Z',
};

const when = (iso) => new Date(iso).toLocaleString();

/** `{ 'GET /activity?<query>': () => [status, body] }`, answered by the stubbed fetch. */
let routes;
/** Every request made, as `'METHOD /path?query'`. */
let calls;

beforeEach(() => {
  localStorage.setItem('ACTIVITY_LOG_LEVEL', 'off');
  calls = [];
  routes = {};
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const parsed = new URL(url, 'http://localhost');
    const key = `${init.method ?? 'GET'} ${parsed.pathname}${parsed.search}`;
    calls.push(key);
    if (!routes[key]) throw new Error(`unexpected request: ${key} (known: ${Object.keys(routes).join(' | ')})`);
    const [status, body] = routes[key]();
    return { ok: status >= 200 && status < 300, status, statusText: '', json: async () => body };
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const button = (wrapper, text) => {
  const found = wrapper.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no "${text}" button; have ${wrapper.findAll('button').map((b) => b.text()).join(' | ')}`);
  return found;
};

const titles = (wrapper) =>
  wrapper.findAll('.activity-item').map((li) => li.find('.activity-entity').exists()
    ? li.get('.activity-entity').text()
    : li.get('.activity-entity-gone').text());

/** The light tier on, and console.log captured — how every case that reads the log is driven. */
function lightLogSpy() {
  localStorage.setItem('ACTIVITY_LOG_LEVEL', 'light');
  return vi.spyOn(console, 'log').mockImplementation(() => {});
}

/** Just the lines about rows left unopenable, newest call last. */
const goneLines = (spy) =>
  spy.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('are not openable'));

/**
 * The first page, with `nextAfter` and `horizonDays` as the server sends them.
 * `horizonDays: null` is a real answer since KOL-019 — the workspace keeps its
 * whole history — so it is passed through rather than defaulted away.
 */
async function mountFeed(items, { nextAfter = null, horizonDays = 30 } = {}) {
  routes['GET /activity?limit=50'] = () => [200, { items, nextAfter, horizonDays }];
  const wrapper = mount(ActivityFeed);
  await flushPromises();
  return wrapper;
}

describe('ActivityFeed', () => {
  it('asks for one page of the workspace trail and lists it in the order it was served', async () => {
    const wrapper = await mountFeed([BOILER_UPDATE, COUPLING_CREATE, SIGNAL_DELETE]);

    expect(calls).toEqual(['GET /activity?limit=50']);
    expect(titles(wrapper)).toEqual(['Boiler Room', 'Coupling Rod', 'Signal Box']);
  });

  it('names the actor, what changed and when on each row', async () => {
    const wrapper = await mountFeed([BOILER_UPDATE, COUPLING_CREATE]);
    const [first, second] = wrapper.findAll('.activity-item');

    // Fields by name, blocks by count: `changes` records a block's order, which is
    // nothing a reader can act on.
    expect(first.get('.activity-what').text()).toBe('Changed summary, 1 block added');
    expect(first.get('.activity-meta').text()).toContain('rider@example.test');
    expect(first.get('.activity-meta').text()).toContain(when(BOILER_UPDATE.createdAt));

    expect(second.get('.activity-what').text()).toBe('Created');
    // The label is the only name the trail has, and for an MCP write it is the
    // one that says a human's account was used by an AI client.
    expect(second.get('.activity-meta').text()).toContain('rider@example.test via AI');
    expect(second.get('.activity-actor-type').text()).toBe('mcp');
  });

  it('a generated row says which producer and which draft it came from', async () => {
    const wrapper = await mountFeed([STOKER_GENERATED]);
    const row = wrapper.get('.activity-item');

    expect(row.get('.activity-what').text()).toBe('Changed tags, 1 block edited, 1 block removed');
    const origin = row.get('.activity-origin').text();
    expect(origin).toContain('braindump');
    // Shortened, not truncated away: both ends of the id, so a reader can match it.
    expect(origin).toContain('6b0ddd');
    expect(origin).toContain('5752');
    expect(row.get('.activity-actor-type').text()).toBe('generator');
  });

  it('a row opens its entity', async () => {
    const wrapper = await mountFeed([BOILER_UPDATE, COUPLING_CREATE]);

    await button(wrapper, 'Coupling Rod').trigger('click');

    expect(wrapper.emitted('open')).toEqual([['ent-coupling', 'Coupling Rod']]);
  });

  it('a deleted row names its entity without offering to open one that is gone', async () => {
    const wrapper = await mountFeed([SIGNAL_DELETE]);
    const row = wrapper.get('.activity-item');

    expect(row.get('.activity-what').text()).toBe('Deleted');
    expect(row.get('.activity-entity-gone').text()).toBe('Signal Box');
    expect(row.find('.activity-entity').exists()).toBe(false);
    expect(wrapper.emitted('open')).toBeUndefined();
  });

  it('does not offer to open an entity a later change deleted, whichever row names it', async () => {
    // The bug KOL-175 names: only the `deleted` row was a dead end, so the `created` row of the
    // same entity stayed a button — and pressing it opened a panel titled "Signal Box" over
    // whatever entity was on screen before, because the 404 went nowhere.
    const wrapper = await mountFeed([BOILER_UPDATE, SIGNAL_DELETE, SIGNAL_CREATE]);

    expect(titles(wrapper)).toEqual(['Boiler Room', 'Signal Box', 'Signal Box']);
    // Both Signal Box rows are text; the entity that is still there is still a button.
    expect(wrapper.findAll('.activity-entity').map((b) => b.text())).toEqual(['Boiler Room']);
    const created = wrapper.findAll('.activity-item')[2];
    expect(created.get('.activity-what').text()).toBe('Created');
    expect(created.get('.activity-entity-gone').attributes('title')).toMatch(/deleted since this change/i);
  });

  it('a delete read on an earlier page settles the rows a later page brings', async () => {
    // The feed is a newest-first prefix of the trail, so a delete is always *above* the rows it
    // kills: the page that carries them cannot arrive without it. Nothing is refetched to know it.
    const wrapper = await mountFeed([SIGNAL_DELETE], { nextAfter: 'log-signal' });
    routes['GET /activity?limit=50&after=log-signal'] = () =>
      [200, { items: [SIGNAL_CREATE], nextAfter: null, horizonDays: 30 }];

    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    expect(titles(wrapper)).toEqual(['Signal Box', 'Signal Box']);
    expect(wrapper.findAll('.activity-entity')).toHaveLength(0);
    expect(wrapper.emitted('open')).toBeUndefined();
  });

  it('opens an entity that was deleted and put back, because the newest row says it is there', async () => {
    // A restore recreates the entity at its original id (POST /entities/:id/rollback/:logId), so
    // the delete in the middle of the trail is not the last word on whether there is anything to
    // open. The `deleted` row itself still offers nothing: Recently deleted is what put it back.
    const wrapper = await mountFeed([SIGNAL_RESTORED, SIGNAL_DELETE, SIGNAL_CREATE]);

    expect(wrapper.findAll('.activity-entity')).toHaveLength(2);
    const [restored, deleted, created] = wrapper.findAll('.activity-item');
    expect(deleted.find('.activity-entity').exists()).toBe(false);
    expect(restored.get('.activity-entity').text()).toBe('Signal Box');
    expect(created.get('.activity-entity').text()).toBe('Signal Box');

    await restored.get('.activity-entity').trigger('click');
    expect(wrapper.emitted('open')).toEqual([['ent-signal', 'Signal Box']]);
  });

  it('says at the light tier which delete left rows unopenable', async () => {
    localStorage.setItem('ACTIVITY_LOG_LEVEL', 'light');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await mountFeed([SIGNAL_DELETE, SIGNAL_CREATE]);

    const lines = spy.mock.calls.map((c) => c.join(' '));
    expect(lines.some((l) => l.includes('[activity:light]')
      && l.includes('1 row(s) are not openable')
      && l.includes('ent-signal')
      && l.includes('the first page'))).toBe(true);
    spy.mockRestore();
  });

  it('counts the rows the first page itself left unopenable, naming every entity behind them', async () => {
    const spy = lightLogSpy();

    // Two deletes, each with one earlier row of the same entity below it.
    await mountFeed([BOILER_DELETE, SIGNAL_DELETE, BOILER_UPDATE, SIGNAL_CREATE]);

    const lines = goneLines(spy);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('2 row(s) are not openable');
    expect(lines[0]).toContain('the first page');
    expect(lines[0]).toContain('ent-boiler');
    expect(lines[0]).toContain('ent-signal');
    spy.mockRestore();
  });

  it('says nothing about a page that left no row of its own unopenable', async () => {
    const spy = lightLogSpy();
    const wrapper = await mountFeed([SIGNAL_DELETE, SIGNAL_CREATE], { nextAfter: 'log-signal-create' });
    // The first page's own line, which is not the one under test.
    expect(goneLines(spy)).toHaveLength(1);
    spy.mockClear();

    routes['GET /activity?limit=50&after=log-signal-create'] = () =>
      [200, { items: [BOILER_UPDATE, COUPLING_CREATE], nextAfter: null, horizonDays: 30 }];
    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    // Before KOL-179 this page was handed the first page's dead row and blamed for it.
    expect(goneLines(spy)).toEqual([]);
    // And what is on screen is untouched: the gone rows are text, the live ones buttons.
    expect(titles(wrapper)).toEqual(['Signal Box', 'Signal Box', 'Boiler Room', 'Coupling Rod']);
    expect(wrapper.findAll('.activity-entity').map((b) => b.text())).toEqual(['Boiler Room', 'Coupling Rod']);
    spy.mockRestore();
  });

  it('counts only the second page\u2019s own dead rows, and names only the entity behind them', async () => {
    const spy = lightLogSpy();
    const wrapper = await mountFeed([BOILER_DELETE, SIGNAL_DELETE, BOILER_UPDATE], { nextAfter: 'log-boiler' });
    expect(goneLines(spy)[0]).toContain('1 row(s) are not openable');
    spy.mockClear();

    routes['GET /activity?limit=50&after=log-boiler'] = () =>
      [200, { items: [SIGNAL_CREATE], nextAfter: null, horizonDays: 30 }];
    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    const lines = goneLines(spy);
    expect(lines).toHaveLength(1);
    // One row, not the two the feed now holds, and the entity whose row arrived here.
    expect(lines[0]).toContain('1 row(s) are not openable');
    expect(lines[0]).toContain('Load older changes, after log-boiler');
    expect(lines[0]).toContain('ent-signal');
    expect(lines[0]).not.toContain('ent-boiler');
    // Both entities are still gone, whatever the line says about this page.
    expect(titles(wrapper)).toEqual(['Boiler Room', 'Signal Box', 'Boiler Room', 'Signal Box']);
    expect(wrapper.findAll('.activity-entity')).toHaveLength(0);
    spy.mockRestore();
  });

  it('counts a row a delete from an earlier page settles, because the decision is the whole feed', async () => {
    const spy = lightLogSpy();
    const wrapper = await mountFeed([SIGNAL_DELETE], { nextAfter: 'log-signal' });
    // A `deleted` row is not a row this line reports: it says "Deleted" itself.
    expect(goneLines(spy)).toEqual([]);
    spy.mockClear();

    routes['GET /activity?limit=50&after=log-signal'] = () =>
      [200, { items: [SIGNAL_CREATE], nextAfter: null, horizonDays: 30 }];
    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    // Narrowing the count to the page must not narrow the decision: the delete that killed this
    // row came with the page before, and the row is still dead and still worth a line.
    const lines = goneLines(spy);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('1 row(s) are not openable');
    expect(lines[0]).toContain('ent-signal');
    expect(lines[0]).toContain('after log-signal');
    expect(wrapper.findAll('.activity-entity')).toHaveLength(0);
    spy.mockRestore();
  });

  it('loads older changes on the cursor the page came with, appending and repeating nothing', async () => {
    const wrapper = await mountFeed([BOILER_UPDATE, COUPLING_CREATE], { nextAfter: 'log-coupling' });
    routes['GET /activity?limit=50&after=log-coupling'] = () =>
      [200, { items: [SIGNAL_DELETE, STOKER_GENERATED], nextAfter: null, horizonDays: 30 }];

    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    expect(calls).toEqual(['GET /activity?limit=50', 'GET /activity?limit=50&after=log-coupling']);
    expect(titles(wrapper)).toEqual(['Boiler Room', 'Coupling Rod', 'Signal Box', 'The Night Stoker']);
    expect(new Set(titles(wrapper)).size).toBe(4);
    // The cursor is spent: the server said there is no next page, so the control goes.
    expect(wrapper.findAll('button').map((b) => b.text())).not.toContain('Load older changes');
  });

  it('offers nothing to load when the first page is the whole trail', async () => {
    const wrapper = await mountFeed([BOILER_UPDATE], { nextAfter: null });

    expect(wrapper.findAll('button').map((b) => b.text())).not.toContain('Load older changes');
  });

  it('says the trail is empty rather than showing a bare panel', async () => {
    const wrapper = await mountFeed([]);

    expect(wrapper.findAll('.activity-item')).toHaveLength(0);
    expect(wrapper.text()).toContain('Nothing has changed here in the last 30 days');
  });

  it('states the horizon the server reports, not a number of its own', async () => {
    const wrapper = await mountFeed([], { horizonDays: 7 });

    expect(wrapper.text()).toContain('The trail reaches back 7 days');
    // And the module's constant is what it says before any page has landed.
    expect(ACTIVITY_HORIZON_DAYS).toBe(30);
  });

  // KOL-019: retention is per workspace and `null` means it keeps everything.
  // null is an answer, not a missing field, so a workspace that lifted the
  // limit must not be told its trail reaches back 30 days — the opposite of
  // what it set.
  it('says nothing expires when the workspace keeps its whole history', async () => {
    const wrapper = await mountFeed([], { horizonDays: null });

    expect(wrapper.text()).toContain('keeps its whole history');
    expect(wrapper.text()).not.toContain('reaches back');
  });

  it('says nothing expires on an empty feed too, rather than naming a window', async () => {
    const wrapper = await mountFeed([], { horizonDays: null });

    expect(wrapper.text()).toContain('Nothing has changed here yet');
    expect(wrapper.text()).not.toContain('in the last');
  });

  it('a failed load says so instead of looking like an empty workspace', async () => {
    routes['GET /activity?limit=50'] = () => [500, { error: 'nope' }];
    const wrapper = mount(ActivityFeed);
    await flushPromises();

    expect(wrapper.get('.activity-error').text()).toBe('Could not load what changed in this workspace.');
    expect(wrapper.text()).not.toContain('Nothing has changed here');
  });

  it('an expired session says to sign in again, on the page as well as the first load', async () => {
    const wrapper = await mountFeed([BOILER_UPDATE], { nextAfter: 'log-boiler' });
    routes['GET /activity?limit=50&after=log-boiler'] = () => [401, { error: 'Unauthorized' }];

    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    expect(wrapper.get('.activity-error').text()).toContain('session has expired');
    // The rows already read stay on screen: the failure is the next page's.
    expect(titles(wrapper)).toEqual(['Boiler Room']);
  });

  it('logs every page at the light tier, naming the cursor and where it came from', async () => {
    localStorage.setItem('ACTIVITY_LOG_LEVEL', 'light');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const wrapper = await mountFeed([BOILER_UPDATE], { nextAfter: 'log-boiler' });
    routes['GET /activity?limit=50&after=log-boiler'] = () => [200, { items: [SIGNAL_DELETE], nextAfter: null, horizonDays: 30 }];
    await button(wrapper, 'Load older changes').trigger('click');
    await flushPromises();

    const lines = spy.mock.calls.map((c) => c.join(' '));
    expect(lines.some((l) => l.includes('[activity:light]') && l.includes('no cursor'))).toBe(true);
    expect(lines.some((l) => l.includes('[activity:light]') && l.includes("after log-boiler") && l.includes("previous page's nextAfter"))).toBe(true);
    spy.mockRestore();
  });
});
