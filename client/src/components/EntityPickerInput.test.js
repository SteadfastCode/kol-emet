/**
 * The entity picker behind both halves of KOL-173 — the add form on `OpenQuestionPanel.vue` and the
 * relink on a question row there and in `EntityHeader.vue`.
 *
 * It is `LabelSuggestInput.vue`'s pattern over entities, and what is pinned here is the three
 * places it deliberately differs, plus the ARIA behaviour it keeps:
 *
 *   **The list is a constraint.** A label that matches nothing still saves verbatim, because a word
 *   the workspace has no vocabulary for is how the next word gets in. An entity id is not something
 *   a reader can invent, and the server silently drops an id it does not own — so the value is the
 *   entities *taken from the list*, never the text in the box.
 *
 *   **It holds several**, because a question can belong to two entities, which is half of why
 *   relinking had to exist at all.
 *
 *   **Enter takes the top suggestion** when nothing is active. There it falls through to the form,
 *   because the typed text is the value; here it would submit an add with the entity half-named.
 *
 *   **Escape closes the list only, and does not propagate** — the panel these fields sit in also
 *   closes on Escape, and the list is the nearer of the two.
 *
 * Falsification: emit the typed text and the no-match case fails; drop `stopPropagation` from
 * `onEscape` and the Escape case fails on the key the panel behind it would have seen.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import EntityPickerInput from './EntityPickerInput.vue';

const ENTITIES = [
  { _id: 'e1', title: 'Boiler Room', category: 'Worlds' },
  { _id: 'e2', title: 'Alder Street', category: 'Worlds' },
  { _id: 'e3', title: 'The Boilerman', category: 'Characters' },
  { _id: 'e4', title: 'Signal Box', category: 'Lore & Mechanics' },
];

const open = (props = {}) => mount(EntityPickerInput, {
  props: { entities: ENTITIES, ariaLabel: 'Entities this question is about', ...props },
});

const field = (wrapper) => wrapper.get('.entity-picker-input');
const options = (wrapper) => wrapper.findAll('.entity-picker-option-title').map((o) => o.text());
const chips = (wrapper) => wrapper.findAll('.entity-picker-chip-title').map((c) => c.text());

/** Focuses the box and types, which is the only way the list is ever open. */
async function type(wrapper, text) {
  await field(wrapper).trigger('focus');
  await field(wrapper).setValue(text);
}

beforeEach(() => {
  localStorage.setItem('ENTITY_PICKER_LOG_LEVEL', 'off');
});

describe('EntityPickerInput suggestions', () => {
  it('offers prefix matches before substring matches, and only while focused', async () => {
    const wrapper = open();
    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(false);

    await type(wrapper, 'boiler');

    // "Boiler Room" starts with it; "The Boilerman" merely contains it.
    expect(options(wrapper)).toEqual(['Boiler Room', 'The Boilerman']);

    await field(wrapper).trigger('blur');
    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(false);
  });

  it('does not offer an entity already chosen', async () => {
    const wrapper = open({ selected: [{ _id: 'e1', title: 'Boiler Room' }] });
    await type(wrapper, 'boiler');

    expect(options(wrapper)).toEqual(['The Boilerman']);
    expect(chips(wrapper)).toEqual(['Boiler Room']);
  });

  it('chooses nothing for a title the workspace does not have', async () => {
    const wrapper = open();
    await type(wrapper, 'The Aqueduct');
    await field(wrapper).trigger('keydown.enter');

    // The value is an id, and a reader cannot invent one: there is nothing to emit.
    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(false);
    expect(wrapper.emitted('update:selected')).toBeUndefined();
  });
});

describe('EntityPickerInput choosing', () => {
  it('takes the active option an arrow key reached', async () => {
    const wrapper = open();
    await type(wrapper, 'boiler');

    await field(wrapper).trigger('keydown.down');
    await field(wrapper).trigger('keydown.down');
    await field(wrapper).trigger('keydown.enter');

    expect(wrapper.emitted('update:selected')).toEqual([[[{ _id: 'e3', title: 'The Boilerman' }]]]);
  });

  it('takes the top suggestion when the reader typed but never moved', async () => {
    // Falling through to the form here would submit the add with the entity half-named.
    const wrapper = open();
    await type(wrapper, 'boiler');
    await field(wrapper).trigger('keydown.enter');

    expect(wrapper.emitted('update:selected')).toEqual([[[{ _id: 'e1', title: 'Boiler Room' }]]]);
  });

  it('adds to what is already chosen, and empties the box', async () => {
    const wrapper = open({ selected: [{ _id: 'e2', title: 'Alder Street' }] });
    await type(wrapper, 'signal');
    await wrapper.get('.entity-picker-option').trigger('mousedown');

    expect(wrapper.emitted('update:selected')).toEqual([[[
      { _id: 'e2', title: 'Alder Street' },
      { _id: 'e4', title: 'Signal Box' },
    ]]]);
    expect(field(wrapper).element.value).toBe('');
  });

  it('drops one chip and leaves the rest', async () => {
    const wrapper = open({
      selected: [{ _id: 'e1', title: 'Boiler Room' }, { _id: 'e2', title: 'Alder Street' }],
    });

    await wrapper.findAll('.entity-picker-drop')[0].trigger('click');

    expect(wrapper.emitted('update:selected')).toEqual([[[{ _id: 'e2', title: 'Alder Street' }]]]);
  });

  it('offers nothing, and still shows its chips, when the entity list is empty', async () => {
    // A layout that provides none, or a walk that failed. The field works; it suggests nothing.
    const wrapper = open({ entities: [], selected: [{ _id: 'e1', title: 'Boiler Room' }] });
    await type(wrapper, 'boiler');

    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(false);
    expect(chips(wrapper)).toEqual(['Boiler Room']);
  });
});

describe('EntityPickerInput Escape', () => {
  it('closes the list without letting the key reach the panel behind it', async () => {
    const onKeydown = vi.fn();
    const Host = {
      components: { EntityPickerInput },
      props: ['onKeydown'],
      template: `<div @keydown="onKeydown">
        <EntityPickerInput :entities="entities" aria-label="Entities this question is about" />
      </div>`,
      data: () => ({ entities: ENTITIES }),
    };
    const wrapper = mount(Host, { props: { onKeydown }, attachTo: document.body });
    const input = wrapper.get('.entity-picker-input');
    await input.trigger('focus');
    await input.setValue('boiler');
    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(true);

    await input.trigger('keydown.esc');

    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(false);
    expect(onKeydown).not.toHaveBeenCalled();

    // An arrow key reopens it, the way a native combobox does.
    await input.trigger('keydown.down');
    expect(wrapper.find('.entity-picker-suggest').exists()).toBe(true);
  });
});
