/**
 * The gallery block: its reader (KOL-142) and its inline editor (KOL-201).
 *
 * Before this item `GalleryBlock.vue` was a dashed box reading "Image hosting
 * coming soon." for every gallery, filled or not — the one block type the
 * product accepted a write of and had no reader for at all. What is pinned
 * here is what a reader now gets, and the two attributes that are not
 * cosmetic:
 *
 *   - `referrerpolicy="no-referrer"` on every image. The hosts are
 *     third-party; a Referer would tell each one which wiki page, and so which
 *     workspace, is being read.
 *   - `loading="lazy"`, because a gallery is usually below the fold.
 *
 * Plus the failure case, which is the normal one over time: a URL someone
 * pasted dies, and the block has to say so and name the host rather than leave
 * a browser's broken-image glyph.
 *
 * The scheme check is asserted here as well as on the server (see
 * server/tests/http/galleryBlock.test.js): rows written before that validation
 * existed are still in workspaces, so the reader does not assume its data was
 * validated.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import GalleryBlock from './GalleryBlock.vue';
import {
  MAX_GALLERY_IMAGES,
  MAX_IMAGE_CAPTION_LENGTH,
  MAX_IMAGE_URL_LENGTH,
} from '../../lib/galleryRows.js';

const IMAGES = [
  { url: 'https://images.example.test/engine.jpg', caption: 'The engine, from the coupling' },
  { url: 'http://pictures.example.test/carriage.png', caption: '' },
];

const block = (images) => ({ _id: 'b1', type: 'gallery', order: 0, data: { images } });

const mountBlock = (images) => mount(GalleryBlock, { props: { block: block(images), canEdit: false } });

beforeEach(() => {
  localStorage.setItem('GALLERY_LOG_LEVEL', 'off');
  localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
});
afterEach(() => { localStorage.clear(); });

describe('GalleryBlock', () => {
  it('renders each image with its caption, lazily and without a referrer', () => {
    const wrapper = mountBlock(IMAGES);
    const imgs = wrapper.findAll('img');

    expect(imgs.map((i) => i.attributes('src'))).toEqual([IMAGES[0].url, IMAGES[1].url]);
    for (const img of imgs) {
      expect(img.attributes('referrerpolicy')).toBe('no-referrer');
      expect(img.attributes('loading')).toBe('lazy');
    }

    // Caption-derived alt: the caption is the only description anyone wrote,
    // and with none the alt stays empty (decorative) rather than reading a URL.
    expect(imgs[0].attributes('alt')).toBe(IMAGES[0].caption);
    expect(imgs[1].attributes('alt')).toBe('');

    expect(wrapper.findAll('figcaption').map((c) => c.text())).toEqual([IMAGES[0].caption]);
    expect(wrapper.text()).not.toContain('coming soon');
  });

  it('shows a per-image message naming the host when a load fails, keeping the others', async () => {
    const wrapper = mountBlock(IMAGES);

    await wrapper.findAll('img')[0].trigger('error');

    const failed = wrapper.findAll('[data-test="gallery-failed"]');
    expect(failed).toHaveLength(1);
    expect(failed[0].text()).toContain('images.example.test');
    expect(failed[0].text()).toMatch(/did not load/i);

    // The second image is untouched, and the dead one's caption still reads.
    const imgs = wrapper.findAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0].attributes('src')).toBe(IMAGES[1].url);
    expect(wrapper.findAll('figcaption').map((c) => c.text())).toEqual([IMAGES[0].caption]);
  });

  it('reads an empty gallery as an empty block, not as a promise of image hosting', () => {
    for (const images of [[], undefined, 'not an array']) {
      const wrapper = mountBlock(images);
      expect(wrapper.findAll('img')).toHaveLength(0);
      expect(wrapper.text()).toContain('No images yet');
      expect(wrapper.text()).not.toContain('coming soon');
    }
  });

  it('does not render a row whose url is not an http(s) URL', () => {
    const wrapper = mountBlock([
      { url: 'javascript:alert(1)', caption: 'Looks like a picture' },
      { url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', caption: '' },
      { url: '   ', caption: 'blank' },
      { url: 'not a url', caption: '' },
      IMAGES[0],
    ]);

    expect(wrapper.findAll('img').map((i) => i.attributes('src'))).toEqual([IMAGES[0].url]);
  });
});

/**
 * The gallery's inline editor (KOL-201).
 *
 * This component declared `canEdit` and never read it: it was the one block
 * type with no inline editor, so adding, captioning or dropping an image meant
 * leaving the detail panel for the whole-entity editor, which rewrites the
 * entity's entire `blocks` array. It now opens in place like `TextBlock`,
 * `AttributeBlock`, `QuoteBlock` and `TimelineEventBlock`, with the same
 * `edit-start`/`edit-end` pair (KOL-166) and the same refusal rule (KOL-156).
 *
 * The second half is the one KOL-150 named and deliberately left: a row is
 * checked against the rules the server already states *before* it is sent, so
 * a scheme-less URL no longer costs a round trip and a 400 that names the
 * block rather than the row. The rules themselves are `lib/galleryRows.js`,
 * shared with the whole-entity editor so the two cannot drift.
 *
 * Falsification: drop `edit-start` and `BlockList`'s one-at-a-time case for
 * this block fails; close the editor on a refusal and the refused-save case
 * loses the typed rows; send before checking and the scheme-less case reaches
 * `onSave`.
 */
describe('GalleryBlock inline editor', () => {
  const mountEditable = (images, onSave = vi.fn(async () => true)) => ({
    wrapper: mount(GalleryBlock, { props: { block: block(images), canEdit: true, onSave } }),
    onSave,
  });

  const pencil = (w) => w.find('.block-toolbar .icon-btn');
  const urlInputs = (w) => w.findAll('.gallery-row input[type="url"]');
  const captionInputs = (w) => w.findAll('.gallery-row input:not([type="url"])');
  const rowErrors = (w) => w.findAll('[data-test="gallery-row-error"]').map((p) => p.text());
  const saveButton = (w) => w.get('.block-edit-actions .primary');

  /** Opens the editor and types `rows` into fresh rows after the stored ones. */
  async function typeRows(wrapper, rows) {
    if (!wrapper.find('.block-edit').exists()) await pencil(wrapper).trigger('click');
    const start = urlInputs(wrapper).length;
    for (const [i, row] of rows.entries()) {
      await wrapper.get('.add-image-btn').trigger('click');
      await urlInputs(wrapper)[start + i].setValue(row.url);
      if (row.caption != null) await captionInputs(wrapper)[start + i].setValue(row.caption);
    }
    return wrapper;
  }

  it('offers a pencil when the page can be written, and none when it cannot', () => {
    const { wrapper } = mountEditable(IMAGES);
    expect(pencil(wrapper).exists()).toBe(true);

    // A viewer, or a deleted entity's snapshot (KOL-150): no way in at all.
    expect(mountBlock(IMAGES).find('.block-toolbar .icon-btn').exists()).toBe(false);
  });

  it('opens on the stored rows and arms the lock, and gives it back on Cancel', async () => {
    const { wrapper } = mountEditable(IMAGES);

    await pencil(wrapper).trigger('click');

    expect(wrapper.emitted('edit-start')).toHaveLength(1);
    expect(urlInputs(wrapper).map((i) => i.element.value)).toEqual([IMAGES[0].url, IMAGES[1].url]);
    expect(captionInputs(wrapper).map((i) => i.element.value)).toEqual([IMAGES[0].caption, '']);
    // The pencil is gone while its own editor is open, as on every other block.
    expect(pencil(wrapper).exists()).toBe(false);

    await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');

    expect(wrapper.emitted('edit-end').at(-1)).toEqual(['cancel']);
    expect(wrapper.findAll('img')).toHaveLength(2);
  });

  it('leaves the stored rows alone when the editor is cancelled', async () => {
    const stored = [{ url: IMAGES[0].url, caption: IMAGES[0].caption }];
    const snapshot = JSON.parse(JSON.stringify(stored));
    const wrapper = mount(GalleryBlock, { props: { block: block(stored), canEdit: true, onSave: vi.fn() } });

    await pencil(wrapper).trigger('click');
    await urlInputs(wrapper)[0].setValue('https://images.example.test/other.jpg');
    await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');

    // The draft is this component's own: the block it was handed is untouched,
    // and the reader is back on the stored URL.
    expect(stored).toEqual(snapshot);
    expect(wrapper.get('img').attributes('src')).toBe(IMAGES[0].url);
  });

  it('adds, captions and removes rows, then sends exactly the rows on screen', async () => {
    const { wrapper, onSave } = mountEditable([]);

    await typeRows(wrapper, [
      { url: '  https://images.example.test/engine.jpg  ', caption: ' The engine ' },
      { url: 'https://images.example.test/doomed.jpg' },
      { url: 'http://pictures.example.test/carriage.png', caption: '' },
    ]);
    expect(urlInputs(wrapper)).toHaveLength(3);

    // Drop the middle row; the two either side keep what was typed into them.
    // (A `type="url"` input's own value sanitization has already stripped the
    // padding typed into the first one; the caption, a plain text input, still
    // carries its spaces into the save below.)
    await wrapper.findAll('.gallery-row .icon-btn')[1].trigger('click');
    expect(urlInputs(wrapper).map((i) => i.element.value)).toEqual([
      'https://images.example.test/engine.jpg',
      'http://pictures.example.test/carriage.png',
    ]);
    expect(captionInputs(wrapper).map((i) => i.element.value)).toEqual([' The engine ', '']);

    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      images: [
        { url: 'https://images.example.test/engine.jpg', caption: 'The engine' },
        { url: 'http://pictures.example.test/carriage.png', caption: '' },
      ],
    });
    expect(wrapper.emitted('edit-end').at(-1)).toEqual(['saved']);
    expect(wrapper.findAll('.block-edit')).toHaveLength(0);
  });

  it('drops a row left entirely blank rather than refusing the save over it', async () => {
    const { wrapper, onSave } = mountEditable([]);

    await typeRows(wrapper, [{ url: 'https://images.example.test/engine.jpg' }]);
    await wrapper.get('.add-image-btn').trigger('click');

    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(rowErrors(wrapper)).toEqual([]);
    expect(onSave).toHaveBeenCalledWith({
      images: [{ url: 'https://images.example.test/engine.jpg', caption: '' }],
    });
  });

  it('keeps the editor open with the typed rows when the write is refused', async () => {
    const { wrapper } = mountEditable([], vi.fn(async () => false));

    await typeRows(wrapper, [{ url: 'https://images.example.test/engine.jpg', caption: 'Half a thought' }]);
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    // KOL-156: a refused write leaves the rows — the only copy there is — and
    // therefore does not report the editor as closed.
    expect(wrapper.findAll('.block-edit')).toHaveLength(1);
    expect(urlInputs(wrapper).map((i) => i.element.value)).toEqual(['https://images.example.test/engine.jpg']);
    expect(captionInputs(wrapper).map((i) => i.element.value)).toEqual(['Half a thought']);
    expect(wrapper.emitted('edit-end')).toBeUndefined();
  });

  it('refuses a URL with no scheme in the form, naming the row, and sends nothing', async () => {
    const { wrapper, onSave } = mountEditable([]);

    await typeRows(wrapper, [
      { url: 'https://images.example.test/engine.jpg' },
      { url: 'images.example.test/doomed.jpg' },
    ]);

    // Nothing is marked wrong before Save: every URL is invalid halfway typed.
    expect(rowErrors(wrapper)).toEqual([]);

    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(onSave).not.toHaveBeenCalled();
    expect(rowErrors(wrapper)).toHaveLength(1);
    expect(rowErrors(wrapper)[0]).toContain('Image 2');
    expect(rowErrors(wrapper)[0]).toContain('images.example.test/doomed.jpg');
    expect(rowErrors(wrapper)[0]).toMatch(/https:\/\//);
    // The message is beside the row it names, not above the block.
    expect(wrapper.findAll('.gallery-row-group')[1].find('[data-test="gallery-row-error"]').exists()).toBe(true);
    expect(wrapper.findAll('.block-edit')).toHaveLength(1);

    // And it follows the typing: fixing the row it names clears it.
    await urlInputs(wrapper)[1].setValue('https://images.example.test/doomed.jpg');
    expect(rowErrors(wrapper)).toEqual([]);

    await saveButton(wrapper).trigger('click');
    await flushPromises();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('refuses the schemes the server refuses, parsed rather than pattern-matched', async () => {
    for (const url of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'JavaScript:alert(1)', ' javascript:alert(1) ']) {
      const { wrapper, onSave } = mountEditable([]);
      await typeRows(wrapper, [{ url }]);
      await saveButton(wrapper).trigger('click');
      await flushPromises();

      expect(onSave).not.toHaveBeenCalled();
      expect(rowErrors(wrapper)).toHaveLength(1);
      expect(rowErrors(wrapper)[0]).toContain('Image 1');
    }
  });

  it('refuses a row whose caption is there but whose URL is not, rather than dropping the caption', async () => {
    const { wrapper, onSave } = mountEditable([]);

    await typeRows(wrapper, [{ url: '', caption: 'A caption nobody wants silently deleted' }]);
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(onSave).not.toHaveBeenCalled();
    expect(rowErrors(wrapper)[0]).toContain('Image 1');
    expect(captionInputs(wrapper)[0].element.value).toBe('A caption nobody wants silently deleted');
  });

  it('refuses a caption longer than the server allows, and a URL longer than it allows', async () => {
    const long = (n) => 'x'.repeat(n);

    const captionCase = mountEditable([]);
    await typeRows(captionCase.wrapper, [
      { url: 'https://images.example.test/a.jpg', caption: long(MAX_IMAGE_CAPTION_LENGTH + 1) },
    ]);
    await saveButton(captionCase.wrapper).trigger('click');
    await flushPromises();
    expect(captionCase.onSave).not.toHaveBeenCalled();
    expect(rowErrors(captionCase.wrapper)[0]).toContain(String(MAX_IMAGE_CAPTION_LENGTH));

    const urlCase = mountEditable([]);
    const hugeUrl = `https://images.example.test/${long(MAX_IMAGE_URL_LENGTH)}.jpg`;
    await typeRows(urlCase.wrapper, [{ url: hugeUrl }]);
    await saveButton(urlCase.wrapper).trigger('click');
    await flushPromises();
    expect(urlCase.onSave).not.toHaveBeenCalled();
    expect(rowErrors(urlCase.wrapper)[0]).toContain(String(MAX_IMAGE_URL_LENGTH));
    // The message stays one line: a 2000-character URL is not quoted whole.
    expect(rowErrors(urlCase.wrapper)[0].length).toBeLessThan(200);
  });

  it('refuses one row more than a gallery block allows, about the block rather than a row', async () => {
    const { wrapper, onSave } = mountEditable([]);

    await typeRows(
      wrapper,
      Array.from({ length: MAX_GALLERY_IMAGES + 1 }, (_, i) => ({ url: `https://images.example.test/${i}.jpg` })),
    );
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(onSave).not.toHaveBeenCalled();
    expect(rowErrors(wrapper)).toEqual([]);
    const blockError = wrapper.get('[data-test="gallery-block-error"]').text();
    expect(blockError).toContain(String(MAX_GALLERY_IMAGES + 1));
    expect(blockError).toContain(String(MAX_GALLERY_IMAGES));

    // One row fewer and the same rows land.
    await wrapper.findAll('.gallery-row .icon-btn').at(-1).trigger('click');
    expect(wrapper.find('[data-test="gallery-block-error"]').exists()).toBe(false);
    await saveButton(wrapper).trigger('click');
    await flushPromises();
    expect(onSave.mock.calls[0][0].images).toHaveLength(MAX_GALLERY_IMAGES);
  });

  it('says at the light tier which row refused a save, since nothing was sent', async () => {
    localStorage.setItem('GALLERY_LOG_LEVEL', 'light');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { wrapper } = mountEditable([]);

    await typeRows(wrapper, [{ url: 'images.example.test/doomed.jpg' }]);
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    const lines = said.mock.calls.map(([l]) => l).filter((l) => l.includes('not sent:'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Image 1');
    // A light-tier line names the source of the change, not just the change.
    expect(lines[0]).toContain("source: Save in the gallery block's inline editor");
    said.mockRestore();
  });

  it('says nothing at the off tier', async () => {
    localStorage.setItem('GALLERY_LOG_LEVEL', 'off');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { wrapper } = mountEditable([]);

    await typeRows(wrapper, [{ url: 'images.example.test/doomed.jpg' }]);
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });
});
