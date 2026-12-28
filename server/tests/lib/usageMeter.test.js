/**
 * The AI allowance is one pot per ACCOUNT, not one per workspace (KOL-132).
 *
 * `aiBudget` used to be a field on `Workspace` with a schema default of
 * `AI_TRIAL_GRANT_MICROS`, and for as long as `POST /auth/register` was the
 * only thing in the product that had ever created a workspace that was a
 * perfectly good way to say "one allowance per account": every account had
 * exactly one workspace, for life, and the signup ceiling (KOL-050, KOL-081)
 * bounded how many of those an address could mint.
 *
 * `POST /workspaces` (KOL-123) ended that silently. It is an authenticated
 * create loop capped at `WORKSPACE_MAX_PER_OWNER` (10), the cap was reasoned
 * about as the cost of a template *seed*, and nothing in it zeroed the pot — so
 * any logged-in user could mint ten full allowances with ten cheap
 * `template: null` creates and spend ten times the real provider money the
 * trial exists to cap. That is the thing this file is here to keep closed, and
 * it is stated below in the shape it actually mattered in: not "the field is
 * absent" but **ten workspaces still read one $3.50**.
 *
 * No per-workspace pot can be made safe, which is why the fix was a move and
 * not a guard: whatever a new workspace is granted, a user may have ten of it,
 * and copying the owner's *remaining* balance into each new workspace
 * multiplies it just as well. So it lives on `User`, the one document an
 * account has exactly one of, and `lib/usageMeter.js` does an `ownerId` hop so
 * that every call site still passes the `workspaceId` a request actually has.
 *
 * What is asserted here, beyond the pooling:
 *
 *   - **The owner pays, not the caller.** A collaborator invited into someone
 *     else's workspace (KOL-124) spends the owner's allowance — charging the
 *     caller would hand anybody who accepts ten invitations ten allowances,
 *     the same hole wearing a different hat.
 *   - **A missing grant reads as the trial, not as zero.** Two real documents
 *     have `aiBudget` with no `grantedMicros` in it: an account registered
 *     before this change, and any account whose subdocument was created by
 *     `recordSpend`'s `$inc`. Both are read with `.lean()`, which does not
 *     apply schema defaults, so reading a missing grant as zero would lock
 *     every existing account out of the product the moment this shipped.
 *   - **An unresolvable account reads as exhausted.** No workspace, no
 *     `ownerId`, or a deleted owner — all refuse, none spend.
 *   - **The generation lock is per account too**, because the pot is. A lock
 *     held per workspace caps the overshoot at one run per workspace, which
 *     against a shared pot is ten runs for a user with ten workspaces.
 *   - **Charges are atomic.** `$inc`, so concurrent calls cannot lose spend
 *     against each other.
 *   - **There are two pots, and they are separate money (KOL-018).** Cloud
 *     spend and self-hosted spend are metered into different fields and
 *     refused independently: a used-up trial must not close a box the
 *     operator already owns and is already paying to idle, and a self-hosted
 *     lane must not become a way to spend the cloud pot twice. The lane is
 *     read from the provider's own rate class, never from a request.
 *
 * Falsification: make `laneFor` answer `cloud` for `steadfast` and the
 * post-trial cases below report an exhausted self-hosted lane; charge both
 * lanes to `spentMicros` and the isolation cases double-count; put `aiBudget`
 * back on `Workspace` and the ten-workspace case reports ten allowances; charge `recordSpend` to the acting member instead of
 * `ownerId` and the collaborator case double-grants; drop the
 * `Number.isFinite` fallback in `getAccountBudget` and the two
 * no-stored-grant cases come back exhausted; move the lock back onto the
 * workspace and the second-workspace claim succeeds; swap the `$inc` for a
 * read-then-set and the concurrent-charge total comes up short.
 *
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * TEST_USAGE_LOG_LEVEL = off | light | normal | verbose (default light)
 *   off     — nothing
 *   light   — one line per fixture and per budget read, naming the account the
 *             workspace resolved to (the hop is the thing that can break)
 *   normal  — light, plus every charge and lock claim
 *   verbose — normal, plus the stored aiBudget after each write
 */

import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import * as db from '../helpers/db.js';

// Set before the models are imported, and read per call by `trialGrantMicros()`
// in both the schema default and usageMeter's fallback. A distinctive number,
// so an assertion cannot pass against the $3.50 literal by coincidence.
const TRIAL = 1_000_000;
process.env.AI_TRIAL_GRANT_MICROS = String(TRIAL);

// The second pot (KOL-018). A different distinctive number from TRIAL, so a
// test that reads the wrong lane reports the wrong figure rather than passing.
const SELF_HOSTED_GRANT = 400_000;
process.env.AI_SELF_HOSTED_GRANT_MICROS = String(SELF_HOSTED_GRANT);

const { default: User } = await import('../../src/models/User.js');
const { default: Workspace } = await import('../../src/models/Workspace.js');
const {
  getBudget, getBudgets, getAccountBudget, checkBudget, recordSpend,
  ownerOf, reserveGeneration, releaseGeneration,
} = await import('../../src/lib/usageMeter.js');
const { LANE_CLOUD, LANE_SELF_HOSTED } = await import('../../src/config/pricing.js');

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };
function log(level, msg) {
  const active = LEVELS[process.env.TEST_USAGE_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[tests/usageMeter:${level}] ${msg}`);
}

const oid = () => new mongoose.Types.ObjectId();

/** An account. No bcrypt: nothing here verifies a password. */
async function account(email) {
  const user = await User.create({ email, passwordHash: `not-a-hash-${email}` });
  log('light', `account ${user._id} (${email}) granted ${user.aiBudget.grantedMicros} micros (source: User schema default, AI_TRIAL_GRANT_MICROS=${TRIAL})`);
  return user;
}

/** A workspace owned by `user`, exactly as `createWorkspace()` writes one. */
async function workspaceOf(user, name = 'ws') {
  const ws = await Workspace.create({
    name,
    ownerId: user._id,
    members: [{ userId: user._id, role: 'owner' }],
  });
  log('light', `workspace ${ws._id} "${name}" owned by account ${user._id}; stored aiBudget: ${JSON.stringify(ws.toObject().aiBudget ?? null)}`);
  return ws;
}

/** The stored budget subdocument, as the database holds it. */
async function stored(userId) {
  const raw = await User.collection.findOne({ _id: userId }, { projection: { aiBudget: 1 } });
  log('verbose', `stored aiBudget for ${userId}: ${JSON.stringify(raw?.aiBudget ?? null)}`);
  return raw?.aiBudget ?? null;
}

/**
 * One provider per lane. Which pot a charge lands in is decided by the
 * provider alone (`laneFor`), so a test that wants to move a particular pot
 * has to name a provider that bills to it — and naming it here once is what
 * keeps the cases below readable as statements about allowances rather than
 * about provider ids.
 */
const ROUTES = {
  [LANE_CLOUD]:       { provider: 'claude',    model: 'claude-haiku-4-5' }, // $1/$5 per million
  [LANE_SELF_HOSTED]: { provider: 'steadfast', model: 'local' },            // priced from electricity
};

/**
 * A charge of a known size, on a named lane. The token counts are picked to
 * land a recognisable number of micros rather than to be realistic: 100k
 * completion tokens is $0.50 on the cloud route, half of TRIAL.
 */
async function charge(workspaceId, { lane = LANE_CLOUD, promptTokens = 0, completionTokens = 100_000, reason = 'test' } = {}) {
  const result = await recordSpend(workspaceId, { ...ROUTES[lane], promptTokens, completionTokens, reason });
  log('normal', `charged ${result.micros} micros to the ${result.lane} lane of workspace ${workspaceId} (charged: ${result.charged}; asked for ${lane} via ${ROUTES[lane].provider})`);
  return result;
}

before(async () => { await db.connect(); });
beforeEach(async () => { await db.clear(); });
after(async () => { await db.disconnect(); });

describe('where the allowance lives', () => {
  test('a new account holds the trial grant, spent nothing, unlocked', async () => {
    const user = await account('fresh@example.test');
    const budget = await getAccountBudget(user._id, 'this test');

    assert.equal(budget.grantedMicros, TRIAL);
    assert.equal(budget.spentMicros, 0);
    assert.equal(budget.remainingMicros, TRIAL);
    assert.equal(budget.exhausted, false);
    assert.equal((await stored(user._id)).generatingSince, null);
  });

  test('a new workspace is granted nothing of its own', async () => {
    const user = await account('nothing@example.test');
    const ws = await workspaceOf(user);

    const raw = await Workspace.collection.findOne({ _id: ws._id });
    assert.equal(raw.aiBudget, undefined, 'a workspace that carries a pot is a pot that can be minted again');
  });

  test('a forged aiBudget on a create is not stored', async () => {
    // What `POST /workspaces` would be handed by a caller who had read the old
    // schema. Mongoose strips an undeclared path; this asserts it stays
    // undeclared, which is the only reason the route can stop worrying about it.
    const user = await account('forged@example.test');
    const ws = await Workspace.create({
      name: 'forged', ownerId: user._id, members: [{ userId: user._id, role: 'owner' }],
      aiBudget: { grantedMicros: 999_000_000, spentMicros: 0 },
    });

    const raw = await Workspace.collection.findOne({ _id: ws._id });
    assert.equal(raw.aiBudget, undefined);
    assert.equal((await getBudget(ws._id)).grantedMicros, TRIAL, 'the allowance is not the caller\'s to set');
  });
});

describe('one pot, read through any of an account\'s workspaces', () => {
  test('two workspaces of one owner read the same allowance', async () => {
    const user = await account('two@example.test');
    const first = await workspaceOf(user, 'first');
    const second = await workspaceOf(user, 'second');

    const a = await getBudget(first._id);
    const b = await getBudget(second._id);
    assert.deepEqual(a, b);
    assert.equal(a.grantedMicros, TRIAL);
  });

  test('spend through one workspace is spend in the other', async () => {
    const user = await account('shared@example.test');
    const first = await workspaceOf(user, 'first');
    const second = await workspaceOf(user, 'second');

    const { micros } = await charge(first._id);
    assert.ok(micros > 0, 'the fixture must actually cost something');

    const seenFromSecond = await getBudget(second._id);
    assert.equal(seenFromSecond.spentMicros, micros);
    assert.equal(seenFromSecond.remainingMicros, TRIAL - micros);
  });

  test('ten workspaces — the cap — still read one allowance', async () => {
    // The regression, in the units it mattered in. Before KOL-132 this read
    // 10 * TRIAL of grant, which is ~10x the intended paid-provider spend per
    // account for the price of ten cheap `template: null` creates.
    const user = await account('cap@example.test');
    const workspaces = [];
    for (let i = 0; i < 10; i += 1) workspaces.push(await workspaceOf(user, `ws-${i}`));

    const budgets = await Promise.all(workspaces.map(ws => getBudget(ws._id)));
    const totalGranted = budgets.reduce((sum, b) => sum + b.grantedMicros, 0);

    for (const b of budgets) assert.equal(b.grantedMicros, TRIAL);
    assert.equal(
      totalGranted, 10 * TRIAL,
      'ten reads of one pot report it ten times — the sum is only here to name the number that used to be ten DIFFERENT pots'
    );

    // And the pot itself: one grant, in one place, however many workspaces.
    assert.equal((await stored(user._id)).grantedMicros, TRIAL);
    assert.equal(await Workspace.collection.countDocuments({ aiBudget: { $exists: true } }), 0);
  });

  test('exhausting the allowance in one workspace exhausts it in all of them', async () => {
    const user = await account('exhaust@example.test');
    const first = await workspaceOf(user, 'first');
    const second = await workspaceOf(user, 'second');

    await User.updateOne({ _id: user._id }, { $set: { 'aiBudget.spentMicros': TRIAL } });

    for (const ws of [first, second]) {
      const check = await checkBudget(ws._id);
      assert.equal(check.exhausted, true);
      assert.equal(check.allowed, false, 'a new workspace must not be a way around an exhausted allowance');
    }
  });

  test('another account\'s allowance is untouched by this one\'s spend', async () => {
    const mine = await account('mine@example.test');
    const theirs = await account('theirs@example.test');
    const myWs = await workspaceOf(mine, 'mine');
    const theirWs = await workspaceOf(theirs, 'theirs');

    await charge(myWs._id);

    assert.equal((await getBudget(theirWs._id)).spentMicros, 0);
    assert.ok((await getBudget(myWs._id)).spentMicros > 0);
  });
});

describe('who pays', () => {
  test('the owner pays, not the member doing the spending', async () => {
    const owner = await account('owner@example.test');
    const collaborator = await account('collaborator@example.test');
    const ws = await Workspace.create({
      name: 'shared', ownerId: owner._id,
      members: [{ userId: owner._id, role: 'owner' }, { userId: collaborator._id, role: 'editor' }],
    });

    await charge(ws._id, { reason: 'the editor generating' });

    assert.ok((await getAccountBudget(owner._id)).spentMicros > 0, 'the owner agreed to this spend by inviting them');
    assert.equal(
      (await getAccountBudget(collaborator._id)).spentMicros, 0,
      'charging the caller would make ten accepted invitations into ten allowances'
    );
  });

  test('ownerOf names the owning account, and nothing when it cannot', async () => {
    const user = await account('resolve@example.test');
    const ws = await workspaceOf(user);

    assert.equal(String(await ownerOf(ws._id)), String(user._id));
    assert.equal(await ownerOf(oid()), null, 'no such workspace');
  });
});

describe('a missing stored grant reads as the trial', () => {
  test('an account whose aiBudget was created by a charge still has its allowance', async () => {
    // Exactly the document `recordSpend`'s `$inc` leaves behind on an account
    // that predates the field: an `aiBudget` holding `spentMicros` and nothing
    // else. `.lean()` applies no schema default, so reading this as a zero
    // grant would lock the account out of the product on deploy.
    const user = await account('incremented@example.test');
    const ws = await workspaceOf(user);
    await User.collection.updateOne({ _id: user._id }, { $unset: { aiBudget: '' } });
    await User.collection.updateOne({ _id: user._id }, { $inc: { 'aiBudget.spentMicros': 250 } });

    const raw = await stored(user._id);
    assert.equal(raw.grantedMicros, undefined, 'the fixture must actually lack a stored grant');

    const budget = await getBudget(ws._id);
    assert.equal(budget.grantedMicros, TRIAL);
    assert.equal(budget.spentMicros, 250);
    assert.equal(budget.exhausted, false);
    assert.equal((await checkBudget(ws._id)).allowed, true);
  });

  test('an account with no aiBudget at all still has its allowance', async () => {
    const user = await account('pre-field@example.test');
    const ws = await workspaceOf(user);
    await User.collection.updateOne({ _id: user._id }, { $unset: { aiBudget: '' } });

    const budget = await getBudget(ws._id);
    assert.equal(budget.grantedMicros, TRIAL);
    assert.equal(budget.spentMicros, 0);
    assert.equal((await checkBudget(ws._id)).allowed, true);
  });
});

describe('an unresolvable account is exhausted, never unlimited', () => {
  test('a workspace that does not exist', async () => {
    const check = await checkBudget(oid());
    assert.equal(check.grantedMicros, 0);
    assert.equal(check.exhausted, true);
    assert.equal(check.allowed, false);
  });

  test('a workspace whose owner account is gone', async () => {
    const user = await account('deleted@example.test');
    const ws = await workspaceOf(user);
    await User.deleteOne({ _id: user._id });

    const check = await checkBudget(ws._id);
    assert.equal(check.exhausted, true);
    assert.equal(check.allowed, false);
  });

  test('a charge against one is reported unattributed rather than swallowed', async () => {
    const result = await charge(oid());
    assert.ok(result.micros > 0, 'the money was still spent');
    assert.equal(result.charged, false);
    assert.equal(result.unattributed, true);
  });

  test('a free call is not charged and needs no account', async () => {
    const result = await recordSpend(oid(), {
      provider: 'steadfast', model: 'local', promptTokens: 0, completionTokens: 0, reason: 'nothing',
    });
    assert.equal(result.micros, 0);
    assert.equal(result.charged, false);
    assert.equal(result.lane, LANE_SELF_HOSTED, 'a zero charge still reports the lane it would have landed in');
  });
});

describe('charges are atomic', () => {
  test('concurrent charges all land', async () => {
    const user = await account('concurrent@example.test');
    const ws = await workspaceOf(user);

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => charge(ws._id, { completionTokens: 10_000, reason: `parallel ${i}` }))
    );
    const expected = results.reduce((sum, r) => sum + r.micros, 0);

    assert.ok(expected > 0);
    assert.equal(
      (await getBudget(ws._id)).spentMicros, expected,
      'a read-modify-write would lose charges against itself here'
    );
  });
});

describe('checkBudget\'s minimum floor', () => {
  test('refuses a run that certainly costs more than what is left', async () => {
    const user = await account('floor@example.test');
    const ws = await workspaceOf(user);
    await User.updateOne({ _id: user._id }, { $set: { 'aiBudget.spentMicros': TRIAL - 10 } });

    assert.equal((await checkBudget(ws._id, 1_000)).allowed, false, '10 micros left, a 1000-micro floor');
    assert.equal((await checkBudget(ws._id, 0)).allowed, true, 'but it is not exhausted');
  });
});

describe('the generation lock is per account', () => {
  test('a second workspace of the same owner cannot claim it', async () => {
    const user = await account('lock@example.test');
    const first = await workspaceOf(user, 'first');
    const second = await workspaceOf(user, 'second');

    assert.equal(await reserveGeneration(first._id), true);
    assert.equal(
      await reserveGeneration(second._id), false,
      'one run at a time per pot; a per-workspace lock would allow ten overshoots of one allowance'
    );

    await releaseGeneration(second._id);
    assert.equal(await reserveGeneration(first._id), true, 'released from either workspace, since it is one lock');
  });

  test('another account is not blocked by it', async () => {
    const mine = await account('lock-mine@example.test');
    const theirs = await account('lock-theirs@example.test');
    const myWs = await workspaceOf(mine);
    const theirWs = await workspaceOf(theirs);

    assert.equal(await reserveGeneration(myWs._id), true);
    assert.equal(await reserveGeneration(theirWs._id), true);
  });

  test('a lock left behind by a crash goes stale after ten minutes', async () => {
    const user = await account('stale@example.test');
    const ws = await workspaceOf(user);

    await User.updateOne(
      { _id: user._id },
      { $set: { 'aiBudget.generatingSince': new Date(Date.now() - 11 * 60 * 1000) } }
    );
    assert.equal(await reserveGeneration(ws._id), true, 'a crash must not lock an account out permanently');

    // And a fresh one does not.
    assert.equal(await reserveGeneration(ws._id), false);
  });

  test('a workspace with no account cannot claim it', async () => {
    assert.equal(await reserveGeneration(oid()), false);
  });
});

/**
 * KOL-018. Before this, one exhausted pot stopped everything: `checkBudget`
 * read a single `spentMicros` against a single `grantedMicros`, so an account
 * that had used its $3.50 of cloud inference could no longer reach a model
 * running on the operator's own hardware either — inference whose real cost
 * is a fraction of a cent of electricity, on a box that is powered on anyway.
 *
 * The two pots are therefore separate money and are refused separately. What
 * is asserted here is both halves of that: the cloud trial stops closing the
 * self-hosted lane, AND the self-hosted lane does not become a second way to
 * spend the cloud one.
 */
describe('the self-hosted lane is its own allowance', () => {
  test('a new account holds both grants and has spent neither', async () => {
    const user = await account('two-pots@example.test');
    const ws = await workspaceOf(user);

    const lanes = await getBudgets(ws._id);
    assert.equal(lanes[LANE_CLOUD].grantedMicros, TRIAL);
    assert.equal(lanes[LANE_SELF_HOSTED].grantedMicros, SELF_HOSTED_GRANT);
    assert.equal(lanes[LANE_CLOUD].spentMicros, 0);
    assert.equal(lanes[LANE_SELF_HOSTED].spentMicros, 0);
    assert.equal(lanes[LANE_CLOUD].lane, LANE_CLOUD, 'each body says which pot it reports');
    assert.equal(lanes[LANE_SELF_HOSTED].lane, LANE_SELF_HOSTED);
  });

  test('a self-hosted charge moves only the self-hosted pot', async () => {
    const user = await account('local-spend@example.test');
    const ws = await workspaceOf(user);

    const { micros, lane } = await charge(ws._id, { lane: LANE_SELF_HOSTED, completionTokens: 100_000 });
    assert.ok(micros > 0, 'self-hosted is cheap, not free');
    assert.equal(lane, LANE_SELF_HOSTED, 'the lane is reported, and comes from the provider');

    const lanes = await getBudgets(ws._id);
    assert.equal(lanes[LANE_SELF_HOSTED].spentMicros, micros);
    assert.equal(lanes[LANE_CLOUD].spentMicros, 0, 'electricity is not billed to the provider invoice');
    assert.equal((await stored(user._id)).selfHostedSpentMicros, micros, 'and it is a different stored field');
  });

  test('a cloud charge moves only the cloud pot', async () => {
    const user = await account('cloud-spend@example.test');
    const ws = await workspaceOf(user);

    const { micros, lane } = await charge(ws._id);
    assert.equal(lane, LANE_CLOUD);

    const lanes = await getBudgets(ws._id);
    assert.equal(lanes[LANE_CLOUD].spentMicros, micros);
    assert.equal(
      lanes[LANE_SELF_HOSTED].spentMicros, 0,
      'a self-hosted lane that drained on cloud spend would be no fallback at all'
    );
  });

  test('ollama bills to the same pot as steadfast', async () => {
    // The pair is one fact — hardware someone owns, drawing power while it
    // answers — and `laneFor` derives it from SELF_HOSTED_PROVIDERS so that a
    // provider added there cannot get the rate without the lane.
    const user = await account('ollama@example.test');
    const ws = await workspaceOf(user);

    const result = await recordSpend(ws._id, {
      provider: 'ollama', model: 'llama3.2:3b', promptTokens: 0, completionTokens: 100_000, reason: 'local',
    });
    assert.equal(result.lane, LANE_SELF_HOSTED);
    assert.equal((await getBudgets(ws._id))[LANE_SELF_HOSTED].spentMicros, result.micros);
  });

  test('an exhausted trial no longer blocks a self-hosted run — the whole item', async () => {
    const user = await account('post-trial@example.test');
    const ws = await workspaceOf(user);
    await User.updateOne({ _id: user._id }, { $set: { 'aiBudget.spentMicros': TRIAL } });

    const cloud = await checkBudget(ws._id);
    assert.equal(cloud.exhausted, true);
    assert.equal(cloud.allowed, false, 'the paid providers are still closed, which is what the trial is for');

    const local = await checkBudget(ws._id, 0, 'steadfast');
    assert.equal(local.lane, LANE_SELF_HOSTED);
    assert.equal(local.exhausted, false);
    assert.equal(local.allowed, true, 'the operator\'s own box is not billed to the trial');
    assert.equal(local.remainingMicros, SELF_HOSTED_GRANT);
  });

  test('an exhausted self-hosted lane is refused on its own, and leaves the trial alone', async () => {
    const user = await account('local-exhausted@example.test');
    const ws = await workspaceOf(user);
    await User.updateOne({ _id: user._id }, { $set: { 'aiBudget.selfHostedSpentMicros': SELF_HOSTED_GRANT } });

    const local = await checkBudget(ws._id, 0, 'ollama');
    assert.equal(local.allowed, false, 'bounded, because registration is open and the GPU is the operator\'s');
    assert.equal((await checkBudget(ws._id)).allowed, true, 'and the trial is untouched by it');
  });

  test('a refusal reports both lanes, so the caller can say what is still open', async () => {
    const user = await account('both-lanes@example.test');
    const ws = await workspaceOf(user);
    await User.updateOne({ _id: user._id }, { $set: { 'aiBudget.spentMicros': TRIAL } });

    const check = await checkBudget(ws._id, 15_000);
    assert.equal(check.allowed, false);
    assert.equal(check.lanes[LANE_CLOUD].exhausted, true);
    assert.equal(check.lanes[LANE_SELF_HOSTED].remainingMicros, SELF_HOSTED_GRANT);
  });

  test('an unknown provider is gated on the cloud lane, never on the cheap one', async () => {
    // The conservative direction, and the same one `FALLBACK_PRICE` takes: a
    // provider nobody listed is assumed to cost real money.
    const user = await account('unknown-provider@example.test');
    const ws = await workspaceOf(user);
    await User.updateOne({ _id: user._id }, { $set: { 'aiBudget.spentMicros': TRIAL } });

    assert.equal((await checkBudget(ws._id, 0, 'some-new-gateway')).allowed, false);
    assert.equal((await checkBudget(ws._id, 0, undefined)).lane, LANE_CLOUD, 'and so is a caller that names none');
  });

  test('the floor is read against the lane it was asked about', async () => {
    const user = await account('lane-floor@example.test');
    const ws = await workspaceOf(user);
    await User.updateOne({ _id: user._id }, {
      $set: { 'aiBudget.spentMicros': TRIAL - 10, 'aiBudget.selfHostedSpentMicros': 0 },
    });

    assert.equal((await checkBudget(ws._id, 1_000)).allowed, false, '10 micros of trial left');
    assert.equal((await checkBudget(ws._id, 1_000, 'steadfast')).allowed, true, 'but a full self-hosted pot');
  });

  test('an account from before the field reads the configured grant, not zero', async () => {
    // Every account that exists when this ships. The fallback in
    // getAccountBudgets is the migration: backfilling a grant instead would
    // freeze it at today's number and ignore AI_SELF_HOSTED_GRANT_MICROS ever
    // after.
    const user = await account('pre-lane@example.test');
    const ws = await workspaceOf(user);
    await User.collection.updateOne({ _id: user._id }, {
      $unset: { 'aiBudget.selfHostedGrantedMicros': '', 'aiBudget.selfHostedSpentMicros': '' },
    });

    const raw = await stored(user._id);
    assert.equal(raw.selfHostedGrantedMicros, undefined, 'the fixture must actually lack the field');

    const lanes = await getBudgets(ws._id);
    assert.equal(lanes[LANE_SELF_HOSTED].grantedMicros, SELF_HOSTED_GRANT);
    assert.equal(lanes[LANE_SELF_HOSTED].spentMicros, 0);
    assert.equal((await checkBudget(ws._id, 0, 'steadfast')).allowed, true);
  });

  test('an unresolvable account is exhausted in BOTH lanes', async () => {
    const lanes = await getBudgets(oid());
    for (const lane of [LANE_CLOUD, LANE_SELF_HOSTED]) {
      assert.equal(lanes[lane].grantedMicros, 0, `${lane} must not read as unlimited`);
      assert.equal(lanes[lane].exhausted, true);
    }
    assert.equal((await checkBudget(oid(), 0, 'steadfast')).allowed, false);
  });

  test('the two pots are per account, like the one they came from', async () => {
    const mine = await account('local-mine@example.test');
    const theirs = await account('local-theirs@example.test');
    const myWs = await workspaceOf(mine);
    const theirWs = await workspaceOf(theirs);

    await charge(myWs._id, { lane: LANE_SELF_HOSTED });

    assert.ok((await getBudget(myWs._id, LANE_SELF_HOSTED)).spentMicros > 0);
    assert.equal((await getBudget(theirWs._id, LANE_SELF_HOSTED)).spentMicros, 0);
  });

  test('the generation lock is one lock, not one per lane', async () => {
    // The lane split is about money, not about concurrency: the lock also
    // caps how much of a shared GPU one open registration can hold.
    const user = await account('one-lock@example.test');
    const ws = await workspaceOf(user);

    assert.equal(await reserveGeneration(ws._id), true);
    assert.equal(await reserveGeneration(ws._id), false, 'a self-hosted run is still a run');
  });
});
