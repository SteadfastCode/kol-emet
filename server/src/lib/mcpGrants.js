import { AsyncLocalStorage } from 'async_hooks';
import { createHash, randomBytes } from 'crypto';
import McpGrant from '../models/McpGrant.js';

/**
 * Per-authorization connector tokens (KOL-014): minting them, resolving one
 * back to the account that authorized it, and carrying that identity down to
 * the MCP tools that run under it.
 *
 * ─── Why an opaque token and not a JWT ───────────────────────────────────────
 * A connector grant has to be revocable the moment its owner says so, and a
 * self-describing token is only revocable by keeping a denylist — which is the
 * same database round-trip as a lookup, minus the ability to see the grant.
 * So the token is 32 random bytes with a recognizable prefix, and the row is
 * the authority.
 *
 * ─── Why a prefix ────────────────────────────────────────────────────────────
 * `kmg_` makes a token recognizable before it is looked up, which buys three
 * things: the env-token comparisons (`MCP_BEARER_TOKEN`, `BEARER_TOKEN`) are
 * unchanged and still constant work, a wrong credential costs no query, and a
 * grant token that leaks into a log or a repository is greppable.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * MCP_GRANT_LOG_LEVEL = off | light | normal | verbose (default light).
 * A grant is minted in one request and used by another process-lifetime later,
 * by a client nobody is watching; when a connector reads the wrong workspace
 * the only question is *which identity it resolved and where that came from*.
 * **No tier prints a token.** A grant is named by its fingerprint — the first
 * 8 hex of SHA-256 of the token — which is enough to follow an issue to its
 * use and not enough to use.
 *   off     — nothing
 *   light   — every grant minted and every grant revoked, naming the account
 *             and the workspace it was bound to and the call that did it; and
 *             every refusal of a presented token, naming why
 *   normal  — light, plus each successful resolution (fingerprint → account)
 *   verbose — normal, plus each lastUsedAt touch and its outcome
 */
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

/** Resolved per call, not at module load, so a test can change it. */
export function grantLog(level, msg) {
  const active = LEVELS[process.env.MCP_GRANT_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[mcp/grant:${level}] ${msg}`);
}

/** Marks a string as one of ours before anything spends a query on it. */
export const GRANT_TOKEN_PREFIX = 'kmg_';

/** Whether `token` is shaped like a grant token at all. */
export const isGrantToken = (token) =>
  typeof token === 'string' && token.startsWith(GRANT_TOKEN_PREFIX) && token.length > GRANT_TOKEN_PREFIX.length;

/** SHA-256 (hex) of a token — what is stored, and what is looked up. */
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

/** How a grant is named in a log line: the first 8 hex of its token's digest. */
export const fingerprintOf = (tokenHash) => String(tokenHash ?? '').slice(0, 8) || 'none';

/**
 * The identity the current request is acting as, carried down to code that has
 * no request in hand.
 *
 * The MCP tools are closures registered once per session on an `McpServer`,
 * and the SDK calls them from inside `transport.handleRequest()`. There is no
 * request parameter to thread, and a module-level "current user" is precisely
 * the bug this item removes — so the router runs each `handleRequest` inside
 * `runWithGrant()` and the tools read `currentGrant()`. An async-local store
 * is per-call-chain, so two concurrent requests from two connectors cannot see
 * each other's identity.
 *
 * Absent a store — the legacy env-token path, the chat relay's own lookup, a
 * script — `currentGrant()` is null and callers fall back to
 * `Settings.mcpUserId`, which is what keeps `MCP_BEARER_TOKEN` working.
 */
const grantContext = new AsyncLocalStorage();

/** Runs `fn` with `grant` as the acting connector identity. */
export function runWithGrant(grant, fn) {
  if (!grant) return fn();
  return grantContext.run({ grant }, fn);
}

/** The grant this call chain is running under, or null. */
export function currentGrant() {
  return grantContext.getStore()?.grant ?? null;
}

/**
 * Mints a grant and returns the one and only copy of its token.
 *
 * @param {object} params
 * @param {string} params.userId       the account that approved it
 * @param {string|null} [params.workspaceId] the workspace to pin (a preference)
 * @param {string|null} [params.clientId]    self-asserted, display only
 * @param {string} [params.source]     what to name in the light-tier line
 * @returns {Promise<{ token: string, grant: object }>}
 */
export async function issueGrant({ userId, workspaceId = null, clientId = null, source = 'unknown' }) {
  const token = `${GRANT_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const tokenHash = hashToken(token);
  const grant = await McpGrant.create({
    tokenHash,
    fingerprint: fingerprintOf(tokenHash),
    userId,
    pinnedWorkspaceId: workspaceId,
    clientId: typeof clientId === 'string' && clientId ? clientId.slice(0, 200) : null,
  });
  grantLog('light', `minted grant ${grant.fingerprint} for user ${userId}, pinned to workspace ${workspaceId ?? 'none (the user default will be resolved per request)'} (source: ${source}, client ${grant.clientId ?? 'unnamed'})`);
  return { token, grant: grant.toObject() };
}

/**
 * The grant a presented bearer token names, or null.
 *
 * Null covers every "not one of ours" case — wrong shape, unknown hash,
 * revoked — because the caller's next move is the same for all three and a
 * distinction in the response would tell a prober which of its guesses was a
 * real-but-revoked token. The log tells them apart.
 *
 * Never throws: a database blip must not turn into a 500 from the middle of an
 * auth comparison, it must be "this token did not resolve", which the caller
 * answers 401 to.
 */
export async function resolveGrant(token, { source = 'unknown' } = {}) {
  if (!isGrantToken(token)) return null;
  const tokenHash = hashToken(token);
  const print = fingerprintOf(tokenHash);

  let grant;
  try {
    grant = await McpGrant.findOne({ tokenHash }).lean();
  } catch (err) {
    grantLog('light', `refused grant ${print}: the lookup failed with "${err.message}" (source: ${source})`);
    return null;
  }
  if (!grant) {
    grantLog('light', `refused grant ${print}: no such grant (source: ${source})`);
    return null;
  }
  if (grant.revokedAt) {
    grantLog('light', `refused grant ${print}: revoked at ${new Date(grant.revokedAt).toISOString()} (source: ${source})`);
    return null;
  }
  grantLog('normal', `resolved grant ${print} → user ${grant.userId}, pinned workspace ${grant.pinnedWorkspaceId ?? 'none'} (source: ${source})`);
  touch(grant);
  return grant;
}

/**
 * How long a grant may go without its `lastUsedAt` being rewritten. A connector
 * polls, and a write per poll would make this collection the busiest one in the
 * deployment for a field nothing reads in a decision.
 */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Records that a grant was used, at most once per `TOUCH_INTERVAL_MS`.
 *
 * Deliberately not awaited by `resolveGrant`: it is bookkeeping for the
 * connector-management UI, and a request must not wait on it or fail with it.
 * Rejections are swallowed into a verbose line for the same reason — an
 * unhandled rejection here would take the process down over a timestamp.
 */
function touch(grant) {
  const last = grant.lastUsedAt ? new Date(grant.lastUsedAt).getTime() : 0;
  if (Date.now() - last < TOUCH_INTERVAL_MS) return;
  McpGrant.updateOne({ _id: grant._id }, { $set: { lastUsedAt: new Date() } })
    .then(() => grantLog('verbose', `touched lastUsedAt on grant ${grant.fingerprint}`))
    .catch(err => grantLog('verbose', `could not touch lastUsedAt on grant ${grant.fingerprint}: ${err.message}`));
}

/** Every live grant an account holds, newest first — the connector list. */
export async function grantsForUser(userId) {
  return await McpGrant.find({ userId, revokedAt: null })
    .select('_id fingerprint pinnedWorkspaceId clientId lastUsedAt createdAt')
    .sort({ createdAt: -1 })
    .lean();
}

/**
 * Cuts off one grant. Scoped by `userId` as well as id, so the route above it
 * cannot be made to revoke another account's connector by guessing an id.
 *
 * @returns {Promise<boolean>} whether a live grant was revoked
 */
export async function revokeGrant(id, userId, { source = 'unknown' } = {}) {
  const res = await McpGrant.updateOne(
    { _id: id, userId, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
  const revoked = (res.modifiedCount ?? 0) > 0;
  grantLog('light', `revoke of grant ${id} for user ${userId} ${revoked ? 'took effect' : 'matched no live grant'} (source: ${source})`);
  return revoked;
}

/**
 * Cuts off every grant an account holds. Called by the account deleter, and by
 * anything that has to make an account's connector access stop at once.
 *
 * @returns {Promise<number>} how many were revoked
 */
export async function revokeGrantsForUser(userId, { source = 'unknown' } = {}) {
  const res = await McpGrant.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
  const count = res.modifiedCount ?? 0;
  if (count) grantLog('light', `revoked ${count} grant(s) held by user ${userId} (source: ${source})`);
  return count;
}
