/**
 * Unit tests for the token pricing table in src/config/pricing.js.
 *
 * This module decides how fast a user's AI allowance drains. It is pure
 * arithmetic over a lookup table, and every value it produces is an integer
 * count of micro-dollars that gets decremented from a budget — so the failures
 * worth defending against are not crashes but quiet wrong answers:
 *
 *   Under-metering is the expensive direction. A model that is not in the
 *   table must fall back to the *most* expensive listed rate, never to zero and
 *   never to something cheap. The comment in the source calls this
 *   "deliberately conservative"; the test below turns that from a comment into
 *   a checked invariant, so adding a pricier model to the table without raising
 *   the fallback fails here rather than showing up on a bill.
 *
 *   Rounding must go up. `costMicros` works in micro-dollars, and a single
 *   token on a cheap model costs a fraction of one. Round to nearest (or
 *   truncate) and a caller can make unlimited one-token requests for free —
 *   the classic way a metered system leaks. Every priced call with at least one
 *   token has to register at least 1 micro of spend.
 *
 *   Self-hosted is cheap but NOT free, and it is priced by *provider*, not by
 *   model name. A request routed to the steadfast box must be billed at the
 *   electricity-derived rate even when the model it names also appears in the
 *   cloud table, or running Sonnet locally would be charged at Anthropic's
 *   rate. `isEstimatedPrice` must likewise report `false` for it: the rate is
 *   derived from a measured run, so the UI should not label it a guess.
 *
 *   Every self-hosted provider is in the set, not just the first one. KOL-125
 *   added `ollama`, and the cost of forgetting is not a crash either: an
 *   unlisted provider falls through to `FALLBACK_PRICE`, so a local model
 *   would be billed at Opus rates — 140x its input rate — and a self-hoster's
 *   allowance would drain on inference that costs them pennies in
 *   electricity. The set is therefore asserted against the provider registry
 *   itself rather than against a copied list.
 *
 * `SELF_HOSTED_PRICE` is derived at module load from `STEADFAST_WATTS` and
 * `STEADFAST_KWH_RATE`. Tests that only care about *which* rate was selected
 * compare against the exported constant rather than hard-coded numbers, so
 * retariffing the box does not break them. The one group that pins the
 * derivation itself re-imports the module with those variables set, using a
 * query string to defeat the ESM module cache.
 *
 * Falsification checks for this suite, all run red against a deliberately
 * broken pricing module:
 *   - Change `Math.ceil` to `Math.round` or `Math.floor` in `costMicros` and
 *     the rounding group fails.
 *   - Return `{ in: 0, out: 0 }` instead of `FALLBACK_PRICE` for an unlisted
 *     model and the unknown-model group fails.
 *   - Reorder `priceFor` so the `MODEL_PRICES` lookup runs before the
 *     `SELF_HOSTED_PROVIDERS` check and the "provider beats model" test fails.
 *   - Add `SELF_HOSTED_PROVIDERS` to the `isEstimatedPrice` truthy path and the
 *     estimation group fails.
 *   - Lower `FALLBACK_PRICE` below any listed rate and the conservatism
 *     invariant fails.
 *   - Change `formatMicros` to `toFixed(2)` and the formatting group fails.
 *
 * Deliberately not covered: `src/lib/usageMeter.js`, which persists and
 * decrements these numbers against a real collection — out of scope for this
 * item, and a database test rather than a unit one.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { PROVIDERS } from '../../src/lib/aiProviders.js';
import {
  MODEL_PRICES,
  FALLBACK_PRICE,
  SELF_HOSTED_PRICE,
  SELF_HOSTED_PROVIDERS,
  FREE_PROVIDERS,
  laneFor,
  LANE_CLOUD,
  LANE_SELF_HOSTED,
  selfHostedGrantMicros,
  priceFor,
  costMicros,
  isEstimatedPrice,
  formatMicros,
} from '../../src/config/pricing.js';

const MICROS = 1_000_000;

/** A model name that must never end up in MODEL_PRICES for these tests to mean anything. */
const UNLISTED_MODEL = 'some-vendor/model-that-does-not-exist-v9';

describe('the price table itself', () => {
  test('the unlisted fixture really is unlisted', () => {
    assert.equal(MODEL_PRICES[UNLISTED_MODEL], undefined);
  });

  test('the fallback is at least as expensive as every listed model', () => {
    // The documented promise is that an unpriced model over-charges rather
    // than under-charges. Adding a costlier model to the table without raising
    // the fallback would silently break that, so it is asserted against the
    // table rather than against a copied constant.
    for (const [model, price] of Object.entries(MODEL_PRICES)) {
      assert.ok(price.in <= FALLBACK_PRICE.in, `${model} input rate ${price.in} exceeds the fallback ${FALLBACK_PRICE.in}`);
      assert.ok(price.out <= FALLBACK_PRICE.out, `${model} output rate ${price.out} exceeds the fallback ${FALLBACK_PRICE.out}`);
    }
  });

  test('no provider is free, and self-hosted is not among the free ones', () => {
    // FREE_PROVIDERS is empty by design — self-hosted moved to its own rate
    // once electricity was accounted for. If something is ever added here it
    // should be a deliberate act, not a drive-by. A deployment where local
    // inference genuinely costs nothing is a pricing decision made HERE, not
    // by leaving a provider out of SELF_HOSTED_PROVIDERS, which charges it
    // the cloud fallback instead.
    assert.equal(FREE_PROVIDERS.size, 0);
    assert.ok(!FREE_PROVIDERS.has('steadfast'));
    assert.ok(!FREE_PROVIDERS.has('ollama'));
    assert.ok(SELF_HOSTED_PROVIDERS.has('steadfast'));
    assert.ok(SELF_HOSTED_PROVIDERS.has('ollama'));
  });

  test('every self-hosted provider in the registry is metered as one', () => {
    // Read off the registry rather than restated: a provider is self-hosted
    // when its models run on hardware the deployment owns, which the registry
    // records as "no API key, an address instead" (KOL-125). A new entry of
    // that shape that is not in the set would be billed at FALLBACK_PRICE.
    const keyless = Object.keys(PROVIDERS).filter((id) => !PROVIDERS[id].envKey);
    assert.ok(keyless.includes('ollama'), 'the registry should hold at least the one keyless provider this asserts about');
    for (const id of keyless) {
      assert.ok(SELF_HOSTED_PROVIDERS.has(id), `${id} runs on our own hardware but is priced as a cloud provider`);
    }
  });

  test('the self-hosted rate is above zero but well below the cheapest cloud model', () => {
    const cheapestListedIn = Math.min(...Object.values(MODEL_PRICES).map((p) => p.in));
    assert.ok(SELF_HOSTED_PRICE.in > 0, 'self-hosted input is free, but the box burns electricity');
    assert.ok(SELF_HOSTED_PRICE.out > 0, 'self-hosted output is free, but the box burns electricity');
    assert.ok(SELF_HOSTED_PRICE.in < cheapestListedIn, 'self-hosted should be cheaper than any cloud model');
  });
});

describe('priceFor', () => {
  test('returns the listed rate for a known model', () => {
    assert.deepEqual(priceFor('anthropic', 'claude-opus-5'), { in: 5, out: 25 });
    assert.deepEqual(priceFor('anthropic', 'claude-haiku-4-5'), { in: 1, out: 5 });
  });

  test('falls back to FALLBACK_PRICE for an unknown model', () => {
    assert.deepEqual(priceFor('anthropic', UNLISTED_MODEL), FALLBACK_PRICE);
    assert.deepEqual(priceFor('openrouter', UNLISTED_MODEL), FALLBACK_PRICE);
    assert.deepEqual(priceFor('some-new-provider', undefined), FALLBACK_PRICE);
  });

  test('the steadfast provider gets the self-hosted rate', () => {
    assert.deepEqual(priceFor('steadfast', 'qwen2.5-coder'), SELF_HOSTED_PRICE);
  });

  test('the ollama provider gets the self-hosted rate, not the cloud fallback', () => {
    // A local model name is in no table, so the thing this guards against is
    // the quiet one: without the provider check it would be FALLBACK_PRICE,
    // an answer that looks perfectly reasonable and is 140x too expensive.
    assert.deepEqual(priceFor('ollama', 'llama3.2:3b'), SELF_HOSTED_PRICE);
    assert.notDeepEqual(priceFor('ollama', 'llama3.2:3b'), FALLBACK_PRICE);
  });

  test('provider beats model: self-hosted wins even for a model in the cloud table', () => {
    // The case that actually happens — a local build named after a cloud
    // model. Look the model up first and a locally-served run is billed at
    // Anthropic's rate.
    for (const provider of ['steadfast', 'ollama']) {
      assert.deepEqual(priceFor(provider, 'claude-opus-5'), SELF_HOSTED_PRICE);
      assert.notDeepEqual(priceFor(provider, 'claude-opus-5'), MODEL_PRICES['claude-opus-5']);
    }
  });
});

describe('costMicros rounding', () => {
  test('one token always costs at least one micro-dollar', () => {
    // Swept across every priced path, because the leak this prevents lives in
    // whichever row is cheapest — today that is the self-hosted input rate at
    // $0.035/M, i.e. 0.035 micros for a single token.
    const cases = [
      ...Object.keys(MODEL_PRICES).map((model) => ({ provider: 'anthropic', model })),
      { provider: 'anthropic', model: UNLISTED_MODEL },
      { provider: 'steadfast', model: 'qwen2.5-coder' },
      { provider: 'ollama', model: 'llama3.2:3b' },
    ];

    for (const c of cases) {
      const prompt = costMicros({ ...c, promptTokens: 1 });
      const completion = costMicros({ ...c, completionTokens: 1 });
      assert.ok(prompt >= 1, `1 prompt token on ${c.provider}/${c.model} cost ${prompt} micros`);
      assert.ok(completion >= 1, `1 completion token on ${c.provider}/${c.model} cost ${completion} micros`);
    }
  });

  test('a sub-micro cost rounds up rather than down', () => {
    // 1 self-hosted input token is 0.035 micros. Truncating or rounding to
    // nearest would make it free.
    assert.equal(costMicros({ provider: 'steadfast', model: 'qwen2.5-coder', promptTokens: 1 }), 1);
  });

  test('a call with no tokens costs nothing', () => {
    // The other half of the rounding contract: rounding up must not invent
    // spend where there was none, or every no-op call would bill a micro.
    assert.equal(costMicros({ provider: 'anthropic', model: 'claude-opus-5' }), 0);
    assert.equal(costMicros({ provider: 'anthropic', model: 'claude-opus-5', promptTokens: 0, completionTokens: 0 }), 0);
    assert.equal(costMicros({ provider: 'steadfast', model: 'qwen2.5-coder' }), 0);
    assert.equal(costMicros({ provider: 'ollama', model: 'llama3.2:3b' }), 0);
  });

  test('returns whole micro-dollars', () => {
    const cost = costMicros({ provider: 'steadfast', model: 'qwen2.5-coder', promptTokens: 1997, completionTokens: 898 });
    assert.ok(Number.isInteger(cost), `expected an integer number of micros, got ${cost}`);
  });

  test('prices a round million tokens at the table rate', () => {
    // $/million is the unit the table is written in, so a million tokens is
    // the one case where the expected answer can be read straight off it.
    assert.equal(costMicros({ provider: 'anthropic', model: 'claude-opus-5', promptTokens: MICROS }), 5 * MICROS);
    assert.equal(costMicros({ provider: 'anthropic', model: 'claude-opus-5', completionTokens: MICROS }), 25 * MICROS);
    assert.equal(
      costMicros({ provider: 'anthropic', model: 'claude-sonnet-5', promptTokens: MICROS, completionTokens: MICROS }),
      18 * MICROS,
    );
  });

  test('charges an unknown model exactly the fallback rate', () => {
    const unknown = costMicros({ provider: 'anthropic', model: UNLISTED_MODEL, promptTokens: MICROS, completionTokens: MICROS });
    assert.equal(unknown, (FALLBACK_PRICE.in + FALLBACK_PRICE.out) * MICROS);
    // And that it is not quietly cheaper than the priciest thing on the menu.
    assert.ok(unknown >= costMicros({ provider: 'anthropic', model: 'claude-opus-5', promptTokens: MICROS, completionTokens: MICROS }));
  });

  test('self-hosted draws down an allowance rather than being free', () => {
    for (const [provider, model] of [['steadfast', 'qwen2.5-coder'], ['ollama', 'llama3.2:3b']]) {
      const cost = costMicros({ provider, model, promptTokens: 1997, completionTokens: 898 });
      assert.ok(cost > 0, `a ${provider} run must still cost something`);
      // The measured run the rate was derived from: ~$0.0008, i.e. ~800 micros.
      assert.ok(cost < 2_000, `a ${provider} run cost ${cost} micros, which is cloud-priced territory`);
    }
  });

  test('a local run is charged the same as the tailnet box, and far less than the cloud', () => {
    const run = { promptTokens: 1997, completionTokens: 898 };
    const local = costMicros({ provider: 'ollama', model: 'llama3.2:3b', ...run });
    const tailnet = costMicros({ provider: 'steadfast', model: 'qwen2.5-coder', ...run });
    const cloud = costMicros({ provider: 'anthropic', model: 'claude-sonnet-5', ...run });
    assert.equal(local, tailnet, 'both are hardware someone owns, drawing power while it answers');
    assert.ok(local < cloud / 10, `a local run cost ${local} micros against ${cloud} in the cloud`);
  });
});

describe('isEstimatedPrice', () => {
  test('is false for self-hosted, whatever the model is called', () => {
    // The self-hosted rate is derived from a measured run, not guessed, so the
    // UI must not caveat it — including for the local model names that will
    // never appear in the cloud table.
    assert.equal(isEstimatedPrice('steadfast', 'qwen2.5-coder'), false);
    assert.equal(isEstimatedPrice('steadfast', UNLISTED_MODEL), false);
    assert.equal(isEstimatedPrice('steadfast', 'claude-opus-5'), false);
    // Including a local model nobody could have listed, which is every model
    // on an Ollama server.
    assert.equal(isEstimatedPrice('ollama', 'llama3.2:3b'), false);
    assert.equal(isEstimatedPrice('ollama', UNLISTED_MODEL), false);
  });

  test('is false for a model with a listed rate', () => {
    assert.equal(isEstimatedPrice('anthropic', 'claude-opus-5'), false);
    assert.equal(isEstimatedPrice('openrouter', 'anthropic/claude-sonnet-4.6'), false);
  });

  test('is true for an unlisted cloud model', () => {
    assert.equal(isEstimatedPrice('anthropic', UNLISTED_MODEL), true);
    assert.equal(isEstimatedPrice('openrouter', UNLISTED_MODEL), true);
  });

  test('agrees with priceFor about which rows are guesses', () => {
    for (const model of Object.keys(MODEL_PRICES)) {
      assert.equal(isEstimatedPrice('anthropic', model), false, `${model} is listed but reported as an estimate`);
    }
  });
});

describe('formatMicros', () => {
  test('renders micro-dollars as a four-decimal dollar amount', () => {
    assert.equal(formatMicros(3_500_000), '$3.5000');
    assert.equal(formatMicros(0), '$0.0000');
    assert.equal(formatMicros(1_000_000), '$1.0000');
    assert.equal(formatMicros(12_345), '$0.0123');
  });

  test('displays sub-hundredth-of-a-cent spend as $0.0000', () => {
    // Documents the display floor rather than endorsing it: four decimals is
    // a tenth of a cent, so a single-micro call reads as zero even though it
    // was metered as 1. Accounting is unaffected — the integer is what gets
    // decremented — but a "you have spent $0.0000" line in the UI is expected,
    // not a bug.
    assert.equal(formatMicros(1), '$0.0000');
    assert.equal(formatMicros(49), '$0.0000');
  });

  test('rounds to four decimals rather than truncating the string', () => {
    assert.equal(formatMicros(3_499_960), '$3.5000');
  });
});

describe('SELF_HOSTED_PRICE derivation from the environment', () => {
  /**
   * The rate is computed once at module load from `STEADFAST_WATTS` and
   * `STEADFAST_KWH_RATE`, so it cannot be re-derived by mutating `process.env`
   * after the import at the top of this file. Each case sets the variables and
   * re-imports with a distinct query string, which ESM treats as a different
   * module URL and therefore loads afresh.
   */
  async function priceWith({ watts, kwhRate }, tag) {
    const saved = { watts: process.env.STEADFAST_WATTS, rate: process.env.STEADFAST_KWH_RATE };
    process.env.STEADFAST_WATTS = String(watts);
    process.env.STEADFAST_KWH_RATE = String(kwhRate);
    try {
      const mod = await import(`../../src/config/pricing.js?case=${tag}`);
      return mod.SELF_HOSTED_PRICE;
    } finally {
      if (saved.watts === undefined) delete process.env.STEADFAST_WATTS;
      else process.env.STEADFAST_WATTS = saved.watts;
      if (saved.rate === undefined) delete process.env.STEADFAST_KWH_RATE;
      else process.env.STEADFAST_KWH_RATE = saved.rate;
    }
  }

  test('the documented baseline reproduces the measured rate', async () => {
    const price = await priceWith({ watts: 300, kwhRate: 0.17 }, 'baseline');
    assert.equal(price.in, 0.035);
    assert.equal(price.out, 0.786);
  });

  test('doubling the tariff doubles the rate', async () => {
    const price = await priceWith({ watts: 300, kwhRate: 0.34 }, 'double-rate');
    assert.equal(price.in, 0.07);
    assert.equal(price.out, 1.572);
  });

  test('halving the draw halves the rate', async () => {
    const price = await priceWith({ watts: 150, kwhRate: 0.17 }, 'half-watts');
    assert.equal(price.in, 0.0175);
    assert.equal(price.out, 0.393);
  });
});

/**
 * KOL-018. Which of an account's two allowances a call is charged to is
 * decided here, by the provider's rate class and by nothing else — not by a
 * request, not by a route handler's own list. The failure this guards is a
 * silent one: a provider priced from electricity and billed to the cloud pot
 * would still charge the right NUMBER of micros, into the wrong allowance,
 * and the only visible symptom would be a trial that ran out faster than the
 * cloud calls made against it can explain.
 */
describe('which allowance a provider bills to', () => {
  test('every self-hosted provider bills to the self-hosted lane', () => {
    // Derived from the set rather than listed again: the rate and the lane
    // are one fact, and a provider that got one without the other is exactly
    // the bug above.
    assert.ok(SELF_HOSTED_PROVIDERS.size > 0);
    for (const id of SELF_HOSTED_PROVIDERS) {
      assert.equal(laneFor(id), LANE_SELF_HOSTED, `${id} is priced from electricity but billed to the cloud pot`);
    }
  });

  test('every other registered provider bills to the cloud lane', () => {
    for (const id of Object.keys(PROVIDERS)) {
      if (SELF_HOSTED_PROVIDERS.has(id)) continue;
      assert.equal(laneFor(id), LANE_CLOUD, `${id} sends someone an invoice and must draw on the trial`);
    }
  });

  test('an unknown or absent provider bills to the cloud lane', () => {
    // The conservative direction, the same one FALLBACK_PRICE takes: a
    // provider nobody listed is assumed to cost real money, so it is gated on
    // the pot that caps real money.
    assert.equal(laneFor('some-new-gateway'), LANE_CLOUD);
    assert.equal(laneFor(undefined), LANE_CLOUD);
  });

  test('the self-hosted grant is configurable, and a bad value falls back', async () => {
    const original = process.env.AI_SELF_HOSTED_GRANT_MICROS;
    try {
      delete process.env.AI_SELF_HOSTED_GRANT_MICROS;
      assert.equal(selfHostedGrantMicros(), 1_000_000, '$1.00 of electricity — about 1,300 self-hosted runs');

      process.env.AI_SELF_HOSTED_GRANT_MICROS = '250000';
      assert.equal(selfHostedGrantMicros(), 250_000, 'read per call, so a deployment can set it');

      // Zero is a legitimate setting and the "stay blocked" option KOL-018
      // weighed: an operator with no hardware to offer grants no lane.
      process.env.AI_SELF_HOSTED_GRANT_MICROS = '0';
      assert.equal(selfHostedGrantMicros(), 0);

      for (const bad of ['-1', 'free', 'NaN']) {
        process.env.AI_SELF_HOSTED_GRANT_MICROS = bad;
        assert.equal(selfHostedGrantMicros(), 1_000_000, `${bad} is not an allowance`);
      }
    } finally {
      if (original === undefined) delete process.env.AI_SELF_HOSTED_GRANT_MICROS;
      else process.env.AI_SELF_HOSTED_GRANT_MICROS = original;
    }
  });
});
