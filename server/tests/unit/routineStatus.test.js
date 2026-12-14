/**
 * Unit tests for src/lib/routineStatus.js: the precedence behind bridge_item_status and the
 * freshness note. The HTTP suite (tests/http/bridge.test.js) covers each status end to end; these
 * pin the edges a database fixture makes awkward.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemStatus, freshness, lastFireFor, LIVE_STALE_MINUTES } from '../../src/lib/routineStatus.js';

const now = new Date('2026-12-14T05:00:00Z');

test('a live run naming the item wins even over a done row from an older sync', () => {
  const s = itemStatus({ repo: 'plumb', itemId: 'PLB-1', doc: { itemId: 'PLB-1', state: 'done' }, running: [{ repo: 'plumb', item: 'PLB-1', phase: 'run', startedAt: '2026-12-14T04:50:00Z' }], now });
  assert.equal(s.status, 'running');
  assert.match(s.summary, /10 min in/);
});

test('a live run in another repo with the same id does not count', () => {
  const s = itemStatus({ repo: 'plumb', itemId: 'X-1', doc: null, running: [{ repo: 'tethered', item: 'X-1' }], now });
  assert.equal(s.status, 'unknown');
});

test('an item gone from FEATURES.md says so', () => {
  const s = itemStatus({ repo: 'plumb', itemId: 'PLB-2', doc: { state: 'pending', missingSince: new Date('2026-12-01T00:00:00Z') }, now });
  assert.equal(s.status, 'missing');
});

test('an older box with no bucket still reads the markers', () => {
  assert.equal(itemStatus({ repo: 'p', itemId: 'A', doc: { state: 'pending', needsHuman: true }, now }).status, 'needs-human');
  assert.equal(itemStatus({ repo: 'p', itemId: 'A', doc: { state: 'pending', proposed: true }, now }).status, 'proposed');
  assert.equal(itemStatus({ repo: 'p', itemId: 'A', doc: { state: 'pending' }, now }).status, 'pending');
});

test('freshness: none yet, fresh, and stale past the threshold', () => {
  assert.equal(freshness(null, now).stale, true);
  assert.equal(freshness({ syncedAt: new Date(now - 2 * 60_000) }, now).stale, false);
  const old = freshness({ syncedAt: new Date(now - (LIVE_STALE_MINUTES + 1) * 60_000) }, now);
  assert.equal(old.stale, true);
  assert.ok(old.note);
});

test('lastFireFor prefers the repo\'s own last fire and falls back to the latest', () => {
  const fires = [{ runId: 'a', picked: 'plumb' }, { runId: 'b', picked: 'tethered' }, { runId: 'c', picked: null }];
  assert.equal(lastFireFor(fires, 'plumb').runId, 'a');
  assert.equal(lastFireFor(fires, 'leoai').runId, 'c');
  assert.equal(lastFireFor([], 'plumb'), null);
});
