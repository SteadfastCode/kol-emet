/**
 * The Tags group in Settings (KOL-053), over the real client API module. fetch is stubbed rather
 * than api/tags.js mocked, so what is pinned here is the routes the group calls — method, path and
 * body — and what it does with their answers. Where its list comes from matters too: the counts
 * are derived from the entity list the layout already holds, so there is no request on mount, and
 * a group that quietly added one would fail the "unexpected request" throw below.
 *
 * What `changed` carries is pinned here too (KOL-183): `{ from, to }`, with `to` null for a
 * removal. The layout repairs a tag filter standing on `from` off those two names, so a group
 * that went back to a bare `changed` would leave the sidebar filtering on a tag that is gone.
 *
 * The server's own rules — merging, the changelog trail, the 200-entity bound — are in
 * server/tests/http/tags.test.js. Where the group sits in Settings, and what the layout does with
 * `changed`, are in WikiLayout.test.js.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import TagSettings from './TagSettings.vue';

/** Three entities, so `train` is on two of them and `steam` on one. */
const ENTITIES = [
  { _id: 'a', title: 'The Engine',   tags: ['train', 'steam'] },
  { _id: 'b', title: 'The Caboose',  tags: ['train'] },
  { _id: 'c', title: 'The Conductor', tags: [] },
];

/** `{ 'METHOD /path': (init) => [status, body] }`, answered by the stubbed fetch. */
let routes;
/** Every request made, as `{ key, body }` with key `'METHOD /path'`. */
let calls;

beforeEach(() => {
  localStorage.setItem('TAG_LOG_LEVEL', 'off');
  calls = [];
  routes = {};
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

const button = (wrapper, text, within = wrapper) => {
  const found = within.findAll('button').find((b) => b.text() === text);
  if (!found) throw new Error(`no "${text}" button`);
  return found;
};

/** The item whose tag name is `name`. */
const itemFor = (wrapper, name) => {
  const found = wrapper.findAll('.tag-item').find((li) => li.find('.tag-name').exists() && li.get('.tag-name').text() === name);
  if (!found) throw new Error(`no row for tag "${name}"`);
  return found;
};

describe('TagSettings', () => {
  it('lists every tag in the workspace with the number of entities carrying it, and asks for nothing', () => {
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES } });

    const rows = wrapper.findAll('.tag-item').map((li) => [li.get('.tag-name').text(), li.get('.tag-count').text()]);
    expect(rows).toEqual([['steam', '1 entity'], ['train', '2 entities']]);
    expect(calls).toEqual([]);
  });

  it('renames through PUT /tags/:tag with the new name, then tells the parent to refetch', async () => {
    routes['PUT /tags/train'] = () => [200, { renamed: 2, from: 'train', to: 'rail' }];
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES } });

    await button(wrapper, 'Rename', itemFor(wrapper, 'train')).trigger('click');
    await wrapper.get('.tag-rename input').setValue('rail');
    await wrapper.get('.tag-rename').trigger('submit');
    await flushPromises();

    expect(calls).toEqual([{ key: 'PUT /tags/train', body: JSON.stringify({ to: 'rail' }) }]);
    // `changed` names both ends (KOL-183): the parent repairs a tag filter standing on `from`.
    expect(wrapper.emitted('changed')).toEqual([[{ from: 'train', to: 'rail' }]]);
    // The field closes; the row comes back only when the parent's refetch changes the prop.
    expect(wrapper.find('.tag-rename').exists()).toBe(false);
  });

  it('names the new name even when it is one the workspace already has — a merge is a rename', async () => {
    routes['PUT /tags/steam'] = () => [200, { renamed: 1, from: 'steam', to: 'train' }];
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES } });

    await button(wrapper, 'Rename', itemFor(wrapper, 'steam')).trigger('click');
    await wrapper.get('.tag-rename input').setValue('train');
    await wrapper.get('.tag-rename').trigger('submit');
    await flushPromises();

    // The route adds then pulls, so `steam` ends up merged into `train`; nothing here treats
    // that as a case of its own, and the parent must not either.
    expect(wrapper.emitted('changed')).toEqual([[{ from: 'steam', to: 'train' }]]);
  });

  it('removes through DELETE /tags/:tag, but only after the action is confirmed', async () => {
    routes['DELETE /tags/steam'] = () => [200, { removed: 1, tag: 'steam' }];
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES } });

    await button(wrapper, 'Remove', itemFor(wrapper, 'steam')).trigger('click');
    expect(calls).toEqual([]);           // arming it is not the removal

    await button(wrapper, 'Remove', itemFor(wrapper, 'steam')).trigger('click');
    await flushPromises();

    expect(calls.map((c) => c.key)).toEqual(['DELETE /tags/steam']);
    // A removal has no new name, and says so: null is what tells the parent to clear the filter
    // rather than follow it somewhere (KOL-183).
    expect(wrapper.emitted('changed')).toEqual([[{ from: 'steam', to: null }]]);
  });

  it('shows the server\'s own sentence when a bulk operation is refused, and does not claim a change', async () => {
    routes['DELETE /tags/train'] = () => [413, { error: '"train" is on 201 entities; one tag operation may change at most 200.' }];
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES } });

    await button(wrapper, 'Remove', itemFor(wrapper, 'train')).trigger('click');
    await button(wrapper, 'Remove', itemFor(wrapper, 'train')).trigger('click');
    await flushPromises();

    expect(wrapper.get('.tag-error').text()).toBe('"train" is on 201 entities; one tag operation may change at most 200.');
    expect(wrapper.emitted('changed')).toBeUndefined();
  });

  it('a rename to the same name asks for nothing', async () => {
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES } });

    await button(wrapper, 'Rename', itemFor(wrapper, 'train')).trigger('click');
    await wrapper.get('.tag-rename').trigger('submit');
    await flushPromises();

    expect(calls).toEqual([]);
    expect(wrapper.emitted('changed')).toBeUndefined();
  });

  it('a tag holding a slash addresses its own route, not another one', async () => {
    routes['DELETE /tags/rolling%2Fstock'] = () => [200, { removed: 1, tag: 'rolling/stock' }];
    const wrapper = mount(TagSettings, { props: { entities: [{ _id: 'd', title: 'Yard', tags: ['rolling/stock'] }] } });

    await button(wrapper, 'Remove', itemFor(wrapper, 'rolling/stock')).trigger('click');
    await button(wrapper, 'Remove', itemFor(wrapper, 'rolling/stock')).trigger('click');
    await flushPromises();

    expect(calls.map((c) => c.key)).toEqual(['DELETE /tags/rolling%2Fstock']);
  });
});

/**
 * The role gate (KOL-162). `/tags` is mounted behind `requireWriteRole`, so both writes this group
 * makes — `PUT /tags/:tag` and `DELETE /tags/:tag` — are `403 NOT_WORKSPACE_EDITOR` for a viewer,
 * and until this item the group took no role at all: it offered a rename and a remove on every row
 * and let the refusal do the explaining. The list is a read and stays, counts and all.
 *
 * Falsification: drop any one of the `canWrite` guards and the viewer case finds the control it
 * still renders; default `canWrite` to false and the first case loses both controls.
 */
describe('TagSettings under the role gate', () => {
  const actions = (wrapper) => wrapper.findAll('.tag-actions button').map((b) => b.text());

  it('offers Rename and Remove per row by default, and to an editor or an owner', () => {
    for (const extra of [{}, { canWrite: true }]) {
      const wrapper = mount(TagSettings, { props: { entities: ENTITIES, ...extra } });
      expect(actions(wrapper)).toEqual(['Rename', 'Remove', 'Rename', 'Remove']);
      wrapper.unmount();
    }
  });

  it('offers a viewer no control at all, and still lists every tag with its count', () => {
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES, canWrite: false } });

    expect(wrapper.findAll('button')).toHaveLength(0);
    expect(wrapper.findAll('.tag-item').map((li) => [li.get('.tag-name').text(), li.get('.tag-count').text()]))
      .toEqual([['steam', '1 entity'], ['train', '2 entities']]);
    expect(calls).toEqual([]);
  });

  it('says why the controls are gone, rather than leaving a list that looks broken', () => {
    const wrapper = mount(TagSettings, { props: { entities: ENTITIES, canWrite: false } });

    expect(wrapper.get('.tag-note').text()).toContain('read-only access');
    // And the sentence about what a rename does goes with the rename.
    expect(wrapper.text()).not.toContain('Each change is recorded');
  });
});
