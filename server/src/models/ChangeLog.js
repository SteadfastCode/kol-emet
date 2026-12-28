/**
 * The audit trail behind history, rollback and `GET /activity`.
 *
 * ─── Expiry is per row, not per collection (KOL-019) ────────────────────────
 *
 * This collection used to carry `{ createdAt: 1 }` with `expireAfterSeconds` =
 * 30 days, which expired every row of every workspace on one schedule. The
 * Decision Log's git-native entry says history cannot expire once versioning is
 * the product, and a collection-wide TTL has no way to exempt one tenant.
 *
 * So each row now carries its own `expiresAt`, the TTL index is
 * `{ expiresAt: 1 }` with `expireAfterSeconds: 0`, and a row whose `expiresAt`
 * is null is never collected — MongoDB's TTL monitor skips a document whose
 * indexed field is not a date. The date is stamped from the row's workspace's
 * `historyRetentionDays` by the hook below, so a writer cannot forget it.
 *
 * `lib/historyRetention.js` holds the policy, the alternatives weighed, and the
 * one thing this file cannot do: the live deployment still has the old index
 * until `scripts/migrate-changelog-retention.js` drops it.
 */

import mongoose from 'mongoose';
import Workspace from './Workspace.js';
import { ownerGuard } from '../lib/ownerGuard.js';
import {
  RETENTION_TTL_INDEX_NAME,
  expiresAtFrom,
  historyLog,
  retentionDaysFor,
} from '../lib/historyRetention.js';

const changeLogSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null, index: true },
    entityId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Entity', required: true, index: true },
    entityTitle: { type: String, required: true },
    changeType: { type: String, enum: ['created', 'updated', 'deleted'], required: true },
    actorId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    actorType:  { type: String, enum: ['user', 'mcp', 'generator'], required: true },
    // Set when a write came from an accepted draft, so a generated change is
    // traceable back to the draft and item a human approved.
    origin: {
      kind:       { type: String, enum: ['draft'], default: null },
      draftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Draft', default: null },
      itemId:     { type: mongoose.Schema.Types.ObjectId, default: null },
      producer:   { type: String, default: null },
    },
    actorLabel: { type: String, required: true },
    changes: {
      fieldsChanged: [String],
      blocksAdded:   [{ type: { type: String }, order: Number }],
      blocksUpdated: [{ type: { type: String }, order: Number }],
      blocksDeleted: [{ type: { type: String }, order: Number }],
    },
    snapshot:   { type: mongoose.Schema.Types.Mixed, default: null },
    createdAt:  { type: Date, default: Date.now },
    /**
     * When this row is deleted by the TTL monitor, or null to keep it forever.
     *
     * **No `default`.** The absence of the field is what the hook below reads
     * as "nobody said", and an explicit null is a caller saying "never" — a
     * default of null would make those two the same value and the hook would
     * have to guess which it was looking at.
     */
    expiresAt:  { type: Date },
  },
  { timestamps: false }
);

/**
 * Per-document expiry: a row goes when its own `expiresAt` passes, and a row
 * whose `expiresAt` is null stays. `expireAfterSeconds: 0` is what makes the
 * stored date the deadline rather than an offset from it.
 */
changeLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: RETENTION_TTL_INDEX_NAME });

/**
 * Stamps `expiresAt` from the row's workspace's retention.
 *
 * On the schema rather than in `lib/changeLogger.js` so that every writer gets
 * it — the three loggers today, and whatever writes the next kind of row. A
 * row written without it would be a row that never expires, which is the
 * failure that costs storage silently rather than loudly.
 *
 * `validate` rather than `save`, because `insertMany` runs validation but not
 * save middleware, and a bulk insert of audit rows must not be the one path
 * that skips the policy.
 *
 * A value the caller set — a Date, or null for "keep this forever" — is left
 * exactly as given: `undefined` is the only state this fills in.
 */
changeLogSchema.pre('validate', async function stampExpiry() {
  if (this.expiresAt !== undefined) {
    historyLog('normal', `change-log row for entity ${this.entityId} keeps the expiry it was given: ${this.expiresAt === null ? 'never' : this.expiresAt.toISOString?.() ?? this.expiresAt} (source: the caller, not the workspace's retention)`);
    return;
  }
  const source = `ChangeLog ${this.changeType} row for entity ${this.entityId}`;
  const days = await retentionDaysFor(this.workspaceId, source);
  this.expiresAt = expiresAtFrom(this.createdAt ?? new Date(), days);
  historyLog('verbose', `stamped ${source} expiresAt ${this.expiresAt?.toISOString() ?? 'null'} (source: workspace ${this.workspaceId ?? 'none'} retention ${days === null ? 'forever' : `${days}d`})`);
});

// Account deletion sweeps content by workspaceId once the workspace is gone.
// One inserted after that deletes itself (lib/ownerGuard.js).
changeLogSchema.plugin(ownerGuard, { path: 'workspaceId', owner: Workspace });

export default mongoose.model('ChangeLog', changeLogSchema);
