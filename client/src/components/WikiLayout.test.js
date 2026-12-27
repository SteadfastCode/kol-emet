/**
 * Where the Passkeys, Recently deleted, Export workspace and Tags groups sit: in Settings, between
 * Account and Delete account, and — bar the Export row, which fetches nothing until it is pressed —
 * mounted only while Settings shows, so their lists are fetched fresh on each open and
 * never on page load. What each group itself does is pinned in PasskeySettings.test.js,
 * RecentlyDeleted.test.js and TagSettings.test.js; what is asserted here is that Tags is handed the
 * entity list the layout already holds (its counts come from there, not from a route), that a
 * change refetches it and moves a tag filter standing on the name that changed (KOL-183), and
 * that a restore refetches it too — the restoring tab is excluded from its
 * own entity:created broadcast, so nothing else would put the entity back in its sidebar. Also that
 * the entity-type registry is loaded once on mount; what the sidebar does with it is pinned in
 * EntitySidebar.test.js. Shallow: every child is a stub, and the composables that would reach the
 * network or open an EventSource are replaced.
 *
 * The last two groups are the exception — they mount the list for real (sidebar, cards and all) over
 * entities that carry no `blocks`, which is the shape `GET /entities` now sends (KOL-061). Nothing
 * on this path reads block content, and the group fails if something starts to. `useFilters` is
 * therefore the real composable throughout this file rather than a stub: it reaches no network of
 * its own — the layout hands it the keyword request (KOL-068), which is mocked above — and what it
 * reads off an entity is part of what is pinned here.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, shallowMount } from '@vue/test-utils';
import WikiLayout from './WikiLayout.vue';
import PasskeySettings from './PasskeySettings.vue';
import ActivityFeed from './ActivityFeed.vue';
import RecentlyDeleted from './RecentlyDeleted.vue';
import TagSettings from './TagSettings.vue';
import EntityTypeSettings from './EntityTypeSettings.vue';
import RelationshipTypeSettings from './RelationshipTypeSettings.vue';
import EntitySidebar from './EntitySidebar.vue';
import EntityDetail from './EntityDetail.vue';
import EntityEditor from './EntityEditor.vue';
import ChatPanel from './ChatPanel.vue';
import GeneratorOverlay from './generator/GeneratorOverlay.vue';
import GraphView from './GraphView.vue';
import OpenQuestionPanel from './OpenQuestionPanel.vue';
import ShortcutCheatsheet from './ShortcutCheatsheet.vue';
import { SEARCH_DEBOUNCE_MS } from '../composables/useFilters.js';
import { useKeyboardShortcuts } from '../composables/useKeyboardShortcuts.js';
import { useSelection } from '../composables/useSelection.js';
// The split's own rules — the bounds, the step, the default and the key the width is stored
// under (KOL-190). Imported rather than written out below: a second copy of a bound here is a
// copy that can agree with the test while disagreeing with the layout.
import {
  SINGLE_COLUMN_QUERY, SPLIT_DEFAULT_PCT, SPLIT_MAX_PCT, SPLIT_MIN_PCT, SPLIT_STEP_PCT,
  SPLIT_STORAGE_KEY,
} from '../composables/useSplitWidth.js';
// The chat panel's key, for the one case that proves the two panes stayed apart when they
// started sharing an implementation (KOL-197).
import { CHAT_STORAGE_KEY } from '../composables/useChatWidth.js';

// The layout now holds a window-level keydown listener (KOL-063), so a wrapper
// left mounted keeps answering keys for the rest of the file. Unmount them all.
enableAutoUnmount(afterEach);

// The write gate and the refused-write handling log at the light tier by default (KOL-150). Off
// here, as in every other file that drives a logging component: the role group below asserts the
// controls, not the console.
beforeEach(() => {
  localStorage.setItem('ENTITY_WRITE_LOG_LEVEL', 'off');
  // The tag-filter repair logs at light too (KOL-183). Off by default here, and turned back on by
  // the one case that reads the console.
  localStorage.setItem('TAG_LOG_LEVEL', 'off');
  // The split separator logs its moves at light (KOL-190), on the same terms. The stored width
  // goes with it: `localStorage` lives for the whole file, so a case that drags the separator
  // would otherwise hand its width to every mount after it.
  localStorage.setItem('SPLIT_LOG_LEVEL', 'off');
  localStorage.removeItem('SPLIT_WIDTH_PCT');
  localStorage.removeItem(CHAT_STORAGE_KEY);
});

const { entities, loadEntities, selectEntity, realEntities, stubbedEntities } = vi.hoisted(() => ({
  entities: [], loadEntities: vi.fn(), selectEntity: vi.fn(),
  // The last stubbed composable the layout took, so the live-sync group can put
  // an entity on screen — the open-question frames only act on the panel that
  // is open. A holder rather than a shared ref: every other group here expects
  // its own mount to start with nothing selected.
  stubbedEntities: {},
  // The paged-load group at the bottom needs the *real* composable — the thing
  // it asserts is that two pages end up as one list of cards — while every
  // other group here needs the stub. A flag, rather than a second test file
  // mounting its own copy of this layout.
  realEntities: { value: false },
}));
vi.mock('../composables/useEntities.js', async (importOriginal) => {
  const { ref } = await import('vue');
  const actual = await importOriginal();
  return {
    useEntities: () => {
      if (realEntities.value) return actual.useEntities();
      const stub = {
        entities: ref(entities), selectedEntity: ref(null), sidebarLoading: ref(false), detailLoading: ref(false),
        loadError: ref(null), detailError: ref(null),
        loadEntities, selectEntity, addEntity: vi.fn(), editEntity: vi.fn(), removeEntity: vi.fn(),
      };
      stubbedEntities.last = stub;
      return stub;
    },
  };
});
// Mocked for the groups that reach it over the real composable: the paged load calls
// getEntityPage, the close-the-panel group at the bottom opens an entity through getEntity
// (KOL-180), and nothing in a test should fetch.
const { getEntityPage, getEntity, searchEntities } = vi.hoisted(() => ({
  getEntityPage: vi.fn(), getEntity: vi.fn(), searchEntities: vi.fn(),
}));
vi.mock('../api/entities.js', () => ({
  ENTITY_PAGE_SIZE: 200,
  // The wire values of the list's two orders (KOL-198) — the sidebar reads them for its order
  // control and `useEntities` for the sort it sends, so the mock carries the real ones.
  ENTITY_SORT_TITLE: 'title',
  ENTITY_SORT_UPDATED: 'updated',
  ENTITY_SORTS: ['title', 'updated'],
  ENTITY_SORT_DEFAULT: 'title',
  getEntityPage, getEntity, searchEntities,
  getEntities: vi.fn(), createEntity: vi.fn(),
  updateEntity: vi.fn(), deleteEntity: vi.fn(),
  getEntityHistory: vi.fn(), rollbackEntity: vi.fn(),
  getDeletedEntities: vi.fn(), restoreEntity: vi.fn(),
}));
// The Export workspace row calls this; nothing in a test should fetch, and nothing should try to
// save a file. What the real module does with the response is its own concern (api/export.js).
// The Import workspace row posts through importWorkspaceFile (KOL-077), on the same terms.
const { downloadWorkspaceExport, importWorkspaceFile } = vi.hoisted(() => ({
  downloadWorkspaceExport: vi.fn(), importWorkspaceFile: vi.fn(),
}));
vi.mock('../api/export.js', () => ({
  downloadWorkspaceExport,
  default: downloadWorkspaceExport,
  importWorkspaceFile,
  filenameFromDisposition: vi.fn(),
  FALLBACK_FILENAME: 'workspace-export.json',
  IMPORT_MESSAGES: {},
}));
// The Password group posts through these (KOL-074); nothing in a test should fetch, and nothing
// should prompt an authenticator. The two policy exports are the real thing rather than stubs —
// the rule is not network, and a stub returning undefined would let the form send a password the
// server would refuse. What api/auth.js itself does with a response is its own concern.
// The Sign out everywhere row posts through the two below (KOL-076), on the same terms.
// The New workspace picker is built from GET /templates (KOL-123), which the layout asks for on
// the first Settings open — public, code-defined, and the same list the signup form offers.
const { changePassword, changePasswordWithPasskey, getTemplates, revokeOtherSessions, revokeOtherSessionsWithPasskey } = vi.hoisted(() => ({
  getTemplates: vi.fn(async () => [
    { key: 'worldbuilding', name: 'Worldbuilding', description: 'Characters, worlds and so on.' },
    { key: 'software-architecture', name: 'Software Architecture', description: 'Services and data stores.' },
  ]),
  changePassword: vi.fn(async () => ({ ok: true })),
  changePasswordWithPasskey: vi.fn(async () => ({ ok: true })),
  revokeOtherSessions: vi.fn(async () => ({ ok: true, revokedAt: '2026-10-15T12:00:00.000Z' })),
  revokeOtherSessionsWithPasskey: vi.fn(async () => ({ ok: true, revokedAt: '2026-10-15T12:00:00.000Z' })),
}));
vi.mock('../api/auth.js', () => ({
  changePassword, changePasswordWithPasskey,
  revokeOtherSessions, revokeOtherSessionsWithPasskey,
  PASSWORD_MIN_LENGTH: 12,
  passwordTooShort: (value) => [...(value ?? '')].length < 12,
  login: vi.fn(), register: vi.fn(), logout: vi.fn(), getSession: vi.fn(), getTemplates,
  registerPasskey: vi.fn(), loginWithPasskey: vi.fn(), passkeysSupported: () => false,
  deleteAccount: vi.fn(), deleteAccountWithPasskey: vi.fn(),
  listPasskeys: vi.fn(async () => ({ passkeys: [], hasPassword: true, userHandle: null, rpId: 'localhost' })),
  removePasskey: vi.fn(),
}));
// The Workspace group reads GET /workspace on each Settings open and PATCHes a rename;
// nothing in a test should fetch. What the module itself does is its own concern
// (api/workspace.js).
// The switcher (KOL-090) reads GET /workspaces on the same open and POSTs the choice.
// `POST /workspaces` creates a second one (KOL-123); the form sends it and then goes through
// selectWorkspace, since the server leaves the selection to that one route.
// `DELETE /workspaces/:id` removes the one this session acts in (KOL-133), after a second press.
// Collaborators (KOL-124): the member list, the pending invites and this account's own
// invitations are three more reads on each Settings open, and the invite form writes.
const {
  acceptInvite, declineInvite, inviteCollaborator, listMembers, listMyInvites,
  listWorkspaceInvites, removeMember, setMemberRole, withdrawInvite,
} = vi.hoisted(() => ({
  acceptInvite: vi.fn(async () => ({ _id: 'w2', name: 'The Shared Compendium', role: 'editor', createdAt: '2026-10-09T00:00:00.000Z' })),
  declineInvite: vi.fn(async () => undefined),
  inviteCollaborator: vi.fn(async (email, { role } = {}) => ({ _id: 'i9', email, role: role ?? 'editor', invitedBy: 'u1', createdAt: '2026-10-30T00:00:00.000Z' })),
  listMembers: vi.fn(async () => [
    { userId: 'u1', email: 'alice@example.test', role: 'owner', isOwner: true },
    { userId: 'u2', email: 'bob@example.test', role: 'editor', isOwner: false },
  ]),
  listMyInvites: vi.fn(async () => []),
  listWorkspaceInvites: vi.fn(async () => []),
  removeMember: vi.fn(async () => undefined),
  setMemberRole: vi.fn(async (userId, role) => ({ userId, role })),
  withdrawInvite: vi.fn(async () => undefined),
}));
const { createWorkspace, deleteWorkspace, getWorkspace, listWorkspaces, renameWorkspace, selectWorkspace } = vi.hoisted(() => ({
  createWorkspace: vi.fn(async (name) => ({ _id: 'w9', name, role: 'owner', createdAt: '2026-10-20T00:00:00.000Z' })),
  deleteWorkspace: vi.fn(async () => undefined),
  getWorkspace: vi.fn(async () => ({ _id: 'w1', name: 'Alice’s Bible', role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' })),
  listWorkspaces: vi.fn(async () => [{ _id: 'w1', name: 'Alice’s Bible', role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' }]),
  renameWorkspace: vi.fn(async (name) => ({ _id: 'w1', name, role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' })),
  selectWorkspace: vi.fn(async (id) => ({ _id: id, name: 'The Shared Compendium', role: 'editor', createdAt: '2026-10-09T00:00:00.000Z' })),
}));
// The requests are stubs; everything else in the module is the real thing. `ROLE_RANK`,
// `isRole` and `roleCanWrite` are the write floor (KOL-150) — the rule the role group below
// asserts the layout applies — and a second copy of a rule here is a copy that can agree with
// the test while disagreeing with the client.
vi.mock('../api/workspace.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createWorkspace, deleteWorkspace, getWorkspace, listWorkspaces, renameWorkspace, selectWorkspace,
  acceptInvite, declineInvite, inviteCollaborator, listMembers, listMyInvites,
  listWorkspaceInvites, removeMember, setMemberRole, withdrawInvite,
  default: getWorkspace,
}));
// One Escape case below mounts the generator overlay for real (KOL-084), and the overlay asks for
// the AI allowance as it opens; nothing in a test should fetch. The rest of the module is mocked
// with it because the overlay's subtree imports it too (the braindump input's producers, the
// review's decide/apply calls) — none of it is called here.
const { getAllowance } = vi.hoisted(() => ({
  getAllowance: vi.fn(async () => ({
    grantedMicros: 3_500_000, spentMicros: 0, remainingMicros: 3_500_000,
    exhausted: false, granted: '$3.50', spent: '$0.00', remaining: '$3.50',
  })),
}));
vi.mock('../api/drafts.js', () => ({
  getAllowance, streamDraft: vi.fn(), listDrafts: vi.fn(), getDraft: vi.fn(), discardDraft: vi.fn(),
  decideItem: vi.fn(), retargetItem: vi.fn(), acceptClean: vi.fn(), applyDraft: vi.fn(),
  createComposeDraft: vi.fn(), createOpenApiDraft: vi.fn(), createKubernetesDraft: vi.fn(), createSqlDraft: vi.fn(),
  createManifestDraft: vi.fn(),
}));
// One Escape case below mounts the chat panel for real (KOL-085), and the panel asks for the
// providers and the conversation list as it mounts; nothing in a test should fetch. The rename the
// case drives goes through `renameConversation`, which is what proves a cancelled rename saved
// nothing.
const { getProviders, listConversations, renameConversation } = vi.hoisted(() => ({
  getProviders: vi.fn(async () => ([
    { id: 'anthropic', name: 'Anthropic', models: ['claude-opus-5'], defaultModel: 'claude-opus-5' },
  ])),
  listConversations: vi.fn(async () => ([
    { _id: 'c1', title: 'Boiler notes', provider: 'anthropic', model: 'claude-opus-5' },
  ])),
  renameConversation: vi.fn(async () => ({})),
}));
vi.mock('../api/chat.js', () => ({ getProviders, streamChat: vi.fn() }));
vi.mock('../api/conversations.js', () => ({
  listConversations, renameConversation,
  createConversation: vi.fn(), getConversation: vi.fn(),
  deleteConversation: vi.fn(), generateTitle: vi.fn(),
  // The page size the panel asks for (KOL-185). A mock missing an export the
  // component imports throws on first access, and the panel reads this one
  // before its first request — which surfaced here as a sidebar that could not
  // load rather than as a missing mock.
  CONVERSATION_PAGE_SIZE: 200,
}));
// useFilters is deliberately NOT mocked: it reaches nothing by itself — the layout hands it the
// keyword request, which is the mocked `searchEntities` above — and the fields it reads off a
// listed entity are the point of the list group below.
vi.mock('../composables/useNavigation.js', async () => {
  const { ref } = await import('vue');
  return {
    useNavigation: () => ({ breadcrumbs: ref([]), startNavigation: vi.fn(), pushCrumb: vi.fn(), navigateToIndex: vi.fn() }),
  };
});
// Mocked, and held onto: the live-sync group at the bottom reads the handlers the layout
// registered and delivers a frame to them, which is how a bulk write from another tab is
// driven without a socket (KOL-102). What the composable itself does with a frame is pinned in
// composables/useEvents.test.js.
const { useEvents, addToast } = vi.hoisted(() => ({ useEvents: vi.fn(), addToast: vi.fn() }));
vi.mock('../composables/useEvents.js', () => ({ useEvents }));
vi.mock('../composables/useToasts.js', () => ({ useToasts: () => ({ addToast }) }));
const {
  loadEntityTypes, applyEntityTypeUpdate, applyEntityTypeCreated, applyEntityTypeDeleted,
} = vi.hoisted(() => ({
  loadEntityTypes: vi.fn(),
  applyEntityTypeUpdate: vi.fn(),
  applyEntityTypeCreated: vi.fn(),
  applyEntityTypeDeleted: vi.fn(),
}));
vi.mock('../composables/useEntityTypes.js', async () => {
  const { ref } = await import('vue');
  return {
    useEntityTypes: () => ({
      types: ref([]), names: ref(['Characters', 'Worlds']),
      styleFor: () => ({ bg: '#333', color: '#aaa' }),
      loadEntityTypes, applyEntityTypeUpdate, applyEntityTypeCreated, applyEntityTypeDeleted,
    }),
  };
});

const settingsTab = (wrapper) => wrapper.findAll('.tab-btn').find((b) => b.text() === 'Settings');
const listTab = (wrapper) => wrapper.findAll('.tab-btn').find((b) => b.text() === 'List');

describe('WikiLayout entity types', () => {
  it('loads the entity-type registry once when it mounts', () => {
    loadEntityTypes.mockClear();
    shallowMount(WikiLayout);
    expect(loadEntityTypes).toHaveBeenCalledTimes(1);
  });
});

describe('WikiLayout settings', () => {
  it('opens with Workspace, then Collaborators, then Account, then Password beside Passkeys, and Delete account last', () => {
    const wrapper = shallowMount(WikiLayout);

    const titles = wrapper.findAll('.mobile-settings-panel .settings-group-title').map((t) => t.text());
    // Import sits directly under Export: they are the two halves of one file format (KOL-077).
    // Collaborators follows Workspace, because it is about the same workspace (KOL-124).
    // "Invitations for you" would sit between them, and is absent here: this account has none.
    // Activity sits directly above Recently deleted (KOL-163): the two read the same 30-day
    // change log from opposite ends — what happened, and what can be put back.
    // Entity types sits directly above Tags: both are the workspace's own vocabulary (KOL-158).
    // Relationship types went between them for the same reason (KOL-159): one vocabulary for what
    // a thing is, one for how two of them are related, one for what they are filed under.
    expect(titles).toEqual([
      'Workspace', 'Collaborators', 'Account', 'Password', 'Passkeys', 'Activity',
      'Recently deleted', 'Export workspace', 'Import workspace', 'Entity types',
      'Relationship types', 'Tags', 'Delete account',
    ]);
  });

  it('mounts the group only while Settings shows: the mobile tab, or the overlay from the sidebar', async () => {
    const wrapper = shallowMount(WikiLayout);
    expect(wrapper.findComponent(PasskeySettings).exists()).toBe(false);

    await settingsTab(wrapper).trigger('click');
    expect(wrapper.findComponent(PasskeySettings).exists()).toBe(true);

    await wrapper.get('.settings-close').trigger('click');
    expect(wrapper.findComponent(PasskeySettings).exists()).toBe(false);

    wrapper.findComponent(EntitySidebar).vm.$emit('settings');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(PasskeySettings).exists()).toBe(true);
  });

  it('leaving Settings through the tab bar disarms the overlay, not just the tab', async () => {
    const wrapper = shallowMount(WikiLayout);

    wrapper.findComponent(EntitySidebar).vm.$emit('settings');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(PasskeySettings).exists()).toBe(true);

    await listTab(wrapper).trigger('click');
    expect(wrapper.findComponent(PasskeySettings).exists()).toBe(false);
  });

  /**
   * The Entity types group's two stranding writes, from the tab that performed them (KOL-158,
   * KOL-167). The group patches the shared registry itself, so the pills behind Settings are
   * already right; what only this layout can repair is the entity list — a rename moves every
   * entity's `category` on the server (KOL-151) — and a category filter standing on the name that
   * changed. The tab that wrote is excluded from its own `entity-type:*` frame, so the frame
   * handlers below never run here: these three cases are the only account this tab gets, and it is
   * the tab guaranteed to be looking at the filter.
   *
   * Falsification: drop the `changed` listener and all three fail; call `loadEntities` for a
   * removal and the removal case fails on a request nothing asked for; move the filter on the
   * removal of a type nobody is filtering on and the third fails.
   */
  const openEntityTypes = async (wrapper) => {
    await settingsTab(wrapper).trigger('click');
    const group = wrapper.findComponent(EntityTypeSettings);
    expect(group.exists()).toBe(true);
    return group;
  };

  it('refetches the entity list and moves the filter when the Entity types group renames a type', async () => {
    const wrapper = shallowMount(WikiLayout);
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Characters');
    await wrapper.vm.$nextTick();
    expect(sidebar.props('activeCat')).toBe('Characters');

    const group = await openEntityTypes(wrapper);
    const before = loadEntities.mock.calls.length;
    group.vm.$emit('changed', { from: 'Characters', to: 'People' });
    await wrapper.vm.$nextTick();

    // The cascade moved every entity that held the old name, so the list this tab holds is stale.
    expect(loadEntities.mock.calls.length).toBe(before + 1);
    expect(sidebar.props('activeCat')).toBe('People');
  });

  it('moves a filter standing on a type the Entity types group removed to All, and refetches nothing', async () => {
    const wrapper = shallowMount(WikiLayout);
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Airships');
    await wrapper.vm.$nextTick();
    expect(sidebar.props('activeCat')).toBe('Airships');

    const group = await openEntityTypes(wrapper);
    const before = loadEntities.mock.calls.length;
    // The removal's contract: the name that went, and no replacement.
    group.vm.$emit('changed', { from: 'Airships', to: null });
    await wrapper.vm.$nextTick();

    // Left on "Airships" the sidebar renders no highlighted pill at all — not even All, because
    // `activeCat` is not empty — and lists 0 entities under no visible filter.
    expect(sidebar.props('activeCat')).toBe('All');
    // And nothing was refetched: the route refuses a delete while any entity holds the name, so
    // no row in this list moved.
    expect(loadEntities.mock.calls.length).toBe(before);
  });

  it('leaves a filter on another type alone when one is removed', async () => {
    const wrapper = shallowMount(WikiLayout);
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Worlds');
    await wrapper.vm.$nextTick();

    const group = await openEntityTypes(wrapper);
    const before = loadEntities.mock.calls.length;
    group.vm.$emit('changed', { from: 'Airships', to: null });
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeCat')).toBe('Worlds');
    expect(loadEntities.mock.calls.length).toBe(before);
  });

  /**
   * The Relationship types group's three writes (KOL-184). Nothing in this layout reads the label
   * vocabulary — no pill, no filter and no entity carries a relationship label — so there is no
   * list here to patch and nothing to refetch. What only this layout can do is carry the write to
   * the detail panel open behind the Settings overlay: `RelationshipsSection` loads
   * `/relationship-types` once in `onMounted`, and the server excludes the writing tab from its own
   * `relationship-type:*` frames, so this `changed` is the only account that panel gets. It is
   * handed on in the frames' own shape, through the ref provided to the panel subtree, so neither
   * source is translated here.
   *
   * Falsification: drop the `@changed` listener and all three fail with a null signal; translate
   * the payload and the shape assertions fail; hold the change in a value rather than a fresh
   * object and the repeat case sees one signal for two writes.
   */
  const openRelationshipTypes = async (wrapper) => {
    await settingsTab(wrapper).trigger('click');
    const group = wrapper.findComponent(RelationshipTypeSettings);
    expect(group.exists()).toBe(true);
    return group;
  };

  /** The change channel as the panel subtree sees it. */
  const providedChange = (wrapper) => wrapper.vm.$.provides.relationshipTypeChange;

  it('hands a Relationship types write to the open panel, in the frames\' own shape', async () => {
    const wrapper = shallowMount(WikiLayout);
    expect(providedChange(wrapper).value).toBe(null);

    const group = await openRelationshipTypes(wrapper);
    const before = loadEntities.mock.calls.length;
    const row = { _id: 'rt1', name: 'Crew of', scope: 'member' };
    group.vm.$emit('changed', { kind: 'created', relationshipType: row });
    await wrapper.vm.$nextTick();

    expect(providedChange(wrapper).value).toMatchObject({ kind: 'created', relationshipType: row });
    // And it names where it came from, which is what the section logs at the light tier.
    expect(providedChange(wrapper).value.source).toContain('Settings → Relationship types');
    // No entity carries a relationship label, so nothing in the list moved.
    expect(loadEntities.mock.calls.length).toBe(before);
  });

  it('carries a rename and a removal on, both names and the id included', async () => {
    const wrapper = shallowMount(WikiLayout);
    const group = await openRelationshipTypes(wrapper);

    group.vm.$emit('changed', {
      kind: 'updated',
      relationshipType: { _id: 'rt1', name: 'Crew of', scope: 'member' },
      from: 'Serves aboard',
      to: 'Crew of',
    });
    await wrapper.vm.$nextTick();
    expect(providedChange(wrapper).value).toMatchObject({ kind: 'updated', from: 'Serves aboard', to: 'Crew of' });

    group.vm.$emit('changed', {
      kind: 'deleted',
      relationshipTypeId: 'rt1',
      relationshipType: { _id: 'rt1', name: 'Crew of', scope: 'member' },
    });
    await wrapper.vm.$nextTick();
    expect(providedChange(wrapper).value).toMatchObject({ kind: 'deleted', relationshipTypeId: 'rt1' });
  });

  it('two identical writes are two signals', async () => {
    // The section watches this ref; a value it could not tell apart from the last one would
    // leave the second write unapplied.
    const wrapper = shallowMount(WikiLayout);
    const group = await openRelationshipTypes(wrapper);
    const change = { kind: 'deleted', relationshipTypeId: 'rt9', relationshipType: { _id: 'rt9', name: 'Gone' } };

    group.vm.$emit('changed', change);
    await wrapper.vm.$nextTick();
    const first = providedChange(wrapper).value;

    group.vm.$emit('changed', change);
    await wrapper.vm.$nextTick();
    expect(providedChange(wrapper).value).not.toBe(first);
    expect(providedChange(wrapper).value).toEqual(first);
  });

  it('hands the Tags group the entity list it already holds, and refetches when it changes', async () => {
    entities.length = 0;
    entities.push({ _id: 'a', title: 'Engine', tags: ['train'] });
    loadEntities.mockClear();

    const wrapper = shallowMount(WikiLayout);
    expect(wrapper.findComponent(TagSettings).exists()).toBe(false);

    await settingsTab(wrapper).trigger('click');
    const group = wrapper.findComponent(TagSettings);
    expect(group.exists()).toBe(true);
    expect(group.props('entities')).toEqual(entities);

    // One call is the mount's own load; the group's `changed` has to add another.
    const beforeChange = loadEntities.mock.calls.length;
    group.vm.$emit('changed');
    await wrapper.vm.$nextTick();
    expect(loadEntities.mock.calls.length).toBe(beforeChange + 1);
  });

  /**
   * The Tags group's two stranding writes (KOL-183), `repairCategoryFilter` one axis over. Both
   * rewrite every entity that carried the name, so the list is stale after either and is refetched
   * after either — that part was already here. What was missing is the filter: `activeTag` is an
   * exact-name match over each row's `tags`, so a filter standing on the old name survives the
   * refetch and narrows it to nothing, with the pill still reading `#zephyr ✕` over an empty
   * sidebar. This tab is the one guaranteed to be looking at that pill, and the server broadcasts
   * only the per-entity `entity:updated` its rename writes, so `changed` is the only account it
   * gets.
   *
   * Falsification: go back to a bare `changed` and the first three fail on a filter that never
   * moved; follow a removal to a tag instead of clearing it and the third fails; repair on a name
   * the filter is not on and the second fails; drop the refetch and all four fail.
   */
  const openTags = async (wrapper, tag) => {
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-tag', tag);
    await wrapper.vm.$nextTick();
    expect(sidebar.props('activeTag')).toBe(tag);

    await settingsTab(wrapper).trigger('click');
    const group = wrapper.findComponent(TagSettings);
    expect(group.exists()).toBe(true);
    return { sidebar, group, before: loadEntities.mock.calls.length };
  };

  it('follows the filter to the new name when the Tags group renames the tag it is standing on', async () => {
    const wrapper = shallowMount(WikiLayout);
    const { sidebar, group, before } = await openTags(wrapper, 'zephyr');

    group.vm.$emit('changed', { from: 'zephyr', to: 'zephyr-line' });
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeTag')).toBe('zephyr-line');
    // The rename moved the tag on every entity that held it, so the list is stale too.
    expect(loadEntities.mock.calls.length).toBe(before + 1);
  });

  it('leaves a filter on another tag alone when one is renamed, and still refetches', async () => {
    const wrapper = shallowMount(WikiLayout);
    const { sidebar, group, before } = await openTags(wrapper, 'steam');

    group.vm.$emit('changed', { from: 'zephyr', to: 'zephyr-line' });
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeTag')).toBe('steam');
    expect(loadEntities.mock.calls.length).toBe(before + 1);
  });

  it('clears the filter when the Tags group removes the tag it is standing on', async () => {
    const wrapper = shallowMount(WikiLayout);
    const { sidebar, group, before } = await openTags(wrapper, 'zephyr');

    // The removal's contract: the name that went, and no replacement — there is no tag left to
    // stand on, so the sidebar goes back to every entity.
    group.vm.$emit('changed', { from: 'zephyr', to: null });
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeTag')).toBe(null);
    // Unlike an entity-type removal, this one did strip the tag off every entity carrying it.
    expect(loadEntities.mock.calls.length).toBe(before + 1);
  });

  it('treats a merge as the rename it is: the filter follows the name it was merged into', async () => {
    const wrapper = shallowMount(WikiLayout);
    const { sidebar, group, before } = await openTags(wrapper, 'zephyr');

    // `PUT /tags/zephyr { to: 'steam' }` where `steam` already exists adds then pulls, so the
    // entities keep one copy under the surviving name. Nothing here is a case of its own.
    group.vm.$emit('changed', { from: 'zephyr', to: 'steam' });
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeTag')).toBe('steam');
    expect(loadEntities.mock.calls.length).toBe(before + 1);
  });

  it('says which write moved the filter and off what, at light tier', async () => {
    localStorage.setItem('TAG_LOG_LEVEL', 'light');
    const logged = [];
    const said = vi.spyOn(console, 'log').mockImplementation((line) => logged.push(line));

    const wrapper = shallowMount(WikiLayout);
    const { group } = await openTags(wrapper, 'zephyr');
    logged.length = 0;

    group.vm.$emit('changed', { from: 'zephyr', to: 'zephyr-line' });
    await wrapper.vm.$nextTick();
    said.mockRestore();

    const line = logged.find((l) => l.includes('tag filter'));
    expect(line).toBeTruthy();
    expect(line).toContain('[tags/layout:light]');
    expect(line).toContain('moved the tag filter off "zephyr" to "zephyr-line"');
    expect(line).toContain('(source: Settings → Tags → Rename)');
    // A repair that was not needed is the other half of the question, and is quieter than light.
    expect(logged.some((l) => l.includes('no tag-filter repair needed'))).toBe(false);
  });

  it('opens the entity an Activity row names, leaving Settings behind it', async () => {
    // The feed is in Settings and the entity panel is under it, so an open has to close the
    // overlay as well as select the entity — otherwise the row appears to do nothing.
    selectEntity.mockClear();
    const wrapper = shallowMount(WikiLayout);
    expect(wrapper.findComponent(ActivityFeed).exists()).toBe(false);

    await settingsTab(wrapper).trigger('click');
    const group = wrapper.findComponent(ActivityFeed);
    expect(group.exists()).toBe(true);

    group.vm.$emit('open', 'ent-boiler', 'Boiler Room');
    await wrapper.vm.$nextTick();

    expect(selectEntity).toHaveBeenCalledWith('ent-boiler', expect.stringMatching(/Activity/i));
    expect(wrapper.findComponent(ActivityFeed).exists()).toBe(false);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
  });

  it('refetches the entity list when the Recently deleted group restores one', async () => {
    loadEntities.mockClear();
    const wrapper = shallowMount(WikiLayout);
    expect(wrapper.findComponent(RecentlyDeleted).exists()).toBe(false);

    await settingsTab(wrapper).trigger('click');
    const group = wrapper.findComponent(RecentlyDeleted);
    expect(group.exists()).toBe(true);

    // One call is the mount's own load; the restore has to add another.
    const beforeRestore = loadEntities.mock.calls.length;
    group.vm.$emit('restored', 'ent-brakeman');
    await wrapper.vm.$nextTick();
    expect(loadEntities.mock.calls.length).toBe(beforeRestore + 1);
  });

  // The way out of the product (KOL-070). The row is the only thing in Settings that is NOT gated
  // on `settingsVisible`: it fetches nothing until it is pressed, so there is no stale list to keep
  // fresh. What the request and the saved file look like is pinned on the server
  // (server/tests/http/export.test.js) and in api/export.js; what matters here is that the row
  // reaches the API at all, and that a refusal stays in Settings.
  const exportRow = (wrapper) =>
    wrapper.findAll('.mobile-settings-panel .settings-row').find((b) => b.text().startsWith('Download workspace'));

  it('the Export workspace row asks the API for the download', async () => {
    downloadWorkspaceExport.mockClear();
    downloadWorkspaceExport.mockResolvedValue({ filename: 'my-workspace-2026-10-10.json', bytes: 2048 });
    const wrapper = shallowMount(WikiLayout);

    await settingsTab(wrapper).trigger('click');
    expect(downloadWorkspaceExport).not.toHaveBeenCalled();

    await exportRow(wrapper).trigger('click');
    expect(downloadWorkspaceExport).toHaveBeenCalledTimes(1);
    // Every light-tier log line names what started the export, so the source is part of the call.
    expect(downloadWorkspaceExport.mock.calls[0][0]).toMatchObject({ source: expect.stringContaining('Settings') });

    await flushPromises();
    expect(wrapper.find('.settings-error').exists()).toBe(false);
  });

  it('a failed export says so in Settings rather than navigating away', async () => {
    downloadWorkspaceExport.mockClear();
    downloadWorkspaceExport.mockRejectedValue(new Error('No workspace for this user'));
    const wrapper = shallowMount(WikiLayout);

    await settingsTab(wrapper).trigger('click');
    await exportRow(wrapper).trigger('click');
    await flushPromises();

    expect(wrapper.get('.settings-error').text()).toBe('No workspace for this user');
    // And the row is usable again, so a transient failure is not a dead end.
    expect(exportRow(wrapper).attributes('disabled')).toBeUndefined();
  });

  // The way back in (KOL-077). The file is read and posted by api/export.js, whose own behaviour
  // is pinned on the server (server/tests/http/import.test.js); what matters here is that choosing
  // a file reaches the API, that the sidebar is reloaded afterwards — every entity in it was just
  // created — and that a refusal (409 WORKSPACE_NOT_EMPTY, most of the time) stays in Settings.
  const fileInput = (wrapper) => wrapper.find('.mobile-settings-panel input[type="file"]');
  const chooseFile = async (wrapper) => {
    const input = fileInput(wrapper);
    // A plain object, not a File: the api module is mocked, so nothing reads it.
    Object.defineProperty(input.element, 'files', { value: [{ name: 'my-workspace-2026-10-15.json' }], configurable: true });
    await input.trigger('change');
  };

  it('the Import workspace row sends the chosen file and reloads the entities', async () => {
    importWorkspaceFile.mockClear();
    importWorkspaceFile.mockResolvedValue({
      version: 'kol-emet/workspace-export@1',
      imported: { entityTypes: 0, relationshipTypes: 1, entities: 3, relationshipGroups: 2, openQuestions: 1 },
      skipped: { entityTypes: 6, relationshipTypes: 4 },
      dropped: { members: 0, questionEntries: 0 },
    });
    const wrapper = shallowMount(WikiLayout);

    await settingsTab(wrapper).trigger('click');
    expect(importWorkspaceFile).not.toHaveBeenCalled();

    const beforeReload = loadEntities.mock.calls.length;
    await chooseFile(wrapper);
    expect(importWorkspaceFile).toHaveBeenCalledTimes(1);
    expect(importWorkspaceFile.mock.calls[0][0]).toMatchObject({ name: 'my-workspace-2026-10-15.json' });
    // Every light-tier log line names what started the import, so the source is part of the call.
    expect(importWorkspaceFile.mock.calls[0][1]).toMatchObject({ source: expect.stringContaining('Settings') });

    await flushPromises();
    expect(wrapper.find('.settings-error').exists()).toBe(false);
    expect(wrapper.text()).toContain('Imported 3 entities');
    expect(loadEntities.mock.calls.length).toBe(beforeReload + 1);
  });

  it('a refused import says why in Settings, and the entities are left alone', async () => {
    importWorkspaceFile.mockClear();
    importWorkspaceFile.mockRejectedValue(
      Object.assign(new Error('This workspace already has content.'), { status: 409, code: 'WORKSPACE_NOT_EMPTY' }),
    );
    const wrapper = shallowMount(WikiLayout);

    await settingsTab(wrapper).trigger('click');
    const beforeReload = loadEntities.mock.calls.length;
    await chooseFile(wrapper);
    await flushPromises();

    expect(wrapper.get('.settings-error').text()).toBe('This workspace already has content.');
    expect(loadEntities.mock.calls.length).toBe(beforeReload, 'a refused import must not refetch');
    // And the input is usable again: the same file is the one you retry with.
    expect(fileInput(wrapper).attributes('disabled')).toBeUndefined();
  });
});

/**
 * The Workspace group (KOL-071): the name of the workspace this session is in, and a rename for
 * its owner. The name is fetched when Settings opens, not on page load — it is shown nowhere else,
 * and another session may have renamed it since — and the rename goes through the api module, whose
 * own behaviour is its concern. `role` decides whether the field is there at all; the server
 * refuses a non-owner's rename anyway (403 NOT_WORKSPACE_OWNER), which is the error case below.
 *
 * Goes red if the group stops reading the name, if the rename stops reaching the API, or if the
 * field is rendered for a role that may not use it.
 */
describe('WikiLayout workspace group', () => {
  const OWNED = { _id: 'w1', name: 'Alice’s Bible', role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' };

  const SHARED = { _id: 'w2', name: 'The Shared Compendium', role: 'editor', createdAt: '2026-10-09T00:00:00.000Z' };

  const CREATED = { _id: 'w9', name: 'A Second Bible', role: 'owner', createdAt: '2026-10-20T00:00:00.000Z' };

  beforeEach(() => {
    getWorkspace.mockReset();
    listWorkspaces.mockReset();
    renameWorkspace.mockReset();
    selectWorkspace.mockReset();
    createWorkspace.mockReset();
    deleteWorkspace.mockReset();
    deleteWorkspace.mockResolvedValue(undefined);
    getWorkspace.mockResolvedValue({ ...OWNED });
    // One membership: the ordinary case, and — since KOL-123 — one the switcher
    // is shown for anyway, because it is where a created workspace shows up.
    listWorkspaces.mockResolvedValue([{ ...OWNED }]);
    createWorkspace.mockImplementation(async (name) => ({ ...CREATED, name }));
    renameWorkspace.mockImplementation(async (name) => ({ ...OWNED, name }));
    selectWorkspace.mockImplementation(async (id) => (id === SHARED._id ? { ...SHARED } : { ...OWNED }));
  });

  const group = (wrapper) =>
    wrapper.findAll('.mobile-settings-panel .settings-group')
      .find((g) => g.get('.settings-group-title').text() === 'Workspace');

  async function openSettings() {
    const wrapper = shallowMount(WikiLayout);
    // One read on page load, and only one: the role decides whether a write control is on
    // screen at all (KOL-150), so it cannot wait for a Settings open that may never come.
    // Nothing else in the group is fetched until the panel opens.
    await flushPromises();
    expect(getWorkspace).toHaveBeenCalledTimes(1);
    expect(getWorkspace.mock.calls[0][0]).toMatchObject({ source: 'WikiLayout mount' });
    expect(listWorkspaces).not.toHaveBeenCalled();
    getWorkspace.mockClear();
    await settingsTab(wrapper).trigger('click');
    await flushPromises();
    return wrapper;
  }

  it('shows the workspace name, refetched when Settings opens', async () => {
    const wrapper = await openSettings();

    expect(getWorkspace).toHaveBeenCalledTimes(1);
    // Every light-tier log line names what asked, so the source is part of the call.
    expect(getWorkspace.mock.calls[0][0]).toMatchObject({ source: expect.stringContaining('Settings') });
    expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
  });

  it('an owner renames it: the typed name reaches the API and the group shows it', async () => {
    const wrapper = await openSettings();

    await group(wrapper).get('.workspace-input').setValue('The Signal Archive');
    await group(wrapper).get('form.workspace-rename').trigger('submit');
    await flushPromises();

    expect(renameWorkspace).toHaveBeenCalledTimes(1);
    expect(renameWorkspace.mock.calls[0][0]).toBe('The Signal Archive');
    // The light tier names the source and the name being replaced, not just the new value.
    expect(renameWorkspace.mock.calls[0][1]).toMatchObject({
      source: expect.stringContaining('Settings'),
      from: OWNED.name,
    });
    expect(group(wrapper).get('.workspace-name').text()).toBe('The Signal Archive');
    expect(group(wrapper).find('.settings-error').exists()).toBe(false);
  });

  it('trims the typed name, and does not send a rename to the name it already has', async () => {
    const wrapper = await openSettings();

    await group(wrapper).get('.workspace-input').setValue(`  ${OWNED.name}  `);
    await group(wrapper).get('form.workspace-rename').trigger('submit');
    await flushPromises();
    expect(renameWorkspace).not.toHaveBeenCalled();

    await group(wrapper).get('.workspace-input').setValue('  The Trimmed Archive  ');
    await group(wrapper).get('form.workspace-rename').trigger('submit');
    await flushPromises();
    expect(renameWorkspace.mock.calls[0][0]).toBe('The Trimmed Archive');
  });

  it('a member who is not the owner reads the name, with no rename field', async () => {
    getWorkspace.mockResolvedValue({ ...OWNED, role: 'editor' });
    const wrapper = await openSettings();

    expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
    expect(group(wrapper).find('.workspace-rename').exists()).toBe(false);
    expect(group(wrapper).get('.settings-note').text()).toContain('Only an owner can rename');
  });

  /**
   * The switcher (KOL-090). Absent for a one-workspace user, which is every account until
   * invites land: there is nothing to choose between, and a select with one option is a control
   * that only looks like a choice. Present the moment there are two, and choosing one goes
   * through the API — the choice is server-side session state, so a switch the server did not
   * accept is not a switch.
   */
  describe('the switcher', () => {
    it('is there for a user with one workspace too, since they can create a second', async () => {
      const wrapper = await openSettings();

      expect(listWorkspaces).toHaveBeenCalledTimes(1);
      expect(listWorkspaces.mock.calls[0][0]).toMatchObject({ source: expect.stringContaining('Settings') });
      // It used to hide itself here (KOL-090), on the grounds that there was nothing to choose
      // between. KOL-123 made a second workspace something a user can have, and this is where
      // the one they just created appears.
      const select = group(wrapper).get('.workspace-switcher select');
      expect(select.findAll('option').map((o) => o.attributes('value'))).toEqual([OWNED._id]);
      expect(select.element.value).toBe(OWNED._id);
      expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
    });

    it('is absent only when the list did not answer at all', async () => {
      listWorkspaces.mockRejectedValue(new Error('offline'));
      const wrapper = await openSettings();

      expect(group(wrapper).find('.workspace-switcher').exists()).toBe(false);
      // And the name above it is untouched: the two are separate requests.
      expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
      expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    });

    it('lists both for a user with two, with the current one selected', async () => {
      listWorkspaces.mockResolvedValue([{ ...SHARED }, { ...OWNED }]);
      const wrapper = await openSettings();

      const select = group(wrapper).get('.workspace-switcher select');
      expect(select.findAll('option').map((o) => o.attributes('value'))).toEqual([SHARED._id, OWNED._id]);
      // The order is the server's (oldest first), and the value is the resolved workspace —
      // never the first option, which is a different workspace here.
      expect(select.element.value).toBe(OWNED._id);
      expect(select.findAll('option').map((o) => o.text())).toEqual([
        `${SHARED.name} — ${SHARED.role}`,
        `${OWNED.name} — ${OWNED.role}`,
      ]);
    });

    it('choosing another one sends the selection, naming the workspace it leaves', async () => {
      listWorkspaces.mockResolvedValue([{ ...SHARED }, { ...OWNED }]);
      const wrapper = await openSettings();

      await group(wrapper).get('.workspace-switcher select').setValue(SHARED._id);
      await flushPromises();

      expect(selectWorkspace).toHaveBeenCalledTimes(1);
      expect(selectWorkspace.mock.calls[0][0]).toBe(SHARED._id);
      // Every light-tier line names the source and what is being replaced, not just the new value.
      expect(selectWorkspace.mock.calls[0][1]).toMatchObject({
        source: expect.stringContaining('Settings'),
        from: OWNED.name,
      });
    });

    it('does not re-select the workspace already resolved', async () => {
      listWorkspaces.mockResolvedValue([{ ...SHARED }, { ...OWNED }]);
      const wrapper = await openSettings();

      await group(wrapper).get('.workspace-switcher select').setValue(OWNED._id);
      await flushPromises();

      expect(selectWorkspace).not.toHaveBeenCalled();
    });

    it('a refused switch says so, and the group still shows where the session is', async () => {
      listWorkspaces.mockResolvedValue([{ ...SHARED }, { ...OWNED }]);
      selectWorkspace.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
      const wrapper = await openSettings();

      await group(wrapper).get('.workspace-switcher select').setValue(SHARED._id);
      await flushPromises();

      expect(group(wrapper).get('.settings-error').text()).toBe('You are no longer a member of that workspace.');
      expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
    });
  });

  /**
   * The New workspace form (KOL-123). `POST /auth/register` was the only thing in the product
   * that had ever created a workspace, so the switcher above it had nothing to switch between.
   *
   * Three things are pinned here: the name and the chosen template reach the API, "Empty" sends
   * `template: null` (the only kind of workspace an import will write into), and the create is
   * followed by the *existing* select call — the server does not select what it creates, and the
   * client must not pretend otherwise by rendering the new workspace as the current one.
   */
  describe('the New workspace form', () => {
    const form = (wrapper) => group(wrapper).get('form.workspace-create');

    async function fillAndSubmit(wrapper, name, templateKey) {
      await form(wrapper).get('#new-workspace-name').setValue(name);
      if (templateKey !== undefined) await form(wrapper).get('#new-workspace-template').setValue(templateKey);
      await form(wrapper).trigger('submit');
      await flushPromises();
    }

    it('offers each template from GET /templates, plus Empty', async () => {
      const wrapper = await openSettings();

      expect(getTemplates).toHaveBeenCalled();
      const options = form(wrapper).get('#new-workspace-template').findAll('option');
      expect(options.map((o) => o.text())).toEqual([
        'Worldbuilding', 'Software Architecture', 'Empty — nothing to start from',
      ]);
      // A template is the default, as it is at signup; Empty is a choice, not what you get
      // by not choosing.
      expect(form(wrapper).get('#new-workspace-template').element.value).toBe('worldbuilding');
    });

    it('sends the trimmed name and the chosen template, then selects what it created', async () => {
      const wrapper = await openSettings();

      await fillAndSubmit(wrapper, '  A Second Bible  ', 'software-architecture');

      expect(createWorkspace).toHaveBeenCalledTimes(1);
      expect(createWorkspace.mock.calls[0][0]).toBe('A Second Bible');
      expect(createWorkspace.mock.calls[0][1]).toMatchObject({
        template: 'software-architecture',
        // Every light-tier line names what asked for the change, not just the new value.
        source: expect.stringContaining('Settings'),
      });
      // The switcher's list is refreshed, so the new workspace is in it either way.
      expect(listWorkspaces).toHaveBeenCalledTimes(2);
      // And the session moves through the one route that writes it.
      expect(selectWorkspace).toHaveBeenCalledTimes(1);
      expect(selectWorkspace.mock.calls[0][0]).toBe(CREATED._id);
      expect(group(wrapper).find('.settings-error').exists()).toBe(false);
      // The typed name is cleared, so a second create does not repeat the first by accident.
      expect(form(wrapper).get('#new-workspace-name').element.value).toBe('');
    });

    it('sends template: null for Empty — the only workspace an import can land in', async () => {
      const wrapper = await openSettings();

      await fillAndSubmit(wrapper, 'Somewhere To Land', '');

      expect(createWorkspace.mock.calls[0][0]).toBe('Somewhere To Land');
      expect(createWorkspace.mock.calls[0][1].template).toBe(null);
    });

    it('sends nothing without a name, and nothing twice', async () => {
      const wrapper = await openSettings();

      await fillAndSubmit(wrapper, '   ');
      expect(createWorkspace).not.toHaveBeenCalled();
      // The button says so too, rather than only the handler refusing on submit.
      expect(form(wrapper).get('button[type="submit"]').attributes('disabled')).toBeDefined();

      // And the other half of the title (KOL-137): a double-tap, or Enter twice before the first
      // create answers. Both submits are dispatched before either is awaited, so what holds the
      // second is the `workspaceCreating` re-entry guard in the handler — not the button going
      // disabled, which a form submit does not consult.
      await form(wrapper).get('#new-workspace-name').setValue('Only Once');
      const first = form(wrapper).trigger('submit');
      const second = form(wrapper).trigger('submit');
      await Promise.all([first, second]);
      await flushPromises();

      expect(createWorkspace).toHaveBeenCalledTimes(1);
      expect(createWorkspace.mock.calls[0][0]).toBe('Only Once');
    });

    it('says what the cap is when the server refuses one, and selects nothing', async () => {
      createWorkspace.mockRejectedValue(
        Object.assign(new Error('WORKSPACE_LIMIT_REACHED'), { status: 409, limit: 10 }),
      );
      const wrapper = await openSettings();

      await fillAndSubmit(wrapper, 'One Too Many');

      expect(group(wrapper).get('.settings-error').text()).toContain('up to 10 workspaces');
      expect(selectWorkspace).not.toHaveBeenCalled();
      // Still where the session was: a refused create changes nothing on screen.
      expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
    });

    it('says a refused name is a refused name', async () => {
      createWorkspace.mockRejectedValue(
        Object.assign(new Error('INVALID_WORKSPACE_NAME'), { status: 400 }),
      );
      const wrapper = await openSettings();

      await fillAndSubmit(wrapper, 'Whatever The Server Hates');

      expect(group(wrapper).get('.settings-error').text()).toContain('1–80 characters');
      expect(selectWorkspace).not.toHaveBeenCalled();
    });
  });

  /**
   * Deleting this workspace (KOL-133) — the counterpart to the form above, and the verb the
   * product never had: a workspace made by a mis-click used to be permanent.
   *
   * Two presses, because the delete is hard and takes every member's content with it, so the
   * first press is the only warning there is. Owner-only on screen because the server refuses
   * anyone else (403 NOT_WORKSPACE_OWNER) — the client hides the control rather than deciding
   * for itself who an owner is.
   *
   * Goes red if one press can delete, if the control appears for a role that may not use it, or
   * if the server's three refusals stop being told apart on screen.
   *
   * The last four cases are KOL-191: both presses need the id `GET /workspace` carries, and
   * `isOwner` is permissive (KOL-162), so the group is on screen while that read is in flight and
   * after it has failed.
   */
  describe('the Delete workspace control', () => {
    const deleteSection = (wrapper) => group(wrapper).get('.workspace-delete');
    const buttons = (wrapper) => deleteSection(wrapper).findAll('button');
    const byText = (wrapper, text) => buttons(wrapper).find((b) => b.text().includes(text));

    async function arm(wrapper) {
      await byText(wrapper, 'Delete this workspace').trigger('click');
      await flushPromises();
    }

    it('takes two presses: the first only warns, and nothing is sent', async () => {
      const wrapper = await openSettings();

      await arm(wrapper);

      expect(deleteWorkspace).not.toHaveBeenCalled();
      // The warning names what goes, and says it goes for everyone.
      expect(deleteSection(wrapper).text()).toContain('no undo');
      expect(deleteSection(wrapper).text()).toContain(OWNED.name);
      expect(byText(wrapper, 'Keep it')).toBeTruthy();
    });

    it('the second press sends the delete, naming the workspace and what asked', async () => {
      const wrapper = await openSettings();

      await arm(wrapper);
      await byText(wrapper, 'Delete it permanently').trigger('click');
      await flushPromises();

      expect(deleteWorkspace).toHaveBeenCalledTimes(1);
      expect(deleteWorkspace.mock.calls[0][0]).toBe(OWNED._id);
      // Every light-tier line names the source of a change, not just the id.
      expect(deleteWorkspace.mock.calls[0][1]).toMatchObject({
        name: OWNED.name,
        source: expect.stringContaining('Settings'),
      });
      expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    });

    it('Keep it disarms, and the delete is not sent', async () => {
      const wrapper = await openSettings();

      await arm(wrapper);
      await byText(wrapper, 'Keep it').trigger('click');
      await flushPromises();

      expect(byText(wrapper, 'Delete this workspace')).toBeTruthy();
      expect(byText(wrapper, 'Delete it permanently')).toBeUndefined();
      expect(deleteWorkspace).not.toHaveBeenCalled();
    });

    it('is absent for a member who is not an owner', async () => {
      getWorkspace.mockResolvedValue({ ...OWNED, role: 'editor' });
      const wrapper = await openSettings();

      expect(group(wrapper).find('.workspace-delete').exists()).toBe(false);
    });

    it('says what the floor is when the server refuses the last workspace', async () => {
      deleteWorkspace.mockRejectedValue(Object.assign(new Error('LAST_WORKSPACE'), { status: 409 }));
      const wrapper = await openSettings();

      await arm(wrapper);
      await byText(wrapper, 'Delete it permanently').trigger('click');
      await flushPromises();

      expect(group(wrapper).get('.settings-error').text()).toContain('only workspace');
      // Disarmed again, and still on screen: a refused delete changes nothing.
      expect(byText(wrapper, 'Delete this workspace')).toBeTruthy();
      expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
    });

    it('tells a 403 and a 404 apart', async () => {
      deleteWorkspace.mockRejectedValue(Object.assign(new Error('NOT_WORKSPACE_OWNER'), { status: 403 }));
      const wrapper = await openSettings();

      await arm(wrapper);
      await byText(wrapper, 'Delete it permanently').trigger('click');
      await flushPromises();
      expect(group(wrapper).get('.settings-error').text()).toContain('Only an owner');

      deleteWorkspace.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
      await arm(wrapper);
      await byText(wrapper, 'Delete it permanently').trigger('click');
      await flushPromises();
      expect(group(wrapper).get('.settings-error').text()).toContain('already gone');
    });

    /**
     * The unresolved read (KOL-191). `confirmWorkspaceDelete` used to open
     * `if (workspaceDeleting.value || !workspace.value) return;`, so in exactly the window
     * `isOwner` renders this group into, the second press — the one past the arming warning, on
     * the one destructive control in Settings — sent no request, started no spinner, wrote no
     * error and left the button still reading "Delete it permanently". Nothing on screen told
     * that apart from a delete that worked, so the next press was a second one.
     *
     * Falsification: drop `|| !workspace` from the arm button and the first two cases arm into
     * nothing; put the silent return back and the last case fails on the error it never wrote;
     * drop the note and the first two fail on the sentence that says which window this is.
     */
    const armButton = (wrapper) => byText(wrapper, 'Delete this workspace');

    /** Settings opened over a `GET /workspace` that does not answer — no assertion that it did. */
    async function openSettingsOverUnresolvedRead() {
      const wrapper = shallowMount(WikiLayout);
      await flushPromises();
      await settingsTab(wrapper).trigger('click');
      await flushPromises();
      return wrapper;
    }

    it('holds the arm button while the read is still in flight, and says that is what it is', async () => {
      // Not an edge: it is every user's first paint, and Settings can be opened inside it.
      getWorkspace.mockReturnValue(new Promise(() => {}));
      const wrapper = await openSettingsOverUnresolvedRead();

      // The group renders — `isOwner` is permissive on purpose — and the control is visibly held.
      expect(group(wrapper).find('.workspace-delete').exists()).toBe(true);
      expect(armButton(wrapper).attributes('disabled')).toBeDefined();
      expect(deleteSection(wrapper).text()).toContain('still loading');
      // Nothing has failed yet, so there is nothing to retry.
      expect(byText(wrapper, 'Try again')).toBeUndefined();
      expect(deleteWorkspace).not.toHaveBeenCalled();
    });

    it('a failed read is held too, said readably, and retried from here', async () => {
      getWorkspace.mockRejectedValue(Object.assign(new Error('500'), { status: 500 }));
      const wrapper = await openSettingsOverUnresolvedRead();

      expect(armButton(wrapper).attributes('disabled')).toBeDefined();
      expect(deleteSection(wrapper).text()).toContain('did not load');
      // The group's own message, in words, next to the control that is held by it.
      expect(group(wrapper).get('.settings-error').text()).toContain('Could not load');

      getWorkspace.mockReset();
      getWorkspace.mockResolvedValue({ ...OWNED });
      await byText(wrapper, 'Try again').trigger('click');
      await flushPromises();

      // The retry is the read the group already had, named as the retry it is.
      expect(getWorkspace).toHaveBeenCalledTimes(1);
      expect(getWorkspace.mock.calls[0][0]).toMatchObject({ source: expect.stringContaining('retry') });
      expect(group(wrapper).find('.settings-error').exists()).toBe(false);
      expect(deleteSection(wrapper).text()).not.toContain('did not load');
      expect(armButton(wrapper).attributes('disabled')).toBeUndefined();
    });

    it('is neither held nor explained once the read lands as owner: the two presses still delete', async () => {
      const wrapper = await openSettings();

      expect(armButton(wrapper).attributes('disabled')).toBeUndefined();
      expect(deleteSection(wrapper).text()).not.toContain('still loading');
      expect(byText(wrapper, 'Try again')).toBeUndefined();

      await arm(wrapper);
      await byText(wrapper, 'Delete it permanently').trigger('click');
      await flushPromises();

      expect(deleteWorkspace).toHaveBeenCalledTimes(1);
      expect(deleteWorkspace.mock.calls[0][0]).toBe(OWNED._id);
      expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    });

    it('confirming with no workspace says nothing was deleted, and sends no DELETE', async () => {
      getWorkspace.mockReturnValue(new Promise(() => {}));
      const wrapper = await openSettingsOverUnresolvedRead();

      // Past the disabled button on purpose: this is the silent return the item is about.
      await wrapper.vm.confirmWorkspaceDelete();
      await flushPromises();

      expect(deleteWorkspace).not.toHaveBeenCalled();
      const said = group(wrapper).get('.settings-error').text();
      expect(said).toContain('Nothing was deleted');
      expect(said).toContain('has not loaded');
    });
  });

  it('a refused rename says so in Settings', async () => {
    renameWorkspace.mockRejectedValue(Object.assign(new Error('NOT_WORKSPACE_OWNER'), { status: 403 }));
    const wrapper = await openSettings();

    await group(wrapper).get('.workspace-input').setValue('Editor Was Here');
    await group(wrapper).get('form.workspace-rename').trigger('submit');
    await flushPromises();

    expect(group(wrapper).get('.settings-error').text()).toBe('Only an owner can rename this workspace.');
    // The name on screen is still the stored one, not the refused edit.
    expect(group(wrapper).get('.workspace-name').text()).toBe(OWNED.name);
  });
});

/**
 * Collaborators (KOL-124): the first thing in the product that can produce a member who is not
 * the owner, and the one place an invitation is ever seen — nothing is delivered, so an invite
 * that the UI did not show would be an invite nobody could accept.
 *
 * What these pin: the member list and both invite lists are read when Settings opens; the owner's
 * controls are rendered for an owner and absent for anyone else (the server refuses them either
 * way, so this is about not offering what will be refused); the form's address and role reach the
 * API; a refusal is said in words next to the control that caused it, with the list re-read so the
 * screen shows the server's state and not the click; and Accept/Decline reach the API and refresh
 * the switcher's list, because a joined workspace belongs in it.
 *
 * Goes red if the group stops reading any of the three lists, if an owner-only control is rendered
 * for an editor, if the "no email is sent" note is dropped, or if a refusal is swallowed.
 */
describe('WikiLayout collaborators', () => {
  const OWNED = { _id: 'w1', name: 'Alice’s Bible', role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' };
  const MEMBERS = [
    { userId: 'u1', email: 'alice@example.test', role: 'owner', isOwner: true },
    { userId: 'u2', email: 'bob@example.test', role: 'editor', isOwner: false },
  ];
  const INVITATION = {
    _id: 'i1',
    workspaceId: 'w2',
    workspaceName: 'The Shared Compendium',
    role: 'editor',
    invitedByEmail: 'carol@example.test',
    createdAt: '2026-10-30T00:00:00.000Z',
  };

  beforeEach(() => {
    for (const mock of [
      getWorkspace, listWorkspaces, listMembers, listWorkspaceInvites, listMyInvites,
      inviteCollaborator, withdrawInvite, setMemberRole, removeMember, acceptInvite, declineInvite,
    ]) mock.mockReset();
    getWorkspace.mockResolvedValue({ ...OWNED });
    listWorkspaces.mockResolvedValue([{ ...OWNED }]);
    listMembers.mockResolvedValue(MEMBERS.map((m) => ({ ...m })));
    listWorkspaceInvites.mockResolvedValue([]);
    listMyInvites.mockResolvedValue([]);
    inviteCollaborator.mockImplementation(async (email, { role } = {}) => ({ _id: 'i9', email, role: role ?? 'editor' }));
    setMemberRole.mockImplementation(async (userId, role) => ({ userId, role }));
    acceptInvite.mockResolvedValue({ _id: 'w2', name: INVITATION.workspaceName, role: 'editor', createdAt: INVITATION.createdAt });
  });

  const groupNamed = (wrapper, title) =>
    wrapper.findAll('.mobile-settings-panel .settings-group')
      .find((g) => g.get('.settings-group-title').text() === title);

  async function openSettings() {
    const wrapper = shallowMount(WikiLayout);
    expect(listMembers).not.toHaveBeenCalled();   // nothing is fetched on page load
    await settingsTab(wrapper).trigger('click');
    await flushPromises();
    return wrapper;
  }

  it('reads the members and both invite lists when Settings opens, and names what asked', async () => {
    const wrapper = await openSettings();

    for (const mock of [listMembers, listWorkspaceInvites, listMyInvites]) {
      expect(mock).toHaveBeenCalledTimes(1);
      expect(mock.mock.calls[0][0]).toMatchObject({ source: expect.stringContaining('Settings') });
    }
    const rows = groupNamed(wrapper, 'Collaborators').findAll('.member-row');
    expect(rows.map((r) => r.get('.member-email').text())).toEqual(['alice@example.test', 'bob@example.test']);
  });

  it('an owner gets a role select and a Remove for each member, plus the invite form', async () => {
    const wrapper = await openSettings();
    const group = groupNamed(wrapper, 'Collaborators');

    const roles = group.findAll('.member-row select');
    expect(roles.length).toBe(2);
    expect(roles[1].element.value).toBe('editor');
    expect(group.findAll('.member-row button').map((b) => b.text())).toEqual(['Remove', 'Remove']);
    expect(group.find('form.invite-form').exists()).toBe(true);
    // The honest part: nothing is delivered, so the form has to say so.
    expect(group.get('form.invite-form .settings-note').text()).toContain('No email is sent');
  });

  it('a member who is not the owner reads the list and is offered no control on it', async () => {
    getWorkspace.mockResolvedValue({ ...OWNED, role: 'editor' });
    const wrapper = await openSettings();
    const group = groupNamed(wrapper, 'Collaborators');

    expect(group.findAll('.member-row select').length).toBe(0);
    expect(group.findAll('.member-row button').length).toBe(0);
    expect(group.find('form.invite-form').exists()).toBe(false);
    expect(group.findAll('.member-role-label').map((r) => r.text())).toEqual(['owner', 'editor']);
  });

  it('the invite form sends the typed address and the chosen role, then clears and re-reads', async () => {
    const wrapper = await openSettings();
    const group = groupNamed(wrapper, 'Collaborators');

    await group.get('#invite-email').setValue('  New.Person@Example.test  ');
    await group.get('#invite-role').setValue('viewer');
    await group.get('form.invite-form').trigger('submit');
    await flushPromises();

    expect(inviteCollaborator).toHaveBeenCalledTimes(1);
    expect(inviteCollaborator.mock.calls[0][0]).toBe('New.Person@Example.test');
    expect(inviteCollaborator.mock.calls[0][1]).toMatchObject({ role: 'viewer', source: expect.stringContaining('Settings') });
    expect(group.get('#invite-email').element.value).toBe('');
    expect(listWorkspaceInvites).toHaveBeenCalledTimes(2);   // the pending list, refreshed
    expect(group.find('.settings-error').exists()).toBe(false);
  });

  it('says what a refused invite or role change was refused for, and keeps the server\'s state on screen', async () => {
    inviteCollaborator.mockRejectedValue(Object.assign(new Error('ALREADY_A_MEMBER'), { status: 409 }));
    setMemberRole.mockRejectedValue(Object.assign(new Error('LAST_OWNER'), { status: 409 }));
    const wrapper = await openSettings();
    const group = groupNamed(wrapper, 'Collaborators');

    await group.get('#invite-email').setValue('bob@example.test');
    await group.get('form.invite-form').trigger('submit');
    await flushPromises();
    expect(group.get('.settings-error').text()).toContain('already a member');

    await group.findAll('.member-row select')[0].setValue('editor');
    await flushPromises();
    expect(group.get('.settings-error').text()).toBe('A workspace has to keep at least one owner.');
    // Re-read after the refusal, so the select shows the role the server still holds.
    expect(listMembers).toHaveBeenCalledTimes(2);
    expect(group.findAll('.member-row select')[0].element.value).toBe('owner');
  });

  it('withdraws a pending invite and removes a member through the API', async () => {
    listWorkspaceInvites.mockResolvedValue([{ _id: 'i7', email: 'waiting@example.test', role: 'editor' }]);
    const wrapper = await openSettings();
    const group = groupNamed(wrapper, 'Collaborators');

    expect(group.get('.pending-invites .invite-label').text()).toContain('waiting@example.test');
    await group.get('.pending-invites .invite-row button').trigger('click');
    await flushPromises();
    expect(withdrawInvite).toHaveBeenCalledWith('i7', expect.objectContaining({ email: 'waiting@example.test' }));

    await group.findAll('.member-row button')[1].trigger('click');
    await flushPromises();
    expect(removeMember).toHaveBeenCalledWith('u2', expect.objectContaining({ email: 'bob@example.test', role: 'editor' }));
  });

  describe('invitations for this account', () => {
    beforeEach(() => { listMyInvites.mockResolvedValue([{ ...INVITATION }]); });

    it('names the workspace, the role and who asked', async () => {
      const wrapper = await openSettings();
      const group = groupNamed(wrapper, 'Invitations for you');

      expect(group.get('.invite-label').text()).toContain('The Shared Compendium');
      expect(group.get('.invite-label').text()).toContain('editor');
      expect(group.get('.invite-from').text()).toContain('carol@example.test');
    });

    it('accepting reaches the API and refreshes the switcher, without moving this tab', async () => {
      const wrapper = await openSettings();
      const buttons = groupNamed(wrapper, 'Invitations for you').findAll('button');
      expect(buttons.map((b) => b.text())).toEqual(['Accept', 'Decline']);

      await buttons[0].trigger('click');
      await flushPromises();

      expect(acceptInvite).toHaveBeenCalledWith('i1', expect.objectContaining({ source: expect.stringContaining('Settings') }));
      expect(listWorkspaces).toHaveBeenCalledTimes(2);   // the new membership belongs in the switcher
      expect(selectWorkspace).not.toHaveBeenCalled();    // accepting is not selecting (KOL-090)
      expect(listMyInvites).toHaveBeenCalledTimes(2);
    });

    it('declining reaches the API and the invitation goes', async () => {
      const wrapper = await openSettings();
      await groupNamed(wrapper, 'Invitations for you').findAll('button')[1].trigger('click');
      listMyInvites.mockResolvedValue([]);
      await flushPromises();

      expect(declineInvite).toHaveBeenCalledWith('i1', expect.objectContaining({ workspaceName: 'The Shared Compendium' }));
    });

    it('is absent for an account with none', async () => {
      listMyInvites.mockResolvedValue([]);
      const wrapper = await openSettings();
      expect(groupNamed(wrapper, 'Invitations for you')).toBeUndefined();
    });

    /**
     * Where a refused Accept or Decline is said (KOL-137). Both used to write `collabError`,
     * which is rendered in exactly one place — inside Collaborators, the group below — so the
     * refusal appeared under a list it was not about while the row it *was* about vanished in the
     * reload that follows. These pin the message to the group the two buttons live in, and the
     * group to the message: it stays mounted while it has something to explain, which is the only
     * way an explanation survives a reload that comes back with no invitations left.
     */
    const GONE = () => Object.assign(new Error('Not found'), { status: 404 });
    const GONE_SAID = 'That is no longer there — reopening Settings will refresh it.';

    it('says a refused Accept in its own group, not down in Collaborators', async () => {
      acceptInvite.mockRejectedValue(GONE());
      const wrapper = await openSettings();

      await groupNamed(wrapper, 'Invitations for you').findAll('button')[0].trigger('click');
      await flushPromises();

      expect(groupNamed(wrapper, 'Invitations for you').get('.settings-error').text()).toBe(GONE_SAID);
      expect(groupNamed(wrapper, 'Collaborators').find('.settings-error').exists()).toBe(false);
    });

    it('says a refused Decline in its own group, not down in Collaborators', async () => {
      declineInvite.mockRejectedValue(GONE());
      const wrapper = await openSettings();

      await groupNamed(wrapper, 'Invitations for you').findAll('button')[1].trigger('click');
      await flushPromises();

      expect(groupNamed(wrapper, 'Invitations for you').get('.settings-error').text()).toBe(GONE_SAID);
      expect(groupNamed(wrapper, 'Collaborators').find('.settings-error').exists()).toBe(false);
    });

    it('keeps the explanation when the reload after it comes back with no invitations', async () => {
      // The workspace was deleted while the panel was open: the Accept 404s, and the list that
      // both handlers re-read in `finally` no longer has the row the message is about.
      acceptInvite.mockRejectedValue(GONE());
      listMyInvites.mockReset();
      listMyInvites.mockResolvedValueOnce([{ ...INVITATION }]).mockResolvedValue([]);
      const wrapper = await openSettings();

      await groupNamed(wrapper, 'Invitations for you').findAll('button')[0].trigger('click');
      await flushPromises();

      const group = groupNamed(wrapper, 'Invitations for you');
      expect(group).toBeDefined();
      expect(group.findAll('.invite-row').length).toBe(0);
      expect(group.get('.settings-error').text()).toBe(GONE_SAID);
    });

    it('a successful accept clears it and leaves no empty group behind', async () => {
      declineInvite.mockRejectedValue(GONE());
      const wrapper = await openSettings();

      await groupNamed(wrapper, 'Invitations for you').findAll('button')[1].trigger('click');
      await flushPromises();
      expect(groupNamed(wrapper, 'Invitations for you').get('.settings-error').text()).toBe(GONE_SAID);

      // The other invitation's Accept works, and takes the last row with it.
      listMyInvites.mockResolvedValue([]);
      await groupNamed(wrapper, 'Invitations for you').findAll('button')[0].trigger('click');
      await flushPromises();

      expect(acceptInvite).toHaveBeenCalledTimes(1);
      expect(groupNamed(wrapper, 'Invitations for you')).toBeUndefined();
    });

    it('does not carry a refusal into the next time Settings is opened', async () => {
      acceptInvite.mockRejectedValue(GONE());
      const wrapper = await openSettings();

      await groupNamed(wrapper, 'Invitations for you').findAll('button')[0].trigger('click');
      await flushPromises();
      expect(groupNamed(wrapper, 'Invitations for you').get('.settings-error').text()).toBe(GONE_SAID);

      listMyInvites.mockResolvedValue([]);
      await wrapper.get('.settings-close').trigger('click');
      await settingsTab(wrapper).trigger('click');
      await flushPromises();

      expect(groupNamed(wrapper, 'Invitations for you')).toBeUndefined();
    });
  });
});

/**
 * The Password group (KOL-074): the way an account changes its password without being deleted and
 * rebuilt. It sits beside Passkeys because the two are the ways into an account, and it reads
 * nothing when Settings opens — there is no list here to go stale, so unlike Passkeys it is not
 * mounted behind `settingsVisible`.
 *
 * What is pinned here is that the form posts: the typed current and new password reach
 * changePassword(), naming the source (every light-tier log line says what asked for a change,
 * not just that one happened), and the passkey button posts the same new password through the
 * assertion path instead. Plus the two refusals a user can act on — the server's own sentence for
 * a wrong current password, and the minimum held locally so an opaque 400 is not how the rule is
 * discovered. What the API module does with the response is its own concern (api/auth.js), and
 * what the server does with the request is tests/http/password.test.js.
 *
 * Goes red if the group is dropped, if either button stops posting, if the submit stops being held
 * while the new password is too short, or if a 403 stops showing the server's message.
 */
describe('WikiLayout password group', () => {
  beforeEach(() => {
    changePassword.mockReset();
    changePasswordWithPasskey.mockReset();
    changePassword.mockResolvedValue({ ok: true });
    changePasswordWithPasskey.mockResolvedValue({ ok: true });
  });

  const group = (wrapper) =>
    wrapper.findAll('.mobile-settings-panel .settings-group')
      .find((g) => g.get('.settings-group-title').text() === 'Password');

  async function openSettings() {
    const wrapper = shallowMount(WikiLayout);
    await settingsTab(wrapper).trigger('click');
    await flushPromises();
    expect(changePassword).not.toHaveBeenCalled();   // nothing is posted on open
    return wrapper;
  }

  const fill = async (wrapper, { current = 'correct-horse-battery-staple', next = 'a-different-horse-entirely' } = {}) => {
    await group(wrapper).get('input[autocomplete="current-password"]').setValue(current);
    await group(wrapper).get('input[autocomplete="new-password"]').setValue(next);
  };

  const buttons = (wrapper) => group(wrapper).findAll('button');

  it('posts the typed passwords, naming what asked, and says the change landed', async () => {
    const wrapper = await openSettings();
    await fill(wrapper);

    await group(wrapper).get('form.password-change').trigger('submit');
    await flushPromises();

    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(changePassword.mock.calls[0][0]).toEqual({
      currentPassword: 'correct-horse-battery-staple',
      newPassword: 'a-different-horse-entirely',
    });
    // The light tier names the source of a change, not just that one happened.
    expect(changePassword.mock.calls[0][1]).toMatchObject({ source: expect.stringContaining('Settings') });

    expect(group(wrapper).get('.settings-done').text()).toContain('Password changed');
    expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    // Neither password is left in the form afterwards.
    expect(group(wrapper).get('input[autocomplete="current-password"]').element.value).toBe('');
    expect(group(wrapper).get('input[autocomplete="new-password"]').element.value).toBe('');
  });

  it('the passkey button posts the same new password through the assertion path', async () => {
    const wrapper = await openSettings();
    await fill(wrapper, { current: '' });

    await buttons(wrapper).find((b) => b.text().includes('passkey')).trigger('click');
    await flushPromises();

    expect(changePassword).not.toHaveBeenCalled();
    expect(changePasswordWithPasskey).toHaveBeenCalledTimes(1);
    expect(changePasswordWithPasskey.mock.calls[0][0]).toBe('a-different-horse-entirely');
    expect(changePasswordWithPasskey.mock.calls[0][1]).toMatchObject({ source: expect.stringContaining('Settings') });
    expect(group(wrapper).get('.settings-done').exists()).toBe(true);
  });

  it('holds both buttons while the new password is under the minimum, and states it', async () => {
    const wrapper = await openSettings();
    expect(group(wrapper).get('.settings-note').text()).toContain('At least 12 characters');

    await fill(wrapper, { next: 'a'.repeat(11) });
    for (const button of buttons(wrapper)) expect(button.attributes('disabled')).toBeDefined();

    await group(wrapper).get('form.password-change').trigger('submit');
    await flushPromises();
    expect(changePassword).not.toHaveBeenCalled();

    await fill(wrapper, { next: 'a'.repeat(12) });
    for (const button of buttons(wrapper)) expect(button.attributes('disabled')).toBeUndefined();
  });

  it("a refused change shows the server's sentence and keeps the group open", async () => {
    // 403: the re-authentication failed, the session did not (docs/api.md#password).
    changePassword.mockRejectedValue(Object.assign(new Error('Incorrect password'), { status: 403 }));
    const wrapper = await openSettings();
    await fill(wrapper);

    await group(wrapper).get('form.password-change').trigger('submit');
    await flushPromises();

    expect(group(wrapper).get('.settings-error').text()).toBe('Incorrect password');
    expect(group(wrapper).find('.settings-done').exists()).toBe(false);
    // The typed current password stays, so the correction is one field away.
    expect(group(wrapper).get('input[autocomplete="current-password"]').element.value).toBe('correct-horse-battery-staple');
  });

  it('a dismissed passkey prompt is not an error', async () => {
    changePasswordWithPasskey.mockRejectedValue(Object.assign(new Error('cancelled'), { name: 'NotAllowedError' }));
    const wrapper = await openSettings();
    await fill(wrapper, { current: '' });

    await buttons(wrapper).find((b) => b.text().includes('passkey')).trigger('click');
    await flushPromises();

    expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    expect(group(wrapper).find('.settings-done').exists()).toBe(false);
  });
});

/**
 * Sign out everywhere else (KOL-076): in the Account group beside Log Out, because the two ways out
 * of an account belong together. Two steps on purpose — the row sits under Log Out, and the cost of
 * a mis-tap is every other device having to sign in again — so what is pinned here is that nothing
 * is posted until the form is armed *and* confirmed, that the password typed is what goes out, and
 * that a refusal keeps the server's own sentence. What the route itself does is pinned in
 * server/tests/http/sessionRevocation.test.js.
 */
describe('WikiLayout sign out everywhere', () => {
  beforeEach(() => {
    revokeOtherSessions.mockReset();
    revokeOtherSessionsWithPasskey.mockReset();
    revokeOtherSessions.mockResolvedValue({ ok: true, revokedAt: '2026-10-15T12:00:00.000Z' });
    revokeOtherSessionsWithPasskey.mockResolvedValue({ ok: true, revokedAt: '2026-10-15T12:00:00.000Z' });
  });

  const group = (wrapper) =>
    wrapper.findAll('.mobile-settings-panel .settings-group')
      .find((g) => g.get('.settings-group-title').text() === 'Account');

  const row = (wrapper) =>
    group(wrapper).findAll('button').find((b) => b.text() === 'Sign out everywhere else');

  async function openSettings() {
    const wrapper = shallowMount(WikiLayout);
    await settingsTab(wrapper).trigger('click');
    await flushPromises();
    expect(revokeOtherSessions).not.toHaveBeenCalled();   // nothing is posted on open
    return wrapper;
  }

  /** Arms the confirmation and answers with its password input. */
  async function arm(wrapper) {
    expect(group(wrapper).find('form.revoke-all').exists()).toBe(false);
    await row(wrapper).trigger('click');
    const form = group(wrapper).get('form.revoke-all');
    // Arming alone posts nothing: that is what makes this two steps rather than one.
    expect(revokeOtherSessions).not.toHaveBeenCalled();
    return form;
  }

  it('asks for the password before it posts, then names what asked and says it landed', async () => {
    const wrapper = await openSettings();
    const form = await arm(wrapper);

    const input = form.get('input[autocomplete="current-password"]');
    expect(input.attributes('type')).toBe('password');
    // Held until something is typed: the server refuses an empty one anyway.
    expect(form.get('button[type="submit"]').attributes('disabled')).toBeDefined();

    await input.setValue('correct-horse-battery-staple');
    expect(form.get('button[type="submit"]').attributes('disabled')).toBeUndefined();
    await form.trigger('submit');
    await flushPromises();

    expect(revokeOtherSessions).toHaveBeenCalledTimes(1);
    expect(revokeOtherSessions.mock.calls[0][0]).toEqual({ password: 'correct-horse-battery-staple' });
    // The light tier names the source of a change, not just that one happened.
    expect(revokeOtherSessions.mock.calls[0][1]).toMatchObject({ source: expect.stringContaining('Settings') });

    expect(group(wrapper).get('.settings-done').text()).toContain('still signed in');
    expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    // The form closes and keeps no password: the row is back to one tap from armed.
    expect(group(wrapper).find('form.revoke-all').exists()).toBe(false);
    expect(row(wrapper).exists()).toBe(true);
  });

  it('the passkey button confirms the same revocation without a password', async () => {
    const wrapper = await openSettings();
    const form = await arm(wrapper);

    await form.findAll('button').find((b) => b.text().includes('passkey')).trigger('click');
    await flushPromises();

    expect(revokeOtherSessions).not.toHaveBeenCalled();
    expect(revokeOtherSessionsWithPasskey).toHaveBeenCalledTimes(1);
    expect(revokeOtherSessionsWithPasskey.mock.calls[0][0]).toMatchObject({ source: expect.stringContaining('Settings') });
    expect(group(wrapper).get('.settings-done').exists()).toBe(true);
  });

  it('cancelling the confirmation posts nothing and leaves the row armed again', async () => {
    const wrapper = await openSettings();
    const form = await arm(wrapper);
    await form.get('input[autocomplete="current-password"]').setValue('correct-horse-battery-staple');

    await form.findAll('button').find((b) => b.text() === 'Cancel').trigger('click');

    expect(revokeOtherSessions).not.toHaveBeenCalled();
    expect(group(wrapper).find('form.revoke-all').exists()).toBe(false);
    expect(group(wrapper).find('.settings-done').exists()).toBe(false);

    // And the password typed before cancelling is not still sitting in the re-armed form.
    await row(wrapper).trigger('click');
    expect(group(wrapper).get('form.revoke-all').get('input[autocomplete="current-password"]').element.value).toBe('');
  });

  it("a refused revocation shows the server's sentence and keeps the form open", async () => {
    // 403: the re-authentication failed, the session did not (docs/api.md#sessions).
    revokeOtherSessions.mockRejectedValue(Object.assign(new Error('Incorrect password'), { status: 403 }));
    const wrapper = await openSettings();
    const form = await arm(wrapper);
    await form.get('input[autocomplete="current-password"]').setValue('wrong-horse-battery-staple');

    await form.trigger('submit');
    await flushPromises();

    expect(group(wrapper).get('.settings-error').text()).toBe('Incorrect password');
    expect(group(wrapper).find('.settings-done').exists()).toBe(false);
    // Still armed, with the typed password left in place: the correction is one field away.
    expect(group(wrapper).get('form.revoke-all').get('input[autocomplete="current-password"]').element.value)
      .toBe('wrong-horse-battery-staple');
  });

  it('a dismissed passkey prompt is not an error', async () => {
    revokeOtherSessionsWithPasskey.mockRejectedValue(Object.assign(new Error('cancelled'), { name: 'NotAllowedError' }));
    const wrapper = await openSettings();
    const form = await arm(wrapper);

    await form.findAll('button').find((b) => b.text().includes('passkey')).trigger('click');
    await flushPromises();

    expect(group(wrapper).find('.settings-error').exists()).toBe(false);
    expect(group(wrapper).find('.settings-done').exists()).toBe(false);
    expect(group(wrapper).find('form.revoke-all').exists()).toBe(true);
  });
});

/**
 * Live sync's other half (KOL-102): the layout's answer to the two frames that stand for a write
 * touching many rows at once — `draft:applied` and `workspace:imported`. Both are a single frame
 * for a whole bulk write, so neither can say which rows moved and both have to refetch; and the
 * server excludes the client that did the write, so a frame arriving here is always someone
 * else's. The handlers are read off the mocked composable rather than delivered over a socket.
 *
 * Falsification: drop either handler from the `useEvents` call in WikiLayout.vue and the matching
 * case fails on the refetch it never asked for.
 */
const sseHandlers = () => {
  expect(useEvents).toHaveBeenCalled();
  return useEvents.mock.calls[useEvents.mock.calls.length - 1][0];
};

describe('WikiLayout live sync', () => {
  beforeEach(() => {
    useEvents.mockClear();
    loadEntities.mockClear();
    selectEntity.mockClear();
    addToast.mockClear();
  });

  it('reloads the sidebar and says who when another client applies a draft', async () => {
    const wrapper = shallowMount(WikiLayout);
    const before = loadEntities.mock.calls.length;

    sseHandlers().onDraftApplied({
      draftId: 'd1', applied: 30, failed: 0, blocked: 0, skipped: 0,
      actor: { label: 'alice@example.test', type: 'generator' },
    });
    await wrapper.vm.$nextTick();

    expect(loadEntities.mock.calls.length).toBe(before + 1);
    // The reason names the source, as every other load here does.
    expect(loadEntities.mock.calls.at(-1)[0]).toMatch(/draft/i);
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0]).toMatchObject({ actorLabel: 'alice@example.test' });
    expect(addToast.mock.calls[0][0].message).toContain('30');
  });

  it('reloads the sidebar and says who when another client imports a workspace', async () => {
    const wrapper = shallowMount(WikiLayout);
    const before = loadEntities.mock.calls.length;

    sseHandlers().onWorkspaceImported({
      version: 'kol-emet/workspace-export@1',
      imported: { entities: 18, relationshipGroups: 7, openQuestions: 3 },
      actor: { label: 'alice@example.test', type: 'user' },
    });
    await wrapper.vm.$nextTick();

    expect(loadEntities.mock.calls.length).toBe(before + 1);
    expect(loadEntities.mock.calls.at(-1)[0]).toMatch(/import/i);
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain('18 entities');
  });

  /**
   * The open-question frames (KOL-116). The panel renders questions from the populated
   * `entity.open_questions` it was handed, so the layout's answer to a frame is a refetch of the
   * entity on screen — and only when the frame touches it, which is what the payload's `entry_ids`
   * are for. A frame about an entity nobody is looking at has nothing to update: the sidebar shows
   * no questions.
   *
   * Falsification: drop any one `onQuestion*` handler from the `useEvents` call and that case fails
   * on the refetch it never asked for; ignore `entry_ids` and refetch unconditionally and the
   * "another entity" case fails; look only at `entry_ids` and the delete case fails (a question
   * removed from this entity is not in them).
   */
  const onScreen = (entity) => {
    stubbedEntities.last.selectedEntity.value = entity;
  };
  const PANEL = { _id: 'e1', title: 'Boiler Room', open_questions: [{ _id: 'q1', question: 'Who stokes it?', status: 'open' }] };

  it('refetches the open entity and says so when another client adds a question to it', async () => {
    const wrapper = shallowMount(WikiLayout);
    onScreen({ ...PANEL });
    selectEntity.mockClear();

    sseHandlers().onQuestionCreated({
      question: { _id: 'q2', question: 'And how fast?', status: 'open' }, entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/question:\*/));
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0]).toMatchObject({ entityId: 'e1', entityTitle: 'Boiler Room' });
    expect(addToast.mock.calls[0][0].message).toMatch(/question/i);
  });

  it('refetches when a question is resolved or renamed on the open entity', async () => {
    const wrapper = shallowMount(WikiLayout);
    onScreen({ ...PANEL });
    selectEntity.mockClear();

    sseHandlers().onQuestionUpdated({
      question: { _id: 'q1', question: 'Who stokes it?', status: 'resolved' }, entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/question:\*/));
    expect(addToast).toHaveBeenCalledTimes(1);
  });

  it('refetches when a question the open entity is showing is deleted, though it names no entity', async () => {
    // A delete's `entry_ids` are the links that existed; a question moved *off* this entity names
    // somewhere else entirely. Either way the panel is holding a row the server no longer has.
    const wrapper = shallowMount(WikiLayout);
    onScreen({ ...PANEL });
    selectEntity.mockClear();

    sseHandlers().onQuestionDeleted({
      questionId: 'q1', question: { _id: 'q1', question: 'Who stokes it?', status: 'open' }, entry_ids: [],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/question:\*/));
  });

  it('ignores a question frame for another entity, and one with no panel open', async () => {
    const wrapper = shallowMount(WikiLayout);
    onScreen({ ...PANEL });
    selectEntity.mockClear();

    sseHandlers().onQuestionCreated({
      question: { _id: 'q9', question: 'Whose shed?', status: 'open' }, entry_ids: ['e2'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();

    // And with nothing on screen there is nothing to refetch either.
    onScreen(null);
    sseHandlers().onQuestionCreated({
      question: { _id: 'q9', question: 'Whose shed?', status: 'open' }, entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
  });

  /**
   * The relationship-group frames (KOL-149). Two listeners, and they are not the same shape: the
   * graph redraws on *every* frame, because relationships are the whole of what it draws and it
   * read the group list once on mount, while the panel refetches only when the frame touches it.
   *
   * Falsification: drop any one `onGroup*` handler from the `useEvents` call and that case fails;
   * gate the graph reload on the frame touching the panel and the "no panel" case fails; look only
   * at `entityIds` and the deleted-group case fails (a group the panel renders through a parent is
   * not in them).
   */
  const graphReload = vi.fn();
  const GraphStub = { name: 'GraphView', methods: { reload: graphReload }, template: '<div class="graph-stub" />' };
  const GROUP_FRAME = {
    group: { _id: 'g1', label: 'Runs through', members: [] },
    entityIds: ['e1', 'e2'],
  };

  /** The layout with the graph overlay open, so a frame has a graph to reload. */
  async function withGraphOpen() {
    graphReload.mockClear();
    const wrapper = shallowMount(WikiLayout, { global: { stubs: { GraphView: GraphStub } } });
    wrapper.findComponent(EntitySidebar).vm.$emit('graph');
    await wrapper.vm.$nextTick();
    return wrapper;
  }

  it('redraws the graph and refetches the open entity when another client changes a relationship on it', async () => {
    const wrapper = await withGraphOpen();
    onScreen({ ...PANEL, relationships: [] });
    selectEntity.mockClear();

    sseHandlers().onGroupUpdated(GROUP_FRAME);
    await wrapper.vm.$nextTick();

    // In place, not a remount: the viewer keeps their zoom, pan and layout.
    expect(graphReload).toHaveBeenCalledTimes(1);
    expect(graphReload.mock.calls[0][0]).toMatch(/group:updated/);
    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/group:updated/));
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0]).toMatchObject({ entityId: 'e1', entityTitle: 'Boiler Room' });
    expect(addToast.mock.calls[0][0].message).toMatch(/relationship/i);
  });

  it('redraws the graph for a frame about entities nobody is looking at', async () => {
    // The sidebar shows no relationships, so there is nothing to refetch — but the graph is
    // drawing the edge that just changed, whoever it belongs to.
    const wrapper = await withGraphOpen();
    onScreen(null);

    sseHandlers().onGroupCreated(GROUP_FRAME);
    await wrapper.vm.$nextTick();

    expect(graphReload).toHaveBeenCalledTimes(1);
    expect(selectEntity).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
  });

  it('refetches when the panel is showing the group that was deleted, though it names no entity', async () => {
    // A group reached through a *parent* is rendered on this panel without the entity being one of
    // the ids the frame carries, and the panel is holding a row the server no longer has.
    const wrapper = await withGraphOpen();
    onScreen({ ...PANEL, _id: 'e9', relationships: [{ _id: 'g1' }] });
    selectEntity.mockClear();

    sseHandlers().onGroupDeleted({ groupId: 'g1', group: GROUP_FRAME.group, entityIds: [] });
    await wrapper.vm.$nextTick();

    expect(graphReload).toHaveBeenCalledTimes(1);
    expect(selectEntity).toHaveBeenCalledWith('e9', expect.stringMatching(/group:deleted/));
  });

  it('ignores a relationship frame for another entity when the graph is closed', async () => {
    const wrapper = shallowMount(WikiLayout);
    onScreen({ ...PANEL, relationships: [] });
    selectEntity.mockClear();

    sseHandlers().onGroupUpdated({ ...GROUP_FRAME, entityIds: ['e2', 'e3'] });
    await wrapper.vm.$nextTick();

    expect(selectEntity).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
  });

  /**
   * The entity-type frame (KOL-151). A rename is the largest write the product makes to a
   * workspace's entities, and the per-entity frames beside this one cannot say where the *name*
   * went — so two things have to happen here and only one of them is a repaint: the shared
   * registry is patched from the payload, and a category filter standing on the old name is moved
   * to the new one. Without the second, the pill the user is on matches nothing and the sidebar
   * silently empties, which looks exactly like a workspace that lost its entities.
   *
   * Falsification: drop the `onEntityTypeUpdated` handler and both cases fail; drop the
   * `setCat(to)` line and the filter case leaves the sidebar filtering on a name no entity holds.
   */
  const TYPE_FRAME = {
    entityType: { _id: 't1', name: 'People', icon: null, color: { bg: '#B5D4F4', text: '#0C447C' }, order: 0 },
    from: 'Characters',
    to: 'People',
    relabelled: { entities: 3, sourceCategories: 0, targetCategories: 0 },
    actor: { label: 'alice@example.test', type: 'user' },
  };

  it('repaints its pills from the frame, with no second request for the registry', async () => {
    applyEntityTypeUpdate.mockClear();
    loadEntityTypes.mockClear();
    const wrapper = shallowMount(WikiLayout);
    loadEntityTypes.mockClear();   // the mount's own load

    sseHandlers().onEntityTypeUpdated(TYPE_FRAME);
    await wrapper.vm.$nextTick();

    expect(applyEntityTypeUpdate).toHaveBeenCalledTimes(1);
    expect(applyEntityTypeUpdate.mock.calls[0][0]).toEqual(TYPE_FRAME.entityType);
    // The reason names the source, as every other load here does.
    expect(applyEntityTypeUpdate.mock.calls[0][1]).toMatch(/entity-type:updated/);
    expect(loadEntityTypes).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0]).toMatchObject({ actorLabel: 'alice@example.test' });
    expect(addToast.mock.calls[0][0].message).toContain('People');
  });

  it('moves a category filter standing on the old name to the new one', async () => {
    const wrapper = shallowMount(WikiLayout);
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Characters');
    await wrapper.vm.$nextTick();
    expect(sidebar.props('activeCat')).toBe('Characters');

    sseHandlers().onEntityTypeUpdated(TYPE_FRAME);
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeCat')).toBe('People');
  });

  it('leaves a filter on another type alone', async () => {
    const wrapper = shallowMount(WikiLayout);
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Worlds');
    await wrapper.vm.$nextTick();

    sseHandlers().onEntityTypeUpdated(TYPE_FRAME);
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeCat')).toBe('Worlds');
  });

  /**
   * The registry's other two frames (KOL-158), which had no case here at all until KOL-167 —
   * `onEntityTypeUpdated` above had three. Each patches the shared list from the payload rather
   * than refetching it, because the frame carries the whole row; neither touches an entity, so
   * neither reloads the sidebar. A delete has the one repair a create does not: it can leave this
   * tab filtering on a pill it no longer renders, and that goes through the same
   * `repairCategoryFilter` the Entity types group's `changed` uses.
   *
   * Falsification: drop either handler from the `useEvents` call and the matching case fails on a
   * registry never patched; drop the `repairCategoryFilter` call from `onEntityTypeDeleted` and the
   * sidebar is left filtering on a type the workspace does not have.
   */
  const CREATED_FRAME = {
    entityType: { _id: 't9', name: 'Signals', icon: null, color: { bg: null, text: null }, order: 2 },
    actor: { label: 'bob@example.test', type: 'user' },
  };
  const DELETED_FRAME = {
    entityTypeId: 't3',
    entityType: { _id: 't3', name: 'Airships', icon: null, color: { bg: null, text: null }, order: 1 },
    actor: { label: 'bob@example.test', type: 'user' },
  };

  it('adds a type to the shared registry from a frame, with no second request and no reload', async () => {
    applyEntityTypeCreated.mockClear();
    loadEntityTypes.mockClear();
    const wrapper = shallowMount(WikiLayout);
    loadEntityTypes.mockClear();   // the mount's own load
    const before = loadEntities.mock.calls.length;

    sseHandlers().onEntityTypeCreated(CREATED_FRAME);
    await wrapper.vm.$nextTick();

    expect(applyEntityTypeCreated).toHaveBeenCalledTimes(1);
    expect(applyEntityTypeCreated.mock.calls[0][0]).toEqual(CREATED_FRAME.entityType);
    expect(applyEntityTypeCreated.mock.calls[0][1]).toMatch(/entity-type:created/);
    expect(loadEntityTypes).not.toHaveBeenCalled();
    // A create moves no entity, so the sidebar is not stale.
    expect(loadEntities.mock.calls.length).toBe(before);
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0]).toMatchObject({ actorLabel: 'bob@example.test' });
    expect(addToast.mock.calls[0][0].message).toContain('Signals');
  });

  it('drops a type from the registry on a frame and moves a filter standing on it to All', async () => {
    applyEntityTypeDeleted.mockClear();
    loadEntityTypes.mockClear();
    const wrapper = shallowMount(WikiLayout);
    loadEntityTypes.mockClear();
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Airships');
    await wrapper.vm.$nextTick();
    const before = loadEntities.mock.calls.length;

    sseHandlers().onEntityTypeDeleted(DELETED_FRAME);
    await wrapper.vm.$nextTick();

    expect(applyEntityTypeDeleted).toHaveBeenCalledTimes(1);
    expect(applyEntityTypeDeleted.mock.calls[0][0]).toBe('t3');
    expect(applyEntityTypeDeleted.mock.calls[0][1]).toMatch(/entity-type:deleted/);
    expect(loadEntityTypes).not.toHaveBeenCalled();
    // The pill is gone; standing on its name shows 0 entities under no visible filter.
    expect(sidebar.props('activeCat')).toBe('All');
    // A delete is refused while any entity holds the name, so nothing in the list moved.
    expect(loadEntities.mock.calls.length).toBe(before);
    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain('Airships');
  });

  it('leaves a filter on another type alone when a frame deletes one', async () => {
    const wrapper = shallowMount(WikiLayout);
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('set-cat', 'Worlds');
    await wrapper.vm.$nextTick();

    sseHandlers().onEntityTypeDeleted(DELETED_FRAME);
    await wrapper.vm.$nextTick();

    expect(sidebar.props('activeCat')).toBe('Worlds');
  });

  it('says so when the server ends the stream for good', () => {
    // Nothing will reconnect, so the sidebar is a snapshot from here on and the
    // only thing left to do is tell the user.
    shallowMount(WikiLayout);
    const before = loadEntities.mock.calls.length;

    sseHandlers().onStreamEnded({
      reason: 'session-ended',
      message: 'Live updates stopped: you were signed out in another window.',
      limit: null,
    });

    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toMatch(/signed out in another window/);
    // And it does not refetch: a stream that ended because the session did would
    // answer that request with a 401.
    expect(loadEntities.mock.calls.length).toBe(before);
  });
});

/**
 * The list over the shape `GET /entities` sends: no `blocks` key at all (KOL-061). Everything but
 * the list is stubbed, so what mounts for real is the sidebar, its cards and the real useFilters —
 * the three places that read a listed entity. VirtualList is stubbed to render every item, as in
 * EntitySidebar.test.js: jsdom has no layout, so the real one would window the list to nothing.
 */
const BLOCKLESS = [
  {
    _id: 'e1', title: 'Boiler Room', category: 'Worlds', summary: 'Where the pressure comes from.',
    tags: ['engine'], open_questions: [], relationships: [],
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-02T00:00:00.000Z',
  },
  {
    _id: 'e2', title: 'Alder Street', category: 'Worlds', summary: 'A stop on the northern line.',
    tags: ['stations'], open_questions: [], relationships: [],
    createdAt: '2026-10-03T00:00:00.000Z', updatedAt: '2026-10-04T00:00:00.000Z',
  },
];

/**
 * What `GET /entities?q=toolchain&limit=200` answers (KOL-068, capped by KOL-082): the envelope
 * `?limit=` opts into, around the same projected shape, and a row the loaded list above does not
 * contain. Neither row holds the term in its title or summary — that is what "matched in text"
 * means — so the server matched both inside a block. `nextAfter: null` is the server saying these
 * two were every match; `SERVER_ANSWER_CAPPED` below is the other case.
 */
const SERVER_ROWS = [
  {
    _id: 'e1', title: 'Boiler Room', category: 'Worlds', summary: 'Where the pressure comes from.',
    tags: ['engine'], open_questions: [], relationships: [],
  },
  {
    _id: 'e3', title: 'Coupling Rod', category: 'Worlds', summary: 'Holds the wheels in step.',
    tags: [], open_questions: [], relationships: [],
  },
];

const SERVER_ANSWER = { items: SERVER_ROWS, nextAfter: null, total: SERVER_ROWS.length };

/** The same two rows as the first page of a term that matched 1,284 entities. */
const SERVER_ANSWER_CAPPED = {
  items: SERVER_ROWS,
  nextAfter: { title: 'Coupling Rod', _id: 'e3' },
  total: 1284,
};

const VirtualListStub = {
  props: ['items'],
  template: '<div><div v-for="(item, index) in items" :key="index"><slot :item="item" :index="index" /></div></div>',
};

// Everything but the sidebar and its list. The keyboard group below mounts the
// same shell, for the same reason: the search input has to be the real one.
const SHELL_STUBS = {
  VirtualList: VirtualListStub,
  EntityDetail: true, EntityEditor: true, ChatPanel: true, GraphView: true,
  GeneratorOverlay: true, ToastNotification: true, AccountDeletion: true,
  PasskeySettings: true, RecentlyDeleted: true, TagSettings: true, ActivityFeed: true,
  OpenQuestionPanel: true,
};

const mountList = () => mount(WikiLayout, { global: { stubs: SHELL_STUBS } });

const cards = (wrapper) => wrapper.findAll('.sidebar-card').map((c) => c.get('.card-title').text());

describe('WikiLayout list over entities that carry no blocks', () => {
  beforeEach(() => {
    entities.length = 0;
    entities.push(...BLOCKLESS.map((e) => ({ ...e })));
    selectEntity.mockClear();
    searchEntities.mockReset();
  });

  // The two search cases below run the debounce on fake timers; the rest of the
  // file does not, so they are handed back here rather than per case.
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders a card per entity, title, category and summary and all', () => {
    // Premise: the fixtures are the projected shape, not full documents.
    expect(BLOCKLESS.some((e) => 'blocks' in e)).toBe(false);

    const wrapper = mountList();

    expect(cards(wrapper)).toEqual(['Boiler Room', 'Alder Street']);
    const first = wrapper.findAll('.sidebar-card')[0];
    expect(first.get('.card-summary').text()).toBe('Where the pressure comes from.');
    expect(first.get('.entity-cat').text()).toBe('Worlds');
  });

  it('sends a typed term to the server rather than filtering the loaded list', async () => {
    vi.useFakeTimers();
    searchEntities.mockResolvedValue(SERVER_ANSWER);
    const wrapper = mountList();

    await wrapper.get('.search-input').setValue('toolchain');
    // Inside the debounce: no request yet, and nothing filtered out in the
    // meantime either — the box is not a local filter any more.
    expect(searchEntities).not.toHaveBeenCalled();
    expect(cards(wrapper)).toEqual(['Boiler Room', 'Alder Street']);

    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    await flushPromises();

    expect(searchEntities).toHaveBeenCalledTimes(1);
    expect(searchEntities).toHaveBeenCalledWith('toolchain');
    // `Coupling Rod` is in no page the loaded list holds: this is the server's
    // answer on screen, which is the whole point — "toolchain" lives inside a
    // block, and the browser never had that text to search.
    expect(cards(wrapper)).toEqual(['Boiler Room', 'Coupling Rod']);
    // Neither row shows the term, so both carry the reason they are listed.
    expect(wrapper.findAll('.matched-in-text')).toHaveLength(2);
  });

  it('tells the reader when the server capped the result set', async () => {
    vi.useFakeTimers();
    searchEntities.mockResolvedValue(SERVER_ANSWER_CAPPED);
    const wrapper = mountList();

    await wrapper.get('.search-input').setValue('a');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    await flushPromises();

    // The rows are the server's; the line is what stops them reading as all of them.
    expect(cards(wrapper)).toEqual(['Boiler Room', 'Coupling Rod']);
    expect(wrapper.get('.search-capped').text()).toContain('First 2 of 1284 matches');
  });

  it('puts the loaded list back when the box is cleared, without another request', async () => {
    vi.useFakeTimers();
    searchEntities.mockResolvedValue(SERVER_ANSWER);
    const wrapper = mountList();

    await wrapper.get('.search-input').setValue('toolchain');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Boiler Room', 'Coupling Rod']);

    await wrapper.get('.search-input').setValue('');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    await flushPromises();

    expect(cards(wrapper)).toEqual(['Boiler Room', 'Alder Street']);
    expect(searchEntities).toHaveBeenCalledTimes(1);
  });

  it('filters the list by tag', async () => {
    const wrapper = mountList();

    wrapper.findComponent(EntitySidebar).vm.$emit('set-tag', 'engine');
    await wrapper.vm.$nextTick();

    expect(cards(wrapper)).toEqual(['Boiler Room']);
  });

  it('opening a card asks for the entity by id rather than reading the list row', async () => {
    // Which is why the list needs no blocks: the detail panel re-reads through GET /entities/:id.
    const wrapper = mountList();

    await wrapper.findAll('.sidebar-card')[0].trigger('click');

    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/sidebar/i));
  });
});

/**
 * The global shortcuts (KOL-063). Mounted for real down to the search input, because what `/` has
 * to do is move focus into *that* element; the layers it closes are stubs, since what is pinned
 * here is which one a press closes, not what any of them renders.
 *
 * `attachTo` matters: jsdom only moves focus to an element that is in the document.
 *
 * The listener is on `window`, so every press below is dispatched from the element that would
 * really have focus — bubbling is how it gets there, and the element it came from is half of the
 * rule about whose key it is.
 */
const mountShell = () => mount(WikiLayout, { attachTo: document.body, global: { stubs: SHELL_STUBS } });

const press = (key, { from = document.body, ...modifiers } = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  from.dispatchEvent(event);
  return event;
};

describe('WikiLayout keyboard shortcuts', () => {
  beforeEach(() => {
    entities.length = 0;
    entities.push(...BLOCKLESS.map((e) => ({ ...e })));
  });

  it('focuses the search input on `/`, and does not type the `/` into it', async () => {
    const wrapper = mountShell();
    const input = wrapper.get('.search-input').element;
    expect(document.activeElement).not.toBe(input);

    const event = press('/');
    await wrapper.vm.$nextTick();

    expect(document.activeElement).toBe(input);
    // The press is ours, so the character it would have typed is swallowed.
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves `/` alone once the search input has focus — it is a character there', async () => {
    const wrapper = mountShell();
    const input = wrapper.get('.search-input').element;
    input.focus();

    const event = press('/', { from: input });
    await wrapper.vm.$nextTick();

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it('closes one layer per Escape, topmost first: graph, then chat, then the panel', async () => {
    const wrapper = mountShell();
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('select', 'e1', 'Boiler Room');
    sidebar.vm.$emit('chat');
    sidebar.vm.$emit('graph');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(GraphView).exists()).toBe(true);
    expect(wrapper.findComponent(ChatPanel).props('open')).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);

    press('Escape');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(GraphView).exists()).toBe(false);
    expect(wrapper.findComponent(ChatPanel).props('open')).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);

    press('Escape');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(ChatPanel).props('open')).toBe(false);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);

    press('Escape');
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.detail-panel').exists()).toBe(false);
  });

  it('reaches the Escape handler from inside a textarea — that is the way out of one', async () => {
    const wrapper = mountShell();
    wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
    await wrapper.vm.$nextTick();
    expect(wrapper.find('.detail-panel').exists()).toBe(true);

    const composer = document.createElement('textarea');
    document.body.appendChild(composer);
    composer.focus();
    press('Escape', { from: composer });
    await wrapper.vm.$nextTick();
    composer.remove();

    expect(wrapper.find('.detail-panel').exists()).toBe(false);
  });

  // KOL-084. The overlay is mounted for real here — `GeneratorOverlay: false` — because what went
  // wrong was in its own template, and a stub of it cannot reproduce that: it bound
  // `@keydown.esc` on its root, so one press closed the overlay and then bubbled on to the
  // layout's listener, which found the generator already shut and closed the chat underneath it.
  it('closes only the generator on Escape from inside it — the chat and the panel stay open', async () => {
    const wrapper = mount(WikiLayout, {
      attachTo: document.body,
      global: { stubs: { ...SHELL_STUBS, GeneratorOverlay: false } },
    });
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('select', 'e1', 'Boiler Room');
    sidebar.vm.$emit('chat');
    sidebar.vm.$emit('generate');
    await flushPromises();
    expect(wrapper.findComponent(ChatPanel).props('open')).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);

    // The overlay opens on the drafts list since KOL-160, so the braindump is one press of
    // "New draft" away. The textarea is still where this case needs the press to come from.
    await wrapper.findAll('.gen-overlay button').find((b) => b.text() === 'New draft').trigger('click');
    await flushPromises();

    // The braindump textarea takes focus as the input stage opens, so that is where the press
    // really comes from — a text field, which keeps every key but this one.
    const composer = wrapper.get('.gen-overlay textarea').element;
    expect(document.activeElement).toBe(composer);

    press('Escape', { from: composer });
    await wrapper.vm.$nextTick();

    expect(wrapper.find('.gen-overlay').exists()).toBe(false);
    // One press, one layer: everything that was under the overlay is still open.
    expect(wrapper.findComponent(ChatPanel).props('open')).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
  });

  // KOL-085. The chat panel is mounted for real here — `ChatPanel: false` — because what went
  // wrong was in its own template, and a stub of it cannot reproduce that: the conversation-rename
  // input bound `@keydown.escape.prevent` without stopping the event, so one press cancelled the
  // rename and then bubbled on to the layout's listener, which found no rename in progress and
  // closed the whole panel the field was in.
  it('cancels only the conversation rename on Escape — the chat panel stays open', async () => {
    renameConversation.mockClear();
    const wrapper = mount(WikiLayout, {
      attachTo: document.body,
      global: { stubs: { ...SHELL_STUBS, ChatPanel: false } },
    });
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('select', 'e1', 'Boiler Room');
    sidebar.vm.$emit('chat');
    await flushPromises();

    const panel = wrapper.findComponent(ChatPanel);
    expect(panel.props('open')).toBe(true);

    // A double-click on the title is how a rename starts; the field opens with the title in it.
    await panel.get('.convo-title').trigger('dblclick');
    await flushPromises();
    const input = panel.get('.convo-rename-input');
    expect(input.element.value).toBe('Boiler notes');

    // The field takes focus as it opens, so that is where the press really comes from — a text
    // field, which keeps every key but this one.
    expect(document.activeElement).toBe(input.element);
    press('Escape', { from: input.element });
    await flushPromises();

    // The rename is off, and nothing was saved.
    expect(panel.find('.convo-rename-input').exists()).toBe(false);
    expect(panel.get('.convo-title').text()).toBe('Boiler notes');
    expect(renameConversation).not.toHaveBeenCalled();
    // One press, one thing: the panel the field was in is still open, and so is the panel under it.
    expect(panel.props('open')).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
  });

  it('opens the new-entity editor on `n`', async () => {
    const wrapper = mountShell();
    expect(wrapper.findComponent(EntityEditor).exists()).toBe(false);

    press('n');
    await wrapper.vm.$nextTick();

    expect(wrapper.get('.panel-title').text()).toBe('New Entity');
    expect(wrapper.findComponent(EntityEditor).exists()).toBe(true);
  });

  it('declines a shortcut held with a modifier — those belong to the browser', async () => {
    const wrapper = mountShell();
    const input = wrapper.get('.search-input').element;

    const slash = press('/', { ctrlKey: true });
    press('n', { ctrlKey: true });
    await wrapper.vm.$nextTick();

    expect(slash.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(input);
    expect(wrapper.findComponent(EntityEditor).exists()).toBe(false);
  });

  it('stops answering keys once the layout unmounts', async () => {
    const wrapper = mountShell();
    const input = wrapper.get('.search-input').element;
    wrapper.unmount();

    // `focusSearch` swallows the character before it goes looking for the input, so a `/` that
    // comes back un-prevented is a `/` no handler saw.
    const event = press('/');

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(input);
  });
});

/**
 * The `?` cheatsheet (KOL-072). What is pinned here is that the sheet *is* the binding map: the
 * rows are asserted against the list the composable derived from it, not against a list written
 * out in this file — a binding added to the layout appears here with it, and one added without a
 * label never reaches this group at all, because registration throws (last case below). So the
 * sheet cannot drift out of date with the keys that actually work.
 *
 * `?` is also the one shortcut whose press arrives with a modifier flag set — it is shift and
 * another key on most layouts — which is the one case the "ctrl/meta/alt is never ours" rule must
 * not catch.
 */
const sheet = (wrapper) => wrapper.findComponent(ShortcutCheatsheet);

describe('WikiLayout shortcut cheatsheet', () => {
  beforeEach(() => {
    entities.length = 0;
    entities.push(...BLOCKLESS.map((e) => ({ ...e })));
  });

  it('opens on `?` and lists every registered binding, key and sentence', async () => {
    const wrapper = mountShell();
    expect(sheet(wrapper).exists()).toBe(false);

    press('?');
    await wrapper.vm.$nextTick();

    // The map, as the composable derived it — the sheet's only source of rows.
    const registered = sheet(wrapper).props('shortcuts');
    expect(registered.length).toBeGreaterThan(0);

    const rows = wrapper.findAll('.sheet-row').map((row) => ({
      key: row.get('.sheet-key').text(),
      label: row.get('.sheet-label').text(),
    }));
    expect(rows).toEqual(registered.map(({ key, label }) => ({ key, label })));
    // Every one of them says something; an empty sentence is a row nobody can read.
    expect(rows.every((r) => r.label.trim().length > 0)).toBe(true);
    // And the keys that work today are all on it.
    expect(rows.map((r) => r.key)).toEqual(expect.arrayContaining(['/', 'Escape', 'n', 'q', '?']));
  });

  it('treats `?` as its own key, not a modifier press, when it arrives with shift held', async () => {
    // On most layouts `?` *is* shift and another key, so the press really does carry shiftKey.
    const wrapper = mountShell();

    press('?', { shiftKey: true });
    await wrapper.vm.$nextTick();

    expect(sheet(wrapper).exists()).toBe(true);
  });

  it('closes on Escape before any other layer — the panel underneath stays open', async () => {
    const wrapper = mountShell();
    wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
    press('?');
    await wrapper.vm.$nextTick();
    expect(sheet(wrapper).exists()).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);

    press('Escape');
    await wrapper.vm.$nextTick();

    expect(sheet(wrapper).exists()).toBe(false);
    // One press, one layer: the detail panel is still where it was.
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
  });

  it('closes on a click outside it, and not on a click within it', async () => {
    const wrapper = mountShell();
    press('?');
    await wrapper.vm.$nextTick();

    await sheet(wrapper).get('.sheet').trigger('click');
    expect(sheet(wrapper).exists()).toBe(true);

    await sheet(wrapper).get('.sheet-backdrop').trigger('click');
    expect(sheet(wrapper).exists()).toBe(false);
  });

  it('types a `?` into the search box instead of opening, once the box has focus', async () => {
    const wrapper = mountShell();
    const input = wrapper.get('.search-input').element;
    input.focus();

    const event = press('?', { from: input, shiftKey: true });
    await wrapper.vm.$nextTick();

    expect(event.defaultPrevented).toBe(false);
    expect(sheet(wrapper).exists()).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it('opens from the sidebar hint button, for anyone who would not guess the key', async () => {
    const wrapper = mountShell();
    expect(sheet(wrapper).exists()).toBe(false);

    await wrapper.get('.shortcut-hint').trigger('click');

    expect(sheet(wrapper).exists()).toBe(true);
  });

  it('refuses a binding with no label — that is what keeps the sheet complete', () => {
    // The guarantee behind the first case: there is no way to register a key that the sheet
    // would not list, so this fails at startup rather than shipping an undiscoverable shortcut.
    expect(() => useKeyboardShortcuts({ z: { handler: function zap() {} } })).toThrow(/label/);
    expect(() => useKeyboardShortcuts({ z: { handler: function zap() {}, label: '  ' } })).toThrow(/label/);
    expect(() => useKeyboardShortcuts({ z: { label: 'Zap something' } })).toThrow(/handler/);
  });
});

/**
 * The paged load (KOL-067). `GET /entities` used to answer with every row in the workspace in one
 * response; `loadEntities` now walks pages and appends, so the list a person ends up looking at is
 * assembled from several requests rather than handed over whole. Two things can break in a way no
 * server test can see, and both are asserted here over the real composable and the real sidebar:
 *
 *   The pages have to *add up*. A list built by concatenation can drop a page or paint only the
 *   first one, and the symptom is an entity that is simply not in the sidebar.
 *
 *   The first page has to paint before the rest arrive — that is the reason for paging at all. So
 *   page 2 is left pending while the cards from page 1 are asserted: a load that waits for the
 *   whole workspace before clearing `sidebarLoading` shows "Loading…" at that moment instead.
 *
 *   A page that fails has to be visible as a failure (KOL-083). Mid-walk there is no spinner left
 *   to miss and the count line counts what arrived, so a workspace truncated by a 500 looks exactly
 *   like a whole one. The last case walks that end to end over the real composable and the real
 *   sidebar: the rows that arrived stay, the notice says how many of how many they are, and the
 *   retry it offers finishes the walk.
 *
 * Falsification: assign only the last page in `loadEntities` and the first assertion fails; clear
 * `sidebarLoading` after the loop instead of after the first page and the mid-load one does; throw
 * out of the walk instead of recording the failure and the last one gets no notice (and an
 * unhandled rejection).
 */
const PAGE_1 = [
  { _id: 'p1', title: 'Aqueduct', category: 'Worlds', summary: 'Water over the gorge.', tags: [], open_questions: [], relationships: [] },
  { _id: 'p2', title: 'Brakeman', category: 'Characters', summary: 'Rides the last car.', tags: [], open_questions: [], relationships: [] },
];
const PAGE_2 = [
  { _id: 'p3', title: 'Coupling', category: 'Lore & Mechanics', summary: 'What holds the train together.', tags: [], open_questions: [], relationships: [] },
];

describe('WikiLayout paged entity load', () => {
  beforeEach(() => {
    realEntities.value = true;
    getEntityPage.mockReset();
  });

  afterEach(() => {
    realEntities.value = false;
  });

  it("the sidebar's order control re-walks the workspace in the order it asked for", async () => {
    // KOL-198's wiring, which is only real here: the sidebar takes the order as a prop and emits
    // the one that was pressed, `useEntities` holds it and walks, and the layout is the only
    // thing that joins them. The rows come back in the server's order — a page is a position in
    // that order, so there is nothing for the browser to re-sort.
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 2 })
      .mockResolvedValueOnce({ items: [...PAGE_2, ...PAGE_1], nextAfter: null, total: 3 });

    const wrapper = mountList();
    await flushPromises();
    expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman']);

    const recent = wrapper.findAll('.list-order .order-btn')[1];
    expect(recent.attributes('aria-pressed')).toBe('false');
    await recent.trigger('click');
    await flushPromises();

    expect(getEntityPage.mock.calls[1][0]).toEqual({ limit: 200, after: null, sort: 'updated' });
    expect(cards(wrapper)).toEqual(['Coupling', 'Aqueduct', 'Brakeman']);
    // And the control now describes the order the list is actually in.
    expect(wrapper.findAll('.list-order .order-btn')[1].attributes('aria-pressed')).toBe('true');
  });

  it('ends a two-page load with every entity listed, once each', async () => {
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: { title: 'Brakeman', _id: 'p2' }, total: 3 })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null, total: 3 });

    const wrapper = mountList();
    await flushPromises();

    expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
    expect(getEntityPage).toHaveBeenCalledTimes(2);
    // The second request is the first page's cursor, sent back as it was handed over — under the
    // same sort, because a cursor is a position in *an* order and the route refuses one whose
    // shape does not match the sort it arrives with (KOL-198).
    expect(getEntityPage.mock.calls[0][0]).toEqual({ limit: 200, after: null, sort: 'title' });
    expect(getEntityPage.mock.calls[1][0]).toEqual({ limit: 200, after: { title: 'Brakeman', _id: 'p2' }, sort: 'title' });
  });

  it('paints the first page while the rest of the workspace is still arriving', async () => {
    let releasePage2;
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: { title: 'Brakeman', _id: 'p2' }, total: 3 })
      .mockReturnValueOnce(new Promise((resolve) => { releasePage2 = resolve; }));

    const wrapper = mountList();
    await flushPromises();

    // Page 2 has not resolved, so this is the sidebar mid-load: cards, not "Loading…".
    expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman']);
    expect(wrapper.find('.list-empty').exists()).toBe(false);

    releasePage2({ items: PAGE_2, nextAfter: null, total: 3 });
    await flushPromises();

    expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
  });

  it('shows a workspace truncated by a failed page as truncated, and the retry finishes it', async () => {
    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: { title: 'Brakeman', _id: 'p2' }, total: 3 })
      .mockRejectedValueOnce(Object.assign(new Error('500 Internal Server Error'), { status: 500 }));

    const wrapper = mountList();
    await flushPromises();

    // The two rows that arrived are still listed — and are now labelled as two of three.
    expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman']);
    const notice = wrapper.get('.load-failed').text();
    expect(notice).toContain('could not be loaded');
    expect(notice).toContain('Showing 2 of 3 entities');

    getEntityPage
      .mockResolvedValueOnce({ items: PAGE_1, nextAfter: { title: 'Brakeman', _id: 'p2' }, total: 3 })
      .mockResolvedValueOnce({ items: PAGE_2, nextAfter: null, total: 3 });

    await wrapper.get('.load-failed button').trigger('click');
    await flushPromises();

    expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman', 'Coupling']);
    expect(wrapper.find('.load-failed').exists()).toBe(false);
  });
});

/**
 * The write gate, client side (KOL-150).
 *
 * `requireWriteRole` on the server refuses every unsafe method from a `viewer` with
 * `403 NOT_WORKSPACE_EDITOR`, and nothing in the client read the role it already had: `canWrite`
 * was a prop defaulting to `true` whose only caller was the read-only snapshot panel. So a viewer
 * — possible in the shipped product since collaborator invites (KOL-124) — was shown `+ New`, Edit,
 * Delete, the block editor, the open-question form and every relationship control, and found out
 * what they could do by clicking.
 *
 * What is pinned here is the layout's half: the role is read on mount, `canWrite` is derived from
 * it once, and it reaches the sidebar and the detail panel. What each of those *renders* for a
 * false `can-write` is pinned where it lives — EntitySidebar.test.js, EntityDetail.test.js and
 * EntityHeader.test.js — because the prop is the contract between them.
 *
 * The unknown-role cases are not an edge: a role that has not answered yet is *every* user's first
 * paint, and the layout is deliberately permissive there. A blank panel on a slow `GET /workspace`
 * is indistinguishable from being locked out, the server is the gate either way, and a refusal is
 * now said out loud (the group below this one).
 *
 * Falsification: default `canWrite` to `true` again and the viewer cases fail; make an unknown role
 * restrictive and the in-flight and failed-read cases fail.
 */
describe('WikiLayout write gate', () => {
  const WORKSPACE = { _id: 'w1', name: 'Alice’s Bible', createdAt: '2026-10-10T00:00:00.000Z' };
  const PANEL_ENTITY = {
    _id: 'e1', title: 'Engine', category: 'Worlds', summary: 'fixture',
    tags: [], blocks: [], relationships: [], open_questions: [],
  };

  const asRole = (role) => getWorkspace.mockResolvedValue({ ...WORKSPACE, role });

  beforeEach(() => {
    entities.length = 0;
    entities.push({ _id: 'e1', title: 'Engine', category: 'Worlds', summary: 'fixture', tags: [] });
    getWorkspace.mockReset();
    asRole('owner');
  });

  // The hoisted default, back for anything that runs after this file's groups.
  afterEach(() => {
    getWorkspace.mockReset();
    asRole('owner');
  });

  const newEntityButton = (wrapper) =>
    wrapper.findAll('.header-actions button').find((b) => b.text() === '+ New');

  /** Opens an entity in the detail panel. `selectEntity` is stubbed, so the panel is handed its entity here. */
  const openPanel = async (wrapper) => {
    wrapper.findComponent(EntitySidebar).vm.$emit('select', PANEL_ENTITY._id, PANEL_ENTITY.title);
    stubbedEntities.last.selectedEntity.value = { ...PANEL_ENTITY };
    await flushPromises();
  };

  it('reads the role on mount — before anything asks for Settings', async () => {
    mountList();
    await flushPromises();

    expect(getWorkspace).toHaveBeenCalledTimes(1);
    expect(getWorkspace.mock.calls[0][0]).toMatchObject({ source: 'WikiLayout mount' });
  });

  it('shows + New and a writable panel to an owner and to an editor, and neither to a viewer', async () => {
    for (const role of ['owner', 'editor']) {
      asRole(role);
      const wrapper = mountList();
      await openPanel(wrapper);

      expect(newEntityButton(wrapper), `+ New for ${role}`).toBeTruthy();
      expect(wrapper.findComponent(EntityDetail).props('canWrite'), `can-write for ${role}`).toBe(true);
      wrapper.unmount();
    }

    asRole('viewer');
    const wrapper = mountList();
    await openPanel(wrapper);

    expect(newEntityButton(wrapper)).toBeUndefined();
    expect(wrapper.findComponent(EntityDetail).props('canWrite')).toBe(false);
    // The panel is still there to read — a viewer is a reader, not a locked door.
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
    expect(wrapper.findComponent(EntityDetail).props('entity')).toMatchObject({ title: 'Engine' });
  });

  it('keeps the controls while the read is still in flight, and hides them when it answers viewer', async () => {
    let answer;
    getWorkspace.mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    const wrapper = mountList();
    await openPanel(wrapper);

    // Nothing is known yet, and this is every user's first paint.
    expect(newEntityButton(wrapper)).toBeTruthy();
    expect(wrapper.findComponent(EntityDetail).props('canWrite')).toBe(true);

    answer({ ...WORKSPACE, role: 'viewer' });
    await flushPromises();

    expect(newEntityButton(wrapper)).toBeUndefined();
    expect(wrapper.findComponent(EntityDetail).props('canWrite')).toBe(false);
  });

  it('keeps them when GET /workspace fails: an unread role is not a refusal', async () => {
    getWorkspace.mockRejectedValue(Object.assign(new Error('500'), { status: 500 }));

    const wrapper = mountList();
    await openPanel(wrapper);

    expect(newEntityButton(wrapper)).toBeTruthy();
    expect(wrapper.findComponent(EntityDetail).props('canWrite')).toBe(true);
    // And it stays out of Settings, which nobody has opened.
    expect(wrapper.find('.settings-error').exists()).toBe(false);
  });

  it('keeps them for a role this client version does not know', async () => {
    asRole('auditor');

    const wrapper = mountList();
    await openPanel(wrapper);

    expect(newEntityButton(wrapper)).toBeTruthy();
    expect(wrapper.findComponent(EntityDetail).props('canWrite')).toBe(true);
  });

  // KOL-160. The drafts list carries a Discard per row, and `/drafts` refuses every unsafe method
  // from a viewer, so the overlay has to be told the role the layout already read rather than
  // defaulting to writable. Stubbed here — what the list does with the flag is pinned in
  // DraftList.test.js; what is pinned here is that the flag arrives.
  it('hands the generator overlay the role it read', async () => {
    for (const [role, expected] of [['owner', true], ['editor', true], ['viewer', false]]) {
      asRole(role);
      const wrapper = mountList();
      wrapper.findComponent(EntitySidebar).vm.$emit('generate');
      await flushPromises();

      expect(wrapper.findComponent(GeneratorOverlay).props('canWrite'), `can-write for ${role}`).toBe(expected);
      wrapper.unmount();
    }
  });

  it('refuses the "n" shortcut for a viewer — the one way in that cannot be hidden', async () => {
    asRole('viewer');
    const wrapper = mountShell();
    await flushPromises();

    press('n');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(EntityEditor).exists()).toBe(false);

    wrapper.unmount();
    asRole('editor');
    const editorWrapper = mountShell();
    await flushPromises();

    press('n');
    await editorWrapper.vm.$nextTick();
    expect(editorWrapper.findComponent(EntityEditor).exists()).toBe(true);
  });
});

/**
 * The role gate past the entity panel (KOL-162).
 *
 * KOL-150 stopped at the sidebar and the detail panel, leaving the settings panels out of scope
 * because each had its own role story. Every one of them was a control a viewer or a non-owner was
 * shown and then refused: Tags offers a rename and a remove, both behind `requireWriteRole`;
 * Recently deleted's Restore posts to the rollback route, which carries the same gate on the route
 * itself; and Import is `requireWorkspaceRole('owner')` on the server while its own note *said*
 * "Only the workspace owner can import" under a control offered to every member.
 *
 * What is pinned here is the layout's half — `canWrite` reaches both groups, and the owner test
 * decides Import — plus the sentence that takes a hidden control's place. What each group renders
 * for a false `can-write` is pinned where it lives (TagSettings.test.js, RecentlyDeleted.test.js).
 *
 * Export is deliberately not gated: it is a read, and a viewer may take their copy.
 *
 * Falsification: drop either `:can-write` and the first case hands the group `true` for a viewer;
 * gate Import on `canWrite` instead of `isOwner` and the editor case finds a file input; make an
 * unknown role restrictive and the last case loses all three.
 */
describe('WikiLayout settings role gate', () => {
  const WORKSPACE = { _id: 'w1', name: 'Alice’s Bible', createdAt: '2026-10-10T00:00:00.000Z' };
  const asRole = (role) => getWorkspace.mockResolvedValue({ ...WORKSPACE, role });

  beforeEach(() => {
    getWorkspace.mockReset();
    asRole('owner');
  });

  // The hoisted default, back for anything that runs after this group.
  afterEach(() => {
    getWorkspace.mockReset();
    asRole('owner');
  });

  async function openSettings() {
    const wrapper = shallowMount(WikiLayout);
    await flushPromises();
    await settingsTab(wrapper).trigger('click');
    await flushPromises();
    return wrapper;
  }

  const groupTitled = (wrapper, title) =>
    wrapper.findAll('.mobile-settings-panel .settings-group')
      .find((g) => g.get('.settings-group-title').text() === title);

  const importFileInput = (wrapper) => groupTitled(wrapper, 'Import workspace').find('input[type="file"]');
  const exportRowOf = (wrapper) =>
    groupTitled(wrapper, 'Export workspace').findAll('.settings-row')
      .find((b) => b.text().startsWith('Download workspace'));

  it('hands the Tags and Recently deleted groups the role it read', async () => {
    for (const [role, expected] of [['owner', true], ['editor', true], ['viewer', false]]) {
      asRole(role);
      const wrapper = await openSettings();

      expect(wrapper.findComponent(TagSettings).props('canWrite'), `Tags for ${role}`).toBe(expected);
      expect(wrapper.findComponent(RecentlyDeleted).props('canWrite'), `Recently deleted for ${role}`).toBe(expected);
      wrapper.unmount();
    }
  });

  it('offers the Import control to an owner alone, and says why where it was', async () => {
    const owner = await openSettings();
    expect(importFileInput(owner).exists()).toBe(true);
    // The sentence belongs where a hidden control is, so it is not under a live one.
    expect(groupTitled(owner, 'Import workspace').text()).not.toContain('Only the workspace owner');
    owner.unmount();

    for (const role of ['editor', 'viewer']) {
      asRole(role);
      const wrapper = await openSettings();
      const group = groupTitled(wrapper, 'Import workspace');

      expect(importFileInput(wrapper).exists(), `file input for ${role}`).toBe(false);
      expect(group.text()).toContain('Only the workspace owner can import');
      expect(group.text()).toContain(`Your role here is ${role}`);
      wrapper.unmount();
    }
  });

  it('leaves Export to every role — it is a read, and a viewer may take their copy', async () => {
    for (const role of ['owner', 'editor', 'viewer']) {
      asRole(role);
      const wrapper = await openSettings();

      expect(exportRowOf(wrapper), `Export for ${role}`).toBeTruthy();
      wrapper.unmount();
    }
  });

  it('keeps every one of them while the role is unknown: in flight, a failed read, a role this version does not know', async () => {
    // Still in flight. Not an edge: it is every user's first paint, and Settings can be opened in it.
    getWorkspace.mockReturnValue(new Promise(() => {}));
    const inFlight = shallowMount(WikiLayout);
    await settingsTab(inFlight).trigger('click');
    await inFlight.vm.$nextTick();

    expect(inFlight.findComponent(TagSettings).props('canWrite')).toBe(true);
    expect(inFlight.findComponent(RecentlyDeleted).props('canWrite')).toBe(true);
    expect(importFileInput(inFlight).exists()).toBe(true);
    inFlight.unmount();

    // The read failed, which is not a refusal.
    getWorkspace.mockReset();
    getWorkspace.mockRejectedValue(Object.assign(new Error('500'), { status: 500 }));
    const failed = await openSettings();

    expect(failed.findComponent(TagSettings).props('canWrite')).toBe(true);
    expect(failed.findComponent(RecentlyDeleted).props('canWrite')).toBe(true);
    expect(importFileInput(failed).exists()).toBe(true);
    failed.unmount();

    // A role string this client version has never heard of.
    asRole('auditor');
    const unknown = await openSettings();

    expect(unknown.findComponent(TagSettings).props('canWrite')).toBe(true);
    expect(unknown.findComponent(RecentlyDeleted).props('canWrite')).toBe(true);
    expect(importFileInput(unknown).exists()).toBe(true);
  });
});

/**
 * A refused entity write says so (KOL-150).
 *
 * `onEntitySaved`, `onEntityUpdated` and `onEntityDeleted` awaited the API with no `catch`, while
 * `api/entities.js` deliberately throws an error carrying the status and the parsed body — so a
 * 403, a 400 from the block validator, a 409 or a 413 became an unhandled promise rejection: the
 * editor's `finally` cleared its spinner, the panel stayed open, and nothing on screen said the
 * save had not happened.
 *
 * The role is an owner's in every case here, on purpose: the client's copy of it can be stale (a
 * role changed in another tab, or by the owner while this panel was open), the server is the gate,
 * and these are the refusals that reach a user who was *correctly* shown the control.
 *
 * Falsification: drop any one `catch` and that case fails on the toast it never raised; close the
 * panel in the catch and the "left open" assertions fail.
 */
describe('WikiLayout refused entity writes', () => {
  /** The error api/entities.js throws: the server's message, its status and its parsed body. */
  const refusal = (status, error) => Object.assign(new Error(error), { status, body: { error } });

  const PANEL_ENTITY = {
    _id: 'e1', title: 'Engine', category: 'Worlds', summary: 'fixture',
    tags: [], blocks: [], relationships: [], open_questions: [],
  };

  beforeEach(() => {
    entities.length = 0;
    entities.push({ _id: 'e1', title: 'Engine', category: 'Worlds', summary: 'fixture', tags: [] });
    addToast.mockClear();
    selectEntity.mockClear();
  });

  /** The real editor, over a stubbed `GET /tags` — its fields are the point of the first case. */
  const withRealEditor = () => {
    const stubs = { ...SHELL_STUBS };
    delete stubs.EntityEditor;
    return stubs;
  };

  async function openEditor() {
    localStorage.setItem('TAG_SUGGEST_LOG_LEVEL', 'off');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
    const wrapper = mount(WikiLayout, { global: { stubs: withRealEditor() } });
    await flushPromises();
    wrapper.findComponent(EntitySidebar).vm.$emit('new-entry');
    await flushPromises();
    return wrapper;
  }

  const createButton = (wrapper) => wrapper.findAll('button').find((b) => b.text() === 'Create entity');

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a refused save raises one toast naming the refusal and leaves the editor open with what was typed', async () => {
    const wrapper = await openEditor();
    await wrapper.get('input.title-input').setValue('Rolling Stock');
    stubbedEntities.last.addEntity.mockRejectedValue(refusal(403, 'NOT_WORKSPACE_EDITOR'));

    await createButton(wrapper).trigger('click');
    await flushPromises();

    expect(addToast).toHaveBeenCalledTimes(1);
    const { message, actorLabel } = addToast.mock.calls[0][0];
    expect(actorLabel).toBe('Not saved');
    expect(message).toContain('not created');
    // The server's code is not copy: this is the one refusal a person can act on.
    expect(message).toContain('read-only');
    expect(message).not.toContain('NOT_WORKSPACE_EDITOR');

    // Still open, still holding the entity nobody wants to type twice.
    expect(wrapper.findComponent(EntityEditor).exists()).toBe(true);
    expect(wrapper.get('input.title-input').element.value).toBe('Rolling Stock');
  });

  it('shows what the server said about a 400 rather than its status line', async () => {
    const wrapper = await openEditor();
    await wrapper.get('input.title-input').setValue('Rolling Stock');
    // The reproducible one: a gallery row whose URL has no scheme.
    const said = 'gallery block: data.images[0].url is not a URL';
    stubbedEntities.last.addEntity.mockRejectedValue(refusal(400, said));

    await createButton(wrapper).trigger('click');
    await flushPromises();

    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain(said);
    expect(addToast.mock.calls[0][0].message).not.toContain('400');
  });

  it('a save that lands closes the editor, opens the new entity and says nothing', async () => {
    const wrapper = await openEditor();
    await wrapper.get('input.title-input').setValue('Rolling Stock');
    stubbedEntities.last.addEntity.mockResolvedValue({ _id: 'e2', title: 'Rolling Stock' });

    await createButton(wrapper).trigger('click');
    await flushPromises();

    expect(wrapper.findComponent(EntityEditor).exists()).toBe(false);
    expect(wrapper.get('.panel-title').text()).toBe('Rolling Stock');
    expect(selectEntity).toHaveBeenCalledWith('e2', expect.stringMatching(/editor/i));
    expect(addToast).not.toHaveBeenCalled();
  });

  /** An entity in the panel, with the stubbed composable's writes under the test's control. */
  async function openPanel() {
    const wrapper = shallowMount(WikiLayout);
    await flushPromises();
    wrapper.findComponent(EntitySidebar).vm.$emit('select', PANEL_ENTITY._id, PANEL_ENTITY.title);
    stubbedEntities.last.selectedEntity.value = { ...PANEL_ENTITY };
    await flushPromises();
    return wrapper;
  }

  it('a refused delete leaves the entity open instead of closing the panel', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.removeEntity.mockRejectedValue(refusal(403, 'NOT_WORKSPACE_EDITOR'));

    wrapper.findComponent(EntityDetail).vm.$emit('deleted', PANEL_ENTITY._id);
    await flushPromises();

    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain('not deleted');
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
    expect(wrapper.get('.panel-title').text()).toBe('Engine');
  });

  it('a refused edit says so and the panel stays as it was', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.editEntity.mockRejectedValue(refusal(409, 'DUPLICATE'));

    wrapper.findComponent(EntityDetail).vm.$emit('saved', PANEL_ENTITY._id, { summary: 'changed' });
    await flushPromises();

    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain('not saved');
    expect(addToast.mock.calls[0][0].message).toContain('DUPLICATE');
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
  });

  it('a delete that lands still closes the panel', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.removeEntity.mockResolvedValue(undefined);

    wrapper.findComponent(EntityDetail).vm.$emit('deleted', PANEL_ENTITY._id);
    await flushPromises();

    expect(addToast).not.toHaveBeenCalled();
    expect(wrapper.find('.detail-panel').exists()).toBe(false);
  });
});

/**
 * A refused write from the detail panel's own inline editors, end to end (KOL-156).
 *
 * The group above pins the toast and the *editor* panel, whose open/closed state belongs to this
 * layout and is therefore only set after the await. The two editors inside the detail panel — a
 * block's pencil and the header's — close themselves, and `await emit('save', …)` awaited
 * `undefined`: Vue's `emit` returns no handler result, so each one closed in the same tick the
 * request was sent, and the refusal arrived as a toast over a block that had already reverted to
 * its stored content. The markdown, the title and the summary were gone, which is exactly what the
 * toast promises is not the case.
 *
 * So this group mounts the panel for real — EntityDetail, BlockList, the text block and the header
 * — over the same stubbed `editEntity`, and drives the pencil, the textarea and Save the way a
 * user does. What each editor does on its own is pinned in blocks/TextBlock.test.js and
 * EntityHeader.test.js; what is pinned here is the chain between them and the request:
 * block editor → BlockList → EntityDetail → onEntityUpdated, as the templates actually wire it.
 *
 * Falsification: drop the `return false` from `onEntityUpdated`'s catch and both refused cases
 * fail, because the chain reports a refusal as a save; close either editor unconditionally and
 * they fail on the text that is no longer there.
 */
describe('WikiLayout refused writes from the panel’s inline editors', () => {
  const refusal = (status, error) => Object.assign(new Error(error), { status, body: { error } });

  const STORED = 'The stored paragraph.';
  const PANEL_ENTITY = {
    _id: 'e1', title: 'Engine', category: 'Worlds', summary: 'fixture',
    tags: [], relationships: [], open_questions: [],
    blocks: [{ _id: 'b1', type: 'text', order: 0, data: { markdown: STORED } }],
  };

  beforeEach(() => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
    localStorage.setItem('OPEN_QUESTION_LOG_LEVEL', 'off');
    localStorage.setItem('HISTORY_LOG_LEVEL', 'off');
    entities.length = 0;
    entities.push({ _id: 'e1', title: 'Engine', category: 'Worlds', summary: 'fixture', tags: [] });
    addToast.mockClear();
  });

  /** The layout with the real detail panel open on `PANEL_ENTITY`. */
  async function openPanel() {
    const stubs = { ...SHELL_STUBS, BreadcrumbBar: true, RelationshipsSection: true };
    delete stubs.EntityDetail;
    const wrapper = mount(WikiLayout, { global: { stubs } });
    await flushPromises();
    wrapper.findComponent(EntitySidebar).vm.$emit('select', PANEL_ENTITY._id, PANEL_ENTITY.title);
    stubbedEntities.last.selectedEntity.value = { ...PANEL_ENTITY };
    await flushPromises();
    return wrapper;
  }

  /** Opens the text block's editor and rewrites the paragraph in it. */
  async function typeInBlock(wrapper, markdown) {
    await wrapper.get('.text-block .block-toolbar .icon-btn').trigger('click');
    await wrapper.get('.text-block textarea').setValue(markdown);
    await wrapper.get('.text-block .block-edit-actions .primary').trigger('click');
    await flushPromises();
  }

  it('a refused block save says so and leaves the block editor open with the markdown that was typed', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.editEntity.mockRejectedValue(refusal(403, 'NOT_WORKSPACE_EDITOR'));

    await typeInBlock(wrapper, 'A paragraph nobody wants to type twice.');

    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain('not saved');
    expect(addToast.mock.calls[0][0].message).toContain('read-only');

    expect(wrapper.find('.text-block .block-edit').exists()).toBe(true);
    expect(wrapper.get('.text-block textarea').element.value).toBe('A paragraph nobody wants to type twice.');
    // Not reverted to what is stored, which is what the editor closing would have shown.
    expect(wrapper.find('.text-block .markdown-body').exists()).toBe(false);
  });

  it('a block save that lands sends the block and closes its editor', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.editEntity.mockResolvedValue({ ...PANEL_ENTITY });

    await typeInBlock(wrapper, 'The rewritten paragraph.');

    expect(addToast).not.toHaveBeenCalled();
    expect(stubbedEntities.last.editEntity).toHaveBeenCalledWith('e1', {
      blocks: [{ _id: 'b1', type: 'text', order: 0, data: { markdown: 'The rewritten paragraph.' } }],
    });
    expect(wrapper.find('.text-block .block-edit').exists()).toBe(false);
  });

  it('a refused header save keeps the header form and the title that was typed', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.editEntity.mockRejectedValue(refusal(409, 'DUPLICATE'));

    await wrapper.get('button[title="Edit header"]').trigger('click');
    await wrapper.get('input.edit-title').setValue('Engine No. 2');
    await wrapper.get('.edit-actions .primary').trigger('click');
    await flushPromises();

    expect(addToast).toHaveBeenCalledTimes(1);
    expect(addToast.mock.calls[0][0].message).toContain('not saved');
    expect(addToast.mock.calls[0][0].message).toContain('DUPLICATE');

    expect(wrapper.find('.header-edit').exists()).toBe(true);
    expect(wrapper.get('input.edit-title').element.value).toBe('Engine No. 2');
    // The header's save carries the blocks as they stand, so a 409 on the title
    // must not be mistaken for a block write either.
    expect(stubbedEntities.last.editEntity).toHaveBeenCalledWith('e1', {
      title: 'Engine No. 2', category: 'Worlds', summary: 'fixture', tags: [],
      blocks: PANEL_ENTITY.blocks,
    });
  });

  it('a header save that lands closes the form', async () => {
    const wrapper = await openPanel();
    stubbedEntities.last.editEntity.mockResolvedValue({ ...PANEL_ENTITY, title: 'Engine No. 2' });

    await wrapper.get('button[title="Edit header"]').trigger('click');
    await wrapper.get('input.edit-title').setValue('Engine No. 2');
    await wrapper.get('.edit-actions .primary').trigger('click');
    await flushPromises();

    expect(addToast).not.toHaveBeenCalled();
    expect(wrapper.find('.header-edit').exists()).toBe(false);
  });
});


/**
 * The workspace-wide open-question panel (KOL-152). What the panel itself does with a page, a
 * filter or a frame is pinned in OpenQuestionPanel.test.js; what is pinned here is the layout's
 * half of it, which is four things:
 *
 *   It is reachable — from the sidebar's Questions button and from the `q` key, which the `?`
 *   cheatsheet therefore lists for free (the group above asserts that).
 *
 *   It is a *layer*, so Escape closes it one press at a time in stacking order: over the graph,
 *   under settings and the generator.
 *
 *   Every `question:*` frame reaches it, whether or not a detail panel is open — it lists the
 *   whole workspace, not one entity's questions — and reaches it as a frame to apply, not as a
 *   refetch.
 *
 *   A row's entity opens through the same `openEntry` every other view uses.
 *
 * Falsification: drop the `applyFrame` call from any one `onQuestion*` handler and that case
 * fails; gate it on `questionTouchesPanel` and the no-detail-panel case fails; put the panel below
 * the graph in `closeTopLayer` and the Escape case does.
 */
describe('WikiLayout open-question panel', () => {
  const applyFrame = vi.fn();
  const QuestionPanelStub = {
    name: 'OpenQuestionPanel',
    methods: { applyFrame },
    template: '<div class="oqp-stub" />',
  };

  const questionsButton = (wrapper) =>
    wrapper.findAll('.header-actions button').find((b) => b.text() === 'Questions');

  /** The layout with the panel open, so a frame has a list to move. */
  const withPanelOpen = async (stubs = {}) => {
    applyFrame.mockClear();
    const wrapper = shallowMount(WikiLayout, {
      global: { stubs: { OpenQuestionPanel: QuestionPanelStub, ...stubs } },
    });
    wrapper.findComponent(EntitySidebar).vm.$emit('questions');
    await wrapper.vm.$nextTick();
    return wrapper;
  };

  beforeEach(() => {
    entities.length = 0;
    entities.push(...BLOCKLESS.map((e) => ({ ...e })));
    useEvents.mockClear();
    selectEntity.mockClear();
    loadEntities.mockClear();
    addToast.mockClear();
  });

  it('opens from the sidebar button, and the same button closes it', async () => {
    const wrapper = mountShell();
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);

    await questionsButton(wrapper).trigger('click');
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(true);

    await questionsButton(wrapper).trigger('click');
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);
  });

  it('opens on `q`, and `q` again closes it', async () => {
    const wrapper = mountShell();

    press('q');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(true);

    press('q');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);
  });

  it('types a `q` into the search box instead of opening, once the box has focus', async () => {
    const wrapper = mountShell();
    const input = wrapper.get('.search-input').element;
    input.focus();

    const event = press('q', { from: input });
    await wrapper.vm.$nextTick();

    expect(event.defaultPrevented).toBe(false);
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it('closes on Escape before the graph and the detail panel', async () => {
    const wrapper = mountShell();
    const sidebar = wrapper.findComponent(EntitySidebar);
    sidebar.vm.$emit('select', 'e1', 'Boiler Room');
    sidebar.vm.$emit('graph');
    sidebar.vm.$emit('questions');
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(true);

    press('Escape');
    await wrapper.vm.$nextTick();
    // One press, one layer: the graph it was over is still open.
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);
    expect(wrapper.findComponent(GraphView).exists()).toBe(true);
    expect(wrapper.find('.detail-panel').exists()).toBe(true);
  });

  /**
   * A write made *in* the panel (KOL-173). The server leaves the writing client out of its own
   * `question:*` frames, so a question asked or relinked here reaches no listener — and the detail
   * panel under the overlay is holding the questions the server resolved for its entity, one of
   * which a relink may have just moved away.
   *
   * Falsification: drop the `@written` handler and the first assertion fails on the refetch that
   * never happened; refetch unconditionally and the second fails.
   */
  it('refetches the entity on screen when a question is asked or moved in the panel', async () => {
    const wrapper = await withPanelOpen();
    stubbedEntities.last.selectedEntity.value = {
      _id: 'e1', title: 'Boiler Room',
      open_questions: [{ _id: 'q1', question: 'Who stokes it?', status: 'open' }],
    };
    selectEntity.mockClear();
    addToast.mockClear();

    const panel = wrapper.findComponent(QuestionPanelStub);
    panel.vm.$emit('written', {
      question: { _id: 'q9', question: 'Whose shed?', status: 'open' }, entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/questions panel/));
    // No toast: this tab made the write, and the panel that made it is showing what came back.
    expect(addToast).not.toHaveBeenCalled();

    // A question moved between two entities neither of which is on screen changes nothing here.
    selectEntity.mockClear();
    panel.vm.$emit('written', {
      question: { _id: 'q9', question: 'Whose shed?', status: 'open' }, entry_ids: ['e2'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).not.toHaveBeenCalled();
  });

  /**
   * The same handler, reached from a resolve (KOL-182). `questionTouchesPanel` needs nothing new
   * for it — a status change moves no links, so the payload's `entry_ids` still names the entity
   * whose header is counting the question, and the fallback to the list the panel is holding
   * covers the row whose links the layout's entity list has not caught up with.
   *
   * Falsification: narrow `onQuestionWritten` to the writes that move links and the first
   * assertion fails on the refetch that never happened — the open count on the header under the
   * overlay would keep counting a resolved question; refetch unconditionally and the second fails.
   * That the panel emits this at all is pinned in OpenQuestionPanel.test.js, where the emit is.
   */
  it('refetches the entity on screen when one of its questions is resolved in the panel', async () => {
    const wrapper = await withPanelOpen();
    stubbedEntities.last.selectedEntity.value = {
      _id: 'e1', title: 'Boiler Room',
      open_questions: [{ _id: 'q1', question: 'Who stokes it?', status: 'open' }],
    };
    selectEntity.mockClear();
    addToast.mockClear();

    const panel = wrapper.findComponent(QuestionPanelStub);
    panel.vm.$emit('written', {
      question: { _id: 'q1', question: 'Who stokes it?', status: 'resolved' }, entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/questions panel/));
    expect(addToast).not.toHaveBeenCalled();

    // A question resolved on some other entity leaves this panel alone, status write or not.
    selectEntity.mockClear();
    panel.vm.$emit('written', {
      question: { _id: 'q8', question: 'Whose shed?', status: 'resolved' }, entry_ids: ['e2'],
    });
    await wrapper.vm.$nextTick();

    expect(selectEntity).not.toHaveBeenCalled();
  });

  it('hands it this session’s role and the entity list the layout already holds', async () => {
    getWorkspace.mockResolvedValue({ _id: 'w1', name: 'Alice’s Bible', role: 'viewer', createdAt: '2026-10-10T00:00:00.000Z' });
    const wrapper = shallowMount(WikiLayout);
    await flushPromises();
    wrapper.findComponent(EntitySidebar).vm.$emit('questions');
    await wrapper.vm.$nextTick();

    const panel = wrapper.findComponent(OpenQuestionPanel);
    // A viewer, so the panel's resolve control is gated — the prop is the contract, and what the
    // panel renders for it is pinned in OpenQuestionPanel.test.js.
    expect(panel.props('canWrite')).toBe(false);
    // The entity list, because a `question:*` frame names its entities as bare ids (KOL-116) and
    // this is where their titles come from. Not a second request.
    expect(panel.props('entities')).toEqual(entities);
    getWorkspace.mockResolvedValue({ _id: 'w1', name: 'Alice’s Bible', role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' });
  });

  it('hands each question frame to the open panel, with no refetch of anything', async () => {
    const wrapper = await withPanelOpen();
    loadEntities.mockClear();   // the mount's own load

    const created = { question: { _id: 'q2', question: 'And how fast?', status: 'open' }, entry_ids: ['e1'] };
    const updated = { question: { _id: 'q1', question: 'Who stokes it?', status: 'resolved' }, entry_ids: ['e1'] };
    const deleted = { questionId: 'q1', question: { _id: 'q1', question: 'Who stokes it?', status: 'open' }, entry_ids: [] };

    sseHandlers().onQuestionCreated(created);
    sseHandlers().onQuestionUpdated(updated);
    sseHandlers().onQuestionDeleted(deleted);
    await wrapper.vm.$nextTick();

    expect(applyFrame.mock.calls).toEqual([
      ['question:created', created],
      ['question:updated', updated],
      ['question:deleted', deleted],
    ]);
    // Nothing was refetched: the payload is enough to move the list, and no detail panel is open.
    expect(selectEntity).not.toHaveBeenCalled();
    expect(loadEntities).not.toHaveBeenCalled();
  });

  it('hands it a frame about an entity nobody has open — it lists the workspace, not one entity', async () => {
    const wrapper = await withPanelOpen();
    stubbedEntities.last.selectedEntity.value = { _id: 'e1', title: 'Boiler Room', open_questions: [] };
    selectEntity.mockClear();

    sseHandlers().onQuestionCreated({
      question: { _id: 'q9', question: 'Whose shed?', status: 'open' }, entry_ids: ['e2'],
    });
    await wrapper.vm.$nextTick();

    expect(applyFrame).toHaveBeenCalledTimes(1);
    // And the detail panel still only refetches for a frame that touches it.
    expect(selectEntity).not.toHaveBeenCalled();
  });

  it('drops a frame harmlessly when the panel is closed', async () => {
    const wrapper = shallowMount(WikiLayout, { global: { stubs: { OpenQuestionPanel: QuestionPanelStub } } });
    applyFrame.mockClear();

    sseHandlers().onQuestionUpdated({
      question: { _id: 'q1', question: 'Who stokes it?', status: 'resolved' }, entry_ids: ['e1'],
    });
    await wrapper.vm.$nextTick();

    expect(applyFrame).not.toHaveBeenCalled();
  });

  it('opens the entity a question row names, and closes the overlay with it', async () => {
    const wrapper = await withPanelOpen();

    wrapper.findComponent(OpenQuestionPanel).vm.$emit('open-entry', 'e1', 'Boiler Room');
    await wrapper.vm.$nextTick();

    // The same way in every other view uses: a panel, by id, with its breadcrumbs started.
    expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/question/i));
    expect(wrapper.get('.panel-title').text()).toBe('Boiler Room');
    // The overlay closes with the click: the panel it opened is underneath it.
    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);
  });

  it('closes on its own ✕', async () => {
    const wrapper = await withPanelOpen();

    wrapper.findComponent(OpenQuestionPanel).vm.$emit('close');
    await wrapper.vm.$nextTick();

    expect(wrapper.findComponent(OpenQuestionPanel).exists()).toBe(false);
  });
});

/**
 * The panel when the entity did not open (KOL-175).
 *
 * `selectEntity` used to reject into nothing on a 404 — no call site awaited it — and
 * `selectedEntity` kept its previous value, so the panel showed *another entity's* content under
 * the title the caller asked for. An Activity row for an entity deleted later in the trail is
 * exactly that click: the row is clickable, the entity is gone, and the panel said nothing.
 *
 * The composable now records the failure (composables/useEntities.test.js has its rules) and this
 * is the layout's half: the panel says the open failed instead of sitting on "Loading…" for ever,
 * and offers the two things that can follow it. A failed *refetch* of the entity on screen is the
 * other case — the rows stay, because they are the entity the panel is titled for.
 *
 * Falsification: drop the `v-else-if="detailError"` branch and the first case shows "Loading…";
 * put it above the `selectedEntity` branch and the refetch case loses the entity on screen.
 */
describe('WikiLayout an entity that did not open', () => {
  const GONE = {
    message: 'This entity no longer exists — it was deleted after this view was loaded.',
    status: 404,
    id: 'e2',
    source: 'a row in Settings → Activity',
    keptOnScreen: false,
  };

  const failed = (wrapper, record) => {
    stubbedEntities.last.detailError.value = record;
    return wrapper.vm.$nextTick();
  };

  /** A panel open for an entity the stubbed composable never answers with. */
  async function withPanelFor(id, title) {
    selectEntity.mockClear();
    const wrapper = shallowMount(WikiLayout);
    wrapper.findComponent(EntitySidebar).vm.$emit('select', id, title);
    await wrapper.vm.$nextTick();
    return wrapper;
  }

  it('says the entity did not open instead of waiting on a load that already failed', async () => {
    const wrapper = await withPanelFor('e2', 'Signal Box');
    expect(wrapper.get('.panel-loading').text()).toContain('Loading');

    await failed(wrapper, GONE);

    expect(wrapper.find('.panel-loading').exists()).toBe(false);
    // No EntityDetail at all: the entity that was on screen before is a different one, and
    // rendering it under this panel's title is the bug.
    expect(wrapper.findComponent(EntityDetail).exists()).toBe(false);
    expect(wrapper.get('.panel-failed-body').text()).toMatch(/no longer exists/i);
    // The title is still the caller's copy of the name, which is what makes the message necessary.
    expect(wrapper.get('.panel-title').text()).toBe('Signal Box');
  });

  it('offers the open again, naming the retry as the source', async () => {
    const wrapper = await withPanelFor('e2', 'Signal Box');
    await failed(wrapper, GONE);
    selectEntity.mockClear();

    const retry = wrapper.findAll('button').find((b) => b.text() === 'Try again');
    await retry.trigger('click');

    expect(selectEntity).toHaveBeenCalledWith('e2', expect.stringMatching(/retry/i));
  });

  it('closing the panel drops the message with it', async () => {
    const wrapper = await withPanelFor('e2', 'Signal Box');
    await failed(wrapper, GONE);

    const close = wrapper.findAll('button').find((b) => b.text() === 'Close');
    await close.trigger('click');

    expect(wrapper.find('.detail-panel').exists()).toBe(false);
    // Left set, it would surface under the next panel that has nothing else to render.
    expect(stubbedEntities.last.detailError.value).toBeNull();
  });

  it('a failed refetch keeps the entity the reader is reading on screen', async () => {
    const wrapper = await withPanelFor('e1', 'Boiler Room');
    stubbedEntities.last.selectedEntity.value = { _id: 'e1', title: 'Boiler Room', blocks: [] };
    await failed(wrapper, { ...GONE, id: 'e1', status: 503, keptOnScreen: true, message: 'This entity could not be loaded.' });

    expect(wrapper.findComponent(EntityDetail).exists()).toBe(true);
    expect(wrapper.find('.panel-failed').exists()).toBe(false);
  });
});

/**
 * What closing a panel leaves behind (KOL-180).
 *
 * The composable holds the entity the detail panel renders, and closing the last panel used to
 * leave it holding the one that had just been dismissed: `closePanel` dropped the panel and the
 * failure record but never told the composable the panel was gone. The next open then rendered the
 * *previous* entity under the new panel's title for as long as `GET /entities/:id` took — the same
 * shape of bug KOL-175 fixed for a failed open, in the window before one answers. So the last close
 * calls `selectEntity(null, …)`, the composable's documented way to say there is no panel: it drops
 * the entity, the failure record and the loading flag together.
 *
 * A panel with one underneath is the other branch and is unchanged: the one underneath is selected
 * again, and KOL-175's rule about whose failure record it is still holds.
 *
 * Falsification: drop the `selectEntity(null, …)` call and the first case renders the closed
 * panel's entity under the next panel's title; call it in both branches and the second case stops
 * selecting the panel underneath.
 */
describe('WikiLayout closing a panel', () => {
  const P1 = { _id: 'p1', title: 'Aqueduct', category: 'Worlds', summary: 'Water over the gorge.', tags: [], blocks: [], open_questions: [], relationships: [] };

  describe('over the real composable', () => {
    beforeEach(() => {
      realEntities.value = true;
      getEntityPage.mockReset();
      getEntity.mockReset();
      localStorage.setItem('ENTITY_LOAD_LOG_LEVEL', 'off');
    });

    afterEach(() => {
      realEntities.value = false;
    });

    it('closing the last panel drops the entity it was showing, so the next open is not it', async () => {
      getEntityPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 2 });
      let releaseSecond;
      getEntity
        .mockResolvedValueOnce(P1)
        .mockReturnValueOnce(new Promise((resolve) => { releaseSecond = resolve; }));

      const wrapper = mountList();
      await flushPromises();
      expect(cards(wrapper)).toEqual(['Aqueduct', 'Brakeman']);

      await wrapper.findAll('.sidebar-card')[0].trigger('click');
      await flushPromises();
      expect(wrapper.findComponent(EntityDetail).exists()).toBe(true);

      await wrapper.get('.panel-chrome-actions button[title="Close"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('.detail-panel').exists()).toBe(false);

      // The second open, with its own request still in flight: the panel is titled Brakeman, and
      // the entity the closed panel was showing must not be what is under that title.
      await wrapper.findAll('.sidebar-card')[1].trigger('click');
      await wrapper.vm.$nextTick();

      expect(wrapper.get('.panel-title').text()).toBe('Brakeman');
      expect(wrapper.findComponent(EntityDetail).exists()).toBe(false);
      expect(wrapper.get('.panel-loading').text()).toContain('Loading');

      releaseSecond({ ...P1, _id: 'p2', title: 'Brakeman' });
      await flushPromises();
      expect(wrapper.findComponent(EntityDetail).exists()).toBe(true);
    });
  });

  describe('over the stubbed composable', () => {
    beforeEach(() => {
      selectEntity.mockClear();
    });

    /** Two entity panels, the second one stacked over the first. */
    async function withTwoPanels() {
      const wrapper = shallowMount(WikiLayout);
      const sidebar = wrapper.findComponent(EntitySidebar);
      sidebar.vm.$emit('select', 'e1', 'Boiler Room');
      await wrapper.vm.$nextTick();
      sidebar.vm.$emit('select', 'e2', 'Signal Box');
      await wrapper.vm.$nextTick();
      selectEntity.mockClear();
      return wrapper;
    }

    const closeButton = (wrapper) => wrapper.get('.panel-chrome-actions button[title="Close"]');

    it('asks the composable to clear the panel, naming the close as the source', async () => {
      const wrapper = shallowMount(WikiLayout);
      wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
      await wrapper.vm.$nextTick();
      selectEntity.mockClear();

      await closeButton(wrapper).trigger('click');

      expect(wrapper.find('.detail-panel').exists()).toBe(false);
      expect(selectEntity).toHaveBeenCalledWith(null, expect.stringMatching(/closed/i));
    });

    it('closing a panel with one underneath selects that one instead of clearing', async () => {
      const wrapper = await withTwoPanels();
      // KOL-175: the record belongs to the panel being closed.
      stubbedEntities.last.detailError.value = { message: 'This entity could not be loaded.', status: 503, id: 'e2', source: 'a card in the sidebar', keptOnScreen: false };

      await closeButton(wrapper).trigger('click');

      expect(wrapper.get('.panel-title').text()).toBe('Boiler Room');
      expect(selectEntity).toHaveBeenCalledWith('e1', expect.stringMatching(/underneath/i));
      expect(selectEntity).not.toHaveBeenCalledWith(null, expect.anything());
      expect(stubbedEntities.last.detailError.value).toBeNull();
    });

    it('minimizing the last panel keeps it: the taskbar can restore what it is still holding', async () => {
      const wrapper = shallowMount(WikiLayout);
      wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
      await wrapper.vm.$nextTick();
      selectEntity.mockClear();

      await wrapper.get('.panel-chrome-actions button[title="Minimize"]').trigger('click');

      expect(selectEntity).not.toHaveBeenCalled();
    });
  });
});

/**
 * The list/detail split (KOL-190).
 *
 * Until this, `.wiki-root.panel-open .list-view` was `flex: 0 0 320px` and nothing in the client
 * could move it. What is pinned here is the control, not the stylesheet: a drag that moves the
 * width and stops at both bounds, the keys that reach it without a pointer (the rule KOL-187 set
 * for the block handle), the stored width restored on the next mount, a stored value this version
 * will not trust, and the one mode where the separator must not exist at all.
 *
 * Two things the environment does not provide, and both matter to what is being asserted:
 *   - jsdom measures every element as 0×0, so the *track* a pointer position is a percentage of
 *     has to be stubbed. It is stubbed on `wrapper.element` — the layout root — which is the
 *     element the composable measures, so the arithmetic under test is the real one.
 *   - jsdom 26 has no `window.matchMedia` at all. Its absence reads as "not single-column", which
 *     is what every case but the mobile one wants; the mobile case installs a stub and asserts
 *     the layout asked for the same query the stylesheet switches on.
 */
const SEPARATOR = '.split-separator';

/** The layout root measures 0×0 in jsdom; give it a window to be a percentage of. */
const stubTrack = (wrapper, { left = 0, width = 1000 } = {}) => {
  wrapper.element.getBoundingClientRect = () => ({
    left, width, right: left + width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}),
  });
};

const openSplit = async ({ attach = false } = {}) => {
  const wrapper = shallowMount(WikiLayout, attach ? { attachTo: document.body } : {});
  wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
  await wrapper.vm.$nextTick();
  stubTrack(wrapper);
  return wrapper;
};

/** A whole drag: down on the separator, a move, and up. `toX` is in track pixels. */
const dragTo = async (wrapper, toX) => {
  await wrapper.get(SEPARATOR).trigger('pointerdown', { clientX: 250 });
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: toX }));
  window.dispatchEvent(new MouseEvent('pointerup', { clientX: toX }));
  await wrapper.vm.$nextTick();
};

const splitWidth = (wrapper) => wrapper.element.style.getPropertyValue('--list-width');
const valueNow = (wrapper) => wrapper.get(SEPARATOR).attributes('aria-valuenow');

describe('WikiLayout list/detail split', () => {
  beforeEach(() => {
    entities.length = 0;
    entities.push(...BLOCKLESS.map((e) => ({ ...e })));
  });

  afterEach(() => {
    delete window.matchMedia;
  });

  it('names what it moves and reports the list pane’s share in percent', async () => {
    const wrapper = await openSplit();
    const separator = wrapper.get(SEPARATOR);

    expect(separator.attributes('role')).toBe('separator');
    expect(separator.attributes('aria-orientation')).toBe('vertical');
    // Not "Separator": the role already says that, and the name is the only place a
    // screen-reader user is told which two things the control sits between.
    expect(separator.attributes('aria-label')).toMatch(/list/i);
    expect(separator.attributes('aria-label')).toMatch(/panel/i);
    expect(separator.attributes('tabindex')).toBe('0');
    expect(separator.attributes('aria-valuenow')).toBe(String(SPLIT_DEFAULT_PCT));
    expect(separator.attributes('aria-valuemin')).toBe(String(SPLIT_MIN_PCT));
    expect(separator.attributes('aria-valuemax')).toBe(String(SPLIT_MAX_PCT));
    // The announced value and the rendered one are the same number, not two.
    expect(splitWidth(wrapper)).toBe(`${SPLIT_DEFAULT_PCT}%`);
  });

  it('is absent until there is a split to move', async () => {
    const wrapper = shallowMount(WikiLayout);
    expect(wrapper.find(SEPARATOR).exists()).toBe(false);

    wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
    await wrapper.vm.$nextTick();

    expect(wrapper.find(SEPARATOR).exists()).toBe(true);
  });

  it('a pointer drag moves the width to where the pointer is', async () => {
    const wrapper = await openSplit();

    await dragTo(wrapper, 400);

    expect(splitWidth(wrapper)).toBe('40%');
    expect(valueNow(wrapper)).toBe('40');
  });

  it('clamps at both ends, so neither pane can be dragged away', async () => {
    const wrapper = await openSplit();

    await dragTo(wrapper, 4);
    expect(splitWidth(wrapper)).toBe(`${SPLIT_MIN_PCT}%`);

    await dragTo(wrapper, 996);
    expect(splitWidth(wrapper)).toBe(`${SPLIT_MAX_PCT}%`);
  });

  it('moves one step per arrow press, with focus still on the separator', async () => {
    const wrapper = await openSplit({ attach: true });
    const separator = wrapper.get(SEPARATOR);
    separator.element.focus();

    await separator.trigger('keydown', { key: 'ArrowLeft' });
    expect(valueNow(wrapper)).toBe(String(SPLIT_DEFAULT_PCT - SPLIT_STEP_PCT));
    // Without this the second press of a run would have nothing focused to fire from.
    expect(document.activeElement).toBe(separator.element);

    await separator.trigger('keydown', { key: 'ArrowRight' });
    await separator.trigger('keydown', { key: 'ArrowRight' });
    expect(valueNow(wrapper)).toBe(String(SPLIT_DEFAULT_PCT + SPLIT_STEP_PCT));
    expect(document.activeElement).toBe(separator.element);
  });

  it('Home and End reach each bound in one press', async () => {
    const wrapper = await openSplit({ attach: true });
    const separator = wrapper.get(SEPARATOR);
    separator.element.focus();

    await separator.trigger('keydown', { key: 'Home' });
    expect(valueNow(wrapper)).toBe(String(SPLIT_MIN_PCT));

    await separator.trigger('keydown', { key: 'End' });
    expect(valueNow(wrapper)).toBe(String(SPLIT_MAX_PCT));
    expect(document.activeElement).toBe(separator.element);
  });

  it('keeps a moved width for the next mount', async () => {
    const first = await openSplit();
    await dragTo(first, 500);
    expect(localStorage.getItem(SPLIT_STORAGE_KEY)).toBe('50');
    first.unmount();

    const second = await openSplit();

    expect(splitWidth(second)).toBe('50%');
    expect(valueNow(second)).toBe('50');
  });

  it('falls back to the default for a stored value it cannot read, and leaves the key alone', async () => {
    localStorage.setItem(SPLIT_STORAGE_KEY, 'two thirds');

    const wrapper = await openSplit();

    expect(splitWidth(wrapper)).toBe(`${SPLIT_DEFAULT_PCT}%`);
    // Nothing is written back: a key this version does not understand is not evidence of what the
    // reader wanted, and rewriting it would throw away whatever wrote it.
    expect(localStorage.getItem(SPLIT_STORAGE_KEY)).toBe('two thirds');
  });

  it('falls back to the default for a stored value out of range, and leaves the key alone', async () => {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(SPLIT_MAX_PCT + 20));

    const wrapper = await openSplit();

    expect(splitWidth(wrapper)).toBe(`${SPLIT_DEFAULT_PCT}%`);
    expect(localStorage.getItem(SPLIT_STORAGE_KEY)).toBe(String(SPLIT_MAX_PCT + 20));
  });

  it('keeps its own stored width now that the chat panel shares the machinery', async () => {
    // One composable moves both edges since KOL-197, and two storage keys are what keep them
    // apart: a chat panel someone dragged to 70% must not decide where the split comes up.
    localStorage.setItem(CHAT_STORAGE_KEY, '70');

    const wrapper = await openSplit();
    expect(splitWidth(wrapper)).toBe(`${SPLIT_DEFAULT_PCT}%`);

    await dragTo(wrapper, 500);

    expect(localStorage.getItem(SPLIT_STORAGE_KEY)).toBe('50');
    expect(localStorage.getItem(CHAT_STORAGE_KEY)).toBe('70');
  });

  it('is not rendered in the mobile single-column mode, where there is no split', async () => {
    const asked = [];
    window.matchMedia = vi.fn((query) => {
      asked.push(query);
      return {
        media: query, matches: true, onchange: null,
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
        addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
      };
    });

    const wrapper = shallowMount(WikiLayout);
    wrapper.findComponent(EntitySidebar).vm.$emit('select', 'e1', 'Boiler Room');
    await wrapper.vm.$nextTick();

    expect(wrapper.find('.detail-panel').exists()).toBe(true);
    expect(wrapper.find(SEPARATOR).exists()).toBe(false);
    // The same query the stylesheet switches the tab layout on; two spellings of "mobile
    // portrait" is how the separator comes back on a phone.
    expect(asked).toContain(SINGLE_COLUMN_QUERY);
  });

  it('names the key as the source of a move at the light tier', async () => {
    localStorage.setItem('SPLIT_LOG_LEVEL', 'light');
    const wrapper = await openSplit({ attach: true });
    const separator = wrapper.get(SEPARATOR);
    separator.element.focus();
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    await separator.trigger('keydown', { key: 'ArrowLeft' });

    const lines = said.mock.calls.map(([line]) => String(line)).filter((l) => l.startsWith('[split:'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('[split:light]');
    expect(lines[0]).toContain('23%');
    expect(lines[0]).toContain('Left arrow');
    said.mockRestore();
  });

  it('names the pointer as the source of a move at the light tier', async () => {
    localStorage.setItem('SPLIT_LOG_LEVEL', 'light');
    const wrapper = await openSplit();
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    await dragTo(wrapper, 300);

    const lines = said.mock.calls.map(([line]) => String(line)).filter((l) => l.startsWith('[split:'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('30%');
    expect(lines[0]).toMatch(/pointer/i);
    said.mockRestore();
  });

  it('stays quiet at the off tier', async () => {
    const wrapper = await openSplit();
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    await dragTo(wrapper, 300);

    expect(said.mock.calls.filter(([line]) => String(line).startsWith('[split:'))).toHaveLength(0);
    said.mockRestore();
  });
});

/**
 * The layout's half of tagging several entities at once (KOL-192).
 *
 * The sidebar owns the ticks and the form (components/EntitySidebar.test.js); the layout owns the
 * list they were ticked from, so it is the half that repaints — and the half that drops a
 * selection of ids that mean nothing in the workspace being switched to.
 *
 * Over the real `useEntities`, because the thing under test is that the response reaches the
 * loaded rows: the tab that wrote is excluded from its own `entity:updated` frames, so nothing
 * else is coming and a sidebar left un-repainted would show the pre-write rows until the next
 * refetch.
 *
 * Falsification: drop the `@tags-applied` wiring and the first case shows the old tags; refetch
 * instead of patching and `getEntityPage` is called again; drop `resetSelection` from
 * `reloadAfterSwitch` and the selection survives into another workspace.
 */
describe('WikiLayout bulk tagging', () => {
  beforeEach(() => {
    realEntities.value = true;
    getEntityPage.mockReset();
    localStorage.setItem('SELECTION_LOG_LEVEL', 'off');
    useSelection().resetSelection('a test');
  });

  afterEach(() => {
    realEntities.value = false;
    useSelection().resetSelection('a test');
    localStorage.clear();
  });

  /** A loaded two-row workspace, and the sidebar that lists it. */
  async function loaded() {
    getEntityPage.mockResolvedValueOnce({ items: PAGE_1, nextAfter: null, total: 2 });
    const wrapper = mountList();
    await flushPromises();
    return wrapper;
  }

  it('patches the listed rows from what the write answered with, without refetching', async () => {
    const wrapper = await loaded();
    const sidebar = wrapper.findComponent(EntitySidebar);

    sidebar.vm.$emit('tags-applied', [{ ...PAGE_1[1], tags: ['rail'] }]);
    await flushPromises();

    expect(sidebar.props('entities').map((e) => [e._id, e.tags])).toEqual([
      ['p1', []], ['p2', ['rail']],
    ]);
    expect(getEntityPage).toHaveBeenCalledTimes(1);
  });

  it('drops the selection when the session switches workspace', async () => {
    listWorkspaces.mockResolvedValue([
      { _id: 'w1', name: 'Alice’s Bible', role: 'owner', createdAt: '2026-10-10T00:00:00.000Z' },
      { _id: 'w2', name: 'The Shared Compendium', role: 'editor', createdAt: '2026-10-09T00:00:00.000Z' },
    ]);
    const wrapper = await loaded();

    const selection = useSelection();
    selection.toggleSelected('p1', 'a test');
    selection.toggleSelected('p2', 'a test');
    expect(selection.selectedCount.value).toBe(2);

    await wrapper.findAll('.header-actions button').find((b) => b.text() === 'Settings').trigger('click');
    await flushPromises();
    await wrapper.get('.workspace-switcher select').setValue('w2');
    await flushPromises();

    // An entity id means nothing in another workspace — the route would answer `notFound` for
    // every one of them — so the ticks go with the switch rather than across it.
    expect(selection.selectedCount.value).toBe(0);
    expect(selection.selecting.value).toBe(false);
  });
});
