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

  /** The pencils on screen, in block order. Gallery has no inline editor. */
  const pencils = (w) => w.findAll('.block-toolbar .icon-btn');
  const deleteButtons = (w) => w.findAll('.block-delete-btn');
  const addTrigger = (w) => w.find('.add-block-trigger');
  const dimmed = (w) => w.findAll('.block-wrap.other-editing');
  const openEditors = (w) => w.findAll('.block-edit');

  /** Everything the rule is meant to switch off, in one assertion. */
  function expectUnlocked(w) {
    expect(pencils(w)).toHaveLength(4);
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
   * One case per block type with an inline editor, so a fifth block type
   * cannot be added without one: a new editor that forgets `edit-start` is a
   * block whose pencil silently opts out of the rule.
   */
  describe.each([
    { name: 'TextBlock', index: 0 },
    { name: 'AttributeBlock', index: 1 },
    { name: 'QuoteBlock', index: 2 },
    { name: 'TimelineEventBlock', index: 3 },
  ])('$name arms the rule', ({ index }) => {
    it('locks the other blocks when its pencil is clicked, and unlocks them on Cancel', async () => {
      const wrapper = mountReal();

      await pencils(wrapper)[index].trigger('click');
      expectLockedBy(wrapper, index);

      await wrapper.get('.block-edit-actions .btn-sm:not(.primary)').trigger('click');
      expectUnlocked(wrapper);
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
