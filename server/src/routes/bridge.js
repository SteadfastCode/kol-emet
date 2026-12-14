/**
 * The Steadfast bridge: a second MCP endpoint, `/bridge/mcp`, that relays
 * messages between a claude.ai chat and Claude Code sessions on the
 * steadfast-ai box. Neither end can reach the other — the box is tailnet-only
 * and a chat session has no filesystem — but both already reach this server,
 * so it holds the mailbox.
 *
 * Why a separate endpoint and a separate token rather than six more tools on
 * `/mcp`: the box side of the bridge executes what it receives. Whoever can
 * write a bridge message can run code on the box. `MCP_BEARER_TOKEN` is held by
 * the Claude.ai connector, sits in the chat endpoint's config, and guards wiki
 * content; making it also a remote-execution credential would turn every place
 * it lives into an RCE surface. `BRIDGE_TOKEN` is held by exactly two parties —
 * the box's poller and the one connector Daniel authorizes for the bridge — and
 * a leak of one token never becomes the other's capability.
 *
 * Identity, on the other hand, is shared on purpose: the bridge acts as the
 * MCP-associated user (`Settings.mcpUserId`) and scopes every query to that
 * workspace, exactly as `/mcp` does. One identity, two tokens.
 *
 * Auth for the two clients:
 *   - the box: a static `Authorization: Bearer <BRIDGE_TOKEN>`.
 *   - Claude.ai: an OAuth authorization-code + PKCE flow, the same shape
 *     `routes/oauth.js` runs for the wiki connector, but issuing BRIDGE_TOKEN.
 *     Two discovery paths lead here, because it is not certain which the
 *     connector follows: (1) a 401 from `/bridge/mcp` names its protected-
 *     resource metadata (RFC 9728), which points at the path-based issuer
 *     `<origin>/bridge` with its own RFC 8414 document and endpoints below;
 *     (2) a client that goes straight to the origin's authorization server
 *     still ends up with BRIDGE_TOKEN if it carried `resource=…/bridge/mcp`
 *     (RFC 8707), which `routes/oauth.js` now honours.
 *
 * The endpoint is stateless (see the Transport section): a deploy strands no one.
 *
 * The gate fails closed everywhere: with no BRIDGE_TOKEN every request answers
 * 503, in development too. `/mcp` stays open in dev so a local Claude Code
 * session needs no secret; there is no such use for an unauthenticated
 * remote-execution mailbox, so the bridge does not inherit that convenience.
 */

import express, { Router } from 'express';
import { randomUUID, createHash } from 'crypto';
import mongoose from 'mongoose';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import BridgeMessage from '../models/BridgeMessage.js';
import BridgePresence from '../models/BridgePresence.js';
import RoutineRepo from '../models/RoutineRepo.js';
import RoutineItem, { ROUTINE_ITEM_STATES } from '../models/RoutineItem.js';
import RoutineLive from '../models/RoutineLive.js';
import { itemStatus, runningView, fireView, freshness, lastFireFor } from '../lib/routineStatus.js';
import { mcpWorkspaceId } from '../lib/mcpWorkspace.js';
import { setMcpUser } from '../lib/mcpUserStore.js';
// The approval form binds the MCP identity, so it is behind a live-session
// guard rather than reading `req.session.userId` itself (KOL-098).
import { requireLoginSession, resolveLoginSession } from '../middleware/auth.js';
// One shape, and one JSON log record, for every refused bridge request (KOL-047).
import { refuseMcp, mcpLogRecord } from '../lib/mcpFailure.js';

const router = Router();

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };
function log(level, msg) {
  const active = LEVELS[process.env.BRIDGE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[bridge:${level}] ${msg}`);
}

// Read once at module load, like /mcp: the gate's answer is a property of how the
// process was started.
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN;
if (!BRIDGE_TOKEN) {
  log('light', 'gate is DISABLED: BRIDGE_TOKEN unset (source: process.env at module load) — every /bridge/mcp request answers 503 until the token is set and the process restarts');
} else {
  log('light', 'gate is ENFORCED: bearer token required (source: BRIDGE_TOKEN at module load)');
}

export const MCP_PATH = '/bridge/mcp';

/**
 * The bridge's own JSON body limit, mounted in app.js ahead of the app-wide 100 kB parser and only
 * for a request already carrying BRIDGE_TOKEN. A repo's bridge_sync_routine payload lists every
 * item it has ever had; with the per-item queue fields added on 2026-12-14 several repos went past
 * 100 kB and every one of those syncs answered 413 BODY_TOO_LARGE. A caller without the token
 * still gets the default limit, so a stranger cannot make the server read a megabyte to refuse it.
 */
export const BRIDGE_BODY_LIMIT = '2mb';
const bridgeBigJson = express.json({ limit: BRIDGE_BODY_LIMIT });
export function bridgeJsonBody(req, res, next) {
  if (BRIDGE_TOKEN && req.headers.authorization === `Bearer ${BRIDGE_TOKEN}`) return bridgeBigJson(req, res, next);
  return next();
}
const ISSUER_PATH = '/bridge';
const origin = (req) => `${req.protocol}://${req.get('host')}`;
const resourceMetadataUrl = (req) => `${origin(req)}/.well-known/oauth-protected-resource${MCP_PATH}`;

// ─── Discovery (RFC 9728 + RFC 8414, path-based issuer) ──────────────────────

router.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, (req, res) => {
  res.json({
    resource: `${origin(req)}${MCP_PATH}`,
    authorization_servers: [`${origin(req)}${ISSUER_PATH}`],
    bearer_methods_supported: ['header'],
    scopes_supported: ['bridge'],
  });
});

router.get(`/.well-known/oauth-authorization-server${ISSUER_PATH}`, (req, res) => {
  const base = origin(req);
  res.json({
    issuer: `${base}${ISSUER_PATH}`,
    authorization_endpoint: `${base}${ISSUER_PATH}/authorize`,
    token_endpoint: `${base}${ISSUER_PATH}/oauth/token`,
    grant_types_supported: ['authorization_code'],
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['bridge'],
  });
});

// ─── Authorization code + PKCE, issuing BRIDGE_TOKEN ─────────────────────────

const authCodes = new Map(); // code -> { codeChallenge, redirectUri, expiresAt }

// This issuer parses its own form bodies (KOL-058). express.urlencoded used to
// sit on the app, which made every route reachable by a cross-site simple POST;
// it now sits only where a form is expected. Here rather than in createApp so
// the bridge stays self-contained — see the header.
const form = express.urlencoded({ extended: false });

router.get(`${ISSUER_PATH}/authorize`, async (req, res) => {
  const { response_type, client_id, redirect_uri, code_challenge, code_challenge_method, state } = req.query;
  if (response_type !== 'code') return res.status(400).send('unsupported_response_type');
  if (code_challenge_method !== 'S256') return res.status(400).send('code_challenge_method must be S256');
  if (!code_challenge || !redirect_uri) return res.status(400).send('missing required parameters');
  // Who the page would approve as; the POST below refuses without a live
  // session, so offering the button anyway would send the one user allowed to
  // do this into a bare 401. Fails open on a lookup that did not answer — the
  // POST is the gate, this is only what the page says.
  const signedIn = await resolveLoginSession(req);
  const mayApprove = signedIn.reason === 'live' || signedIn.reason === 'lookup-failed';
  log('normal', `GET ${ISSUER_PATH}/authorize for client ${client_id ?? 'unknown'} — serving the ${mayApprove ? 'Allow' : 'sign-in'} page (source: login session ${signedIn.reason})`);
  res.send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Authorize — Steadfast bridge</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; } body { font-family: system-ui, sans-serif; background: #111; color: #eee; }
  .center { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; }
  .card { background: #1a1a1a; border: 1px solid #333; border-radius: 12px; padding: 2rem; max-width: 420px; width: 90%; text-align: center; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; } p { color: #aaa; font-size: 0.9rem; margin: 0 0 1.5rem; }
  .client { font-weight: 600; color: #eee; } .warn { color: #f59e0b; } .notice { color: #f59e0b; margin: 0; }
  button { background: #4f46e5; color: #fff; border: none; border-radius: 8px; padding: 0.75rem 2rem; font-size: 1rem; cursor: pointer; width: 100%; }
</style></head>
<body><div class="center"><div class="card">
  <h1>Authorize the Steadfast bridge</h1>
  <p><span class="client">${escapeHtml(client_id ?? 'Unknown client')}</span> wants to send messages to, and run commands on, the Claude Code sessions on your steadfast-ai box. <span class="warn">This is a remote-execution channel.</span></p>
  ${mayApprove ? `<form method="POST" action="${ISSUER_PATH}/authorize">
    <input type="hidden" name="client_id" value="${escapeHtml(client_id ?? '')}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(redirect_uri)}">
    <input type="hidden" name="code_challenge" value="${escapeHtml(code_challenge)}">
    <input type="hidden" name="state" value="${escapeHtml(state ?? '')}">
    <button type="submit">Allow</button>
  </form>` : `<p class="notice">Sign in to Kol Emet in this browser first — the bridge acts as the signed-in account, so there is nothing to approve as yet. Sign in, then start the connector's setup again.</p>`}
</div></div></body></html>`);
});

// `requireLoginSession` ahead of the handler (KOL-098): approving the bridge
// binds the MCP identity exactly as the wiki connector's form does, and on an
// endpoint whose token runs commands on the box. A revoked session is refused
// and ended; an anonymous caller gets 401 and no code, rather than a code that
// redeems for BRIDGE_TOKEN under whatever identity was last set.
router.post(`${ISSUER_PATH}/authorize`, form, requireLoginSession, async (req, res) => {
  const { redirect_uri, code_challenge, state } = req.body;
  if (!redirect_uri || !code_challenge) return res.status(400).send('missing required parameters');
  // Same identity as the wiki connector, on purpose (see the header).
  await setMcpUser(req.loginUserId);
  log('light', `bridge authorized by user ${req.loginUserId}; MCP identity set (source: POST ${ISSUER_PATH}/authorize with a live login session)`);
  const code = randomUUID();
  authCodes.set(code, { codeChallenge: code_challenge, redirectUri: redirect_uri, expiresAt: Date.now() + 5 * 60 * 1000 });
  const url = new URL(redirect_uri);
  url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  res.redirect(url.toString());
});

router.post(`${ISSUER_PATH}/oauth/token`, form, (req, res) => {
  const { grant_type, code, code_verifier } = req.body;
  if (grant_type !== 'authorization_code') return res.status(400).json({ error: 'unsupported_grant_type' });
  if (!BRIDGE_TOKEN) return res.status(500).json({ error: 'server_misconfigured' });
  const stored = authCodes.get(code);
  if (!stored) return res.status(400).json({ error: 'invalid_grant', detail: 'code not found' });
  if (Date.now() > stored.expiresAt) { authCodes.delete(code); return res.status(400).json({ error: 'invalid_grant', detail: 'code expired' }); }
  const challenge = createHash('sha256').update(String(code_verifier ?? '')).digest('base64url');
  if (challenge !== stored.codeChallenge) return res.status(400).json({ error: 'invalid_grant', detail: 'pkce mismatch' });
  authCodes.delete(code);
  log('light', 'bridge token issued (source: authorization_code + PKCE)');
  res.json({ access_token: BRIDGE_TOKEN, token_type: 'Bearer', expires_in: 315360000, scope: 'bridge' });
});

// ─── Gate ─────────────────────────────────────────────────────────────────────

router.use(MCP_PATH, (req, res, next) => {
  log('normal', `${req.method} ${MCP_PATH} — session: ${req.headers['mcp-session-id'] ?? 'none'} — auth: ${req.headers['authorization'] ? 'present' : 'missing'}`);
  if (!BRIDGE_TOKEN) {
    return refuseMcp(req, res, {
      endpoint: MCP_PATH, reason: 'not_configured', log,
      source: 'BRIDGE_TOKEN unset, read at module load — the gate fails closed in every environment',
    });
  }
  const auth = req.headers['authorization'];
  if (auth !== `Bearer ${BRIDGE_TOKEN}`) {
    // The rejected header is a credential someone typed; verbose only. The
    // record says whether one was presented at all, never its value.
    log('verbose', `rejected Authorization header: ${auth ?? '(none)'}`);
    return refuseMcp(req, res, {
      endpoint: MCP_PATH, reason: 'unauthorized', log,
      source: `Authorization header ${auth ? 'did not match BRIDGE_TOKEN' : 'absent'}`,
      // Names the resource metadata so an OAuth-capable client can find the bridge's own issuer.
      headers: { 'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadataUrl(req)}"` },
    });
  }
  next();
});

// ─── Tools ───────────────────────────────────────────────────────────────────

const SIDE = z.enum(['box', 'chat']);
const POLL_MS = 1000;
const MAX_WAIT_S = 25;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const failure = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

// Enough of a request for the log record when a server is built outside one.
const NO_REQUEST = { method: 'POST', headers: {}, body: null };

/**
 * A tool that refuses its arguments is a failed bridge request too — it answers
 * 200 with `isError`, so nothing else in this file would record it. KOL-047
 * wants every failure readable afterwards with its tool name and caller, so
 * each refusal logs one record alongside the content the client sees.
 */
function toolFailure(req, tool, detail) {
  log('light', mcpLogRecord({
    event: 'bridge_tool_failed', endpoint: MCP_PATH, req: req ?? NO_REQUEST, status: 200,
    reason: 'tool_arguments_refused', source: detail, extra: { tool },
  }));
  return failure(detail);
}

function view(m) {
  return {
    id: String(m._id), to: m.to, session: m.session, kind: m.kind, text: m.text,
    ...(m.kind === 'command' ? { command: m.command } : {}),
    reply_to: m.replyTo ? String(m.replyTo) : null,
    status: m.status, created_at: m.createdAt, delivered_at: m.deliveredAt, acked_at: m.ackedAt,
  };
}
const presenceView = (p) => ({ host: p.host, sessions: p.sessions, announced_at: p.announcedAt });

/**
 * What every client is told on connect (the MCP `instructions` field), so a session uses the
 * read tools before asking the box and checks on what it filed without being taught each time.
 * Kept short: clients put it in the model's context on every turn.
 */
export const BRIDGE_INSTRUCTIONS = [
  'The Steadfast bridge reaches the routine on the steadfast-ai box.',
  'Answer from the cached tools first: bridge_item_status (has the routine started on these ids?), bridge_routine_now (what is running, the next fire, why the last fire stopped), bridge_routine_runs (recent fires), bridge_kb_status / bridge_kb_items / bridge_kb_item (queue and review state). Each says how fresh it is.',
  'To change a queue use the typed tools: bridge_queue_add files under Proposed; bridge_queue_promote, bridge_queue_prioritize and bridge_queue_demote take the id twice (id and confirm); bridge_queue_ack acks merged items. They wait briefly for the box\'s answer; if it is not back, call bridge_wait_reply with the returned id.',
  'After filing, check with bridge_item_status rather than asking the box. Use bridge_send only for what the cache cannot hold: an item\'s body, a diff, review text, or a question for a session.',
  'Lines starting with ⏳ are progress, never the answer.',
].join('\n');

const ITEM_ID_RE = /^[A-Z]{2,4}-\d+$/;
// The box's own caps (steadfast-ai orchestrator/lib/bridge.js); the box checks again.
const QUEUE_TITLE_MAX = 120;
const QUEUE_BODY_MAX = 2000;
const ACK_ITEMS_MAX = 100;
const PROGRESS_MARK = '⏳';

/**
 * `req` is the request this server was built for (the transport is stateless,
 * so that is exactly one request). It is only ever read to name the caller in a
 * failure record; a server built without one still works.
 */
export function createBridgeServer(req = null) {
  const server = new McpServer({ name: 'steadfast-bridge', version: '0.1.0' }, { instructions: BRIDGE_INSTRUCTIONS });
  const fail = (tool, detail) => toolFailure(req, tool, detail);

  server.tool(
    'bridge_send',
    'Send a message across the Steadfast bridge. to: "box" reaches a Claude Code session on the steadfast-ai box (name it with session); to: "chat" is a reply back to the claude.ai chat. kind: "command" asks the box to run a named operation instead of relaying text.',
    {
      to: SIDE.describe('Which side reads it: "box" or "chat"'),
      text: z.string().min(1).describe('The message. For commands, a human-readable description of what is being asked'),
      session: z.string().optional().describe('Target session name when to="box" (e.g. "steadfast-ai"); origin session when to="chat"'),
      kind: z.enum(['message', 'command']).optional().describe('Default "message"'),
      command: z.object({ name: z.string(), args: z.record(z.unknown()).optional() }).optional().describe('Required when kind="command": what the box should do'),
      reply_to: z.string().optional().describe('Id of the bridge message this answers'),
    },
    async ({ to, text, session, kind = 'message', command, reply_to }) => {
      const workspaceId = await mcpWorkspaceId();
      if (kind === 'command' && !command?.name) return fail('bridge_send', 'kind "command" needs command.name');
      let replyTo = null;
      if (reply_to) {
        if (!mongoose.isValidObjectId(reply_to)) return fail('bridge_send', `reply_to is not a valid id: ${reply_to}`);
        // Only this workspace's messages can be answered — a foreign id is refused, not silently dropped.
        const parent = await BridgeMessage.exists({ _id: reply_to, workspaceId });
        if (!parent) return fail('bridge_send', `reply_to not found: ${reply_to}`);
        replyTo = parent._id;
      }
      const m = await BridgeMessage.create({
        workspaceId, to, session: session ?? null, kind, text,
        command: kind === 'command' ? { name: command.name, args: command.args ?? null } : { name: null, args: null },
        replyTo,
      });
      log('normal', `sent ${m._id} to=${to} session=${session ?? '-'} kind=${kind}`);
      return json(view(m));
    }
  );

  server.tool(
    'bridge_poll',
    'Receive pending messages for one side, oldest first, and mark them delivered. wait_seconds long-polls: the call returns as soon as a message arrives or when the wait ends (max 25 s). While the box compiles an answer it sends progress lines starting with ⏳ — relay those as heartbeats ("still working: reading the ledger…"), never as the answer, and poll again with wait_seconds until a reply without the marker arrives.',
    {
      for: SIDE.describe('Whose inbox: "box" or "chat"'),
      session: z.string().optional().describe('Only messages for this session name'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 20'),
      wait_seconds: z.number().int().min(0).max(MAX_WAIT_S).optional().describe('Long-poll up to this many seconds (default 0)'),
    },
    async ({ for: side, session, limit = 20, wait_seconds = 0 }) => {
      const workspaceId = await mcpWorkspaceId();
      const query = { workspaceId, to: side, status: 'pending', ...(session ? { session } : {}) };
      const deadline = Date.now() + Math.min(wait_seconds, MAX_WAIT_S) * 1000;
      let candidates;
      for (;;) {
        candidates = await BridgeMessage.find(query).sort({ createdAt: 1 }).limit(limit).select('_id').lean();
        if (candidates.length || Date.now() >= deadline) break;
        await sleep(POLL_MS);
      }
      // Claim each one individually: two pollers of the same side must never both receive a message.
      const now = new Date();
      const delivered = [];
      for (const { _id } of candidates) {
        const m = await BridgeMessage.findOneAndUpdate(
          { _id, workspaceId, status: 'pending' },
          { $set: { status: 'delivered', deliveredAt: now } },
          { new: true }
        );
        if (m) delivered.push(m);
      }
      log('normal', `poll for=${side} session=${session ?? '-'} → ${delivered.length} message(s)`);
      return json({ messages: delivered.map(view) });
    }
  );

  server.tool(
    'bridge_ack',
    'Mark delivered messages as handled (status "acked"). Call after acting on what bridge_poll returned.',
    { ids: z.array(z.string()).min(1).describe('Ids from bridge_poll') },
    async ({ ids }) => {
      const workspaceId = await mcpWorkspaceId();
      const valid = ids.filter((id) => mongoose.isValidObjectId(id));
      const r = await BridgeMessage.updateMany(
        { _id: { $in: valid }, workspaceId, status: { $ne: 'acked' } },
        { $set: { status: 'acked', ackedAt: new Date() } }
      );
      return json({ acked: r.modifiedCount, ignored: ids.length - r.modifiedCount });
    }
  );

  server.tool(
    'bridge_announce',
    'Box side only: publish which Claude Code sessions exist on a host, replacing the previous announcement for that host. The chat side reads it through bridge_status to know what it can address.',
    {
      host: z.string().describe('Hostname, e.g. "steadfast-ai"'),
      sessions: z.array(z.object({
        name: z.string(), uuid: z.string().optional(), repo: z.string().optional(),
        cwd: z.string().optional(), status: z.string().optional(), kind: z.string().optional(),
      })).describe('Every live session, as the box sees it'),
    },
    async ({ host, sessions }) => {
      const workspaceId = await mcpWorkspaceId();
      // findOne + save/create rather than an upsert, so ownerGuard sees the insert.
      let p = await BridgePresence.findOne({ workspaceId, host });
      if (p) { p.sessions = sessions; p.announcedAt = new Date(); await p.save(); }
      else p = await BridgePresence.create({ workspaceId, host, sessions, announcedAt: new Date() });
      return json(presenceView(p));
    }
  );

  server.tool(
    'bridge_status',
    'What is on the other end: every host\'s last announcement (its sessions) and how many messages wait unread for each side.',
    {},
    async () => {
      const workspaceId = await mcpWorkspaceId();
      const [presence, box, chat] = await Promise.all([
        BridgePresence.find({ workspaceId }).sort({ host: 1 }).lean(),
        BridgeMessage.countDocuments({ workspaceId, to: 'box', status: 'pending' }),
        BridgeMessage.countDocuments({ workspaceId, to: 'chat', status: 'pending' }),
      ]);
      return json({ presence: presence.map(presenceView), pending: { box, chat } });
    }
  );

  server.tool(
    'bridge_history',
    'Recent messages in both directions, oldest first — the conversation so far, optionally for one session.',
    {
      session: z.string().optional().describe('Only this session name'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
    },
    async ({ session, limit = 20 }) => {
      const workspaceId = await mcpWorkspaceId();
      const docs = await BridgeMessage.find({ workspaceId, ...(session ? { session } : {}) }).sort({ createdAt: -1 }).limit(limit).lean();
      return json({ messages: docs.reverse().map(view) });
    }
  );


  // ─── The routine knowledge base: facts the box syncs, answers the chat reads first ─────────────
  //
  // The box is the source of truth for what its hourly routine did; these collections are its
  // cache here, replaced whole on each `bridge_sync_routine`. Nothing here is a Draft: a machine
  // transcribing a machine's ledger is not a model's guess, so it applies directly (decided
  // 2026-09-22). A chat should answer from bridge_kb_* when it can and use bridge_send only for
  // what these cannot hold — the item body, the diff, the review text, a live session.

  const ItemInput = z.object({
    // Titles and blocked details are clipped on the box (routineFacts.js); the caps here are the backstop
    // that keeps one runaway field from making a whole sync too large to accept.
    itemId: z.string().max(64), title: z.string().max(500), state: z.enum(ROUTINE_ITEM_STATES),
    needsHuman: z.boolean().optional(), proposed: z.boolean().optional(), notBefore: z.string().nullable().optional(),
    dependsOn: z.array(z.string()).optional(), attempts: z.number().int().optional(),
    // Since 2026-12-14; an older box omits them and they stay null.
    priority: z.boolean().optional(), bucket: z.string().max(32).nullable().optional(), why: z.string().max(300).nullable().optional(),
    position: z.number().int().nullable().optional(), filedAt: z.string().nullable().optional(), filedBy: z.string().max(64).nullable().optional(),
    claimedAt: z.string().nullable().optional(), completedAt: z.string().nullable().optional(), mergeSha: z.string().nullable().optional(),
    blockedAt: z.string().nullable().optional(), blockedDetail: z.string().max(4000).nullable().optional(), acked: z.boolean().optional(), lastRunId: z.string().nullable().optional(),
    review: z.object({
      localFindings: z.number().int().nullable().optional(), localModel: z.string().nullable().optional(), reviewedAt: z.string().nullable().optional(),
      gradedAt: z.string().nullable().optional(), confirmed: z.number().int().nullable().optional(), falsePositive: z.number().int().nullable().optional(), duplicate: z.number().int().nullable().optional(),
    }).optional(),
  });
  const date = (v) => (v ? new Date(v) : null);
  const itemView = (d) => ({
    repo: d.repo, item: d.itemId, title: d.title, state: d.state, needs_human: d.needsHuman, proposed: d.proposed, not_before: d.notBefore,
    depends_on: d.dependsOn, attempts: d.attempts, priority: d.priority ?? false, bucket: d.bucket ?? null, why: d.why ?? null, position: d.position ?? null,
    filed_at: d.filedAt ?? null, filed_by: d.filedBy ?? null, claimed_at: d.claimedAt, completed_at: d.completedAt, merge_sha: d.mergeSha,
    blocked_at: d.blockedAt, blocked_detail: d.blockedDetail, acked: d.acked, last_run: d.lastRunId,
    review: d.review?.reviewedAt || d.review?.localFindings != null ? {
      local_findings: d.review.localFindings, local_model: d.review.localModel, reviewed_at: d.review.reviewedAt,
      graded: Boolean(d.review.gradedAt), graded_at: d.review.gradedAt,
      ...(d.review.gradedAt ? { confirmed: d.review.confirmed, false_positive: d.review.falsePositive, duplicate: d.review.duplicate } : {}),
    } : null,
    ...(d.missingSince ? { missing_since: d.missingSince } : {}),
    synced_at: d.syncedAt,
  });
  const repoView = (r) => ({
    repo: r.repo, github: r.github, host: r.host, synced_at: r.syncedAt, counts: r.counts,
    last_completed: r.lastCompleted?.itemId ? r.lastCompleted : null, last_blocked: r.lastBlocked?.itemId ? r.lastBlocked : null,
    last_fire: r.lastFire?.runId ? r.lastFire : null, backpressure: r.backpressure?.level ? r.backpressure : null,
  });

  server.tool(
    'bridge_sync_routine',
    'Box side only: replace one repository\'s routine facts — counts, last completed/blocked/fire, and every FEATURES.md item with its ledger and review status. Applied directly, no draft. Items absent from this sync are marked missing, not deleted.',
    {
      repo: z.string(), github: z.string().nullable().optional(), host: z.string().nullable().optional(), synced_at: z.string().describe('ISO time the box built these facts'),
      facts_hash: z.string().nullable().optional(),
      counts: z.record(z.number()).optional(),
      last_completed: z.object({ itemId: z.string(), title: z.string().optional(), mergeSha: z.string().nullable().optional(), at: z.string().nullable().optional() }).nullable().optional(),
      last_blocked: z.object({ itemId: z.string(), title: z.string().optional(), detail: z.string().nullable().optional(), at: z.string().nullable().optional() }).nullable().optional(),
      last_fire: z.object({ runId: z.string(), decision: z.string().nullable().optional(), at: z.string().nullable().optional() }).nullable().optional(),
      backpressure: z.object({ level: z.string(), count: z.number(), oldestDays: z.number() }).nullable().optional(),
      items: z.array(ItemInput).max(2000),
    },
    async (a) => {
      const workspaceId = await mcpWorkspaceId();
      const syncedAt = new Date(a.synced_at);
      if (Number.isNaN(syncedAt.getTime())) return fail('bridge_sync_routine', `synced_at is not a date: ${a.synced_at}`);
      const repoDoc = {
        github: a.github ?? null, host: a.host ?? null, syncedAt, factsHash: a.facts_hash ?? null, counts: a.counts ?? {},
        lastCompleted: a.last_completed ? { ...a.last_completed, at: date(a.last_completed.at) } : {},
        lastBlocked: a.last_blocked ? { ...a.last_blocked, at: date(a.last_blocked.at) } : {},
        lastFire: a.last_fire ? { ...a.last_fire, at: date(a.last_fire.at) } : {},
        backpressure: a.backpressure ?? {},
      };
      // findOne + save/create rather than upserts, so ownerGuard sees every insert (as bridge_announce).
      let r = await RoutineRepo.findOne({ workspaceId, repo: a.repo });
      if (r) { r.set(repoDoc); await r.save(); } else r = await RoutineRepo.create({ workspaceId, repo: a.repo, ...repoDoc });

      const existing = new Map((await RoutineItem.find({ workspaceId, repo: a.repo })).map((d) => [d.itemId, d]));
      let created = 0, updated = 0;
      const seen = new Set();
      for (const it of a.items) {
        seen.add(it.itemId);
        const fields = {
          title: it.title, state: it.state, needsHuman: it.needsHuman ?? false, proposed: it.proposed ?? false, notBefore: it.notBefore ?? null,
          dependsOn: it.dependsOn ?? [], attempts: it.attempts ?? 0,
          priority: it.priority ?? false, bucket: it.bucket ?? null, why: it.why ?? null, position: it.position ?? null, filedAt: date(it.filedAt), filedBy: it.filedBy ?? null,
          claimedAt: date(it.claimedAt), completedAt: date(it.completedAt), mergeSha: it.mergeSha ?? null,
          blockedAt: date(it.blockedAt), blockedDetail: it.blockedDetail ?? null, acked: it.acked ?? false, lastRunId: it.lastRunId ?? null,
          review: {
            localFindings: it.review?.localFindings ?? null, localModel: it.review?.localModel ?? null, reviewedAt: date(it.review?.reviewedAt),
            gradedAt: date(it.review?.gradedAt), confirmed: it.review?.confirmed ?? null, falsePositive: it.review?.falsePositive ?? null, duplicate: it.review?.duplicate ?? null,
          },
          missingSince: null, syncedAt,
        };
        const d = existing.get(it.itemId);
        if (d) { d.set(fields); await d.save(); updated++; }
        else { await RoutineItem.create({ workspaceId, repo: a.repo, itemId: it.itemId, ...fields }); created++; }
      }
      let missing = 0;
      for (const [id, d] of existing) {
        if (seen.has(id) || d.missingSince) continue;
        d.missingSince = syncedAt; await d.save(); missing++;
      }
      log('normal', `synced ${a.repo}: ${created} new, ${updated} updated, ${missing} newly missing`);
      return json({ repo: a.repo, created, updated, missing, total: seen.size, synced_at: syncedAt });
    }
  );

  server.tool(
    'bridge_kb_status',
    'ANSWER FROM HERE FIRST. Where each repository\'s routine stands as the box last synced it: counts (pending, blocked, needs-human, proposed, unreviewed, ungraded…), the last completed and blocked items, the last fire. Use bridge_send only for what this cannot hold.',
    { repo: z.string().optional().describe('One repository; default all') },
    async ({ repo }) => {
      const workspaceId = await mcpWorkspaceId();
      const docs = await RoutineRepo.find({ workspaceId, ...(repo ? { repo } : {}) }).sort({ repo: 1 }).lean();
      // synced_at only moves when the facts change; checked_at is when the box last read the queue
      // and found these facts current (from its live view), which is the age that matters.
      const live = await loadLive(workspaceId);
      const checkedAt = (r) => {
        const at = live?.checked?.[r.repo];
        return at ? new Date(at).toISOString() : null;
      };
      return json({ repos: docs.map((r) => ({ ...repoView(r), checked_at: checkedAt(r) })), stale_after_minutes: 90 });
    }
  );

  server.tool(
    'bridge_kb_items',
    'ANSWER FROM HERE FIRST. List routine items with filters — what is blocked, what waits on Daniel (needs_human / proposed), what is unreviewed (done but not acked) or ungraded (reviewed locally, not yet graded), or a keyword in the title. Newest activity first.',
    {
      repo: z.string().optional(), state: z.enum(ROUTINE_ITEM_STATES).optional(),
      needs_human: z.boolean().optional(), proposed: z.boolean().optional(),
      unreviewed: z.boolean().optional().describe('done and not acked'), ungraded: z.boolean().optional().describe('has a local review and no grade'),
      q: z.string().optional().describe('substring of the title or id, case-insensitive'),
      items: z.array(z.string()).max(200).optional().describe('Exactly these ids, e.g. the ones you just filed'),
      limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
    },
    async ({ repo, state, needs_human, proposed, unreviewed, ungraded, q, items, limit = 50 }) => {
      const workspaceId = await mcpWorkspaceId();
      const query = { workspaceId, missingSince: null };
      if (repo) query.repo = repo;
      if (state) query.state = state;
      if (needs_human !== undefined) query.needsHuman = needs_human;
      if (proposed !== undefined) query.proposed = proposed;
      if (unreviewed) { query.state = 'done'; query.acked = false; }
      if (ungraded) { query['review.reviewedAt'] = { $ne: null }; query['review.gradedAt'] = null; }
      if (items?.length) query.itemId = { $in: items };
      if (q) { const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); query.$or = [{ title: re }, { itemId: re }]; }
      const docs = await RoutineItem.find(query).sort({ completedAt: -1, blockedAt: -1, claimedAt: -1, itemId: -1 }).limit(limit).lean();
      return json({ count: docs.length, items: docs.map(itemView) });
    }
  );

  server.tool(
    'bridge_kb_item',
    'ANSWER FROM HERE FIRST. One routine item: its state, merge sha, blocked detail, and review/grade counts. For the item body, the diff or the review text itself, ask the box with bridge_send.',
    { repo: z.string(), item: z.string().describe('e.g. "SAI-038"') },
    async ({ repo, item }) => {
      const workspaceId = await mcpWorkspaceId();
      const d = await RoutineItem.findOne({ workspaceId, repo, itemId: item }).lean();
      if (!d) return fail('bridge_kb_item', `no item ${item} in ${repo} (as of the last sync)`);
      return json(itemView(d));
    }
  );


  // ─── What the routine is doing now: the box's live view ────────────────────────────────────────
  //
  // The knowledge base above is the queue and the ledger; this is the fires. Added 2026-12-14 after
  // a Plumb session could not say whether the routine had started on items it had just filed
  // without a bridge_send round trip. The box pushes it from its poller every few minutes and at
  // each claim and fire end; one document per host (RoutineLive), replaced whole.

  const RunningInput = z.object({
    repo: z.string().max(100), runId: z.string().max(64).nullable().optional(), phase: z.string().max(32).nullable().optional(),
    item: z.string().max(64).nullable().optional(), title: z.string().max(500).nullable().optional(), attempt: z.number().int().nullable().optional(),
    startedAt: z.string().nullable().optional(), heartbeatAt: z.string().nullable().optional(), turns: z.number().int().nullable().optional(),
    lastTool: z.object({ name: z.string().max(100), target: z.string().max(300).optional(), at: z.string().nullable().optional() }).nullable().optional(),
    lastText: z.string().max(600).nullable().optional(),
  });
  const FireInput = z.object({
    runId: z.string().max(64), at: z.string().nullable().optional(), decision: z.string().max(64).nullable().optional(),
    picked: z.string().max(100).nullable().optional(), reasons: z.array(z.string().max(500)).max(20).optional(),
    durationMin: z.number().nullable().optional(), manual: z.boolean().optional(),
    items: z.array(z.object({
      item: z.string().max(64), ok: z.boolean().nullable().optional(), settled: z.boolean().nullable().optional(),
      killed: z.string().max(100).nullable().optional(), minutes: z.number().nullable().optional(),
    })).max(20).optional(),
  });

  /** Every host's live view folded into one: the box is one host today, and a second must not hide the first. */
  async function loadLive(workspaceId) {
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
    };
  }
  const pendingEditView = (e) => ({ repo: e.repo, action: e.action, id: e.id ?? null, title: e.title ?? null, at: e.at ? new Date(e.at).toISOString() : null });
  const nextFireView = (live, now) => (live?.nextFireAt ? { at: live.nextFireAt.toISOString(), in_minutes: Math.max(0, Math.round((live.nextFireAt - now) / 60000)), every_minutes: live.fireEveryMin ?? null } : null);

  server.tool(
    'bridge_sync_live',
    'Box side only: replace this host\'s live routine view — the fires running now and what each is on, fires waiting for a slot, the next timer tick, the recent fires, and when each repo\'s queue was last read. Applied directly.',
    {
      host: z.string().max(100), synced_at: z.string().describe('ISO time the box built this view'),
      running: z.array(RunningInput).max(20),
      waiting: z.array(z.object({ id: z.string().max(100), since: z.string().nullable().optional(), reason: z.string().max(500).nullable().optional() })).max(20).optional(),
      next_fire_at: z.string().nullable().optional(), fire_every_min: z.number().nullable().optional(),
      fires: z.array(FireInput).max(50).optional().describe('Recent fires, oldest first'),
      checked: z.record(z.string()).optional().describe('repo -> ISO time the box last read its queue'),
      pending_edits: z.array(z.object({
        repo: z.string().max(100), action: z.string().max(32), id: z.string().max(64).nullable().optional(),
        title: z.string().max(500).nullable().optional(), at: z.string().nullable().optional(),
      })).max(50).optional().describe('Queue edits waiting for a fire to release their repo'),
    },
    async (a) => {
      const workspaceId = await mcpWorkspaceId();
      const syncedAt = new Date(a.synced_at);
      if (Number.isNaN(syncedAt.getTime())) return fail('bridge_sync_live', `synced_at is not a date: ${a.synced_at}`);
      const fields = {
        syncedAt,
        running: a.running.map((r) => ({ ...r, startedAt: date(r.startedAt), heartbeatAt: date(r.heartbeatAt), lastTool: r.lastTool ? { ...r.lastTool, at: date(r.lastTool.at) } : null })),
        waiting: (a.waiting ?? []).map((w) => ({ id: w.id, since: date(w.since), reason: w.reason ?? null })),
        nextFireAt: date(a.next_fire_at), fireEveryMin: a.fire_every_min ?? null,
        fires: (a.fires ?? []).map((f) => ({ ...f, at: date(f.at), reasons: f.reasons ?? [], items: f.items ?? [] })),
        pendingEdits: (a.pending_edits ?? []).map((e) => ({ repo: e.repo, action: e.action, id: e.id ?? null, title: e.title ?? null, at: date(e.at) })),
        checked: Object.fromEntries(Object.entries(a.checked ?? {}).map(([k, v]) => [k, date(v)]).filter(([, v]) => v && !Number.isNaN(v.getTime()))),
      };
      // findOne + save/create rather than an upsert, so ownerGuard sees the insert (as bridge_announce).
      let d = await RoutineLive.findOne({ workspaceId, host: a.host });
      if (d) { d.set(fields); await d.save(); } else d = await RoutineLive.create({ workspaceId, host: a.host, ...fields });
      log('normal', `live ${a.host}: ${fields.running.length} running, ${fields.fires.length} fires`);
      return json({ host: a.host, running: fields.running.length, waiting: fields.waiting.length, fires: fields.fires.length, synced_at: syncedAt });
    }
  );

  server.tool(
    'bridge_routine_now',
    'ANSWER FROM HERE FIRST. What the routine is doing right now: each running fire (repo, item, phase, minutes in, last tool), fire-now presses waiting for a slot, the next scheduled fire, and the last fire and why it stopped (gate reasons: usage, Daniel active, nothing to pick...). Says how old the view is.',
    { repo: z.string().optional().describe('Only this repository\'s runs, and its last fire') },
    async ({ repo }) => {
      const workspaceId = await mcpWorkspaceId();
      const now = new Date();
      const live = await loadLive(workspaceId);
      const running = (live?.running ?? []).filter((r) => !repo || r.repo === repo).map((r) => runningView(r, now));
      const last = lastFireFor(live?.fires, repo);
      return json({
        ...freshness(live, now),
        running,
        idle: running.length === 0,
        waiting_for_slot: (live?.waiting ?? []).map((w) => ({ id: w.id, since: w.since ? new Date(w.since).toISOString() : null, reason: w.reason ?? null })),
        next_fire: nextFireView(live, now),
        last_fire: last ? fireView(last) : null,
        pending_edits: (live?.pendingEdits ?? []).filter((e) => !repo || e.repo === repo).map(pendingEditView),
        ...(repo ? { queue_checked_at: live?.checked?.[repo] ? new Date(live.checked[repo]).toISOString() : null } : {}),
      });
    }
  );

  server.tool(
    'bridge_routine_runs',
    'ANSWER FROM HERE FIRST. The routine\'s recent fires, newest first: when, which repo each picked, its decision and reasons, and each item it ran with how that ended. The box keeps the last 50.',
    {
      repo: z.string().optional().describe('Only fires that picked this repository'),
      ran_only: z.boolean().optional().describe('Only fires that ran at least one item'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 10'),
    },
    async ({ repo, ran_only, limit = 10 }) => {
      const workspaceId = await mcpWorkspaceId();
      const live = await loadLive(workspaceId);
      const fires = [...(live?.fires ?? [])].reverse()
        .filter((f) => !repo || f.picked === repo)
        .filter((f) => !ran_only || (f.items ?? []).length > 0)
        .slice(0, limit);
      return json({ ...freshness(live), count: fires.length, fires: fires.map(fireView) });
    }
  );

  // ─── Typed queue writes and waiting for the box's answer ─────────────────────────────────────────
  //
  // Each queue tool is a bridge_send of kind "command" with its arguments checked here first, so a
  // malformed call fails at once instead of a round trip later (2026-12-14: filing a merge item
  // meant hand-writing three command messages). The box re-checks everything; these checks only
  // save the trip. Each waits up to wait_seconds for the box's reply and hands back the message id
  // for bridge_wait_reply when the answer takes longer.

  /** The replies to one message so far: progress lines and, once it lands, the answer. Marks them delivered. */
  async function repliesTo(workspaceId, id, waitSeconds) {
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

  async function replyView(workspaceId, request, waitSeconds) {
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
  async function checkRepo(workspaceId, repo) {
    const known = (await RoutineRepo.find({ workspaceId }).select('repo').lean()).map((r) => r.repo).sort();
    if (known.length && !known.includes(repo)) return `unknown repo "${repo}"; known: ${known.join(', ')}`;
    return null;
  }

  async function sendQueueCommand(tool, { name, args, text, session, waitSeconds }) {
    const workspaceId = await mcpWorkspaceId();
    if (args.repo != null) {
      const bad = await checkRepo(workspaceId, args.repo);
      if (bad) return fail(tool, bad);
    }
    const m = await BridgeMessage.create({ workspaceId, to: 'box', session: session ?? args.repo ?? null, kind: 'command', text, command: { name, args } });
    log('normal', `${tool}: sent ${m._id} ${name}`);
    const out = await replyView(workspaceId, m, waitSeconds);
    if (name === 'queue.add' && out.reply) {
      // The box's reply carries the CLI's JSON; the new id, or that the add is waiting on a fire.
      const filed = /"id":\s*"([A-Z]{2,4}-\d+)"/.exec(out.reply.text);
      if (filed) out.item = filed[1];
      if (/"queued":\s*true/.test(out.reply.text)) out.waiting_for_fire = true;
    }
    return json(out);
  }

  const idCheck = (tool, id, confirm) => {
    if (!ITEM_ID_RE.test(id)) return `${tool} needs an item id like PLB-221 (got ${JSON.stringify(id)})`;
    if (confirm !== id) return `${tool} needs confirm to be exactly "${id}": say the id again to confirm`;
    return null;
  };
  const WAIT = z.number().int().min(0).max(MAX_WAIT_S).optional().describe('Wait up to this many seconds for the box\'s answer (default 20)');
  const SESSION_ARG = z.string().optional().describe('Session name the reply is filed under (default: the repo)');

  server.tool(
    'bridge_queue_add',
    'File a new item under Proposed in a repo\'s FEATURES.md (the box\'s queue.add). The box gives it the next id and tags it needs-human if the text names a denylisted path or a box service. The routine will not take it until it is promoted. Returns the box\'s answer and the new id when it is back.',
    {
      repo: z.string(), title: z.string().min(1).max(QUEUE_TITLE_MAX), body: z.string().min(1).max(QUEUE_BODY_MAX),
      session: SESSION_ARG, wait_seconds: WAIT,
    },
    async ({ repo, title, body, session, wait_seconds = 20 }) => {
      if (!title.trim() || !body.trim()) return fail('bridge_queue_add', 'queue.add needs a title and a body');
      return sendQueueCommand('bridge_queue_add', { name: 'queue.add', args: { repo, title, body }, text: `queue.add ${repo}: ${title}`, session, waitSeconds: wait_seconds });
    }
  );

  server.tool(
    'bridge_queue_promote',
    'Promote a Proposed item into the workqueue so the routine may take it (the box\'s queue.promote). Say the id twice: id and confirm.',
    { repo: z.string(), id: z.string(), confirm: z.string(), session: SESSION_ARG, wait_seconds: WAIT },
    async ({ repo, id, confirm, session, wait_seconds = 20 }) => {
      const bad = idCheck('bridge_queue_promote', id, confirm);
      if (bad) return fail('bridge_queue_promote', bad);
      return sendQueueCommand('bridge_queue_promote', { name: 'queue.promote', args: { repo, id, confirm }, text: `queue.promote ${repo} ${id}`, session, waitSeconds: wait_seconds });
    }
  );

  server.tool(
    'bridge_queue_prioritize',
    'Put [priority] on an open item so the next fire on its repo takes it first, or take it off with off: true (the box\'s queue.prioritize). Say the id twice.',
    { repo: z.string(), id: z.string(), confirm: z.string(), off: z.boolean().optional(), session: SESSION_ARG, wait_seconds: WAIT },
    async ({ repo, id, confirm, off, session, wait_seconds = 20 }) => {
      const bad = idCheck('bridge_queue_prioritize', id, confirm);
      if (bad) return fail('bridge_queue_prioritize', bad);
      return sendQueueCommand('bridge_queue_prioritize', { name: 'queue.prioritize', args: { repo, id, confirm, ...(off ? { off: true } : {}) }, text: `queue.prioritize ${repo} ${id}${off ? ' off' : ''}`, session, waitSeconds: wait_seconds });
    }
  );

  server.tool(
    'bridge_queue_demote',
    'Veto an item: mark it needs-human where it sits, so the routine will not take it until a person releases it (the box\'s queue.demote). Say the id twice.',
    { repo: z.string(), id: z.string(), confirm: z.string(), session: SESSION_ARG, wait_seconds: WAIT },
    async ({ repo, id, confirm, session, wait_seconds = 20 }) => {
      const bad = idCheck('bridge_queue_demote', id, confirm);
      if (bad) return fail('bridge_queue_demote', bad);
      return sendQueueCommand('bridge_queue_demote', { name: 'queue.demote', args: { repo, id, confirm }, text: `queue.demote ${repo} ${id}`, session, waitSeconds: wait_seconds });
    }
  );

  server.tool(
    'bridge_queue_ack',
    'Ack merged items as reviewed (the box\'s queue.ack): exact ids, which may span repos, or a repo alone to ack its whole unreviewed backlog.',
    {
      repo: z.string().optional().describe('With no items: ack this repo\'s whole unreviewed backlog'),
      items: z.array(z.string()).max(ACK_ITEMS_MAX).optional().describe('Exact ids, e.g. ["PLB-219"]'),
      session: SESSION_ARG, wait_seconds: WAIT,
    },
    async ({ repo, items = [], session, wait_seconds = 20 }) => {
      if (!repo && !items.length) return fail('bridge_queue_ack', 'queue.ack needs a repo (its whole unreviewed backlog) or items (exact ids)');
      const bad = items.filter((id) => !ITEM_ID_RE.test(id));
      if (bad.length) return fail('bridge_queue_ack', `item ids look like PLB-219 (got ${bad.slice(0, 5).map((b) => JSON.stringify(b)).join(', ')})`);
      const args = { ...(repo ? { repo } : {}), ...(items.length ? { items } : {}) };
      return sendQueueCommand('bridge_queue_ack', { name: 'queue.ack', args, text: `queue.ack ${repo ?? ''} ${items.join(' ')}`.trim(), session, waitSeconds: wait_seconds });
    }
  );

  server.tool(
    'bridge_wait_reply',
    'Wait for the box\'s answer to one message you sent (bridge_send or a bridge_queue_* tool), by its id. Returns the ⏳ progress lines so far and the answer once it lands; done: false means call again. Reads only that message\'s replies, not the whole inbox.',
    { id: z.string().describe('The id bridge_send or a queue tool returned'), wait_seconds: z.number().int().min(0).max(MAX_WAIT_S).optional().describe('Default 25') },
    async ({ id, wait_seconds = MAX_WAIT_S }) => {
      const workspaceId = await mcpWorkspaceId();
      if (!mongoose.isValidObjectId(id)) return fail('bridge_wait_reply', `not a message id: ${id}`);
      const m = await BridgeMessage.findOne({ _id: id, workspaceId }).lean();
      if (!m) return fail('bridge_wait_reply', `no message ${id}`);
      return json(await replyView(workspaceId, m, wait_seconds));
    }
  );

  server.tool(
    'bridge_item_status',
    'ANSWER FROM HERE FIRST. Has the routine started on these items? One line per id: running now (phase, minutes in), done (merge sha), blocked (why), claimed, queued (place in line), waiting (on a dependency or a date), needs-human, proposed (needs a promote), or unknown (filed after the box last read the queue). With the next fire, the last fire\'s reasons and how fresh the answer is.',
    {
      repo: z.string(),
      items: z.array(z.string()).min(1).max(50).describe('Item ids, e.g. ["PLB-220", "PLB-221"]'),
    },
    async ({ repo, items }) => {
      const workspaceId = await mcpWorkspaceId();
      const now = new Date();
      const [docs, repoDoc, live] = await Promise.all([
        RoutineItem.find({ workspaceId, repo, itemId: { $in: items } }).lean(),
        RoutineRepo.findOne({ workspaceId, repo }).lean(),
        loadLive(workspaceId),
      ]);
      const byId = new Map(docs.map((d) => [d.itemId, d]));
      // When the box last read this repo's queue: its live view's check time, or the last sync that changed something.
      const checkedAt = live?.checked?.[repo] ?? repoDoc?.syncedAt ?? null;
      const last = lastFireFor(live?.fires, repo);
      const pending = (live?.pendingEdits ?? []).filter((e) => e.repo === repo);
      return json({
        repo,
        known_repo: Boolean(repoDoc),
        queue_checked_at: checkedAt ? new Date(checkedAt).toISOString() : null,
        live: freshness(live, now),
        next_fire: nextFireView(live, now),
        last_fire: last ? fireView(last) : null,
        // An add made while a fire held the repo is here, with no id until the fire ends.
        pending_edits: pending.map(pendingEditView),
        items: items.map((id) => itemStatus({ repo, itemId: id, doc: byId.get(id) ?? null, running: live?.running ?? [], checkedAt, pendingEdits: pending.filter((e) => e.id === id), now })),
      });
    }
  );

  return server;
}

export const BRIDGE_TOOLS = ['bridge_send', 'bridge_poll', 'bridge_ack', 'bridge_announce', 'bridge_status', 'bridge_history', 'bridge_sync_routine', 'bridge_kb_status', 'bridge_kb_items', 'bridge_kb_item', 'bridge_sync_live', 'bridge_routine_now', 'bridge_routine_runs', 'bridge_item_status', 'bridge_queue_add', 'bridge_queue_promote', 'bridge_queue_prioritize', 'bridge_queue_demote', 'bridge_queue_ack', 'bridge_wait_reply'];

// ─── Transport (stateless) ───────────────────────────────────────────────────
//
// No sessions. Each POST gets a fresh McpServer on a fresh transport in the SDK's stateless mode
// (sessionIdGenerator: undefined): no session id is issued, none is validated, and the pair is
// closed when the response ends. /mcp keeps its in-memory session map; here that map was the
// incident: sessions live in one process's memory, every Railway deploy empties it, and on
// 2026-09-22 a claude.ai chat mid-conversation was stranded with "invalid session ID" until it gave
// up. A stateless server has nothing to forget. The cost is one server construction per request —
// tool registration is in-process and every tool hits the database anyway — which is nothing next
// to a long-poll that holds the request for 25 s.
//
// A client that still sends an mcp-session-id (an old session, a stateful-minded SDK) is served all
// the same; the header is ignored.

router.post(MCP_PATH, async (req, res) => {
  // A client still carrying an mcp-session-id is served (the header is
  // ignored), but it is recorded: a chat that keeps presenting a session id
  // here is a client built against the old stateful endpoint, and knowing that
  // from the logs is the difference between "the server lost the session" and
  // "the client never needed one". Not a failure, so `normal` rather than
  // `light`.
  if (req.headers['mcp-session-id']) {
    log('normal', mcpLogRecord({
      event: 'bridge_session_header_ignored', endpoint: MCP_PATH, req, status: 200,
      reason: 'stateless_server_mismatch',
      source: 'this endpoint is stateless (sessionIdGenerator: undefined); it issues and validates no session id, so the header was ignored and the request served',
    }));
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const server = createBridgeServer(req);
  res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) {
      return refuseMcp(req, res, {
        endpoint: MCP_PATH, reason: 'internal_error', log,
        source: `the transport threw while handling the request: ${err.message}`,
      });
    }
    // Already streaming: the client gets whatever the transport managed to
    // write, so the record is all that is left.
    log('light', mcpLogRecord({
      event: 'mcp_request_refused', endpoint: MCP_PATH, req, status: res.statusCode,
      reason: 'internal_error', source: `the transport threw after the response had begun: ${err.message}`,
    }));
  }
});

// Stateless: no standalone SSE stream to open, and nothing to delete — but a client closing what it
// believes is a session must not see an error.
router.get(MCP_PATH, (req, res) => refuseMcp(req, res, {
  endpoint: MCP_PATH, reason: 'method_not_allowed', log, headers: { Allow: 'POST, DELETE' },
  source: 'GET on a stateless endpoint: there is no standalone SSE stream to open',
}));
router.delete(MCP_PATH, (req, res) => res.status(204).send());

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export default router;
