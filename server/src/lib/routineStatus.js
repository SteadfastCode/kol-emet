/**
 * Plain answers to "has the routine started on this item?" from what the box last pushed: the
 * item's row in the knowledge base (RoutineItem) and the box's live view (RoutineLive). Pure, so
 * the wording and the precedence are unit-tested without a database (tests/unit/routineStatus.test.js).
 *
 * Precedence: a live run naming the item wins over the queue, because the queue on origin/main
 * only learns of a claim when the claim's commit lands and the knowledge base only when the next
 * sync runs. Then the queue's own state, then the bucket the box computed for an open item.
 */

/** Past this, the live view is old enough that "nothing is running" may no longer be true. */
export const LIVE_STALE_MINUTES = 15;

const minutesBetween = (from, now) => (from ? Math.max(0, Math.round((now.getTime() - new Date(from).getTime()) / 60000)) : null);
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** One running fire, for the chat: what it is on and how far in. */
export function runningView(r, now = new Date()) {
  return {
    repo: r.repo,
    item: r.item ?? null,
    title: r.title ?? null,
    phase: r.phase ?? null,
    attempt: r.attempt ?? null,
    run_id: r.runId ?? null,
    started_at: iso(r.startedAt),
    minutes_in: minutesBetween(r.startedAt, now),
    heartbeat_seconds_ago: r.heartbeatAt ? Math.max(0, Math.round((now.getTime() - new Date(r.heartbeatAt).getTime()) / 1000)) : null,
    turns: r.turns ?? null,
    last_tool: r.lastTool?.name ? { name: r.lastTool.name, target: r.lastTool.target ?? '', at: iso(r.lastTool.at) } : null,
    last_text: r.lastText ?? null,
  };
}

/** One fire from the box's log, for the chat. */
export function fireView(f) {
  return {
    run_id: f.runId,
    at: iso(f.at),
    decision: f.decision ?? null,
    picked: f.picked ?? null,
    reasons: f.reasons ?? [],
    duration_min: f.durationMin ?? null,
    manual: Boolean(f.manual),
    items: (f.items ?? []).map((i) => ({ item: i.item, ok: i.ok ?? null, settled: i.settled ?? null, killed: i.killed ?? null, minutes: i.minutes ?? null })),
  };
}

/** How old the live view is, and whether that age makes "nothing running" doubtful. */
export function freshness(live, now = new Date()) {
  if (!live) return { as_of: null, age_minutes: null, stale: true, note: 'The box has not pushed a live view yet (its poller predates bridge_sync_live, or has never run).' };
  const age = minutesBetween(live.syncedAt, now);
  const stale = age > LIVE_STALE_MINUTES;
  return {
    as_of: iso(live.syncedAt),
    age_minutes: age,
    stale,
    ...(stale ? { note: `The box last pushed ${age} min ago (it pushes at least every 2 min while its bridge poller runs), so this may be out of date. bridge_status shows whether the poller is alive.` } : {}),
  };
}

/** The latest fire that picked this repo, or the latest fire at all when none did. */
export function lastFireFor(fires = [], repo = null) {
  const list = [...fires].reverse();
  return (repo ? list.find((f) => f.picked === repo) : null) ?? list[0] ?? null;
}

/**
 * The status of one item. `doc` is its RoutineItem (lean) or null; `running` the live view's
 * running fires; `checkedAt` when the box last read the repo's queue.
 */
export function itemStatus({ repo, itemId, doc, running = [], checkedAt = null, pendingEdits = [], now = new Date() }) {
  const s = baseStatus({ repo, itemId, doc, running, checkedAt, now });
  if (!pendingEdits.length) return s;
  // An edit (promote, prioritize...) that arrived while a fire held the repo is not on the queue
  // yet; say so, or "still proposed" reads as if the promote had been lost.
  const actions = pendingEdits.map((e) => e.action).join(', ');
  return { ...s, pending_edits: pendingEdits.map((e) => e.action), summary: `${s.summary} Waiting to apply: ${actions} (sent while a fire held ${repo}; it lands when that fire ends).` };
}

function baseStatus({ repo, itemId, doc, running, checkedAt, now }) {
  const live = running.find((r) => r.repo === repo && r.item === itemId);
  const base = { item: itemId, title: doc?.title ?? live?.title ?? null };
  if (live) {
    const v = runningView(live, now);
    const tool = v.last_tool ? `; last tool ${v.last_tool.name}${v.last_tool.target ? ` (${v.last_tool.target})` : ''}` : '';
    return { ...base, status: 'running', summary: `Running now: ${v.phase ?? 'run'} phase, ${v.minutes_in ?? '?'} min in${v.attempt ? `, attempt ${v.attempt}` : ''}${tool}.`, run: v };
  }
  if (!doc) {
    const seen = checkedAt ? ` The box last read the ${repo} queue at ${iso(checkedAt)}; it checks every 5 min, so an item filed since then shows up on the next check.` : '';
    return { ...base, status: 'unknown', summary: `Not in the knowledge base for ${repo}.${seen} If it was filed longer ago than that, check the id.` };
  }
  if (doc.missingSince) return { ...base, status: 'missing', summary: `No longer in ${repo}'s FEATURES.md (gone since ${iso(doc.missingSince)}).` };
  const extra = {
    priority: Boolean(doc.priority),
    attempts: doc.attempts ?? 0,
    ...(doc.filedAt ? { filed_at: iso(doc.filedAt) } : {}),
  };
  switch (doc.state) {
    case 'done':
      return { ...base, ...extra, status: 'done', summary: `Done: merged${doc.mergeSha ? ` ${String(doc.mergeSha).slice(0, 7)}` : ''}${doc.completedAt ? ` at ${iso(doc.completedAt)}` : ''}${doc.acked ? '' : ', not yet acked'}.`, merge_sha: doc.mergeSha ?? null, completed_at: iso(doc.completedAt) };
    case 'blocked':
      return { ...base, ...extra, status: 'blocked', summary: `Blocked${doc.blockedAt ? ` at ${iso(doc.blockedAt)}` : ''}: ${doc.blockedDetail ?? 'no reason recorded'}`, blocked_at: iso(doc.blockedAt) };
    case 'claimed':
      // Claimed in the queue with no live run is the gap between a run ending and the next sync,
      // or a dead run the next fire will recover.
      return { ...base, ...extra, status: 'claimed', summary: `Claimed${doc.claimedAt ? ` at ${iso(doc.claimedAt)}` : ''}, but the box's live view shows no run on it: the run has probably just ended and the next sync will say how, or it died and the next fire on ${repo} will recover it.`, claimed_at: iso(doc.claimedAt) };
    default:
      break;
  }
  // Open and unclaimed. The box's bucket when it sent one; the markers otherwise.
  const bucket = doc.bucket ?? (doc.needsHuman ? 'needs-human' : doc.proposed ? 'proposed' : null);
  if (bucket === 'needs-human') return { ...base, ...extra, status: 'needs-human', summary: 'Tagged needs-human: the routine will not take it until the tag comes off (Daniel, or queue.release).' };
  if (bucket === 'proposed') return { ...base, ...extra, status: 'proposed', summary: 'Under Proposed: the routine will not take it until it is promoted (queue.promote) or the supply step promotes it.' };
  if (bucket === 'eligible') {
    const place = doc.position === 1 ? 'next in line' : doc.position ? `#${doc.position} in line` : 'in line';
    return { ...base, ...extra, status: 'queued', position: doc.position ?? null, summary: `Queued and eligible: ${place} for ${repo}${doc.priority ? ' ([priority])' : ''}. It starts when a fire picks ${repo} and the gate is open.` };
  }
  if (bucket === 'waiting') return { ...base, ...extra, status: 'waiting', summary: `Pending but held back: ${doc.why ?? 'not claimable yet'}.`, why: doc.why ?? null };
  return { ...base, ...extra, status: 'pending', summary: 'Pending. The box did not say where it stands in line (its orchestrator predates queue positions).' };
}
