/**
 * The add-block menu on the entity detail page. The block it emits is handed
 * straight to the save, so its data has to be the new block's own: a shallow
 * spread of the gallery default shared `BLOCK_DEFAULTS.gallery.images` between
 * every block it created (KOL-148).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import BlockList from './BlockList.vue';

const mountList = () =>
  mount(BlockList, {
    props: { blocks: [], canEdit: true },
    global: { stubs: { TextBlock: true, TimelineEventBlock: true, TimelineView: true, AttributeBlock: true, QuoteBlock: true, GalleryBlock: true } },
  });

/** Opens the add menu and picks a block type, the way a user would. */
async function addBlock(wrapper, label) {
  await wrapper.get('.add-block-trigger').trigger('click');
  await wrapper.findAll('.block-type-btn').find((b) => b.text() === label).trigger('click');
  return wrapper.emitted('add-block').at(-1)[0];
}

describe('BlockList add-block', () => {
  it('gives each new gallery block its own images array', async () => {
    const wrapper = mountList();

    const first = await addBlock(wrapper, 'Gallery');
    const second = await addBlock(wrapper, 'Gallery');

    expect(first.data.images).toEqual([]);
    expect(second.data.images).toEqual([]);
    expect(first.data.images).not.toBe(second.data.images);

    // A row written into one block stays in that block — and never reaches
    // the next gallery added from the same menu.
    first.data.images.push({ url: 'https://images.example.test/a.jpg', caption: '' });
    expect(second.data.images).toEqual([]);
    expect((await addBlock(wrapper, 'Gallery')).data.images).toEqual([]);
  });

  it('emits the other block types with their own default data', async () => {
    const wrapper = mountList();

    expect(await addBlock(wrapper, 'Text')).toMatchObject({ type: 'text', order: 0, data: { markdown: '' } });
    expect(await addBlock(wrapper, 'Attribute')).toMatchObject({ type: 'attribute', data: { label: '', value: '' } });
    expect(await addBlock(wrapper, 'Quote')).toMatchObject({ type: 'quote', data: { text: '', attribution: '' } });
  });
});

/**
 * The one-at-a-time block rule (KOL-166).
 *
 * `BlockList` has bound `@edit-start`/`@edit-end` on `TextBlock` since KOL-156
 * and no block editor has ever emitted either, so `editingBlockId` was `null`
 * for the whole life of the component and all four gates that read it were
 * dead: every block's pencil stayed live while another block was open (two
 * editors, two drafts of the same entity, and the second save overwrites the
 * first), the per-block ✕ stayed on screen over an open textarea, "+ Add
 * block" wrote the entity mid-edit, and the `.other-editing` dimming — which
 * is why none of that was visible — never applied.
 *
 * These cases mount the **real** block components rather than stubs: the thing
 * under test is the event travelling from a pencil click to the lock and back,
 * so a stub that never emits would pass against the bug.
 *
 * Falsification: drop either listener from any of the four editors and that
 * component's "arms the rule" case fails; release the lock on a refused save
 * (`if (landed)` → unconditional, in the editor or in `saveBlock`) and the
 * refused-save case hands the pencils back under an open draft.
 */
describe('BlockList one-at-a-time rule', () => {
  /** One of each block type, with a single timeline event so the list does not
   *  split into its timeline sub-mode (which needs two). */
  const blocks = () => [
    { _id: 'b1', type: 'text', order: 0, data: { markdown: 'The stored paragraph.' } },
    { _id: 'b2', type: 'attribute', order: 1, data: { label: 'Gauge', value: '1435 mm' } },
    { _id: 'b3', type: 'quote', order: 2, data: { text: 'All aboard.', attribution: 'The Conductor' } },
    { _id: 'b4', type: 'timeline_event', order: 3, data: { date: 'Year 42', sortKey: 42, era: 'Steam', description: 'The first run.', linkedEntryId: null } },
    { _id: 'b5', type: 'gallery', order: 4, data: { images: [] } },
  ];

  const BLOCK_COUNT = 5;

  const mountReal = (onSaveBlock = vi.fn(async () => true)) =>
    mount(BlockList, { props: { blocks: blocks(), canEdit: true, onSaveBlock } });

  /** The pencils on screen, in block order — one per block type since KOL-201
   *  gave the gallery an inline editor too. */
  const pencils = (w) => w.findAll('.block-toolbar .icon-btn');
  const deleteButtons = (w) => w.findAll('.block-delete-btn');
  const addTrigger = (w) => w.find('.add-block-trigger');
  const dimmed = (w) => w.findAll('.block-wrap.other-editing');
  const openEditors = (w) => w.findAll('.block-edit');

  /** Everything the rule is meant to switch off, in one assertion. */
  function expectUnlocked(w) {
    expect(pencils(w)).toHaveLength(BLOCK_COUNT);
    expect(deleteButtons(w)).toHaveLength(BLOCK_COUNT);
    expect(addTrigger(w).exists()).toBe(true);
    expect(dimmed(w)).toHaveLength(0);
    expect(openEditors(w)).toHaveLength(0);
  }

  function expectLockedBy(w, index) {
    // The holder hides its own pencil because its editor is open; the other
    // three are handed `can-edit="false"`, so none is left on screen.
    expect(pencils(w)).toHaveLength(0);
    expect(deleteButtons(w)).toHaveLength(0);
    expect(addTrigger(w).exists()).toBe(false);
    expect(dimmed(w)).toHaveLength(BLOCK_COUNT - 1);
    expect(openEditors(w)).toHaveLength(1);
    // Every wrap but the holder's: the open editor must not be the dimmed,
    // pointer-events-none one.
    expect(w.findAll('.block-wrap')[index].classes()).not.toContain('other-editing');
  }

  beforeEach(() => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
    localStorage.setItem('GALLERY_LOG_LEVEL', 'off');
  });

  it('takes every other block out of reach while one block is being edited', async () => {
    const wrapper = mountReal();
    expectUnlocked(wrapper);

    await pencils(wrapper)[0].trigger('click');

    expectLockedBy(wrapper, 0);
    expect(wrapper.get('textarea').element.value).toBe('The stored paragraph.');
  });

  it('gives the pencils, the ✕ and + Add block back on Cancel', async () => {
    const wrapper = mountReal();
    await pencils(wrapper)[0].trigger('click');
    expectLockedBy(wrapper, 0);

    await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');

    expectUnlocked(wrapper);
  });

  it('gives them back on a save that landed', async () => {
    const onSaveBlock = vi.fn(async () => true);
    const wrapper = mountReal(onSaveBlock);
    await pencils(wrapper)[0].trigger('click');
    await wrapper.get('textarea').setValue('Rewritten.');

    await wrapper.get('.block-edit-actions .primary').trigger('click');
    await flushPromises();

    expect(onSaveBlock).toHaveBeenCalledWith(expect.objectContaining({ _id: 'b1', data: { markdown: 'Rewritten.' } }));
    expectUnlocked(wrapper);
  });

  it('keeps the lock when the save was refused, because the editor is still open with the draft', async () => {
    const wrapper = mountReal(vi.fn(async () => false));
    await pencils(wrapper)[0].trigger('click');
    await wrapper.get('textarea').setValue('Half a thought, not yet retypeable.');

    await wrapper.get('.block-edit-actions .primary').trigger('click');
    await flushPromises();

    // KOL-156: a refused save keeps the editor open, so it keeps the lock —
    // handing the other blocks back now would let a second draft of the same
    // entity overwrite this one.
    expectLockedBy(wrapper, 0);
    expect(wrapper.get('textarea').element.value).toBe('Half a thought, not yet retypeable.');
  });

  it('releases a lock whose block is no longer in the list, which nothing else could release', async () => {
    const wrapper = mountReal();
    await pencils(wrapper)[0].trigger('click');
    expectLockedBy(wrapper, 0);

    // What the detail panel does when it moves to another entity: `BlockList`
    // is mounted without a key, so the instance is reused with new blocks and
    // the block holding the lock is unmounted without emitting anything.
    await wrapper.setProps({ blocks: [{ _id: 'c1', type: 'text', order: 0, data: { markdown: 'Another entity.' } }] });

    expect(wrapper.findAll('.block-toolbar .icon-btn')).toHaveLength(1);
    expect(wrapper.findAll('.block-delete-btn')).toHaveLength(1);
    expect(addTrigger(wrapper).exists()).toBe(true);
    expect(openEditors(wrapper)).toHaveLength(0);
  });

  it('leaves every block read-only when the page itself cannot be written', async () => {
    const wrapper = mount(BlockList, { props: { blocks: blocks(), canEdit: false, onSaveBlock: vi.fn() } });

    expect(pencils(wrapper)).toHaveLength(0);
    expect(deleteButtons(wrapper)).toHaveLength(0);
    expect(wrapper.find('.add-block-section').exists()).toBe(false);
  });

  /**
   * One case per block type, so a sixth cannot be added without an inline
   * editor that arms the lock: an editor that forgets `edit-start` is a block
   * whose pencil silently opts out of the rule. `GalleryBlock` was that block
   * until KOL-201 — it declared `canEdit`, never read it, and `BlockList`
   * bound `@save` to a component that emitted nothing.
   */
  describe.each([
    { name: 'TextBlock', index: 0 },
    { name: 'AttributeBlock', index: 1 },
    { name: 'QuoteBlock', index: 2 },
    { name: 'TimelineEventBlock', index: 3 },
    { name: 'GalleryBlock', index: 4 },
  ])('$name arms the rule', ({ index }) => {
    it('locks the other blocks when its pencil is clicked, and unlocks them on Cancel', async () => {
      const wrapper = mountReal();

      await pencils(wrapper)[index].trigger('click');
      expectLockedBy(wrapper, index);

      await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');
      expectUnlocked(wrapper);
    });
  });

  /**
   * The gallery's save through the real chain (KOL-201). The lock cases above
   * only prove it arms the rule; these prove the save it arms the rule for.
   *
   * Falsification: emit the draft rows rather than the checked ones and the
   * first case sends an untrimmed row; send before checking and the third
   * case reaches `onSaveBlock`.
   */
  describe('the gallery block through the list', () => {
    const galleryPencil = (w) => pencils(w)[4];
    const urlInputs = (w) => w.findAll('.gallery-row input[type="url"]');
    const captionInputs = (w) => w.findAll('.gallery-row input:not([type="url"])');

    /** Opens the gallery's editor and types `rows` into it. */
    async function typeRows(wrapper, rows) {
      await galleryPencil(wrapper).trigger('click');
      for (const [i, row] of rows.entries()) {
        await wrapper.get('.add-image-btn').trigger('click');
        await urlInputs(wrapper)[i].setValue(row.url);
        if (row.caption != null) await captionInputs(wrapper)[i].setValue(row.caption);
      }
      return wrapper;
    }

    it('sends exactly the rows on screen, trimmed, and releases the lock', async () => {
      const onSaveBlock = vi.fn(async () => true);
      const wrapper = await typeRows(mountReal(onSaveBlock), [
        { url: '  https://images.example.test/engine.jpg  ', caption: ' The engine ' },
        { url: 'http://pictures.example.test/carriage.png' },
      ]);
      expectLockedBy(wrapper, 4);

      await wrapper.get('.block-edit-actions .primary').trigger('click');
      await flushPromises();

      expect(onSaveBlock).toHaveBeenCalledWith(expect.objectContaining({
        _id: 'b5',
        data: {
          images: [
            { url: 'https://images.example.test/engine.jpg', caption: 'The engine' },
            { url: 'http://pictures.example.test/carriage.png', caption: '' },
          ],
        },
      }));
      expectUnlocked(wrapper);
    });

    it('keeps the lock and the typed rows when the write is refused', async () => {
      const wrapper = await typeRows(mountReal(vi.fn(async () => false)), [
        { url: 'https://images.example.test/engine.jpg', caption: 'Not yet retypeable' },
      ]);

      await wrapper.get('.block-edit-actions .primary').trigger('click');
      await flushPromises();

      // KOL-156, on the fifth block type: the rows are the only copy there is.
      expectLockedBy(wrapper, 4);
      expect(urlInputs(wrapper).map((i) => i.element.value)).toEqual(['https://images.example.test/engine.jpg']);
      expect(captionInputs(wrapper).map((i) => i.element.value)).toEqual(['Not yet retypeable']);
    });

    it('sends nothing at all when a row is refused before the request', async () => {
      const onSaveBlock = vi.fn(async () => true);
      const wrapper = await typeRows(mountReal(onSaveBlock), [
        { url: 'images.example.test/engine.jpg' },
      ]);

      await wrapper.get('.block-edit-actions .primary').trigger('click');
      await flushPromises();

      expect(onSaveBlock).not.toHaveBeenCalled();
      expect(wrapper.get('[data-test="gallery-row-error"]').text()).toContain('Image 1');
      expectLockedBy(wrapper, 4);
    });
  });

  describe('light-tier log', () => {
    const lockLines = (said) =>
      said.mock.calls.map(([line]) => line).filter((l) => l.includes('one-at-a-time:'));

    it('names the block that took the lock and what it switched off', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const wrapper = mountReal();

      await pencils(wrapper)[1].trigger('click');

      const lines = lockLines(said);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('attribute block b2');
      expect(lines[0]).toContain('took the edit lock');
      // A light-tier line names the source of the change, not just the change.
      expect(lines[0]).toContain('source: edit-start');
      said.mockRestore();
    });

    it('names what released the lock — Cancel, a landed save, or the block leaving the list', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const released = () => lockLines(said).filter((l) => l.includes('released the edit lock'));

      const cancelled = mountReal();
      await cancelled.findAll('.block-toolbar .icon-btn')[0].trigger('click');
      await cancelled.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');
      expect(released()).toHaveLength(1);
      expect(released().at(-1)).toContain('text block b1');
      expect(released().at(-1)).toContain('source: Cancel');

      const saved = mountReal(vi.fn(async () => true));
      await saved.findAll('.block-toolbar .icon-btn')[0].trigger('click');
      await saved.get('.block-edit-actions .primary').trigger('click');
      await flushPromises();
      // One line per release, not one per path that could have released it:
      // `saveBlock` and the editor's own `edit-end` both report a landed save.
      expect(released()).toHaveLength(2);
      expect(released().at(-1)).toContain('source: a save that landed');

      const navigated = mountReal();
      await navigated.findAll('.block-toolbar .icon-btn')[0].trigger('click');
      await navigated.setProps({ blocks: [] });
      expect(released()).toHaveLength(3);
      expect(released().at(-1)).toContain('source: the block holding it is no longer in this list');

      said.mockRestore();
    });

    it('says nothing at the off tier', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const wrapper = mountReal();

      await pencils(wrapper)[0].trigger('click');
      await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');

      expect(lockLines(said)).toHaveLength(0);
      said.mockRestore();
    });
  });
});

/**
 * The timeline fold and the edit lock (KOL-177).
 *
 * From two timeline events on, the fold moves every timeline event out of the
 * main list and into `TimelineView` (`timelineEvents.length >= 2`), which has
 * no inline editor. Both halves of the lock had been written against the wrong
 * list:
 *
 *   - the watcher that releases a stranded lock guarded on every block of the
 *     entity, while the listeners that could release it are bound on the main
 *     list. An entity with exactly one timeline event, that event's editor open,
 *     and another actor's second event arriving through live sync: the holder
 *     unmounts into the collapsed timeline so it emits nothing, the watcher
 *     still finds it among the entity's blocks and returns early, and the whole
 *     entity goes read-only — every pencil dead, no per-block ✕, no "+ Add
 *     block" — with no way out but navigating away.
 *   - the editors the fold renders in its expanded sub-mode took `canEdit` but
 *     no `edit-start`/`edit-end`, so an editor opened in there armed nothing and
 *     a text block elsewhere could hold a second draft of the same entity.
 *
 * Falsification: guard the watcher on `sorted` again and the first case here
 * fails with the lock still held; drop the sub-mode's `edit-start` and the
 * sub-mode cases fail with the rest of the list still editable.
 */
describe('BlockList timeline fold', () => {
  /** One timeline event, so the fold is not rendered yet and that event is an
   *  ordinary block in the main list with a pencil of its own. */
  const blocks = () => [
    { _id: 'b1', type: 'text', order: 0, data: { markdown: 'The stored paragraph.' } },
    { _id: 'b2', type: 'attribute', order: 1, data: { label: 'Gauge', value: '1435 mm' } },
    { _id: 'b4', type: 'timeline_event', order: 2, data: { date: 'Year 42', sortKey: 42, era: 'Steam', description: 'The first run.', linkedEntryId: null } },
  ];

  /** Another actor's new event, as a live-sync refetch of the open entity
   *  delivers it — the second one, so it springs the fold. */
  const secondEvent = () => ({ _id: 'b7', type: 'timeline_event', order: 3, data: { date: 'Year 51', sortKey: 51, era: 'Steam', description: 'Added in another session.', linkedEntryId: null } });

  const mountReal = (blockList = blocks(), onSaveBlock = vi.fn(async () => true)) =>
    mount(BlockList, { props: { blocks: blockList, canEdit: true, onSaveBlock } });

  /**
   * The pencils on blocks — the collapsed timeline's own pencil excluded,
   * because that one is the fold's expand toggle rather than a block editor.
   * It stays live while another block holds the lock, and may: the sub-mode it
   * opens reads `blockEditable`, so it cannot produce a second draft.
   */
  const blockPencils = (w) => w.findAll('.block-wrap:not(.timeline-wrap) .block-toolbar .icon-btn');
  const allPencils = (w) => w.findAll('.block-toolbar .icon-btn');
  const deleteButtons = (w) => w.findAll('.block-delete-btn');
  const addTrigger = (w) => w.find('.add-block-trigger');
  const dimmed = (w) => w.findAll('.block-wrap.other-editing');
  const openEditors = (w) => w.findAll('.block-edit');
  const releasedLines = (said) =>
    said.mock.calls.map(([line]) => line).filter((l) => l.includes('released the edit lock'));

  beforeEach(() => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
  });

  it('releases the lock when the fold swallows the block holding it', async () => {
    const wrapper = mountReal();
    await blockPencils(wrapper)[2].trigger('click');
    expect(openEditors(wrapper)).toHaveLength(1);
    expect(addTrigger(wrapper).exists()).toBe(false);

    await wrapper.setProps({ blocks: [...blocks(), secondEvent()] });

    // Two events now, so every timeline event — including the holder — moved
    // into the collapsed timeline, unmounting without emitting `edit-end`.
    expect(wrapper.find('.timeline-wrap').exists()).toBe(true);
    expect(openEditors(wrapper)).toHaveLength(0);
    // Every pencil the folded list renders: text, attribute, and the fold's.
    expect(allPencils(wrapper)).toHaveLength(3);
    expect(blockPencils(wrapper)).toHaveLength(2);
    expect(deleteButtons(wrapper)).toHaveLength(2);
    expect(addTrigger(wrapper).exists()).toBe(true);
    expect(dimmed(wrapper)).toHaveLength(0);

    // And the lock is free, not merely invisible: another block can open.
    await blockPencils(wrapper)[0].trigger('click');
    expect(openEditors(wrapper)).toHaveLength(1);
  });

  it('names the fold in the light-tier release line rather than the block leaving the list', async () => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    const wrapper = mountReal();

    await blockPencils(wrapper)[2].trigger('click');
    await wrapper.setProps({ blocks: [...blocks(), secondEvent()] });

    expect(releasedLines(said)).toHaveLength(1);
    expect(releasedLines(said)[0]).toContain('timeline_event block b4');
    expect(releasedLines(said)[0]).toContain('source: the timeline fold');
    // The two causes want different answers from a reader: nothing left the
    // entity here, so the older sentence would send one looking for a delete.
    expect(releasedLines(said)[0]).not.toContain('no longer in this list');
    said.mockRestore();
  });

  it('leaves the lock alone when the arriving event does not fold the holder away', async () => {
    const wrapper = mountReal();
    await blockPencils(wrapper)[0].trigger('click');
    await wrapper.get('textarea').setValue('Half a thought, not yet retypeable.');

    await wrapper.setProps({ blocks: [...blocks(), secondEvent()] });

    // The text block is still in the main list, still holding its draft:
    // handing the other blocks back now would let a second draft of the same
    // entity overwrite it.
    expect(openEditors(wrapper)).toHaveLength(1);
    expect(wrapper.get('textarea').element.value).toBe('Half a thought, not yet retypeable.');
    expect(blockPencils(wrapper)).toHaveLength(0);
    expect(deleteButtons(wrapper)).toHaveLength(0);
    expect(addTrigger(wrapper).exists()).toBe(false);
  });

  it('still releases, with the other sentence, when the holder leaves the entity', async () => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});
    const wrapper = mountReal();
    await blockPencils(wrapper)[0].trigger('click');

    // That block removed under the open editor; the panel moving to another
    // entity is the same event and has its own case above.
    await wrapper.setProps({ blocks: blocks().slice(1) });

    expect(releasedLines(said)).toHaveLength(1);
    expect(releasedLines(said)[0]).toContain('source: the block holding it is no longer in this list');
    expect(openEditors(wrapper)).toHaveLength(0);
    expect(blockPencils(wrapper)).toHaveLength(2);
    expect(addTrigger(wrapper).exists()).toBe(true);
    said.mockRestore();
  });

  describe('expanded sub-mode', () => {
    const mountFolded = (onSaveBlock = vi.fn(async () => true)) =>
      mountReal([...blocks(), secondEvent()], onSaveBlock);

    /** The collapsed timeline's pencil, which opens the editing sub-mode. */
    const expand = (w) => w.get('.timeline-wrap .block-toolbar .icon-btn').trigger('click');

    it('locks the rest of the list when an editor inside it opens', async () => {
      const wrapper = mountFolded();
      await expand(wrapper);

      // Both events as editors, above the main list's text and attribute.
      expect(blockPencils(wrapper)).toHaveLength(4);

      await blockPencils(wrapper)[0].trigger('click');

      expect(openEditors(wrapper)).toHaveLength(1);
      expect(blockPencils(wrapper)).toHaveLength(0);
      expect(deleteButtons(wrapper)).toHaveLength(0);
      expect(addTrigger(wrapper).exists()).toBe(false);
      // The main list's two wraps dim as they do for any other holder; the
      // sub-mode's own wraps carry no `.other-editing` binding, which this
      // item did not change.
      expect(dimmed(wrapper)).toHaveLength(2);
    });

    it('releases that lock on Cancel and on a save that landed', async () => {
      const cancelled = mountFolded();
      await expand(cancelled);
      await blockPencils(cancelled)[0].trigger('click');
      // Held, so what follows is a release and not a lock that never armed.
      expect(blockPencils(cancelled)).toHaveLength(0);

      await cancelled.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');

      expect(openEditors(cancelled)).toHaveLength(0);
      expect(blockPencils(cancelled)).toHaveLength(4);
      expect(addTrigger(cancelled).exists()).toBe(true);

      const onSaveBlock = vi.fn(async () => true);
      const saved = mountFolded(onSaveBlock);
      await expand(saved);
      await blockPencils(saved)[0].trigger('click');
      expect(blockPencils(saved)).toHaveLength(0);
      await saved.get('.block-edit .input').setValue('Year 43');

      await saved.get('.block-edit-actions .primary').trigger('click');
      await flushPromises();

      expect(onSaveBlock).toHaveBeenCalledWith(expect.objectContaining({
        _id: 'b4',
        data: expect.objectContaining({ date: 'Year 43', description: 'The first run.' }),
      }));
      expect(openEditors(saved)).toHaveLength(0);
      expect(blockPencils(saved)).toHaveLength(4);
      expect(addTrigger(saved).exists()).toBe(true);
    });

    it('releases the lock when Done closes the sub-mode over the open editor', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const wrapper = mountFolded();
      await expand(wrapper);
      await blockPencils(wrapper)[0].trigger('click');

      // Done is not gated on the lock, so it can unmount the holder — the same
      // stranding as the fold closing over it, and the same sentence.
      await wrapper.get('.timeline-edit-header .btn-sm').trigger('click');

      expect(releasedLines(said).at(-1)).toContain('source: the timeline fold');
      expect(blockPencils(wrapper)).toHaveLength(2);
      expect(addTrigger(wrapper).exists()).toBe(true);
      said.mockRestore();
    });
  });
});

/**
 * Drag-to-reorder in the detail panel's block list (KOL-178).
 *
 * Reordering two blocks used to mean leaving this panel: `EntityEditor` wrapped
 * its list in `vuedraggable` and this one had no handle and no move control of
 * any kind, so the only way to change the order was to open the whole-entity
 * editor, drag there, and save the entity. The write itself needed nothing new
 * — `EntityDetail` turns every block event into a whole-`blocks`
 * `onSaved(id, { blocks })` and `PUT /entities/:id` renumbers what it is given.
 *
 * Three rules the existing code dictates, and each has a case below:
 *
 *   - the new sequence travels as distinct `order` values, because the server's
 *     `normalizeBlockOrder` **sorts by `order`** before renumbering and would
 *     otherwise throw array position away;
 *   - a handle is off for a viewer, off for a deleted entity's snapshot and off
 *     while an inline editor holds the lock, for the same reason the ✕ and
 *     "+ Add block" are — a reorder writes the whole array and would carry an
 *     open draft's stored content over the top of it;
 *   - a refused write puts the order on screen back to the server's, because
 *     KOL-156's rule for this panel is that the screen shows what landed.
 *
 * Sortable's pointer sequence does not run in jsdom (it needs real layout), so
 * what is driven here is the one thing it hands the component:
 * `update:modelValue` with the list in its new order. Everything under test is
 * on this side of that event.
 *
 * Falsification: send array position instead of renumbered `order` and the
 * first case's `normalizeBlockOrder` assertion fails; drop the `canReorder`
 * gate from the handle and the viewer/lock cases fail; keep the dragged
 * sequence on a refusal and the refused case fails.
 */
describe('BlockList reordering', () => {
  /** Three distinguishable blocks: the first span of each wrap's toolbar names
   *  it on screen ('Text', the attribute's label, 'Quote'). */
  const blocks = () => [
    { _id: 'b1', type: 'text', order: 0, data: { markdown: 'The stored paragraph.' } },
    { _id: 'b2', type: 'attribute', order: 1, data: { label: 'Gauge', value: '1435 mm' } },
    { _id: 'b3', type: 'quote', order: 2, data: { text: 'All aboard.', attribution: 'The Conductor' } },
  ];

  /** What `PUT /entities/:id` does with the array it is given: sort by `order`,
   *  then renumber 0…n-1 (`normalizeBlockOrder`, server/src/routes/entities.js).
   *  Mirrored here because the whole point of writing `order` rather than
   *  relying on array position is to survive this. */
  const normalizeBlockOrder = (blocks) =>
    [...blocks].sort((a, b) => a.order - b.order).map((block, i) => ({ ...block, order: i }));

  /** A promise the test settles, to hold a write open mid-flight. */
  function gateway() {
    let open;
    return { promise: new Promise((resolve) => { open = resolve; }), open: () => open() };
  }

  /**
   * Mounts the list with a reorder handler that behaves like the real chain:
   * `WikiLayout.onEntityUpdated` → `editEntity`, which replaces the panel's
   * entity with the server's answer, so a landed write comes back as new props.
   */
  function mountList({ list = blocks(), canEdit = true, landed = true, gate = null, attachTo = null } = {}) {
    const sent = [];
    let wrapper;
    const onReorderBlocks = vi.fn(async (next) => {
      sent.push(next);
      if (gate) await gate.promise;
      if (!landed) return false;
      await wrapper.setProps({ blocks: normalizeBlockOrder(next) });
      return true;
    });
    const onSaveBlock = vi.fn(async () => true);
    wrapper = mount(BlockList, {
      props: { blocks: list, canEdit, onReorderBlocks, onSaveBlock },
      // Only the focus cases need it: `document.activeElement` means nothing
      // for a wrapper that was never put in the document.
      ...(attachTo ? { attachTo } : {}),
    });
    return { wrapper, onReorderBlocks, onSaveBlock, sent };
  }

  const dragList = (w) => w.findComponent({ name: 'draggable' });
  const handles = (w) => w.findAll('.drag-handle');
  /** The blocks as they are rendered, named by the first span in each toolbar. */
  const onScreen = (w) =>
    w.findAll('.block-wrap:not(.timeline-wrap)').map((el) => el.get('.block-toolbar > span').text());

  /** A drop, as vuedraggable reports one: the list in its new order. `order`
   *  is indices into the list currently on screen. */
  function drop(wrapper, order) {
    const current = dragList(wrapper).props('modelValue');
    return dragList(wrapper).vm.$emit('update:modelValue', order.map((i) => current[i]));
  }

  beforeEach(() => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
  });

  it('writes the whole array with order renumbered into the new sequence, and paints it', async () => {
    const { wrapper, onReorderBlocks, sent } = mountList();
    expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);

    // The quote dragged to the top.
    drop(wrapper, [2, 0, 1]);
    await flushPromises();

    // One write, and it carries every block of the entity — not the one that
    // moved — because `PUT /entities/:id` replaces the array wholesale.
    expect(onReorderBlocks).toHaveBeenCalledTimes(1);
    expect(sent[0]).toHaveLength(3);
    expect(sent[0].map((b) => [b._id, b.order])).toEqual([['b3', 0], ['b1', 1], ['b2', 2]]);
    // Distinct `order` values in the new sequence, so the server's sort-then-
    // renumber reproduces exactly what was dragged.
    expect(normalizeBlockOrder(sent[0]).map((b) => b._id)).toEqual(['b3', 'b1', 'b2']);
    // Nothing but the order changed: the block content travels untouched.
    expect(sent[0].find((b) => b._id === 'b1').data).toEqual({ markdown: 'The stored paragraph.' });

    expect(onScreen(wrapper)).toEqual(['Quote', 'Text', 'Gauge']);
    expect(wrapper.find('.reorder-error').exists()).toBe(false);
  });

  it('paints the new order while the write is still in flight', async () => {
    const gate = gateway();
    const { wrapper } = mountList({ gate });

    drop(wrapper, [1, 2, 0]);
    await flushPromises();

    // The panel shows what the user did before the server has answered; the
    // refusal case below is what takes it back.
    expect(onScreen(wrapper)).toEqual(['Gauge', 'Quote', 'Text']);

    gate.open();
    await flushPromises();
    expect(onScreen(wrapper)).toEqual(['Gauge', 'Quote', 'Text']);
  });

  it('puts the order back and says why when the write is refused', async () => {
    const { wrapper, onReorderBlocks } = mountList({ landed: false });

    drop(wrapper, [2, 1, 0]);
    await flushPromises();

    expect(onReorderBlocks).toHaveBeenCalledTimes(1);
    // A 403 for a viewer whose role landed after the first paint, or a 400 from
    // the block validator: the panel shows what the server has, not what was
    // asked for.
    expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
    // And the reason is beside the blocks it is about, not instead of them.
    const said = wrapper.get('.reorder-error');
    expect(said.attributes('role')).toBe('alert');
    expect(said.text()).toContain('not saved');
    expect(said.text()).toContain('order the server has');
    expect(onScreen(wrapper)).toHaveLength(3);
  });

  it('puts the order back when the write throws rather than reporting a refusal', async () => {
    const { wrapper } = mountList();
    await wrapper.setProps({ onReorderBlocks: async () => { throw new Error('offline'); } });

    drop(wrapper, [2, 1, 0]);
    await flushPromises();

    // `WikiLayout` catches and toasts, so this should not happen — but a
    // handler that threw wrote nothing either, and a drag left stuck would be
    // the worse failure: the next one has to be able to start.
    expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
    expect(wrapper.get('.reorder-error').text()).toContain('not saved');
    expect(handles(wrapper)).toHaveLength(3);

    await wrapper.setProps({ onReorderBlocks: async () => false });
    drop(wrapper, [2, 1, 0]);
    await flushPromises();
    expect(wrapper.find('.reorder-error').exists()).toBe(true);
  });

  it('clears that message once a reorder lands', async () => {
    const { wrapper } = mountList({ landed: false });
    drop(wrapper, [2, 1, 0]);
    await flushPromises();
    expect(wrapper.find('.reorder-error').exists()).toBe(true);

    await wrapper.setProps({ onReorderBlocks: async (next) => {
      await wrapper.setProps({ blocks: normalizeBlockOrder(next) });
      return true;
    } });
    drop(wrapper, [2, 1, 0]);
    await flushPromises();

    expect(wrapper.find('.reorder-error').exists()).toBe(false);
    expect(onScreen(wrapper)).toEqual(['Quote', 'Gauge', 'Text']);
  });

  it('writes nothing when the drop left the order as it was', async () => {
    const { wrapper, onReorderBlocks } = mountList();

    drop(wrapper, [0, 1, 2]);
    await flushPromises();

    expect(onReorderBlocks).not.toHaveBeenCalled();
    expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
  });

  it('ignores a second drop while a write is in flight', async () => {
    const gate = gateway();
    const { wrapper, onReorderBlocks } = mountList({ gate });

    drop(wrapper, [2, 0, 1]);
    await flushPromises();
    drop(wrapper, [1, 0, 2]);
    await flushPromises();

    // Two whole-array writes in flight at once are two answers to the same
    // question, and the loser's paint would survive the winner's.
    expect(onReorderBlocks).toHaveBeenCalledTimes(1);
    gate.open();
    await flushPromises();
  });

  it('offers no drag affordance for a viewer or a deleted entity’s snapshot, and refuses a drop anyway', async () => {
    const { wrapper, onReorderBlocks } = mountList({ canEdit: false });

    expect(handles(wrapper)).toHaveLength(0);
    // `canEdit` is false for both reasons, and the gate is the same one the ✕
    // and "+ Add block" already read.
    expect(wrapper.findAll('.block-delete-btn')).toHaveLength(0);
    expect(wrapper.find('.add-block-section').exists()).toBe(false);

    drop(wrapper, [2, 1, 0]);
    await flushPromises();

    expect(onReorderBlocks).not.toHaveBeenCalled();
    expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
  });

  it('offers no drag affordance while an inline editor holds the lock, and gives it back after', async () => {
    const { wrapper, onReorderBlocks } = mountList();
    expect(handles(wrapper)).toHaveLength(3);

    await wrapper.findAll('.block-toolbar .icon-btn')[0].trigger('click');

    expect(handles(wrapper)).toHaveLength(0);
    drop(wrapper, [2, 1, 0]);
    await flushPromises();
    // A reorder is a write of the whole array, built from the *stored* blocks:
    // sending one now would publish the open editor's draft as unchanged.
    expect(onReorderBlocks).not.toHaveBeenCalled();

    await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');
    expect(handles(wrapper)).toHaveLength(3);
  });

  it('offers no handle when there is only one block to order', async () => {
    const { wrapper } = mountList({ list: [blocks()[0]] });
    expect(handles(wrapper)).toHaveLength(0);
  });

  it('leaves the per-block save, the add and the delete exactly as they were', async () => {
    const { wrapper, onSaveBlock } = mountList();

    // Save: one block, through `onSaveBlock`, and the editor closes on `true`.
    await wrapper.findAll('.block-toolbar .icon-btn')[0].trigger('click');
    await wrapper.get('textarea').setValue('Rewritten.');
    await wrapper.get('.block-edit-actions .primary').trigger('click');
    await flushPromises();
    expect(onSaveBlock).toHaveBeenCalledWith(expect.objectContaining({ _id: 'b1', data: { markdown: 'Rewritten.' } }));
    expect(wrapper.findAll('.block-edit')).toHaveLength(0);

    // Delete: still the block's own id, as an emit.
    await wrapper.findAll('.block-delete-btn')[1].trigger('click');
    expect(wrapper.emitted('delete-block').at(-1)).toEqual(['b2']);

    // Add: still the new block alone, with `order` past the end of the list.
    await wrapper.get('.add-block-trigger').trigger('click');
    await wrapper.findAll('.block-type-btn').find((b) => b.text() === 'Text').trigger('click');
    expect(wrapper.emitted('add-block').at(-1)[0]).toMatchObject({ type: 'text', order: 3 });
  });

  describe('the collapsed timeline', () => {
    /** Two timeline events, so the fold is up and they are one row rather than
     *  two draggable ones, with a block either side of them in storage. */
    const folded = () => [
      { _id: 'b1', type: 'text', order: 0, data: { markdown: 'The stored paragraph.' } },
      { _id: 'b4', type: 'timeline_event', order: 1, data: { date: 'Year 42', sortKey: 42, era: 'Steam', description: 'The first run.', linkedEntryId: null } },
      { _id: 'b7', type: 'timeline_event', order: 2, data: { date: 'Year 51', sortKey: 51, era: 'Steam', description: 'The second.', linkedEntryId: null } },
      { _id: 'b2', type: 'attribute', order: 3, data: { label: 'Gauge', value: '1435 mm' } },
    ];

    it('is one row: its events are not individually draggable and keep their relative order', async () => {
      const { wrapper, sent } = mountList({ list: folded() });

      expect(wrapper.find('.timeline-wrap').exists()).toBe(true);
      // The fold itself takes no handle, and neither event is in the list a
      // drop can permute.
      expect(wrapper.findAll('.timeline-wrap .drag-handle')).toHaveLength(0);
      expect(dragList(wrapper).props('modelValue').map((b) => b._id)).toEqual(['b1', 'b2']);
      expect(handles(wrapper)).toHaveLength(2);

      // The attribute dragged above the text, around the folded events.
      drop(wrapper, [1, 0]);
      await flushPromises();

      // The two events keep the slots they had, so their order relative to
      // each other survives untouched — and so does the fold's own content.
      expect(sent[0].map((b) => [b._id, b.order])).toEqual([['b2', 0], ['b4', 1], ['b7', 2], ['b1', 3]]);
      expect(normalizeBlockOrder(sent[0]).filter((b) => b.type === 'timeline_event').map((b) => b._id))
        .toEqual(['b4', 'b7']);
      expect(onScreen(wrapper)).toEqual(['Gauge', 'Text']);
    });
  });

  describe('light-tier log', () => {
    const reorderLines = (said) =>
      said.mock.calls.map(([line]) => line).filter((l) => l.includes('reorder:'));

    it('names the block that moved, where it went, and what reported the answer', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { wrapper } = mountList();

      drop(wrapper, [2, 0, 1]);
      await flushPromises();

      const lines = reorderLines(said);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain('quote block b3');
      expect(lines[0]).toContain('from position 2 to 0');
      // A light-tier line names the source of the change, not just the change.
      expect(lines[0]).toContain('source: a drag');
      expect(lines[1]).toContain('saved');
      expect(lines[1]).toContain('source: the page reported the write landed');
      said.mockRestore();
    });

    it('says the order went back, and where to look for the refusal', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { wrapper } = mountList({ landed: false });

      drop(wrapper, [2, 0, 1]);
      await flushPromises();

      expect(reorderLines(said).at(-1)).toContain('not saved');
      expect(reorderLines(said).at(-1)).toContain('ENTITY_WRITE_LOG_LEVEL');
      said.mockRestore();
    });

    it('sends the sequence at normal and the payload only at verbose', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'normal');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { wrapper } = mountList();

      drop(wrapper, [2, 0, 1]);
      await flushPromises();

      const lines = reorderLines(said);
      expect(lines.some((l) => l.includes('sending b3:0 b1:1 b2:2'))).toBe(true);
      // The payload carries the user's own text, so it is off below verbose.
      expect(lines.some((l) => l.includes('The stored paragraph.'))).toBe(false);
      said.mockRestore();
    });

    it('says nothing at the off tier', async () => {
      localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
      const said = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { wrapper } = mountList();

      drop(wrapper, [2, 0, 1]);
      await flushPromises();

      expect(reorderLines(said)).toHaveLength(0);
      said.mockRestore();
    });
  });

  /**
   * Keyboard reordering (KOL-187).
   *
   * KOL-178 shipped the drag and left the accessibility half: the handle was a
   * bare `<span class="drag-handle">⠿</span>` — no `tabindex`, no role, no
   * accessible name and no key handler anywhere in the file. Reordering was
   * therefore pointer-only: a keyboard or screen-reader user could write a
   * block, edit it and delete it and never move it, and the glyph being
   * unreachable and unnamed meant nothing announced that the row could move at
   * all.
   *
   * The write is deliberately *not* new. An arrow press builds the sequence a
   * drop would have produced and hands it to the same `draggableBlocks`
   * setter, so every rule the drag already obeys — the whole-`blocks` payload,
   * the `canReorder` gate, the in-flight lock, the refetch-landed-under-the-
   * move check and KOL-156's put-it-back-on-a-refusal — holds unchanged, and
   * the server cannot tell the two apart.
   *
   * Falsification: make the handle a span again and the name/focus cases fail;
   * send only the moved block and the payload case fails; drop the focus
   * restore and the run-of-presses case fails on the second press; move the
   * `canReorder` gate into the `v-if` alone and the lock/viewer cases fail.
   */
  describe('with the keyboard', () => {
    const press = (handle, key) => handle.trigger('keydown', { key });
    const liveRegion = (w) => w.get('.reorder-status');
    const names = (w) => handles(w).map((h) => h.attributes('aria-label'));
    const reorderLines = (said) =>
      said.mock.calls.map(([line]) => line).filter((l) => l.includes('reorder:'));

    it('gives every block a focusable handle named for the block and its position', () => {
      const { wrapper } = mountList();

      const hs = handles(wrapper);
      expect(hs).toHaveLength(3);
      for (const handle of hs) {
        // A <button>, so it is in the tab order and announced as something
        // that can be operated — the span was neither.
        expect(handle.element.tagName).toBe('BUTTON');
        expect(handle.attributes('type')).toBe('button');
        expect(handle.attributes('disabled')).toBeUndefined();
        expect(handle.attributes('tabindex')).toBeUndefined();
      }
      // The name says which block this handle moves *and* where that block is:
      // the position is the only feedback a non-visual user has that the last
      // press did anything.
      expect(names(wrapper)).toEqual([
        'Move text block, 1 of 3',
        'Move attribute block, 2 of 3',
        'Move quote block, 3 of 3',
      ]);
    });

    it('moves the block one slot per press and writes exactly what the same drag writes', async () => {
      const dragged = mountList();
      drop(dragged.wrapper, [1, 0, 2]);
      await flushPromises();

      const keyed = mountList();
      // The attribute's handle, moved up past the text block.
      await press(handles(keyed.wrapper)[1], 'ArrowUp');
      await flushPromises();

      expect(keyed.onReorderBlocks).toHaveBeenCalledTimes(1);
      expect(keyed.sent).toEqual(dragged.sent);
      expect(keyed.sent[0].map((b) => [b._id, b.order])).toEqual([['b2', 0], ['b1', 1], ['b3', 2]]);
      // Distinct `order` values, so the server's sort-then-renumber reproduces
      // the sequence rather than throwing array position away.
      expect(normalizeBlockOrder(keyed.sent[0]).map((b) => b._id)).toEqual(['b2', 'b1', 'b3']);
      expect(onScreen(keyed.wrapper)).toEqual(['Gauge', 'Text', 'Quote']);
      expect(keyed.wrapper.find('.reorder-error').exists()).toBe(false);
      // The name follows the block it moved.
      expect(names(keyed.wrapper)).toEqual([
        'Move attribute block, 1 of 3',
        'Move text block, 2 of 3',
        'Move quote block, 3 of 3',
      ]);
    });

    it('leaves focus on the handle, so a run of presses walks the block through the list', async () => {
      const { wrapper } = mountList({ attachTo: document.body });
      const textHandle = () => handles(wrapper).find((h) => h.attributes('aria-label').startsWith('Move text block'));

      textHandle().element.focus();
      expect(document.activeElement).toBe(textHandle().element);

      // Every press is fired at whatever actually has focus — which is the
      // point: a run of presses is only a run if the handle still has focus
      // when the next one arrives.
      const pressFocused = async (key) => {
        const pressed = document.activeElement;
        pressed.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        // Standing in for the browser. Vue moves a block by re-inserting the
        // keyed element, and Chrome and Firefox drop focus to the body when a
        // focused element is re-inserted; jsdom does not, so without this the
        // case would pass with the focus restore deleted.
        pressed.blur();
        expect(document.activeElement).not.toBe(pressed);
        await flushPromises();
      };

      await pressFocused('ArrowDown');
      expect(onScreen(wrapper)).toEqual(['Gauge', 'Text', 'Quote']);
      expect(document.activeElement).toBe(textHandle().element);
      expect(textHandle().attributes('aria-label')).toBe('Move text block, 2 of 3');

      await pressFocused('ArrowDown');
      expect(onScreen(wrapper)).toEqual(['Gauge', 'Quote', 'Text']);
      expect(document.activeElement).toBe(textHandle().element);
      expect(textHandle().attributes('aria-label')).toBe('Move text block, 3 of 3');

      wrapper.unmount();
    });

    it('writes nothing for a press at either end of the list', async () => {
      const { wrapper, onReorderBlocks } = mountList();

      await press(handles(wrapper)[0], 'ArrowUp');
      await flushPromises();
      expect(liveRegion(wrapper).text()).toContain('already first');

      await press(handles(wrapper)[2], 'ArrowDown');
      await flushPromises();
      expect(liveRegion(wrapper).text()).toContain('already last');

      expect(onReorderBlocks).not.toHaveBeenCalled();
      expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
      // Nothing was refused, so nothing says a write failed.
      expect(wrapper.find('.reorder-error').exists()).toBe(false);
    });

    it('writes nothing while an inline editor holds the edit lock', async () => {
      const { wrapper, onReorderBlocks } = mountList();
      // Captured while it is still on screen: the press below is the one a
      // user already holding focus here would make.
      const handle = handles(wrapper)[2];

      await wrapper.findAll('.block-toolbar .icon-btn')[0].trigger('click');

      expect(handles(wrapper)).toHaveLength(0);
      await press(handle, 'ArrowUp');
      await flushPromises();

      // A reorder writes the whole array built from the *stored* blocks, so
      // one sent now would publish the open editor's draft as unchanged.
      expect(onReorderBlocks).not.toHaveBeenCalled();

      await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');
      expect(handles(wrapper)).toHaveLength(3);
    });

    it('writes nothing for a viewer, including one whose role landed after the first paint', async () => {
      const { wrapper, onReorderBlocks } = mountList();
      const handle = handles(wrapper)[2];

      await wrapper.setProps({ canEdit: false });

      expect(handles(wrapper)).toHaveLength(0);
      await press(handle, 'ArrowUp');
      await flushPromises();

      expect(onReorderBlocks).not.toHaveBeenCalled();
      expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
    });

    it('writes nothing for a press while a write is in flight', async () => {
      const gate = gateway();
      const { wrapper, onReorderBlocks } = mountList({ gate });

      await press(handles(wrapper)[2], 'ArrowUp');
      await flushPromises();
      expect(onReorderBlocks).toHaveBeenCalledTimes(1);
      expect(onScreen(wrapper)).toEqual(['Text', 'Quote', 'Gauge']);

      // The quote is painted at slot 1 now; pressing again before the answer
      // would be a second whole-array write racing the first.
      await press(handles(wrapper)[1], 'ArrowUp');
      await flushPromises();
      expect(onReorderBlocks).toHaveBeenCalledTimes(1);

      gate.open();
      await flushPromises();
      expect(onScreen(wrapper)).toEqual(['Text', 'Quote', 'Gauge']);
    });

    it('puts the order back on a refusal and shows the same notice a refused drag does', async () => {
      const { wrapper, onReorderBlocks } = mountList({ landed: false });

      await press(handles(wrapper)[2], 'ArrowUp');
      await flushPromises();

      expect(onReorderBlocks).toHaveBeenCalledTimes(1);
      expect(onScreen(wrapper)).toEqual(['Text', 'Gauge', 'Quote']);
      const said = wrapper.get('.reorder-error');
      expect(said.attributes('role')).toBe('alert');
      expect(said.text()).toContain('not saved');
      expect(said.text()).toContain('order the server has');
      // And the reader who heard the move announced is told it was taken back.
      expect(liveRegion(wrapper).text()).toContain('Not saved');
      expect(liveRegion(wrapper).text()).toContain('back at position 3 of 3');
    });

    it('announces the move in a live region, which is the only thing that reports it', async () => {
      const { wrapper } = mountList();

      const live = liveRegion(wrapper);
      expect(live.attributes('role')).toBe('status');
      expect(live.attributes('aria-live')).toBe('polite');
      // Rendered empty from the first paint: a region that arrives with text
      // already in it is not announced as a change.
      expect(live.text()).toBe('');

      await press(handles(wrapper)[2], 'ArrowUp');
      await flushPromises();

      expect(live.text()).toBe('Moved quote block to position 2 of 3.');
    });

    it('keeps the collapsed timeline one row, with its events in their relative order', async () => {
      const folded = [
        { _id: 'b1', type: 'text', order: 0, data: { markdown: 'The stored paragraph.' } },
        { _id: 'b4', type: 'timeline_event', order: 1, data: { date: 'Year 42', sortKey: 42, era: 'Steam', description: 'The first run.', linkedEntryId: null } },
        { _id: 'b7', type: 'timeline_event', order: 2, data: { date: 'Year 51', sortKey: 51, era: 'Steam', description: 'The second.', linkedEntryId: null } },
        { _id: 'b2', type: 'attribute', order: 3, data: { label: 'Gauge', value: '1435 mm' } },
      ];
      const { wrapper, sent } = mountList({ list: folded });

      // The fold takes no handle of its own, and neither event is addressable
      // by a key press — exactly as neither is draggable.
      expect(wrapper.findAll('.timeline-wrap .drag-handle')).toHaveLength(0);
      expect(names(wrapper)).toEqual(['Move text block, 1 of 2', 'Move attribute block, 2 of 2']);

      await press(handles(wrapper)[1], 'ArrowUp');
      await flushPromises();

      // The two events keep the slots they had, so their order relative to
      // each other survives a move of the blocks around them untouched.
      expect(sent[0].map((b) => [b._id, b.order])).toEqual([['b2', 0], ['b4', 1], ['b7', 2], ['b1', 3]]);
      expect(normalizeBlockOrder(sent[0]).filter((b) => b.type === 'timeline_event').map((b) => b._id))
        .toEqual(['b4', 'b7']);
      expect(onScreen(wrapper)).toEqual(['Gauge', 'Text']);
    });

    describe('light-tier log', () => {
      it('names the key as the source of the move, the way it names the drag', async () => {
        localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
        const said = vi.spyOn(console, 'log').mockImplementation(() => {});
        const { wrapper } = mountList();

        await press(handles(wrapper)[2], 'ArrowUp');
        await flushPromises();

        const lines = reorderLines(said);
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain('quote block b3');
        expect(lines[0]).toContain('from position 2 to 1');
        expect(lines[0]).toContain("source: the Up arrow key on that block's move handle");
        expect(lines[1]).toContain('saved');
        said.mockRestore();
      });

      it('says why a press that did nothing did nothing', async () => {
        localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
        const said = vi.spyOn(console, 'log').mockImplementation(() => {});
        const gate = gateway();
        const { wrapper } = mountList({ gate });

        await press(handles(wrapper)[0], 'ArrowUp');
        await flushPromises();
        expect(reorderLines(said).at(-1)).toContain('already first in this list');
        expect(reorderLines(said).at(-1)).toContain("source: the Up arrow key on that block's move handle");

        await press(handles(wrapper)[2], 'ArrowUp');
        await flushPromises();
        await press(handles(wrapper)[1], 'ArrowUp');
        await flushPromises();
        // A press swallowed by the in-flight lock is otherwise invisible: the
        // handle looks live and the list does not move.
        expect(reorderLines(said).at(-1)).toContain('already in flight');
        expect(reorderLines(said).at(-1)).toContain("source: the Up arrow key on that block's move handle");

        gate.open();
        await flushPromises();
        said.mockRestore();
      });

      it('says nothing at the off tier', async () => {
        localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
        const said = vi.spyOn(console, 'log').mockImplementation(() => {});
        const { wrapper } = mountList();

        await press(handles(wrapper)[2], 'ArrowUp');
        await flushPromises();

        expect(reorderLines(said)).toHaveLength(0);
        said.mockRestore();
      });
    });
  });
});
