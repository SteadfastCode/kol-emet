import mongoose from 'mongoose';

/**
 * One connector authorization: the token a single `POST /authorize` →
 * `POST /oauth/token` exchange produced, and the identity it acts as.
 *
 * Replaces the single global `Settings.mcpUserId` for every token minted from
 * here on (KOL-014). That field was a single-tenant assumption wearing an
 * OAuth flow: `POST /authorize` overwrote it and `/oauth/token` handed every
 * connector the same `MCP_BEARER_TOKEN`, so the second user to authorize the
 * Claude.ai connector re-pointed *everyone's* MCP traffic at their own
 * workspace. Two accounts cannot share one row, so the identity has to live
 * with the credential rather than beside it.
 *
 * The token itself is never stored. `tokenHash` is SHA-256 of the opaque
 * string the client holds, so a database dump is not a set of live connector
 * credentials — the same reasoning `User.passwordHash` follows, minus the
 * work factor, because a 256-bit random token has no guessable preimage to
 * protect against.
 *
 * `pinnedWorkspaceId` is the workspace the authorizing user was acting in, pinned at
 * approval time so a connector does not silently move when the user's
 * memberships change. It is a *preference*, not a capability: every request
 * re-reads the membership behind it (lib/mcpWorkspace.js) and falls back to
 * the user's default workspace when it is no longer one, exactly as
 * `resolveWorkspace` does with a stale session selection.
 *
 * Revocation is a timestamp rather than a delete, so "this connector was cut
 * off, and when" survives in the record.
 */
const mcpGrantSchema = new mongoose.Schema(
  {
    // SHA-256 (hex) of the opaque token. Unique, and the only lookup key.
    tokenHash:   { type: String, required: true, unique: true, index: true },
    // The first 8 hex of that digest, repeated as a plain field so a log line
    // can name *which* grant without the log becoming a lookup table of hashes.
    fingerprint: { type: String, required: true },
    userId:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Named `pinnedWorkspaceId`, not `workspaceId`, on purpose: a grant is a
    // *user's* credential, not a workspace's document. A plain `workspaceId`
    // would enrol it in WORKSPACE_SCOPED_MODELS (lib/accountDeleter.js) and
    // deleting a workspace would delete the connector that happened to point
    // at it, when the right behaviour is for that connector to fall back to
    // its owner's default workspace.
    pinnedWorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null },
    // What the client called itself at /authorize. Display only — an OAuth
    // client_id here is self-asserted and is never trusted for a decision.
    clientId:    { type: String, default: null },
    // 'mcp' today; the bridge keeps its own env token (routes/bridge.js).
    audience:    { type: String, enum: ['mcp'], default: 'mcp' },
    lastUsedAt:  { type: Date, default: null },
    revokedAt:   { type: Date, default: null },
  },
  { timestamps: true }
);

export default mongoose.model('McpGrant', mcpGrantSchema);
