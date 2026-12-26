/**
 * Token pricing, in micro-dollars (millionths) per token.
 *
 * Integers throughout: budgets are compared and decremented on every AI call,
 * and floating-point cents drift.
 *
 * Self-hosted models are cheap but NOT free — a box running them burns
 * electricity, so they have their own derived rate (see SELF_HOSTED_PRICE) and
 * do draw down an allowance: their OWN one since KOL-018 (see `laneFor` and
 * `selfHostedGrantMicros`), so an exhausted cloud trial no longer closes the
 * local box with it. Anything not listed falls back to a
 * DELIBERATELY CONSERVATIVE rate:
 * over-charging a budget is recoverable, silently under-metering an unknown
 * model is not.
 */

const MICROS = 1_000_000;

/**
 * Prices are $/million tokens. Stored as-is and converted at call time so the
 * table stays readable against published pricing pages.
 */
export const MODEL_PRICES = {
  // Anthropic first-party rates (also what OpenRouter charges, plus a margin).
  'claude-opus-5':              { in: 5,  out: 25 },
  'claude-opus-4-8':            { in: 5,  out: 25 },
  'claude-sonnet-5':            { in: 3,  out: 15 },
  'claude-sonnet-4-6':          { in: 3,  out: 15 },
  'claude-haiku-4-5':           { in: 1,  out: 5  },
  'anthropic/claude-opus-4.7':  { in: 5,  out: 25 },
  'anthropic/claude-sonnet-4.6': { in: 3, out: 15 },
};

/**
 * Applied when a model is not in the table. Set at Opus tier on purpose: an
 * unpriced model should cost a user MORE budget than it really does, never
 * less, so an unmetered provider can never quietly drain real money.
 */
export const FALLBACK_PRICE = { in: 5, out: 25 };

/**
 * Self-hosted inference on the steadfast-ai box. Not free — it burns
 * electricity — but roughly 85x cheaper on input and 19x on output than Sonnet.
 *
 * Derived from a measured run rather than picked: 1,997 in + 898 out took 54.8s
 * on the GTX 1080 Ti. Prompt processing runs ~400 tok/s and generation ~18
 * tok/s, so ~5s of that was prompt and ~50s was generation — which is why
 * output is priced ~22x input here, a far steeper ratio than a cloud provider's.
 * At ~300W for the whole box (250W GPU limit plus the rest) and $0.17/kWh, the
 * run cost about $0.0008.
 *
 * Both assumptions are worth revisiting: STEADFAST_WATTS if the box's real draw
 * differs, STEADFAST_KWH_RATE for the actual tariff. Changing either only
 * affects how fast a self-hosted run draws down an allowance. The two
 * variables keep their STEADFAST_ names although the rate now covers every
 * self-hosted provider: they are already set in deployments, and renaming an
 * environment variable silently resets the value it carries to the default.
 */
const WATTS = Number(process.env.STEADFAST_WATTS ?? 300);
const KWH_RATE = Number(process.env.STEADFAST_KWH_RATE ?? 0.17);
const BASELINE = { watts: 300, kwhRate: 0.17, in: 0.035, out: 0.786 };
const scale = (WATTS / BASELINE.watts) * (KWH_RATE / BASELINE.kwhRate);

export const SELF_HOSTED_PRICE = {
  in:  BASELINE.in * scale,
  out: BASELINE.out * scale,
};

/**
 * Providers whose inference we host ourselves. Cheap, but not free.
 *
 * `ollama` joined `steadfast` with KOL-125 — a model server running beside the
 * API is the same transaction as the one on the tailnet: hardware someone owns,
 * drawing power while it answers. Charging it zero would be a *pricing*
 * decision about a particular deployment, and the one place to make that is
 * `FREE_PROVIDERS` below, deliberately, rather than by leaving a provider out
 * of this set and having it fall through to the cloud fallback rate instead —
 * which is what an unlisted provider gets, and is 140x the self-hosted input
 * rate.
 */
export const SELF_HOSTED_PROVIDERS = new Set(['steadfast', 'ollama']);

/**
 * Providers that cost nothing at all. Empty by design — self-hosted moved to
 * its own rate once electricity was accounted for, and then (KOL-018) to its
 * own allowance, which is what a post-trial fallback needed rather than a zero
 * price. Kept as a concept because a genuinely free tier — a sponsored model,
 * a provider whose bill somebody else pays — would slot in here.
 */
export const FREE_PROVIDERS = new Set();

/**
 * The two allowances a charge can land in. Spend is metered into one of them
 * and never both, and each is refused on its own — which is the whole of
 * KOL-018: a used-up *cloud* trial no longer stops a run on hardware the
 * operator already owns.
 *
 * Strings rather than booleans because they are also the `aiBudget` field
 * prefix (`lib/usageMeter.js`) and the key the API answers with, and three
 * spellings of the same distinction is how one of them drifts.
 */
export const LANE_CLOUD = 'cloud';
export const LANE_SELF_HOSTED = 'selfHosted';

/**
 * Which allowance a provider's spend is charged to.
 *
 * Derived from `SELF_HOSTED_PROVIDERS` rather than listed again, so a provider
 * added there gets the lane with the rate — the pair is one fact (hardware
 * someone owns, drawing power while it answers) and splitting it across two
 * literals is how a provider ends up priced at electricity and billed to the
 * cloud pot.
 *
 * A `FREE_PROVIDERS` entry answers `cloud`, which costs it nothing: a free
 * provider's `costMicros` is 0, so it draws no pot down whichever one it names.
 */
export function laneFor(provider) {
  return SELF_HOSTED_PROVIDERS.has(provider) ? LANE_SELF_HOSTED : LANE_CLOUD;
}

/**
 * @returns {number} cost in micro-dollars (1_000_000 = $1.00)
 */
export function priceFor(provider, model) {
  if (FREE_PROVIDERS.has(provider)) return { in: 0, out: 0 };
  if (SELF_HOSTED_PROVIDERS.has(provider)) return SELF_HOSTED_PRICE;
  return MODEL_PRICES[model] ?? FALLBACK_PRICE;
}

export function costMicros({ provider, model, promptTokens = 0, completionTokens = 0 }) {
  const price = priceFor(provider, model);
  const dollars = (promptTokens / MICROS) * price.in + (completionTokens / MICROS) * price.out;
  // Rounded up, so a sub-micro-dollar call still registers as spend rather than
  // being free by virtue of being small.
  return Math.ceil(dollars * MICROS);
}

/** True when this model's price is a guess rather than a listed rate. */
export function isEstimatedPrice(provider, model) {
  if (FREE_PROVIDERS.has(provider) || SELF_HOSTED_PROVIDERS.has(provider)) return false;
  return !MODEL_PRICES[model];
}

export const formatMicros = (micros) => `$${(micros / MICROS).toFixed(4)}`;

/**
 * The AI allowance an **account** is granted, in micro-dollars.
 *
 * Lives here rather than as a literal in the schema that defaults from it
 * because two things now read it: `User.aiBudget.grantedMicros`'s default, and
 * `lib/usageMeter.js`, which has to read a missing grant as the trial rather
 * than as zero — `$inc`-ing `aiBudget.spentMicros` onto an account registered
 * before KOL-132 creates the subdocument with no `grantedMicros` in it, and a
 * lean read of that must not come back exhausted.
 *
 * **Per account, not per workspace** (KOL-132). A pot held on the `Workspace`
 * is minted again by every create: `POST /workspaces` would hand a logged-in
 * user `WORKSPACE_MAX_PER_OWNER` fresh allowances for the price of ten cheap
 * `template: null` creates. There is no per-workspace arrangement that fixes
 * that — whatever a new workspace is given, it is given ten times — so the pot
 * belongs to the one document an account has exactly one of.
 *
 * Read per call, not at module load, so a deployment (and a test) can set it.
 *
 * @returns {number} micro-dollars; the configured value when it is a
 *   non-negative finite number, else $3.50
 */
export function trialGrantMicros() {
  const configured = Number(process.env.AI_TRIAL_GRANT_MICROS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 3_500_000;
}

/**
 * The **self-hosted** allowance an account is granted, in micro-dollars, held
 * and spent separately from the trial grant above (KOL-018).
 *
 * Separate rather than shared, because the two are different money. The trial
 * caps what an operator's *cloud* provider bill can reach; self-hosted
 * inference is electricity on a box that is already powered on, ~$0.0008 for a
 * measured generation run. Letting a used-up cloud trial close the local box
 * too charges a user for an invoice nobody receives — and a product whose
 * answer to "the trial ran out" is "run a model yourself" has to leave that
 * door open.
 *
 * Bounded rather than unlimited, because registration is open: a free lane
 * with no ceiling is a stranger's workload on the operator's GPU, for as long
 * as they care to send it. $1.00 of electricity is ~1,300 generation runs at
 * `SELF_HOSTED_PRICE` — generous in runs, trivial in dollars, and still a
 * number a ledger can show. An operator who wants it effectively open sets a
 * large one; an operator who wants KOL-018's "stay blocked" sets `0`.
 *
 * Read per call, not at module load, so a deployment (and a test) can set it.
 *
 * @returns {number} micro-dollars; the configured value when it is a
 *   non-negative finite number, else $1.00
 */
export function selfHostedGrantMicros() {
  const configured = Number(process.env.AI_SELF_HOSTED_GRANT_MICROS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1_000_000;
}
