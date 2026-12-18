/**
 * Reads and waits shared by the bridge's MCP tools (routes/bridge.js) and the admin's Routine view
 * (routes/routineView.js): the box's live view folded across hosts, a message's replies, and the
 * known-repo check. Moved out of createBridgeServer on 2026-12-18 so the REST view could use them
 * without a second copy.
 */

import BridgeMessage from '../models/BridgeMessage.js';
import RoutineRepo from '../models/RoutineRepo.js';
import RoutineLive from '../models/RoutineLive.js';

export const POLL_MS = 1000;
export const MAX_WAIT_S = 25;
export const PROGRESS_MARK = '⏳';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every host's live view folded into one: the box is one host today, and a second must not hide the first. */
export async function loadLive(workspaceId) {
  const docs = await RoutineLive.find({ workspaceId }).lean();
  if (!docs.length) return null;
  const oldest = docs.reduce((a, b) => (a.syncedAt <= b.syncedAt ? a : b));
  const checked = {};
  for (const d of docs) {
    for (const [repo, at] of Object.entries(d.checked ?? {})) if (!checked[repo] || at > checked[repo]) checked[repo] = at;
  }
  const next = docs.map((d) => d.nextFireAt).filter(Boolean).sort((a, b) => a - b)[0] ?? null;
  return {
    hosts: docs.map((d) => d.host).sort(),
    syncedAt: oldest.syncedAt,
    running: docs.flatMap((d) => d.running ?? []),
    waiting: docs.flatMap((d) => d.waiting ?? []),
    pendingEdits: docs.flatMap((d) => d.pendingEdits ?? []),
    nextFireAt: next,
    fireEveryMin: docs.find((d) => d.fireEveryMin)?.fireEveryMin ?? null,
    fires: docs.flatMap((d) => d.fires ?? []).sort((a, b) => new Date(a.at ?? 0) - new Date(b.at ?? 0)),
    checked,
    // Usage, the gate and the checks (since 2026-12-18). Only the box runs a routine, so the
    // newest host that sent one speaks for it.
    status: [...docs].sort((a, b) => b.syncedAt - a.syncedAt).find((d) => d.status)?.status ?? null,
  };
}

/** The replies to one message so far: progress lines and, once it lands, the answer. Marks them delivered. */
export async function repliesTo(workspaceId, id, waitSeconds) {
  const deadline = Date.now() + Math.min(Math.max(waitSeconds, 0), MAX_WAIT_S) * 1000;
  let replies;
  for (;;) {
    replies = await BridgeMessage.find({ workspaceId, replyTo: id, to: 'chat' }).sort({ createdAt: 1 }).lean();
    const done = replies.some((r) => !String(r.text).startsWith(PROGRESS_MARK));
    if (done || Date.now() >= deadline) break;
    await sleep(POLL_MS);
  }
  // Read here, so bridge_poll does not hand the same lines out again.
  const now = new Date();
  await BridgeMessage.updateMany({ _id: { $in: replies.map((r) => r._id) }, workspaceId, status: 'pending' }, { $set: { status: 'delivered', deliveredAt: now } });
  const answer = replies.find((r) => !String(r.text).startsWith(PROGRESS_MARK)) ?? null;
  return { replies, answer };
}

export async function replyView(workspaceId, request, waitSeconds) {
  const { replies, answer } = await repliesTo(workspaceId, request._id, waitSeconds);
  const fresh = await BridgeMessage.findById(request._id).select('status').lean();
  const status = fresh?.status ?? request.status;
  const out = {
    id: String(request._id),
    done: Boolean(answer),
    request_status: status,
    progress: replies.filter((r) => String(r.text).startsWith(PROGRESS_MARK)).map((r) => r.text),
    reply: answer ? { id: String(answer._id), text: answer.text, created_at: answer.createdAt } : null,
  };
  if (!answer) {
    out.note = status === 'pending'
      ? 'The box has not picked this up yet. bridge_status shows whether its poller is alive; call bridge_wait_reply with this id to keep waiting.'
      : 'The box has it and is still working. Call bridge_wait_reply with this id to keep waiting.';
  }
  return out;
}

/** Known repos, from the knowledge base. An empty one knows none yet, so nothing is refused for it. */
export async function checkRepo(workspaceId, repo) {
  const known = (await RoutineRepo.find({ workspaceId }).select('repo').lean()).map((r) => r.repo).sort();
  if (known.length && !known.includes(repo)) return `unknown repo "${repo}"; known: ${known.join(', ')}`;
  return null;
}
