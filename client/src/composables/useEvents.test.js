/**
 * The live-sync channel's own rules (KOL-102), driven through a fake
 * `EventSource` rather than a socket: what this composable does with a frame,
 * and what it does when a stream ends.
 *
 * Three things are pinned here, each of which was a real hole:
 *
 *   **A bulk write reaches this tab.** `draft:applied` and `workspace:imported`
 *   are one frame each for a write that touched many rows, and nothing used to
 *   listen for either — so an apply in one tab, or an import, was invisible in
 *   every other one until a reload. Each has to call its handler exactly once,
 *   with the frame's payload: the layout turns that into one `loadEntities` and
 *   one toast (components/WikiLayout.test.js pins that half).
 *
 *   **A frame the server wrote is a stop, not a retry.** An `EventSource`
 *   dispatches both a transport failure and a server-written `event: error`
 *   frame as `error`, and only the latter carries `data`. Treating them alike
 *   had a tab whose session was revoked — or one over the per-user stream cap —
 *   re-dial the same refusal every 3 seconds for as long as it stayed open. So
 *   `session-ended` and `too-many-streams` must schedule nothing and report a
 *   reason, while a transport failure must still reconnect, with a delay that
 *   grows.
 *
 *   **The default log tier carries no payload.** Every frame used to be
 *   `console.log`ged whole, entity bodies included.
 *
 *   **An open-question write reaches this tab** (KOL-116). `/open-questions` is
 *   its own collection on its own route with no `ChangeLog`, so nothing about a
 *   question rides along with an entity frame — and the route broadcast nothing
 *   at all, so a second tab went on rendering a question that had been renamed,
 *   resolved or deleted. The three `question:*` frames each have to call their
 *   handler once with the payload, `entry_ids` included: that list is how the
 *   layout decides whether the panel on screen is affected
 *   (components/WikiLayout.test.js pins that half).
 *
 *   **A relationship-group write reaches this tab** (KOL-149). The same hole one
 *   collection over: `/relationship-groups` has nine write routes and imported
 *   no broadcaster at all, so a group created, relabelled, reordered or deleted
 *   elsewhere left every other tab drawing edges that no longer exist — and the
 *   graph, whose entire content is relationships, built its nodes and edges once
 *   on mount. The three `group:*` frames each have to call their handler once
 *   with the payload, `entityIds` included: that flattened member set is how the
 *   layout decides whether the panel on screen is affected, and every frame
 *   redraws the graph (components/WikiLayout.vue pins that half).
 *
 *   **An added or removed entity type reaches this tab too** (KOL-158). KOL-151
 *   left the registry's other two writes unbroadcast because neither can strand
 *   a name a tab is filtering on — true, and beside the point once the registry
 *   has a screen. `EntityTypeSettings.vue` makes a create and a delete ordinary
 *   browser writes, so a tab that heard neither frame would offer a category
 *   picker missing the option another tab just added and render a pill for a
 *   type that is gone. `entity-type:created` and `entity-type:deleted` each have
 *   to call their handler once with the whole row, and the delete with the id
 *   that is gone.
 *
 *   **A renamed entity type reaches this tab** (KOL-151). A type rename moves
 *   every entity that held the old name, and the per-entity `entity:updated`
 *   frames it also sends say the rows moved without ever saying where the *name*
 *   went — so a tab that heard only those kept rendering the old pill and
 *   filtering on a category name no entity had any more. `useEntityTypes` loads
 *   the registry once on mount and nothing else fetched it, so the one
 *   `entity-type:updated` frame is the only thing that can tell it: it has to
 *   call its handler once with the whole row and both names
 *   (components/WikiLayout.test.js pins what the layout then does with them).
 *
 *   **A relationship-type write reaches this tab** (KOL-184). The same argument
 *   for the *other* vocabulary, and the last registry writes in the product that
 *   reached no other tab at all: `routes/relationshipTypes.js` never imported
 *   the broadcaster, while `RelationshipsSection.vue` loads the label list
 *   exactly once, in `onMounted`, into the ref behind every label field in the
 *   section — so a tab that heard none of them offered a word that is gone and
 *   missed the one just added. The three `relationship-type:*` frames each have
 *   to call their handler once with the whole row, `scope` included (it is what
 *   decides which field offers a word), the rename with both names and the
 *   delete with the id that is gone.
 *
 * Falsification: drop the two bulk-write `onFrame` registrations and the first
 * group fails; drop the three `question:*` ones and the open-question group
 * fails; drop the three `group:*` ones and the relationship group fails; drop
 * any of the three `entity-type:*` ones and an entity-type group fails; drop any
 * of the three `relationship-type:*` ones and the label-vocabulary group fails; read
 * `es.readyState` instead of `e.data` on the error path and the stop cases
 * reconnect; keep the fixed 3000 ms and the backoff case fails; log `e.data` at
 * the light tier and the last case fails.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';

import {
  useEvents, reconnectDelay, STOP_REASONS,
  RECONNECT_BASE_MS, RECONNECT_MAX_MS, RECONNECT_JITTER,
} from './useEvents.js';

/**
 * Stands in for the browser's `EventSource`: records every listener, and lets a
 * test deliver exactly the frames the server can send — including the two
 * different things that arrive as `error`.
 */
class FakeEventSource {
  static instances = [];

  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.readyState = 0;           // CONNECTING
    this.closed = false;
    this.listeners = new Map();
    FakeEventSource.instances.push(this);
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(fn);
  }

  close() {
    this.closed = true;
    this.readyState = 2;           // CLOSED
  }

  emit(name, event) {
    for (const fn of [...(this.listeners.get(name) ?? [])]) fn(event);
  }

  /** The connection succeeded. */
  opened() {
    this.readyState = 1;           // OPEN
    this.emit('open', {});
  }

  /** One `event: <name>` frame with a JSON body. */
  frame(name, data) {
    this.emit(name, { data: JSON.stringify(data) });
  }

  /** The server's own `event: error` frame — it carries data. */
  serverError(detail) {
    this.emit('error', { data: JSON.stringify(detail) });
  }

  /** A dropped socket: an error event with no data at all. */
  transportError() {
    this.readyState = 0;
    this.emit('error', {});
  }
}

const sources = () => FakeEventSource.instances;
const latest = () => FakeEventSource.instances[FakeEventSource.instances.length - 1];

/** Mounts a component whose only job is to run the composable. */
function mountEvents(handlers = {}) {
  return mount({ setup() { useEvents(handlers); return () => null; } });
}

/** Mounts, and reports the stream as connected, which is the steady state. */
function connected(handlers = {}) {
  const wrapper = mountEvents(handlers);
  latest().opened();
  latest().frame('client:id', { clientId: 'client-1' });
  return wrapper;
}

let wrapper;
let logged;
let reported;

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  // The light tier is the default and the one the payload case is about, so
  // nothing here sets a level unless that is the thing under test.
  localStorage.removeItem('SSE_LOG_LEVEL');
  logged = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => { logged.push(args.join(' ')); });
  // One case below drives a handler that throws, which this module reports.
  reported = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => { reported.push(args.join(' ')); });
  // Jitter off, so a delay can be asserted exactly. Its spread is checked
  // against `reconnectDelay` itself at the bottom of this file.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a bulk write', () => {
  it('reaches this tab through one draft:applied frame, once', () => {
    const onDraftApplied = vi.fn();
    wrapper = connected({ onDraftApplied });

    latest().frame('draft:applied', {
      draftId: 'd1', applied: 30, failed: 0, blocked: 0, skipped: 2,
      actor: { label: 'alice@example.test', type: 'generator' },
    });

    expect(onDraftApplied).toHaveBeenCalledTimes(1);
    expect(onDraftApplied.mock.calls[0][0]).toMatchObject({
      draftId: 'd1', applied: 30, actor: { label: 'alice@example.test', type: 'generator' },
    });
  });

  it('reaches this tab through one workspace:imported frame, once', () => {
    const onWorkspaceImported = vi.fn();
    wrapper = connected({ onWorkspaceImported });

    latest().frame('workspace:imported', {
      version: 'kol-emet/workspace-export@1',
      imported: { entities: 18, relationshipGroups: 7, openQuestions: 3 },
      actor: { label: 'alice@example.test', type: 'user' },
    });

    expect(onWorkspaceImported).toHaveBeenCalledTimes(1);
    expect(onWorkspaceImported.mock.calls[0][0].imported).toEqual({
      entities: 18, relationshipGroups: 7, openQuestions: 3,
    });
  });

  it('does not take the listener down when a handler throws', () => {
    const onDraftApplied = vi.fn(() => { throw new Error('the layout blew up'); });
    const onEntityUpdated = vi.fn();
    wrapper = connected({ onDraftApplied, onEntityUpdated });

    latest().frame('draft:applied', { draftId: 'd1', applied: 1 });
    latest().frame('entity:updated', { entity: { _id: 'e1', title: 'Engine' }, actor: {}, changes: {} });

    expect(onEntityUpdated).toHaveBeenCalledTimes(1);
    expect(reported.some((l) => l.includes('draft:applied handler threw'))).toBe(true);
  });
});

describe('an open-question write', () => {
  const QUESTION = { _id: 'q1', question: 'Who stokes it on the night run?', status: 'open' };

  it('reaches this tab through question:created, once, with the row and its entry_ids', () => {
    const onQuestionCreated = vi.fn();
    wrapper = connected({ onQuestionCreated });

    latest().frame('question:created', { question: QUESTION, entry_ids: ['e1', 'e2'] });

    expect(onQuestionCreated).toHaveBeenCalledTimes(1);
    expect(onQuestionCreated.mock.calls[0][0]).toEqual({ question: QUESTION, entry_ids: ['e1', 'e2'] });
  });

  it('reaches this tab through question:updated, once', () => {
    const onQuestionUpdated = vi.fn();
    wrapper = connected({ onQuestionUpdated });

    latest().frame('question:updated', {
      question: { ...QUESTION, status: 'resolved' }, entry_ids: ['e1'],
    });

    expect(onQuestionUpdated).toHaveBeenCalledTimes(1);
    expect(onQuestionUpdated.mock.calls[0][0].question.status).toBe('resolved');
    expect(onQuestionUpdated.mock.calls[0][0].entry_ids).toEqual(['e1']);
  });

  it('reaches this tab through question:deleted, once, naming the id that is gone', () => {
    const onQuestionDeleted = vi.fn();
    wrapper = connected({ onQuestionDeleted });

    latest().frame('question:deleted', { questionId: 'q1', question: QUESTION, entry_ids: ['e1'] });

    expect(onQuestionDeleted).toHaveBeenCalledTimes(1);
    expect(onQuestionDeleted.mock.calls[0][0].questionId).toBe('q1');
    expect(onQuestionDeleted.mock.calls[0][0].entry_ids).toEqual(['e1']);
  });

  it('carries no payload at the default log tier', () => {
    // The same rule the entity frames follow: the light tier says *which* row a
    // frame was about, never what it said. A question's text is content.
    wrapper = connected({ onQuestionCreated: vi.fn() });
    logged = [];

    latest().frame('question:created', { question: QUESTION, entry_ids: ['e1'] });

    expect(logged.join('\n')).not.toContain('night run');
  });
});

describe('a relationship-group write', () => {
  const GROUP = {
    _id: 'g1',
    label: 'Runs through',
    members: [
      { refId: 'e1', refModel: 'Entity', label: null, notes: null, ref: { _id: 'e1', title: 'Alder Street' } },
      { refId: 'e2', refModel: 'Entity', label: null, notes: null, ref: { _id: 'e2', title: 'Boiler Room' } },
    ],
  };

  it('reaches this tab through group:created, once, with the row and its entityIds', () => {
    const onGroupCreated = vi.fn();
    wrapper = connected({ onGroupCreated });

    latest().frame('group:created', { group: GROUP, entityIds: ['e1', 'e2'] });

    expect(onGroupCreated).toHaveBeenCalledTimes(1);
    expect(onGroupCreated.mock.calls[0][0]).toEqual({ group: GROUP, entityIds: ['e1', 'e2'] });
  });

  it('reaches this tab through group:updated, once — the one name all nine writes share', () => {
    // Membership, order, a label, a subgroup link: one vocabulary, so this
    // handler is the only thing a listener needs for eight of the nine writes.
    const onGroupUpdated = vi.fn();
    wrapper = connected({ onGroupUpdated });

    latest().frame('group:updated', {
      group: { ...GROUP, label: 'Signalled by' }, entityIds: ['e1', 'e2', 'e3'],
    });

    expect(onGroupUpdated).toHaveBeenCalledTimes(1);
    expect(onGroupUpdated.mock.calls[0][0].group.label).toBe('Signalled by');
    // The flattened set, nested subgroups included: `e3` is reachable through a
    // subgroup the row itself does not name.
    expect(onGroupUpdated.mock.calls[0][0].entityIds).toEqual(['e1', 'e2', 'e3']);
  });

  it('reaches this tab through group:deleted, once, naming the id that is gone', () => {
    const onGroupDeleted = vi.fn();
    wrapper = connected({ onGroupDeleted });

    latest().frame('group:deleted', { groupId: 'g1', group: GROUP, entityIds: ['e1', 'e2'] });

    expect(onGroupDeleted).toHaveBeenCalledTimes(1);
    expect(onGroupDeleted.mock.calls[0][0].groupId).toBe('g1');
    // A 204 carries nothing and this collection keeps no snapshot anywhere
    // else, so the frame is the only account of which entities just changed.
    expect(onGroupDeleted.mock.calls[0][0].entityIds).toEqual(['e1', 'e2']);
  });

  it('carries no payload at the default log tier', () => {
    // The same rule the entity frames follow: the light tier says *which* row a
    // frame was about, never what it said. A group's label is content, and so
    // is a member's title.
    wrapper = connected({ onGroupUpdated: vi.fn() });
    logged = [];

    latest().frame('group:updated', { group: GROUP, entityIds: ['e1'] });

    expect(logged.join('\n')).not.toContain('Alder Street');
    expect(logged.join('\n')).not.toContain('Runs through');
  });
});

describe('a renamed entity type', () => {
  const TYPE = {
    _id: 't1',
    name: 'People',
    icon: null,
    color: { bg: '#B5D4F4', text: '#0C447C' },
    order: 0,
  };

  it('reaches this tab through entity-type:updated, once, with the row and both names', () => {
    const onEntityTypeUpdated = vi.fn();
    wrapper = connected({ onEntityTypeUpdated });

    latest().frame('entity-type:updated', {
      entityType: TYPE,
      from: 'Characters',
      to: 'People',
      relabelled: { entities: 3, sourceCategories: 1, targetCategories: 0 },
      actor: { label: 'alice@example.test', type: 'user' },
    });

    expect(onEntityTypeUpdated).toHaveBeenCalledTimes(1);
    const payload = onEntityTypeUpdated.mock.calls[0][0];
    // The whole row, so the shared registry is patched rather than refetched.
    expect(payload.entityType).toEqual(TYPE);
    // And the *old* name, which is what this tab has on screen: a pill, and
    // possibly the category filter it is set to.
    expect(payload.from).toBe('Characters');
    expect(payload.to).toBe('People');
    expect(payload.relabelled.entities).toBe(3);
  });

  it('is delivered beside the per-entity frames the same rename sends', () => {
    // One write, two vocabularies: the rows that moved, and the name they moved
    // to. Neither stands in for the other.
    const onEntityUpdated = vi.fn();
    const onEntityTypeUpdated = vi.fn();
    wrapper = connected({ onEntityUpdated, onEntityTypeUpdated });

    latest().frame('entity:updated', { entity: { _id: 'e1', title: 'The Conductor' }, actor: {}, changes: {} });
    latest().frame('entity:updated', { entity: { _id: 'e2', title: 'The Stoker' }, actor: {}, changes: {} });
    latest().frame('entity-type:updated', { entityType: TYPE, from: 'Characters', to: 'People' });

    expect(onEntityUpdated).toHaveBeenCalledTimes(2);
    expect(onEntityTypeUpdated).toHaveBeenCalledTimes(1);
  });

  it('carries no payload at the default log tier', () => {
    // The same rule every other frame follows: the light tier says *which* row a
    // frame was about, never what it said. A type's name is a user's own word.
    wrapper = connected({ onEntityTypeUpdated: vi.fn() });
    logged = [];

    latest().frame('entity-type:updated', { entityType: TYPE, from: 'Characters', to: 'People' });

    expect(logged.join('\n')).not.toContain('People');
    expect(logged.join('\n')).not.toContain('Characters');
  });
});

describe('an added or removed entity type', () => {
  // KOL-158. The registry's other two writes, unbroadcast until it had a screen:
  // `EntityTypeSettings.vue` makes a create and a delete ordinary browser writes,
  // and `useEntityTypes` loads the registry once on mount and nothing else
  // fetches it — so a tab that heard neither frame would offer a category picker
  // missing the option another tab just added and render a pill for a type that
  // is gone, with only a reload to repair it.
  const TYPE = {
    _id: 't3',
    name: 'Airships',
    icon: '🎈',
    color: { bg: '#111111', text: '#EEEEEE' },
    order: 2,
  };

  it('reaches this tab through entity-type:created, once, with the whole row', () => {
    const onEntityTypeCreated = vi.fn();
    wrapper = connected({ onEntityTypeCreated });

    latest().frame('entity-type:created', {
      entityType: TYPE,
      actor: { label: 'alice@example.test', type: 'user' },
    });

    expect(onEntityTypeCreated).toHaveBeenCalledTimes(1);
    const payload = onEntityTypeCreated.mock.calls[0][0];
    // The whole row, so the shared registry is patched rather than refetched —
    // a new pill is painted and a picker gains its option from the frame alone.
    expect(payload.entityType).toEqual(TYPE);
    expect(payload.actor).toEqual({ label: 'alice@example.test', type: 'user' });
  });

  it('reaches this tab through entity-type:deleted, once, naming the id that is gone', () => {
    const onEntityTypeDeleted = vi.fn();
    wrapper = connected({ onEntityTypeDeleted });

    latest().frame('entity-type:deleted', {
      entityTypeId: 't3',
      entityType: TYPE,
      actor: { label: 'alice@example.test', type: 'user' },
    });

    expect(onEntityTypeDeleted).toHaveBeenCalledTimes(1);
    const payload = onEntityTypeDeleted.mock.calls[0][0];
    // The id is what the listener drops; the row is what it can say went, and
    // its name is what a category filter standing on it is set to.
    expect(payload.entityTypeId).toBe('t3');
    expect(payload.entityType.name).toBe('Airships');
  });

  it('neither stands in for the other, nor for the rename frame', () => {
    const onEntityTypeCreated = vi.fn();
    const onEntityTypeUpdated = vi.fn();
    const onEntityTypeDeleted = vi.fn();
    wrapper = connected({ onEntityTypeCreated, onEntityTypeUpdated, onEntityTypeDeleted });

    latest().frame('entity-type:created', { entityType: TYPE });
    latest().frame('entity-type:updated', { entityType: TYPE, from: 'Airships', to: 'Dirigibles' });
    latest().frame('entity-type:deleted', { entityTypeId: 't3', entityType: TYPE });

    expect(onEntityTypeCreated).toHaveBeenCalledTimes(1);
    expect(onEntityTypeUpdated).toHaveBeenCalledTimes(1);
    expect(onEntityTypeDeleted).toHaveBeenCalledTimes(1);
  });

  it('carries no payload at the default log tier', () => {
    wrapper = connected({ onEntityTypeCreated: vi.fn(), onEntityTypeDeleted: vi.fn() });
    logged = [];

    latest().frame('entity-type:created', { entityType: TYPE });
    latest().frame('entity-type:deleted', { entityTypeId: 't3', entityType: TYPE });

    expect(logged.join('\n')).not.toContain('Airships');
  });
});

describe('a relationship-type write', () => {
  // KOL-184. The label vocabulary's three writes, silent until the route learned
  // to broadcast: `RelationshipsSection.vue` loads the list once in `onMounted`
  // and nothing else fetches it, so these frames are the only thing that can
  // tell an open panel a word was added, renamed or retired.
  const TYPE = {
    _id: 'rt1',
    name: 'Crew of',
    scope: 'member',
    sourceCategory: null,
    targetCategory: 'Vehicles',
  };

  it('reaches this tab through relationship-type:created, once, with the whole row', () => {
    const onRelationshipTypeCreated = vi.fn();
    wrapper = connected({ onRelationshipTypeCreated });

    latest().frame('relationship-type:created', { relationshipType: TYPE });

    expect(onRelationshipTypeCreated).toHaveBeenCalledTimes(1);
    // The whole row, so the section patches its own list rather than refetching —
    // `scope` included, because it is what decides which field offers the word.
    expect(onRelationshipTypeCreated.mock.calls[0][0].relationshipType).toEqual(TYPE);
  });

  it('reaches this tab through relationship-type:updated, once, with both names', () => {
    const onRelationshipTypeUpdated = vi.fn();
    wrapper = connected({ onRelationshipTypeUpdated });

    latest().frame('relationship-type:updated', {
      relationshipType: TYPE,
      from: 'Serves aboard',
      to: 'Crew of',
    });

    expect(onRelationshipTypeUpdated).toHaveBeenCalledTimes(1);
    const payload = onRelationshipTypeUpdated.mock.calls[0][0];
    expect(payload.relationshipType).toEqual(TYPE);
    // The *old* name, which is the word this tab is still suggesting.
    expect(payload.from).toBe('Serves aboard');
    expect(payload.to).toBe('Crew of');
  });

  it('reaches this tab through relationship-type:deleted, once, naming the id that is gone', () => {
    const onRelationshipTypeDeleted = vi.fn();
    wrapper = connected({ onRelationshipTypeDeleted });

    latest().frame('relationship-type:deleted', { relationshipTypeId: 'rt1', relationshipType: TYPE });

    expect(onRelationshipTypeDeleted).toHaveBeenCalledTimes(1);
    const payload = onRelationshipTypeDeleted.mock.calls[0][0];
    expect(payload.relationshipTypeId).toBe('rt1');
    expect(payload.relationshipType.name).toBe('Crew of');
  });

  it('none of the three stands in for another, nor for an entity-type frame', () => {
    const handlers = {
      onRelationshipTypeCreated: vi.fn(),
      onRelationshipTypeUpdated: vi.fn(),
      onRelationshipTypeDeleted: vi.fn(),
      onEntityTypeCreated: vi.fn(),
    };
    wrapper = connected(handlers);

    latest().frame('relationship-type:created', { relationshipType: TYPE });
    latest().frame('relationship-type:updated', { relationshipType: TYPE, from: 'Crew of', to: 'Crewed by' });
    latest().frame('relationship-type:deleted', { relationshipTypeId: 'rt1', relationshipType: TYPE });

    expect(handlers.onRelationshipTypeCreated).toHaveBeenCalledTimes(1);
    expect(handlers.onRelationshipTypeUpdated).toHaveBeenCalledTimes(1);
    expect(handlers.onRelationshipTypeDeleted).toHaveBeenCalledTimes(1);
    // Two registries, two vocabularies: a label is not a category.
    expect(handlers.onEntityTypeCreated).not.toHaveBeenCalled();
  });

  it('carries no payload at the default log tier', () => {
    wrapper = connected({ onRelationshipTypeCreated: vi.fn(), onRelationshipTypeUpdated: vi.fn() });
    logged = [];

    latest().frame('relationship-type:created', { relationshipType: TYPE });
    latest().frame('relationship-type:updated', { relationshipType: TYPE, from: 'Serves aboard', to: 'Crew of' });

    // A label is a user's own word, like a type's name.
    expect(logged.join('\n')).not.toContain('Crew of');
    expect(logged.join('\n')).not.toContain('Serves aboard');
  });
});

describe('a stream the server ended on purpose', () => {
  it('session-ended stops the loop and reports being signed out elsewhere', () => {
    const onStreamEnded = vi.fn();
    wrapper = connected({ onStreamEnded });
    const first = latest();

    first.serverError({ error: 'session-ended' });

    expect(onStreamEnded).toHaveBeenCalledTimes(1);
    expect(onStreamEnded.mock.calls[0][0].reason).toBe('session-ended');
    expect(onStreamEnded.mock.calls[0][0].message).toMatch(/signed out in another window/i);
    expect(first.closed).toBe(true);

    // Nothing is waiting, and a long wait opens no second connection.
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(sources()).toHaveLength(1);
  });

  it('too-many-streams stops the loop and names the limit', () => {
    const onStreamEnded = vi.fn();
    wrapper = connected({ onStreamEnded });

    latest().serverError({ error: 'too-many-streams', limit: 10 });

    expect(onStreamEnded).toHaveBeenCalledTimes(1);
    expect(onStreamEnded.mock.calls[0][0]).toMatchObject({ reason: 'too-many-streams', limit: 10 });
    expect(onStreamEnded.mock.calls[0][0].message).toContain('10');

    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(sources()).toHaveLength(1);
  });

  it('a close the server means to be temporary is retried, not a stop', () => {
    // What a deploy sends (lib/shutdown.js): the stream ends, but the
    // credential is still good, so this one must come back.
    const onStreamEnded = vi.fn();
    wrapper = connected({ onStreamEnded });

    latest().serverError({ error: 'server-restarting' });

    expect(onStreamEnded).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RECONNECT_MAX_MS);
    expect(sources()).toHaveLength(2);
  });
});

describe('a dropped socket', () => {
  it('reconnects, and successive delays grow rather than repeating one', () => {
    wrapper = connected();

    // First failure: one base delay, and not before it.
    latest().transportError();
    vi.advanceTimersByTime(RECONNECT_BASE_MS - 1);
    expect(sources()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sources()).toHaveLength(2);

    // Second consecutive failure — no `opened()` in between — waits longer.
    latest().transportError();
    vi.advanceTimersByTime(RECONNECT_BASE_MS);
    expect(sources()).toHaveLength(2);
    vi.advanceTimersByTime(RECONNECT_BASE_MS);
    expect(sources()).toHaveLength(3);

    // Third longer still, so the old fixed 3000 ms cannot pass this.
    latest().transportError();
    vi.advanceTimersByTime(4 * RECONNECT_BASE_MS - 1);
    expect(sources()).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(sources()).toHaveLength(4);
  });

  it('a connection that opened starts the backoff over', () => {
    wrapper = connected();

    latest().transportError();
    vi.advanceTimersByTime(RECONNECT_BASE_MS);
    expect(sources()).toHaveLength(2);
    latest().opened();

    latest().transportError();
    vi.advanceTimersByTime(RECONNECT_BASE_MS);
    expect(sources()).toHaveLength(3);
  });

  it('is logged with its attempt number and its delay, at the default tier', () => {
    wrapper = connected();
    logged = [];

    latest().transportError();

    const line = logged.find((l) => l.includes('reconnecting'));
    expect(line).toBeTruthy();
    expect(line).toContain('attempt 1');
    expect(line).toContain(`${RECONNECT_BASE_MS}ms`);
    expect(line).toContain('transport failure');
  });

  it('stops for good once the view is gone', () => {
    wrapper = mountEvents();
    latest().opened();
    const only = latest();

    wrapper.unmount();
    wrapper = null;

    expect(only.closed).toBe(true);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(sources()).toHaveLength(1);
  });
});

describe('the default log tier', () => {
  it('names the connection but carries no payload', () => {
    const secret = 'THE-ENTIRE-BODY-OF-A-PRIVATE-ENTITY';
    wrapper = connected();

    latest().frame('entity:updated', {
      entity: { _id: 'e1', title: secret, blocks: [{ type: 'text', data: { markdown: secret } }] },
      actor: { label: 'alice@example.test', type: 'user' },
      changes: { summary: { to: secret } },
    });
    latest().frame('draft:applied', { draftId: 'd1', applied: 1, note: secret });

    // The tier is on — otherwise this case would pass with logging disabled.
    expect(logged.some((l) => l.includes('connected'))).toBe(true);
    expect(logged.every((l) => l.startsWith('[sse:light]'))).toBe(true);
    expect(logged.filter((l) => l.includes(secret))).toEqual([]);
  });

  it('verbose is what carries the frame', () => {
    localStorage.setItem('SSE_LOG_LEVEL', 'verbose');
    wrapper = connected();

    latest().frame('entity:updated', { entity: { _id: 'e1', title: 'Engine' }, actor: {}, changes: {} });

    expect(logged.some((l) => l.startsWith('[sse:verbose]') && l.includes('"Engine"'))).toBe(true);
    // normal names the event and the id it is about, and nothing more.
    expect(logged.some((l) => l.startsWith('[sse:normal]') && l.includes('entity:updated — entity e1'))).toBe(true);
  });

  it('off is silent', () => {
    localStorage.setItem('SSE_LOG_LEVEL', 'off');
    wrapper = connected();
    latest().frame('entity:deleted', { entityId: 'e1', entityTitle: 'Engine', actor: {} });

    expect(logged).toEqual([]);
  });
});

describe('reconnectDelay', () => {
  it('doubles, is capped, and is spread either side of the backoff', () => {
    const noJitter = () => 0.5;
    expect(reconnectDelay(1, noJitter)).toBe(RECONNECT_BASE_MS);
    expect(reconnectDelay(2, noJitter)).toBe(2 * RECONNECT_BASE_MS);
    expect(reconnectDelay(3, noJitter)).toBe(4 * RECONNECT_BASE_MS);
    expect(reconnectDelay(99, noJitter)).toBe(RECONNECT_MAX_MS);

    // The jitter is what keeps every tab in the deployment from coming back in
    // the same instant, and it is bounded so successive delays still grow.
    expect(reconnectDelay(1, () => 0)).toBe(RECONNECT_BASE_MS * (1 - RECONNECT_JITTER));
    expect(reconnectDelay(1, () => 1)).toBe(RECONNECT_BASE_MS * (1 + RECONNECT_JITTER));
    expect(reconnectDelay(2, () => 0)).toBeGreaterThan(reconnectDelay(1, () => 1));
  });
});

describe('STOP_REASONS', () => {
  it('is exactly the two refusals a reconnect cannot fix', () => {
    expect(Object.keys(STOP_REASONS).sort()).toEqual(['session-ended', 'too-many-streams']);
  });
});
