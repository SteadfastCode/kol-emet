import User from '../models/User.js';
import { getMcpUser } from './mcpUserStore.js';
// The identity the current request authorized as, when it presented a
// per-authorization grant token rather than an env token (KOL-014).
import { currentGrant } from './mcpGrants.js';
// From the middleware that owns them: the ranks and the write floor (/mcp never
// passes through requireWriteRole, but it must refuse on the same rule), and the
// membership lookup and default-workspace rule (/mcp never passes through
// resolveWorkspace, but it must land in the same workspace — KOL-090).
import { ROLE_RANK, WRITE_ROLE, defaultWorkspace, membershipOf, workspacesForUser } from '../middleware/workspace.js';

/**
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * MCP_WORKSPACE_LOG_LEVEL = off | light | normal | verbose (default light).
 * Which workspace a connector landed in is invisible in its answer — the model
 * just sees content — so the light tier records every time the pinned
 * workspace was *not* the one used, and the normal tier records each
 * resolution with the source of both halves (identity and workspace).
 */
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

/** Resolved per call, not at module load, so a test can change it. */
export function mcpWorkspaceLog(level, msg) {
  const active = LEVELS[process.env.MCP_WORKSPACE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[mcp/workspace:${level}] ${msg}`);
}

/**
 * The workspace the MCP connector acts in — that of its associated user.
 *
 * Throws rather than returning null: every tool that calls this scopes its
 * queries on the result, and a silent undefined would widen those queries to
 * the whole collection instead of narrowing them.
 *
 * Shared by /mcp and /bridge/mcp: the bridge deliberately acts as the same
 * user the connector does (one identity, two tokens — see routes/bridge.js).
 *
 * This is the *read* path and carries no role check — reading is what a viewer
 * is for. A write tool calls `mcpWriteWorkspaceId()` below instead.
 */
export async function mcpWorkspaceId() {
  return (await mcpWorkspace()).workspaceId;
}

/**
 * The same lookup, plus the role the membership carries.
 *
 * `members` was already being read to find the workspace, so the role costs
 * nothing extra — and /mcp is the one front door that never passes through
 * `resolveWorkspace`/`requireWriteRole` (routes/mcp.js has its own bearer
 * check), so without this a viewer who authorized the connector would keep
 * full write access to the graph through Claude while the REST API refused
 * them (KOL-103).
 *
 * @returns {Promise<{ workspaceId: import('mongoose').Types.ObjectId, role: string|null, userId: string }>}
 */
export async function mcpWorkspace() {
  const { userId, source } = await mcpIdentity();
  if (!userId) throw new Error('MCP connector not authorized — re-authorize in wiki settings');
  const grant = currentGrant();
  const { workspace, reason } = await workspaceForConnector(userId, grant?.pinnedWorkspaceId ?? null);
  if (!workspace) throw new Error('No workspace for the MCP-associated user');
  const membership = membershipOf(workspace, userId);
  mcpWorkspaceLog('normal', `connector resolved to workspace ${workspace._id} for user ${userId} as ${membership?.role ?? 'no role'} (source: identity from ${source}, workspace from ${reason})`);
  return { workspaceId: workspace._id, role: membership?.role ?? null, userId: String(userId) };
}

/**
 * Who the connector is acting as, and where that came from.
 *
 * Two paths, and the order matters. A request that presented a
 * per-authorization grant token acts as *that grant's* account — the whole
 * point of KOL-014. Only a request that did not (the legacy env tokens,
 * `MCP_BEARER_TOKEN` and `BEARER_TOKEN`, which are one shared secret and
 * cannot name a user) falls back to the global `Settings.mcpUserId`.
 *
 * @returns {Promise<{ userId: string|null, source: string }>}
 */
export async function mcpIdentity() {
  const grant = currentGrant();
  if (grant) {
    return { userId: String(grant.userId), source: `grant ${grant.fingerprint}, minted by POST /oauth/token` };
  }
  const userId = await getMcpUser();
  return {
    userId: userId ? String(userId) : null,
    source: 'the legacy env token, whose identity is the global Settings.mcpUserId',
  };
}

/**
 * The workspace a connector acts in: the one pinned on its grant when that is
 * still a membership, else the user's default.
 *
 * The pin is a *preference*, never a capability — the membership behind it is
 * re-read on every request, and a pin that is no longer one falls back rather
 * than refusing, for the same reason `resolveWorkspace` falls back on a stale
 * session selection: losing access to one workspace must not lock a user out
 * of their own. The default is the shared one (KOL-090): the oldest workspace
 * this user owns, else the oldest they are a member of.
 *
 * @param {string} userId
 * @param {string|import('mongoose').Types.ObjectId|null} pinnedId
 * @returns {Promise<{ workspace: object|null, reason: string }>}
 */
export async function workspaceForConnector(userId, pinnedId = null) {
  const workspaces = await workspacesForUser(userId);
  if (pinnedId) {
    const pinned = workspaces.find(w => String(w._id) === String(pinnedId)) ?? null;
    if (pinned) return { workspace: pinned, reason: `the workspace pinned on the grant (${pinnedId})` };
    mcpWorkspaceLog('light', `workspace ${pinnedId} pinned on this connector's grant is no longer a membership of user ${userId}; falling back to their default rather than refusing (source: workspaceForConnector)`);
  }
  const fallback = defaultWorkspace(workspaces, userId);
  return { workspace: fallback.workspace, reason: `the default — ${fallback.reason}` };
}

/**
 * What a write tool calls instead of `mcpWorkspaceId()`: the workspace, or a
 * thrown refusal naming the role that was read and the one a write needs.
 *
 * Thrown rather than returned, for the same reason `mcpWorkspaceId()` throws on
 * a missing workspace: the SDK turns a throw into a tool result carrying
 * `isError: true` and this message, which is what the model sees and can
 * explain, while a falsy return would widen the caller's query to the whole
 * collection. Fails closed — a membership with no role at all passes nothing.
 */
export async function mcpWriteWorkspaceId() {
  const { workspaceId, role } = await mcpWorkspace();
  if ((ROLE_RANK[role] ?? 0) < ROLE_RANK[WRITE_ROLE]) {
    throw new Error(
      `NOT_WORKSPACE_EDITOR: this connector is authorized as a user whose role in the workspace is ` +
      `${role ?? 'none'}, and ${WRITE_ROLE} is the floor for any write. Reads still work. ` +
      `Ask a workspace owner to raise the role, or re-authorize the connector as a member who may write.`
    );
  }
  return workspaceId;
}

export async function resolveMcpActor() {
  const { userId } = await mcpIdentity();
  if (!userId) return null;
  const user = await User.findById(userId).select('email').lean();
  if (!user) return null;
  return { type: 'mcp', userId, label: `${user.email} via AI` };
}
