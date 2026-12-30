/**
 * Tag suggestions in the entity editor. fetch is stubbed rather than
 * api/tags.js mocked, so what is pinned here is that the list comes from
 * GET /tags, fetched once when the editor mounts.
 *
 * The field stays a plain comma-separated text input: the suggestions only act
 * on the token after the last comma, and a failed fetch costs the suggestions,
 * never the typing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import EntityEditor from './EntityEditor.vue';
import { MAX_GALLERY_IMAGES } from '../lib/galleryRows.js';

// Server order for GET /tags: sorted, and deliberately mixed-case so a
// case-sensitive match would fail.
const TAGS = ['alpha', 'cache', 'Carriage', 'castle', 'scar'];

let respond;
let calls;

beforeEach(() => {
  localStorage.setItem('TAG_SUGGEST_LOG_LEVEL', 'off');
  localStorage.setItem('GALLERY_LOG_LEVEL', 'off');
  calls = [];
  respond = () => new Response(JSON.stringify(TAGS), { status: 200, headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname}`);
    return respond();
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function openEditor() {
  const wrapper = mount(EntityEditor);
  await flushPromises();
  return wrapper;
}

const tagsInputOf = (wrapper) => wrapper.get('input[role="combobox"]');

/** Types into the tags field the way a user would: focus, then a value. */
async function typeTags(wrapper, value) {
  const input = tagsInputOf(wrapper);
  await input.trigger('focus');
  await input.setValue(value);
  return input;
}

const optionsOf = (wrapper) => wrapper.findAll('[role="option"]').map((o) => o.text());

describe('EntityEditor tag suggestions', () => {
  it('fetches the workspace tags once from GET /tags when the editor mounts', async () => {
    await openEditor();
    expect(calls).toEqual(['GET /tags']);
  });

  it('matches the token after the last comma, prefix matches before substring ones', async () => {
    const wrapper = await openEditor();
    await typeTags(wrapper, 'alpha, ca');

    // cache/Carriage/castle start with "ca"; scar only contains it; alpha is
    // already in the field.
    expect(optionsOf(wrapper)).toEqual(['cache', 'Carriage', 'castle', 'scar']);
    expect(optionsOf(wrapper)).not.toContain('alpha');
  });

  it('leaves out a matching tag that is already in the field', async () => {
    const wrapper = await openEditor();
    await typeTags(wrapper, 'castle, ca');

    expect(optionsOf(wrapper)).toEqual(['cache', 'Carriage', 'scar']);
  });

  it('shows at most 8 tags', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `tag${i}`);
    respond = () => new Response(JSON.stringify(many), { status: 200 });
    const wrapper = await openEditor();
    await typeTags(wrapper, 'tag');

    expect(optionsOf(wrapper)).toHaveLength(8);
  });

  it('replaces the typed token and opens the next one when a suggestion is clicked', async () => {
    const wrapper = await openEditor();
    const input = await typeTags(wrapper, 'alpha, ca');

    const castle = wrapper.findAll('[role="option"]').find((o) => o.text() === 'castle');
    await castle.trigger('mousedown');

    expect(input.element.value).toBe('alpha, castle, ');
    // The finished tags are what the editor saves.
    await wrapper.get('.title-input').setValue('Ravenhold');
    await wrapper.get('.editor-footer .primary').trigger('click');
    expect(wrapper.emitted('saved')[0][0].tags).toEqual(['alpha', 'castle']);
  });

  it('chooses with the arrow keys and Enter, tracking the active option in ARIA', async () => {
    const wrapper = await openEditor();
    const input = await typeTags(wrapper, 'alpha, ca');

    expect(input.attributes('aria-activedescendant')).toBeUndefined();

    await input.trigger('keydown', { key: 'ArrowDown' });   // cache
    await input.trigger('keydown', { key: 'ArrowDown' });   // Carriage
    await input.trigger('keydown', { key: 'ArrowUp' });     // cache

    const active = wrapper.get('[role="option"][aria-selected="true"]');
    expect(active.text()).toBe('cache');
    expect(input.attributes('aria-activedescendant')).toBe(active.attributes('id'));

    await input.trigger('keydown', { key: 'Enter' });
    expect(input.element.value).toBe('alpha, cache, ');
  });

  it('wires the input to the list with the ARIA combobox attributes', async () => {
    const wrapper = await openEditor();
    const input = tagsInputOf(wrapper);

    expect(input.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false);

    await typeTags(wrapper, 'ca');

    const list = wrapper.get('[role="listbox"]');
    expect(input.attributes('aria-expanded')).toBe('true');
    expect(input.attributes('aria-controls')).toBe(list.attributes('id'));
  });

  it('closes the list on Escape without closing the editor, and reopens on an arrow key', async () => {
    const onEscape = vi.fn();
    const Host = {
      components: { EntityEditor },
      setup: () => ({ onEscape }),
      template: '<div @keydown.esc="onEscape"><EntityEditor /></div>',
    };
    const host = mount(Host);
    await flushPromises();

    const input = await typeTags(host, 'alpha, ca');
    expect(host.find('[role="listbox"]').exists()).toBe(true);

    await input.trigger('keydown', { key: 'Escape' });

    expect(host.find('[role="listbox"]').exists()).toBe(false);
    expect(input.attributes('aria-expanded')).toBe('false');
    // The editor is still there, and the key never reached anything that would
    // have closed it.
    expect(host.findComponent(EntityEditor).exists()).toBe(true);
    expect(host.findComponent(EntityEditor).emitted('cancel')).toBeUndefined();
    expect(onEscape).not.toHaveBeenCalled();

    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(host.find('[role="listbox"]').exists()).toBe(true);
  });

  it('offers no suggestions when GET /tags fails, and still saves what was typed', async () => {
    respond = () => new Response('nope', { status: 500 });
    const wrapper = await openEditor();

    await typeTags(wrapper, 'alpha, ca');
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false);
    expect(tagsInputOf(wrapper).attributes('aria-expanded')).toBe('false');

    await wrapper.get('.title-input').setValue('Ravenhold');
    await wrapper.get('.editor-footer .primary').trigger('click');
    expect(wrapper.emitted('saved')[0][0].tags).toEqual(['alpha', 'ca']);
  });
});

/**
 * The editor's gallery case (KOL-142). It was the string "Image hosting coming
 * soon." — the block could be added from the menu and then not filled in, in
 * the editor whose job is filling blocks in. It is now rows of URL + caption.
 *
 * The save-time pruning is as much the point as the rows: a row someone added
 * and left blank would be refused by the server (`url` is required), losing a
 * whole entity's save over an empty row nobody meant to add.
 */
describe('EntityEditor gallery rows', () => {
  const addGalleryBlock = async (wrapper) => {
    await wrapper.get('.add-block-trigger').trigger('click');
    const gallery = wrapper.findAll('.block-type-btn').find((b) => b.text() === 'Gallery');
    await gallery.trigger('click');
    return wrapper;
  };

  const urlInputs = (wrapper) => wrapper.findAll('.gallery-row input[type="url"]');

  it('adds and removes a URL + caption row', async () => {
    const wrapper = await addGalleryBlock(await openEditor());

    // A new gallery block starts with no rows at all — an empty block, not a promise.
    expect(wrapper.findAll('.gallery-row')).toHaveLength(0);
    expect(wrapper.text()).not.toContain('coming soon');

    await wrapper.get('.add-image-btn').trigger('click');
    await wrapper.get('.add-image-btn').trigger('click');
    expect(urlInputs(wrapper)).toHaveLength(2);

    await urlInputs(wrapper)[0].setValue('https://images.example.test/engine.jpg');
    await wrapper.findAll('.gallery-row input:not([type="url"])')[0].setValue('The engine');

    // Remove the second (empty) row; the first keeps what was typed into it.
    await wrapper.findAll('.gallery-row .icon-btn').at(-1).trigger('click');
    expect(urlInputs(wrapper)).toHaveLength(1);
    expect(urlInputs(wrapper)[0].element.value).toBe('https://images.example.test/engine.jpg');

    await wrapper.get('.title-input').setValue('Engine Room');
    await wrapper.get('.editor-footer .primary').trigger('click');

    const saved = wrapper.emitted('saved')[0][0];
    expect(saved.blocks.at(-1)).toMatchObject({
      type: 'gallery',
      data: { images: [{ url: 'https://images.example.test/engine.jpg', caption: 'The engine' }] },
    });
  });

  it('drops a row left blank rather than letting it fail the save', async () => {
    const wrapper = await addGalleryBlock(await openEditor());

    await wrapper.get('.add-image-btn').trigger('click');
    await wrapper.get('.add-image-btn').trigger('click');
    await urlInputs(wrapper)[0].setValue('  https://images.example.test/engine.jpg  ');

    await wrapper.get('.title-input').setValue('Engine Room');
    await wrapper.get('.editor-footer .primary').trigger('click');

    const saved = wrapper.emitted('saved')[0][0];
    expect(saved.blocks.at(-1).data.images).toEqual([
      { url: 'https://images.example.test/engine.jpg', caption: '' },
    ]);
  });

  it('hydrates a gallery block that was stored with no images array', async () => {
    const wrapper = mount(EntityEditor, {
      props: { initial: { title: 'Legacy', category: 'Characters', blocks: [{ type: 'gallery', order: 0, data: {} }] } },
    });
    await flushPromises();

    // v-for over `undefined` would render nothing and lose every row added
    // after it, so the array is created at hydration.
    await wrapper.get('.add-image-btn').trigger('click');
    expect(urlInputs(wrapper)).toHaveLength(1);
  });

  /**
   * KOL-148: the block data came from `{ ...BLOCK_DEFAULTS[type] }`, which
   * copies the *reference* to the gallery default's `images` array — so every
   * gallery block in one editor shared one row list, and hydration shared its
   * rows with the payload it was given. Both of these fail on that version.
   */
  it('keeps two gallery blocks in one entity from sharing their rows', async () => {
    const wrapper = await openEditor();
    await addGalleryBlock(wrapper);
    await addGalleryBlock(wrapper);

    const galleries = wrapper.findAll('.gallery-fields');
    expect(galleries).toHaveLength(2);

    // A row added to the second gallery must not appear in the first.
    await galleries[1].get('.add-image-btn').trigger('click');
    await galleries[1].get('input[type="url"]').setValue('https://images.example.test/second.jpg');
    expect(galleries[0].findAll('.gallery-row')).toHaveLength(0);
    expect(galleries[1].findAll('.gallery-row')).toHaveLength(1);

    await wrapper.get('.title-input').setValue('Two Galleries');
    await wrapper.get('.editor-footer .primary').trigger('click');

    const saved = wrapper.emitted('saved')[0][0];
    const [first, second] = saved.blocks.filter((b) => b.type === 'gallery');
    expect(first.data.images).toEqual([]);
    expect(second.data.images).toEqual([
      { url: 'https://images.example.test/second.jpg', caption: '' },
    ]);
  });

  /**
   * The half KOL-150 named and left: "client-side URL validation that would
   * stop the gallery 400 before it is sent, which is a different item."
   * KOL-201 is that item, and the rules come from `lib/galleryRows.js` — the
   * one copy, shared with the block's own inline editor, so the two row lists
   * cannot state different rules.
   */
  describe('checked before the save is sent (KOL-201)', () => {
    const rowErrors = (wrapper) => wrapper.findAll('[data-test="gallery-row-error"]').map((p) => p.text());

    /** Fills `urls` into fresh rows of the editor's one gallery block. */
    async function typeRows(wrapper, urls) {
      for (const [i, url] of urls.entries()) {
        await wrapper.get('.add-image-btn').trigger('click');
        await urlInputs(wrapper)[i].setValue(url);
      }
      await wrapper.get('.title-input').setValue('Engine Room');
      return wrapper;
    }

    it('refuses a URL with no scheme, naming the row, and emits nothing', async () => {
      const wrapper = await addGalleryBlock(await openEditor());
      await typeRows(wrapper, ['https://images.example.test/engine.jpg', 'images.example.test/doomed.jpg']);

      // Nothing is marked wrong before Save: every URL is invalid halfway typed.
      expect(rowErrors(wrapper)).toEqual([]);

      await wrapper.get('.editor-footer .primary').trigger('click');

      // Refused here, so the server never sees it — and the message names the
      // row, which the server's 400 cannot: it names the block.
      expect(wrapper.emitted('saved')).toBeUndefined();
      expect(rowErrors(wrapper)).toHaveLength(1);
      expect(rowErrors(wrapper)[0]).toContain('Image 2');
      expect(rowErrors(wrapper)[0]).toContain('images.example.test/doomed.jpg');
      // Beside the row it names, and counted in the footer, because the row
      // can be far above the fold of the button that refused it.
      expect(wrapper.findAll('.gallery-row-group')[1].find('[data-test="gallery-row-error"]').exists()).toBe(true);
      expect(wrapper.get('[data-test="gallery-save-blocked"]').text()).toContain('One gallery image');

      // And it follows the typing: fixing the named row clears it and saves.
      await urlInputs(wrapper)[1].setValue('https://images.example.test/doomed.jpg');
      expect(rowErrors(wrapper)).toEqual([]);
      expect(wrapper.find('[data-test="gallery-save-blocked"]').exists()).toBe(false);

      await wrapper.get('.editor-footer .primary').trigger('click');
      expect(wrapper.emitted('saved')[0][0].blocks.at(-1).data.images).toEqual([
        { url: 'https://images.example.test/engine.jpg', caption: '' },
        { url: 'https://images.example.test/doomed.jpg', caption: '' },
      ]);
    });

    it('refuses the schemes the server refuses', async () => {
      for (const url of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=']) {
        const wrapper = await addGalleryBlock(await openEditor());
        await typeRows(wrapper, [url]);

        await wrapper.get('.editor-footer .primary').trigger('click');

        expect(wrapper.emitted('saved')).toBeUndefined();
        expect(rowErrors(wrapper)).toHaveLength(1);
        expect(rowErrors(wrapper)[0]).toContain('Image 1');
      }
    });

    it('refuses one row more than a gallery block allows, about the block rather than a row', async () => {
      const wrapper = await addGalleryBlock(await openEditor());
      await typeRows(
        wrapper,
        Array.from({ length: MAX_GALLERY_IMAGES + 1 }, (_, i) => `https://images.example.test/${i}.jpg`),
      );

      await wrapper.get('.editor-footer .primary').trigger('click');

      expect(wrapper.emitted('saved')).toBeUndefined();
      expect(rowErrors(wrapper)).toEqual([]);
      const blockError = wrapper.get('[data-test="gallery-block-error"]').text();
      expect(blockError).toContain(String(MAX_GALLERY_IMAGES + 1));
      expect(blockError).toContain(String(MAX_GALLERY_IMAGES));

      await wrapper.findAll('.gallery-row .icon-btn').at(-1).trigger('click');
      await wrapper.get('.editor-footer .primary').trigger('click');
      expect(wrapper.emitted('saved')[0][0].blocks.at(-1).data.images).toHaveLength(MAX_GALLERY_IMAGES);
    });

    it('refuses a row whose caption is there but whose URL is not, rather than dropping the caption', async () => {
      const wrapper = await addGalleryBlock(await openEditor());
      await wrapper.get('.add-image-btn').trigger('click');
      await wrapper.findAll('.gallery-row input:not([type="url"])')[0].setValue('A caption nobody wants silently deleted');
      await wrapper.get('.title-input').setValue('Engine Room');

      await wrapper.get('.editor-footer .primary').trigger('click');

      expect(wrapper.emitted('saved')).toBeUndefined();
      expect(rowErrors(wrapper)[0]).toContain('Image 1');
      expect(wrapper.findAll('.gallery-row input:not([type="url"])')[0].element.value)
        .toBe('A caption nobody wants silently deleted');
    });

    it('checks every gallery block in the entity, not just the first', async () => {
      const wrapper = await openEditor();
      await addGalleryBlock(wrapper);
      await addGalleryBlock(wrapper);

      const galleries = wrapper.findAll('.gallery-fields');
      await galleries[0].get('.add-image-btn').trigger('click');
      await galleries[0].get('input[type="url"]').setValue('https://images.example.test/fine.jpg');
      await galleries[1].get('.add-image-btn').trigger('click');
      await galleries[1].get('input[type="url"]').setValue('images.example.test/doomed.jpg');
      await wrapper.get('.title-input').setValue('Two Galleries');

      await wrapper.get('.editor-footer .primary').trigger('click');

      expect(wrapper.emitted('saved')).toBeUndefined();
      expect(rowErrors(wrapper)).toHaveLength(1);
      expect(wrapper.findAll('.gallery-fields')[1].find('[data-test="gallery-row-error"]').exists()).toBe(true);
      expect(wrapper.findAll('.gallery-fields')[0].find('[data-test="gallery-row-error"]').exists()).toBe(false);
    });
  });

  it('does not mutate the hydrating payload while rows are edited', async () => {
    // The draft-review screen passes its own draft item in as `initial`;
    // editing rows must not write through to it, since the user may cancel.
    const initial = {
      title: 'Draft',
      category: 'Characters',
      blocks: [{ type: 'gallery', order: 0, data: { images: [{ url: 'https://images.example.test/a.jpg', caption: 'A' }] } }],
    };
    const snapshot = JSON.parse(JSON.stringify(initial));

    const wrapper = mount(EntityEditor, { props: { initial } });
    await flushPromises();

    await urlInputs(wrapper)[0].setValue('https://images.example.test/b.jpg');
    await wrapper.findAll('.gallery-row input:not([type="url"])')[0].setValue('B');
    await wrapper.get('.add-image-btn').trigger('click');
    await wrapper.findAll('.gallery-row .icon-btn').at(-1).trigger('click');

    expect(initial).toEqual(snapshot);
  });
});

/**
 * Keyboard reordering of the editor's block list (KOL-187).
 *
 * The handle here was the same bare `<span class="drag-handle">⠿</span>` the
 * detail panel's was: unfocusable, unnamed and bound to no key, so the order
 * of a new entity's blocks could only be changed with a pointer and nothing
 * announced that a row could be moved at all.
 *
 * This list is local state — the editor writes nothing until "Create entity" —
 * so a move is a splice with no refusal to report, and what the save emits is
 * what the list ended up as.
 *
 * Falsification: make the handle a span again and the name/focus cases fail;
 * drop the focus restore and the run-of-presses case fails on the second
 * press; splice without renumbering on save and the emitted `order` case fails.
 */
describe('EntityEditor keyboard block reordering', () => {
  const threeBlocks = () => ({
    title: 'Ravenhold',
    category: 'Characters',
    blocks: [
      { type: 'text', order: 0, data: { markdown: 'First.' } },
      { type: 'attribute', order: 1, data: { label: 'Gauge', value: '1435 mm' } },
      { type: 'quote', order: 2, data: { text: 'All aboard.', attribution: 'The Conductor' } },
    ],
  });

  const openWithBlocks = async (mountOptions = {}) => {
    const wrapper = mount(EntityEditor, { props: { initial: threeBlocks() }, ...mountOptions });
    await flushPromises();
    return wrapper;
  };

  const handles = (w) => w.findAll('.drag-handle');
  const names = (w) => handles(w).map((h) => h.attributes('aria-label'));
  const onScreen = (w) => w.findAll('.block-type-label').map((l) => l.text());
  const press = (handle, key) => handle.trigger('keydown', { key });
  const liveRegion = (w) => w.get('.reorder-status');

  it('gives every block a focusable handle named for the block and its position', async () => {
    const wrapper = await openWithBlocks();

    for (const handle of handles(wrapper)) {
      expect(handle.element.tagName).toBe('BUTTON');
      expect(handle.attributes('type')).toBe('button');
      expect(handle.attributes('tabindex')).toBeUndefined();
    }
    expect(names(wrapper)).toEqual([
      'Move text block, 1 of 3',
      'Move attribute block, 2 of 3',
      'Move quote block, 3 of 3',
    ]);
  });

  it('moves a block one slot per press, and the save emits the order it ended up in', async () => {
    const wrapper = await openWithBlocks();
    expect(onScreen(wrapper)).toEqual(['Text', 'Attribute', 'Quote']);

    await press(handles(wrapper)[2], 'ArrowUp');
    expect(onScreen(wrapper)).toEqual(['Text', 'Quote', 'Attribute']);
    expect(names(wrapper)).toEqual([
      'Move text block, 1 of 3',
      'Move quote block, 2 of 3',
      'Move attribute block, 3 of 3',
    ]);

    await press(handles(wrapper)[1], 'ArrowUp');
    expect(onScreen(wrapper)).toEqual(['Quote', 'Text', 'Attribute']);

    await wrapper.get('.editor-footer .primary').trigger('click');

    // `order` is renumbered from array position on save, as it is for a drag,
    // and nothing but the order changed.
    const saved = wrapper.emitted('saved')[0][0];
    expect(saved.blocks.map((b) => [b.type, b.order])).toEqual([['quote', 0], ['text', 1], ['attribute', 2]]);
    expect(saved.blocks[1].data).toEqual({ markdown: 'First.' });
  });

  it('leaves focus on the handle, so a run of presses walks the block through the list', async () => {
    const wrapper = await openWithBlocks({ attachTo: document.body });
    const quoteHandle = () => handles(wrapper).find((h) => h.attributes('aria-label').startsWith('Move quote block'));

    quoteHandle().element.focus();
    const pressFocused = async (key) => {
      const pressed = document.activeElement;
      pressed.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      // Standing in for the browser: Vue moves a block by re-inserting the
      // keyed element, and Chrome and Firefox drop focus to the body when a
      // focused element is re-inserted. jsdom does not.
      pressed.blur();
      await flushPromises();
    };

    await pressFocused('ArrowUp');
    expect(onScreen(wrapper)).toEqual(['Text', 'Quote', 'Attribute']);
    expect(document.activeElement).toBe(quoteHandle().element);

    await pressFocused('ArrowUp');
    expect(onScreen(wrapper)).toEqual(['Quote', 'Text', 'Attribute']);
    expect(document.activeElement).toBe(quoteHandle().element);

    wrapper.unmount();
  });

  it('moves nothing for a press at either end of the list', async () => {
    const wrapper = await openWithBlocks();

    await press(handles(wrapper)[0], 'ArrowUp');
    expect(liveRegion(wrapper).text()).toContain('already first');
    await press(handles(wrapper)[2], 'ArrowDown');
    expect(liveRegion(wrapper).text()).toContain('already last');

    expect(onScreen(wrapper)).toEqual(['Text', 'Attribute', 'Quote']);
  });

  it('announces the move in a live region, which is the only thing that reports it', async () => {
    const wrapper = await openWithBlocks();

    const live = liveRegion(wrapper);
    expect(live.attributes('role')).toBe('status');
    expect(live.attributes('aria-live')).toBe('polite');
    expect(live.text()).toBe('');

    await press(handles(wrapper)[2], 'ArrowUp');

    expect(live.text()).toBe('Moved quote block to position 2 of 3.');
  });
});
