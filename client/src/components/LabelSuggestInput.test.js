/**
 * The label field's suggestion list, and the `preferred` band KOL-189 added to it.
 *
 * The field itself shipped with KOL-159 as `EntityEditor.vue`'s tag-suggestion pattern lifted to a
 * component, and its ordering has one rule: prefix matches before substring matches, so what was
 * most likely meant is at the top. `RelationshipsSection.test.js` pins that rule through the seven
 * fields that use it; what is pinned here is the band KOL-189 put *in front of* it and, mostly,
 * what the band does not do.
 *
 * A relationship type carries `sourceCategory` and `targetCategory` and nothing read them, so
 * linking a *Service* to a *Team* offered `Wife` with the same weight as `owned-by`. The parent now
 * works out which words belong to the field's ordered pair and passes them as `preferred`:
 *
 *   **Rank, never hide.** Every option still appears. A word the pair does not name is the one a
 *   workspace has no row for yet, and that is exactly how the next row gets written — a list that
 *   hid it would stop a legitimate link, which is the opposite of what a suggestion list is for.
 *
 *   **The band is applied before the prefix-then-substring order, not after.** Four buckets:
 *   preferred prefix, preferred substring, then the other two. So a typed prefix still wins *inside*
 *   each band rather than across them — the alternative, sorting by prefix first and the band
 *   second, puts an unranked prefix match above a ranked one and the pair stops meaning anything.
 *
 *   **An empty band is the ordering the field always had**, which is what a parent that cannot work
 *   out the pair passes (a sub-group link, a form with no target picked yet, an entity whose
 *   category the section cannot see).
 *
 * Falsification: apply the band after the prefix order and the "inside each band" case fails; filter
 * on it instead of ranking and the "never hide" case fails; compare the band case-sensitively and
 * the casing case fails; let a preferred name the options do not hold into the list and the
 * stray-name case fails.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

import LabelSuggestInput from './LabelSuggestInput.vue';

/** A member-role vocabulary spanning two unrelated worlds, as a real workspace's would. */
const OPTIONS = ['Dependency', 'Husband', 'owned-by', 'Wife', 'owner', 'works-for'];

beforeEach(() => {
  localStorage.setItem('RELATIONSHIP_TYPE_LOG_LEVEL', 'off');
});

/**
 * Mounts the field, focused, so its list is open. `modelValue` is a prop the parent owns, so a
 * keystroke is `type()` — `setValue` on the input emits and waits for a parent that is not here.
 */
const open = async (props = {}) => {
  const wrapper = mount(LabelSuggestInput, {
    props: { ariaLabel: 'Their label', options: OPTIONS, ...props },
  });
  await wrapper.get('input').trigger('focus');
  return wrapper;
};

/** What the field holds after a keystroke, the way the parent's `v-model` would give it back. */
const type = (wrapper, value) => wrapper.setProps({ modelValue: value });

/** The words the list is offering right now, in the order it offers them. */
const offered = (wrapper) => wrapper.findAll('.label-suggest-option').map((o) => o.text());

describe('LabelSuggestInput preferred band', () => {
  it('keeps the prefix-then-substring order when no band is given', async () => {
    const wrapper = await open();
    await type(wrapper, 'ow');

    // 'owned-by' and 'owner' start with it; 'Wife' does not contain it at all.
    expect(offered(wrapper)).toEqual(['owned-by', 'owner']);
  });

  it('offers the band first and the rest after it — ranked, never hidden', async () => {
    const wrapper = await open({ preferred: ['owned-by', 'owner'] });

    // The whole vocabulary is still on offer: a word the pair does not name is how the
    // workspace's next row gets written, and hiding it would stop a legitimate link.
    expect(offered(wrapper)).toEqual(
      ['owned-by', 'owner', 'Dependency', 'Husband', 'Wife', 'works-for'],
    );
    expect(offered(wrapper)).toHaveLength(OPTIONS.length);
  });

  it('ranks a typed prefix inside each band, not across them', async () => {
    const wrapper = await open({ preferred: ['owned-by', 'owner', 'works-for'] });
    await type(wrapper, 'w');

    // Both halves of the rule in one list. Inside the band, 'works-for' starts with the typed
    // 'w' and the other two only contain it, so the prefix match leads the band. Across the
    // bands, 'Wife' starts with it and is not in the band, so it still comes last: the band is
    // applied *before* the prefix order, and the pair would mean nothing if it were not.
    expect(offered(wrapper)).toEqual(['works-for', 'owned-by', 'owner', 'Wife']);
  });

  it('matches the band against the options case-insensitively', async () => {
    // The band is built from the same names the options are, but a workspace's own casing is
    // not something a ranking should be brittle about.
    const wrapper = await open({ preferred: ['OWNED-BY'] });

    expect(offered(wrapper).at(0)).toBe('owned-by');
  });

  it('ignores a banded name the options do not hold', async () => {
    // The parent filters by `scope` before it ranks, so a group label can reach the band of a
    // member field only as a bug — and it must not become an option.
    const wrapper = await open({ preferred: ['Marriage', 'owner'] });

    expect(offered(wrapper)).not.toContain('Marriage');
    expect(offered(wrapper)).toEqual(
      ['owner', 'Dependency', 'Husband', 'owned-by', 'Wife', 'works-for'],
    );
  });

  it('still drops the word the field already holds, banded or not', async () => {
    const wrapper = await open({ preferred: ['owned-by'] });
    await type(wrapper, 'owned-by');

    // Offering the value back is a row that does nothing — true of a preferred row too.
    expect(offered(wrapper)).not.toContain('owned-by');
  });

  it('takes a banded suggestion by keyboard exactly as it takes any other', async () => {
    const wrapper = await open({ preferred: ['owner'] });

    await wrapper.get('input').trigger('keydown', { key: 'ArrowDown' });
    await wrapper.get('input').trigger('keydown', { key: 'Enter' });

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['owner']);
  });
});
