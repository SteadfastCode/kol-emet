/**
 * The routine as the Steadfast Code admin's Routine page sees it (2026-12-18): one read that
 * returns everything the box has pushed, and the buttons the tailnet dashboard has: the queue edits
 * (promote, demote, priority, ack) and, since Daniel asked to do everything from the app, Fire now,
 * Retry, Run check and Run audit. The page lives on the public site behind Cloudflare Access;
 * its server function calls these with ROUTINE_VIEW_TOKEN, and the browser never sees the token.
 *
 * Why its own token and not BRIDGE_TOKEN: the box executes what arrives on the bridge, so
 * BRIDGE_TOKEN is a remote-execution credential and belongs in as few places as possible. This
 * token can read the routine's state and send exactly the typed commands below, each checked here
 * and again on the box. It cannot send free text, start or talk to a Claude session, deploy, restart
 * a unit, or read any message it did not send. A leak of it could fire the routine or move items in
 * a queue, never run code of its choosing on the box.
 *
 * Fails closed: with no ROUTINE_VIEW_TOKEN every request answers 503.
 *
 * Routes, all under /bridge/routine:
 *   GET  /                 live view, usage, gate, checks, and each repo with its open items
 *   POST /queue            { action, repo?, id?, items?, off? }; action is promote | demote |
 *                          prioritize | ack, or fire | retry | check | resupply (2026-12-18),
 *                          or settle with items and as: routine | done | dropped (2026-12-26)
 *                          or supercharge with on: true | false, the box's catch-up mode
 *                          (2026-12-26); a boolean and nothing else
 *                          or login-start with kind: cli | token, login-finish with id and
 *                          code, login-cancel with id (2026-12-31): renewing the box's Claude
 *                          sign-ins. The box refuses a sign-in for any account but its own, so
 *                          this token can't sign the box in to someone else's.
 *   GET  /reply/:id?wait=N the box's answer to a queue edit sent from here
 */

import express, { Router } from 'express';
import { timingSafeEqual } from 'crypto';
import mongoose from 'mongoose';
import BridgeMessage from '../models/BridgeMessage.js';
import RoutineRepo from '../models/RoutineRepo.js';
import RoutineItem from '../models/RoutineItem.js';
import { mcpWorkspaceId } from '../lib/mcpWorkspace.js';
import { runningView, fireView, freshness } from '../lib/routineStatus.js';
import { loadLive, replyView, checkRepo, MAX_WAIT_S } from '../lib/routineBridge.js';

const router = Router();

const VIEW_PATH = '/bridge/routine';

// The session label every edit from the admin page carries. The reply route only reads replies to
// messages with this label, so the token cannot read a chat's or a session's conversation.
export const ADMIN_SESSION = 'admin-routine';

const ITEM_ID_RE = /^[A-Z]{2,4}-\d+$/;
// The queue edits, and since 2026-12-18 the tailnet dashboard's other buttons: Fire now, Retry,
// Run check and Run audit (resupply). Each is one typed box command; nothing here takes free text.
// 2026-12-26, settle: many open items at once from the page's Needs you list, each handed to the
// routine, closed as done by Daniel, or dropped. Ids and one of three words; still no free text.
const ACTIONS = new Set(['promote', 'demote', 'prioritize', 'ack', 'fire', 'cancel', 'retry', 'check', 'resupply', 'settle', 'supercharge', 'login-start', 'login-finish', 'login-cancel']);
// The box's sign-in commands (2026-12-31). A code from Claude's sign-in page is single use and
// tied to the sign-in the box started, but it is still a credential for a few minutes: it goes in
// the command's args only, never its text, and is wiped from the stored message once answered.
const LOGIN_KINDS = new Set(['cli', 'token']);
const LOGIN_ID_RE = /^[a-z0-9]{12}$/;
const LOGIN_CODE_RE = /^[A-Za-z0-9._~#-]{8,1000}$/;
const SETTLE_WAYS = new Set(['routine', 'done', 'dropped']);
const SETTLE_ITEMS_MAX = 60;
// A Fire-now press's id, as the box's live view lists it under waiting; never a timer fire's.
const PRESS_ID_RE = /^(?!timer-)[A-Za-z0-9-]{1,80}$/;
const CHECK_ID_RE = /^[a-z0-9-]{1,64}$/;
const ACK_ITEMS_MAX = 100;
const FIRES_SHOWN = 20;
// A Pages function has about 30 s of wall time; the page polls /reply for anything slower.
const QUEUE_WAIT_DEFAULT_S = 8;

function tokenMatches(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Read per request rather than at module load, so a test (or a restart with the variable set)
// sees the current value.
router.use(VIEW_PATH, (req, res, next) => {
  const token = process.env.ROUTINE_VIEW_TOKEN;
  if (!token) return res.status(503).json({ error: 'NOT_CONFIGURED', detail: 'ROUTINE_VIEW_TOKEN is not set on this server' });
  const auth = req.headers.authorization ?? '';
  const given = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
  if (!given || !tokenMatches(given, token)) return res.status(401).json({ error: 'UNAUTHORIZED' });
  return next();
});

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** One item, with what the page needs to show and act on it. */
function itemCard(d) {
  return {
    item: d.itemId,
    title: d.title,
    state: d.state,
    bucket: d.bucket ?? (d.needsHuman ? 'needs-human' : d.proposed ? 'proposed' : null),
    why: d.why ?? null,
    // On a needs-human item since 2026-12-26: handed-back | vetoed | off-limits | unexplained.
    human_kind: d.humanKind ?? null,
    position: d.position ?? null,
    priority: Boolean(d.priority),
    needs_human: Boolean(d.needsHuman),
    proposed: Boolean(d.proposed),
    attempts: d.attempts ?? 0,
    filed_at: iso(d.filedAt),
    completed_at: iso(d.completedAt),
    merge_sha: d.mergeSha ?? null,
    blocked_at: iso(d.blockedAt),
    blocked_detail: d.blockedDetail ?? null,
    acked: Boolean(d.acked),
    body: d.body ?? null,
    auto: d.auto?.status ? { status: d.auto.status, reason: d.auto.reason ?? null } : null,
  };
}

router.get(VIEW_PATH, async (req, res, next) => {
  try {
    const workspaceId = await mcpWorkspaceId();
    const now = new Date();
    const [live, repoDocs, itemDocs] = await Promise.all([
      loadLive(workspaceId),
      RoutineRepo.find({ workspaceId }).sort({ repo: 1 }).lean(),
      // Open items and merged-but-unacked ones: what the page shows. Done-and-acked is history.
      RoutineItem.find({ workspaceId, missingSince: null, $or: [{ state: { $ne: 'done' } }, { acked: false }] }).sort({ itemId: 1 }).lean(),
    ]);
    const itemsByRepo = new Map();
    for (const d of itemDocs) {
      if (!itemsByRepo.has(d.repo)) itemsByRepo.set(d.repo, []);
      itemsByRepo.get(d.repo).push(itemCard(d));
    }
    res.json({
      generated_at: now.toISOString(),
      live: {
        ...freshness(live, now),
        hosts: live?.hosts ?? [],
        running: (live?.running ?? []).map((r) => runningView(r, now)),
        waiting: (live?.waiting ?? []).map((w) => ({ id: w.id, since: iso(w.since), reason: w.reason ?? null, repo: w.repo ?? null, item: w.item ?? null })),
        next_fire_at: iso(live?.nextFireAt),
        fire_every_min: live?.fireEveryMin ?? null,
        fires: [...(live?.fires ?? [])].reverse().slice(0, FIRES_SHOWN).map(fireView),
        pending_edits: (live?.pendingEdits ?? []).map((e) => ({ repo: e.repo, action: e.action, id: e.id ?? null, title: e.title ?? null, at: iso(e.at) })),
        status: live?.status ?? null,
      },
      repos: repoDocs.map((r) => ({
        repo: r.repo,
        github: r.github ?? null,
        synced_at: iso(r.syncedAt),
        checked_at: iso(live?.checked?.[r.repo]),
        counts: r.counts ?? {},
        backpressure: r.backpressure?.level ? r.backpressure : null,
        audit: r.audit?.id ? { id: r.audit.id, not_before: r.audit.notBefore ?? null } : null,
        last_completed: r.lastCompleted?.itemId ? { ...r.lastCompleted, at: iso(r.lastCompleted.at) } : null,
        last_blocked: r.lastBlocked?.itemId ? { ...r.lastBlocked, at: iso(r.lastBlocked.at) } : null,
        items: itemsByRepo.get(r.repo) ?? [],
      })),
    });
  } catch (err) {
    next(err);
  }
});

/** The command a page action becomes, or a reason it cannot be one. Same shapes the bridge's typed tools send. */
export function queueCommand(body) {
  const action = String(body?.action ?? '');
  if (!ACTIONS.has(action)) return { error: `action must be one of ${[...ACTIONS].join(', ')}` };
  const repo = body.repo == null ? null : String(body.repo);
  if (repo != null && !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return { error: 'repo is not a repo name' };
  if (action === 'ack') {
    const items = Array.isArray(body.items) ? body.items.map(String) : [];
    if (!repo && !items.length) return { error: 'ack needs a repo (its whole unreviewed backlog) or items' };
    if (items.length > ACK_ITEMS_MAX) return { error: `at most ${ACK_ITEMS_MAX} items at once` };
    const bad = items.filter((id) => !ITEM_ID_RE.test(id));
    if (bad.length) return { error: `item ids look like PLB-219 (got ${bad.slice(0, 3).join(', ')})` };
    const args = { ...(repo ? { repo } : {}), ...(items.length ? { items } : {}) };
    return { repo, name: 'queue.ack', args, text: `queue.ack ${repo ?? ''} ${items.join(' ')}`.trim() };
  }
  if (action === 'fire') {
    // A plain Fire now, or one aimed at a repo, or at one item in it.
    const item = body.id == null || body.id === '' ? null : String(body.id);
    if (item && !repo) return { error: 'a fire aimed at an item needs its repo' };
    if (item && !ITEM_ID_RE.test(item)) return { error: 'fire needs an item id like PLB-221' };
    const args = { ...(repo ? { repo } : {}), ...(item ? { item } : {}) };
    return { repo, name: 'fire.now', args, text: `fire.now ${repo ?? ''} ${item ?? ''}`.trim() };
  }
  if (action === 'cancel') {
    // Stops a Fire-now press that hasn't claimed yet; the box refuses one that has.
    const id = String(body.id ?? '');
    if (!PRESS_ID_RE.test(id)) return { error: 'cancel needs a press id from the waiting list' };
    return { repo: null, name: 'fire.cancel', args: { id }, text: `fire.cancel ${id}` };
  }
  if (action === 'supercharge') {
    // Daniel's switch for a week that is behind its pace. The box decides what the mode means
    // and when it ends; from here it is on or off.
    if (typeof body.on !== 'boolean') return { error: 'supercharge needs on: true or false' };
    return { repo: null, name: 'supercharge.set', args: { on: body.on }, text: `supercharge.set ${body.on ? 'on' : 'off'}` };
  }
  if (action === 'login-start') {
    const kind = String(body.kind ?? '');
    if (!LOGIN_KINDS.has(kind)) return { error: 'login-start needs kind: cli or token' };
    return { repo: null, name: 'login.start', args: { kind }, text: `login.start ${kind}` };
  }
  if (action === 'login-finish' || action === 'login-cancel') {
    const id = String(body.id ?? '');
    if (!LOGIN_ID_RE.test(id)) return { error: `${action} needs the sign-in id from login-start` };
    if (action === 'login-cancel') return { repo: null, name: 'login.cancel', args: { id }, text: `login.cancel ${id}` };
    const code = String(body.code ?? '').trim();
    if (!LOGIN_CODE_RE.test(code)) return { error: 'that does not look like a code from Claude\'s sign-in page' };
    return { repo: null, name: 'login.finish', args: { id, code }, text: `login.finish ${id}` };
  }
  if (action === 'check') {
    const id = String(body.id ?? '');
    if (!CHECK_ID_RE.test(id)) return { error: 'check needs a check id like disk-free' };
    return { repo: null, name: 'checks.run', args: { id }, text: `checks.run ${id}` };
  }
  if (!repo) return { error: `${action} needs a repo` };
  if (action === 'settle') {
    const items = Array.isArray(body.items) ? [...new Set(body.items.map(String))] : [];
    if (!items.length) return { error: 'settle needs items' };
    if (items.length > SETTLE_ITEMS_MAX) return { error: `at most ${SETTLE_ITEMS_MAX} items at once` };
    const bad = items.filter((id) => !ITEM_ID_RE.test(id));
    if (bad.length) return { error: `item ids look like PLB-219 (got ${bad.slice(0, 3).join(', ')})` };
    const as = String(body.as ?? '');
    if (!SETTLE_WAYS.has(as)) return { error: `settle needs as: ${[...SETTLE_WAYS].join(', ')}` };
    return { repo, name: 'queue.settle', args: { repo, items, as }, text: `queue.settle ${repo} ${as} ${items.join(' ')}` };
  }
  if (action === 'resupply') {
    return { repo, name: 'queue.resupply', args: { repo }, text: `queue.resupply ${repo}` };
  }
  const id = String(body.id ?? '');
  if (!ITEM_ID_RE.test(id)) return { error: `${action} needs an item id like PLB-221` };
  // The bridge tools ask a chat to say the id twice; the page's own confirm step is that second
  // saying, so the id goes as its own confirmation.
  const args = { repo, id, confirm: id };
  if (action === 'prioritize' && body.off === true) args.off = true;
  return { repo, name: `queue.${action}`, args, text: `queue.${action} ${repo} ${id}${args.off ? ' off' : ''}` };
}

/** Wipe a sign-in code from its stored command once the box has answered; it is no use after. */
async function scrubSecret(m, view) {
  if (m.command?.name !== 'login.finish' || m.command?.args?.code == null) return;
  // Answered, or old enough that the sign-in it was for has timed out on the box (ten minutes).
  const stale = Date.now() - new Date(m.createdAt).getTime() > 15 * 60_000;
  if (!view.done && !stale) return;
  await BridgeMessage.updateOne({ _id: m._id }, { $unset: { 'command.args.code': '' } });
}

const waitOf = (v, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), 0), MAX_WAIT_S);
};

router.post(`${VIEW_PATH}/queue`, express.json({ limit: '16kb' }), async (req, res, next) => {
  try {
    const cmd = queueCommand(req.body);
    if (cmd.error) return res.status(400).json({ error: 'BAD_REQUEST', detail: cmd.error });
    const workspaceId = await mcpWorkspaceId();
    if (cmd.repo) {
      const bad = await checkRepo(workspaceId, cmd.repo);
      if (bad) return res.status(400).json({ error: 'BAD_REQUEST', detail: bad });
    }
    const m = await BridgeMessage.create({ workspaceId, to: 'box', session: ADMIN_SESSION, kind: 'command', text: cmd.text, command: { name: cmd.name, args: cmd.args } });
    const view = await replyView(workspaceId, m, waitOf(req.body?.wait_seconds, QUEUE_WAIT_DEFAULT_S));
    await scrubSecret(m, view);
    return res.json(view);
  } catch (err) {
    return next(err);
  }
});

router.get(`${VIEW_PATH}/reply/:id`, async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'BAD_REQUEST', detail: 'not a message id' });
    const workspaceId = await mcpWorkspaceId();
    const m = await BridgeMessage.findOne({ _id: req.params.id, workspaceId, session: ADMIN_SESSION, kind: 'command' }).lean();
    if (!m) return res.status(404).json({ error: 'NOT_FOUND' });
    const view = await replyView(workspaceId, m, waitOf(req.query.wait, QUEUE_WAIT_DEFAULT_S));
    await scrubSecret(m, view);
    return res.json(view);
  } catch (err) {
    return next(err);
  }
});

export default router;
