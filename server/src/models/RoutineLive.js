import mongoose from 'mongoose';
import Workspace from './Workspace.js';
import { ownerGuard } from '../lib/ownerGuard.js';

/**
 * What the steadfast-ai box's routine is doing right now, as its bridge poller last pushed it
 * (`bridge_sync_live`): the fires holding a repo lock and what each is on, the fires waiting for a
 * slot, the next timer tick, the last few fires and how each ended, and when the box last looked
 * at each repo's queue. One document per (workspace, host), replaced whole on each push.
 *
 * RoutineRepo/RoutineItem say what the queue and ledger hold; this says what is moving. Together
 * they answer "has the routine started on the items I just filed?" without a round trip to the box
 * (2026-12-14: a Plumb session could not tell without asking the bridge and waiting). The box
 * pushes every few minutes and at each claim and fire end, so `syncedAt` is how old the answer is.
 */
const toolSchema = new mongoose.Schema({ name: String, target: String, at: Date }, { _id: false });

const runningSchema = new mongoose.Schema(
  {
    repo: { type: String, required: true },
    runId: { type: String, default: null },
    // preflight | setup | run | reconcile | review: the lock's phase, as the fire last wrote it.
    phase: { type: String, default: null },
    item: { type: String, default: null },
    title: { type: String, default: null },
    attempt: { type: Number, default: null },
    startedAt: { type: Date, default: null },
    heartbeatAt: { type: Date, default: null },
    turns: { type: Number, default: null },
    lastTool: { type: toolSchema, default: null },
    lastText: { type: String, default: null },
  },
  { _id: false }
);

const fireSchema = new mongoose.Schema(
  {
    runId: { type: String, required: true },
    at: { type: Date, default: null },
    // ran | gate-closed | nothing-to-pick | lock-busy | continuation-stopped | claim-failed | ...
    decision: { type: String, default: null },
    picked: { type: String, default: null },
    reasons: { type: [String], default: [] },
    durationMin: { type: Number, default: null },
    manual: { type: Boolean, default: false },
    items: [
      {
        _id: false,
        item: String,
        ok: Boolean,
        settled: Boolean,
        killed: { type: String, default: null },
        minutes: Number,
      },
    ],
  },
  { _id: false }
);

const routineLiveSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null, index: true },
    host: { type: String, required: true },
    syncedAt: { type: Date, required: true },
    running: { type: [runningSchema], default: [] },
    // Fire-now presses waiting at the concurrency cap for a slot.
    waiting: [{ _id: false, id: String, since: Date, reason: String, repo: String, item: String }],
    nextFireAt: { type: Date, default: null },
    fireEveryMin: { type: Number, default: null },
    // Queue edits (add, promote, prioritize...) that arrived while a fire held their repo's lock;
    // the box applies them when the fire lets go. An add here has no item id yet.
    pendingEdits: [{ _id: false, repo: String, action: String, id: String, title: String, at: Date }],
    // Oldest first, as the box's fire log holds them; capped at 50 on the way in.
    fires: { type: [fireSchema], default: [] },
    // repo -> when the box last read that repo's queue and found the knowledge base current. A
    // sync is skipped when nothing changed, so RoutineRepo.syncedAt alone cannot say how fresh it is.
    checked: { type: Map, of: Date, default: {} },
    // The routine's health beside the fires (2026-12-18, for the Steadfast Code admin's Routine
    // page): usage as the last fire read it and whether it could, the gate's verdict and reasons,
    // and the checks. Shape checked on the way in (bridge_sync_live); null from an older box.
    status: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

routineLiveSchema.index({ workspaceId: 1, host: 1 }, { unique: true });

// Account deletion sweeps content by workspaceId once the workspace is gone.
// One inserted after that deletes itself (lib/ownerGuard.js).
routineLiveSchema.plugin(ownerGuard, { path: 'workspaceId', owner: Workspace });

export default mongoose.model('RoutineLive', routineLiveSchema);
