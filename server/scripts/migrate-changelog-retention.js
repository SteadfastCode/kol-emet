/**
 * Migration: change-log expiry moves from the collection to the row (KOL-019)
 *
 * `ChangeLog` used to carry `{ createdAt: 1 }` with `expireAfterSeconds` =
 * 30 days — one schedule for every row of every workspace, with no way to
 * exempt a tenant. It now carries `expiresAt` per row and a
 * `{ expiresAt: 1 }` TTL index with `expireAfterSeconds: 0`, and a workspace
 * says how long its rows live through `Workspace.historyRetentionDays` (null
 * = forever). See `src/lib/historyRetention.js` for the decision.
 *
 * Deploying the code does NOT complete that change, which is why this script
 * exists and why it is not run at boot:
 *
 *   1. **Backfill.** Every row written before the deploy has no `expiresAt`.
 *      Left alone it would become immortal the moment the old index goes, for
 *      every workspace including the ones still on the 30-day default. Each
 *      row is stamped `createdAt + its workspace's retention`, computed in the
 *      server from each row's own `createdAt`.
 *   2. **Drop the collection-wide TTL index.** Mongoose's `autoIndex` creates
 *      an index the schema declares; it never drops one the schema stopped
 *      declaring. So `createdAt_1` is still there and still deleting rows at
 *      30 days — including a workspace that has lifted its retention — until
 *      this runs.
 *   3. **Ensure the new index**, in case the API has not started since the
 *      deploy.
 *
 * Safe to re-run: the backfill only touches rows that have no `expiresAt`, and
 * both index steps check before acting.
 *
 * Order matters. The backfill runs FIRST so that no window exists in which
 * rows have neither a collection TTL nor a date of their own — a crash between
 * the steps leaves history kept too long, never deleted too early.
 *
 * Dry-run by default; pass --apply to write.
 *
 * Run: node --env-file=.env scripts/migrate-changelog-retention.js [--apply]
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();

const MONGO_URI = process.env.MONGO_URI;
if (!MONGO_URI) {
  console.error('MONGO_URI not set in environment');
  process.exit(1);
}

const APPLY = process.argv.includes('--apply');

await mongoose.connect(MONGO_URI);
console.log(`Connected to MongoDB${APPLY ? '' : '  (DRY RUN — pass --apply to write)'}\n`);

// Imported after the connection so the models register against it.
const { default: ChangeLog } = await import('../src/models/ChangeLog.js');
const { default: Workspace } = await import('../src/models/Workspace.js');
const {
  DEFAULT_HISTORY_RETENTION_DAYS,
  LEGACY_TTL_INDEX_NAME,
  RETENTION_TTL_INDEX_NAME,
  inspectChangeLogTtl,
  readRetentionDays,
} = await import('../src/lib/historyRetention.js');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/* ─── step 1: backfill expiresAt ─────────────────────────────────────────── */

console.log('--- step 1: rows with no expiresAt ---');

const pending = await ChangeLog.countDocuments({ expiresAt: { $exists: false } });
console.log(`  ${pending} row(s) to stamp`);

if (pending) {
  // Grouped by workspace, because retention is a property of the workspace and
  // each group is one pipeline update rather than one write per row.
  const workspaceIds = await ChangeLog.distinct('workspaceId', { expiresAt: { $exists: false } });
  console.log(`  across ${workspaceIds.length} workspace(s) (including null for pre-tenancy rows)`);

  for (const workspaceId of workspaceIds) {
    const workspace = workspaceId
      ? await Workspace.findById(workspaceId).select('name historyRetentionDays').lean()
      : null;
    // A row whose workspace is gone, or that predates tenancy, gets the
    // default — the same fallback `retentionDaysFor` makes at write time, so
    // an orphan expires rather than accumulating forever.
    const days = workspace ? readRetentionDays(workspace) : DEFAULT_HISTORY_RETENTION_DAYS;
    const reason = workspace
      ? `workspace "${workspace.name}" retention ${days === null ? 'forever' : `${days}d`}`
      : `no workspace → default ${DEFAULT_HISTORY_RETENTION_DAYS}d`;

    const filter = { workspaceId, expiresAt: { $exists: false } };
    const count = await ChangeLog.countDocuments(filter);
    console.log(`  ${String(workspaceId)}: ${count} row(s), ${reason}`);

    if (!APPLY) continue;
    const update = days === null
      ? { $set: { expiresAt: null } }
      : [{ $set: { expiresAt: { $add: ['$createdAt', days * MS_PER_DAY] } } }];
    const res = await ChangeLog.updateMany(filter, update);
    console.log(`    stamped ${res.modifiedCount ?? 0}`);
  }
}

/* ─── step 2 and 3: the indexes ──────────────────────────────────────────── */

console.log('\n--- step 2: the collection-wide TTL index ---');

const before = await inspectChangeLogTtl();
if (!before.ok) {
  console.error(`  could not read the indexes: ${before.error.message}`);
  await mongoose.disconnect();
  process.exit(1);
}

if (!before.legacy) {
  console.log(`  ${LEGACY_TTL_INDEX_NAME} is already gone`);
} else {
  console.log(`  ${before.legacy.name} present, expireAfterSeconds ${before.legacy.expireAfterSeconds}`);
  if (APPLY) {
    await ChangeLog.collection.dropIndex(before.legacy.name);
    console.log(`    dropped ${before.legacy.name}`);
  }
}

console.log('\n--- step 3: the per-document TTL index ---');
if (before.perDocument) {
  console.log(`  ${before.perDocument.name} present, expireAfterSeconds ${before.perDocument.expireAfterSeconds}`);
} else if (APPLY) {
  await ChangeLog.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: RETENTION_TTL_INDEX_NAME });
  console.log(`  created ${RETENTION_TTL_INDEX_NAME}`);
} else {
  console.log(`  ${RETENTION_TTL_INDEX_NAME} missing — would be created`);
}

const after = await inspectChangeLogTtl();
console.log(`\nTTL indexes now: ${after.indexes.filter(ix => ix.expireAfterSeconds !== undefined).map(ix => `${ix.name} (${JSON.stringify(ix.key)}, ${ix.expireAfterSeconds}s)`).join(', ') || '(none)'}`);
console.log(APPLY ? '\nDone.' : '\nDry run complete — nothing was written. Re-run with --apply.');

await mongoose.disconnect();
