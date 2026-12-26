import { Router } from 'express';
import crypto from 'crypto';
import Draft from '../models/Draft.js';
import { generateDraft, pickRoute, MAX_CHARS } from '../lib/generator.js';
import { resolveUserId } from '../middleware/workspace.js';
import { getBudgets, checkBudget, recordSpend, reserveGeneration, releaseGeneration } from '../lib/usageMeter.js';
import { FREE_PROVIDERS, SELF_HOSTED_PROVIDERS, laneFor, LANE_CLOUD, LANE_SELF_HOSTED } from '../config/pricing.js';
import { isConfigured, PROVIDERS } from '../lib/aiProviders.js';
import { validateItemPayload } from '../lib/draftItemSchema.js';
import { applyDraft } from '../lib/draftApplier.js';
import { makePseudonymizer, toJsonl } from '../lib/draftExporter.js';
import { requireActor } from '../middleware/auth.js';
import { broadcast } from '../lib/broadcaster.js';
import Entity from '../models/Entity.js';
import RelationshipGroup from '../models/RelationshipGroup.js';
import { getCategories } from '../config/categories.js';
import { pruneAgainstTargets } from '../lib/draftTarget.js';
import {
  parseCompose, ComposeParseError, PRODUCER as COMPOSE_PRODUCER,
  PRODUCER_VERSION as COMPOSE_PRODUCER_VERSION, MAX_COMPOSE_CHARS,
} from '../lib/producers/dockerCompose.js';
import {
  parseOpenApi, OpenApiParseError, PRODUCER as OPENAPI_PRODUCER,
  PRODUCER_VERSION as OPENAPI_PRODUCER_VERSION, MAX_OPENAPI_CHARS,
} from '../lib/producers/openApi.js';
import {
  parseKubernetes, KubernetesParseError, PRODUCER as K8S_PRODUCER,
  PRODUCER_VERSION as K8S_PRODUCER_VERSION, MAX_KUBERNETES_CHARS,
} from '../lib/producers/kubernetes.js';
import {
  parseSqlSchema, SqlParseError, PRODUCER as SQL_PRODUCER,
  PRODUCER_VERSION as SQL_PRODUCER_VERSION, MAX_SQL_CHARS,
} from '../lib/producers/sqlSchema.js';
import {
  parseManifest, ManifestParseError, PRODUCER as MANIFEST_PRODUCER,
  PRODUCER_VERSION as MANIFEST_PRODUCER_VERSION, MAX_MANIFEST_CHARS,
} from '../lib/producers/packageManifest.js';
import { redactSecrets } from '../lib/producers/redactSecrets.js';
import { objectIdParam } from '../middleware/objectId.js';
import { boundedInteger, idCursor } from '../lib/searchFilter.js';
import { errorLog } from '../middleware/errorHandler.js';
import { describeFailure } from '../lib/failureNote.js';

const router = Router();

// A malformed id is 400 INVALID_ID, not a CastError the catch turns into a 500.
// Registered here rather than per handler so a later route inherits it.
router.param('id', objectIdParam('id'));

/**
 * Minimum budget required to START a run, in micro-dollars.
 *
 * A floor, not a prediction. Measured runs land between $0.011 and ~$0.15, so
 * a workspace with a tenth of a cent left should not be allowed to begin one
 * it certainly cannot pay for.
 */
const MIN_RUN_MICROS = Number(process.env.GENERATOR_MIN_RUN_MICROS ?? 15_000); // $0.015

/**
 * The same floor for a run on the self-hosted lane (KOL-018), which is a
 * different quantity and needs a different number.
 *
 * A measured self-hosted run costs about 800 micro-dollars at
 * `SELF_HOSTED_PRICE`, so the cloud floor above is nineteen whole runs' worth
 * and would strand the last 1.5% of a self-hosted allowance as unspendable.
 * Set a little above one run, which is what a floor is for.
 */
const MIN_SELF_HOSTED_RUN_MICROS = Number(process.env.GENERATOR_MIN_SELF_HOSTED_RUN_MICROS ?? 1_000); // $0.001

/**
 * The budget shape every allowance-bearing response here answers in: the
 * cloud lane at the top level, exactly as it was before KOL-018 — the client
 * reads `remaining` and `exhausted` off it, and it deploys separately from
 * this API — with both lanes under `lanes` for anything that wants to say
 * which allowances are still open.
 */
const quotaBody = (lanes) => ({ ...lanes[LANE_CLOUD], lanes });

/** How an allowance is named in a message to a person. */
const laneName = (lane) => (lane === LANE_SELF_HOSTED ? 'self-hosted' : 'cloud');

/**
 * The sentence that makes the post-trial fallback findable (KOL-018).
 *
 * A 402 that says only "your allowance is used up" on a deployment where a
 * local model is configured and has its own allowance left is a dead end the
 * product does not actually have. It names the providers rather than telling
 * the caller to "use a local model", because which ones exist is a property
 * of this server that nobody outside it can know, and it is appended only
 * when all three are true: the refusal was on the cloud lane, the self-hosted
 * lane has something left, and a self-hosted provider is actually configured
 * here. Otherwise it says nothing — advice to use a provider that does not
 * exist is worse than no advice.
 */
function selfHostedHint(lane, budget) {
  if (lane !== LANE_CLOUD) return '';
  const fallback = budget.lanes?.[LANE_SELF_HOSTED];
  if (!(fallback?.remainingMicros > 0)) return '';
  const names = [...SELF_HOSTED_PROVIDERS].filter(isConfigured).map((id) => PROVIDERS[id]?.name ?? id);
  if (!names.length) return '';
  return ` Self-hosted models on this server (${names.join(', ')}) draw on a separate allowance`
    + ` (${fallback.remaining} left) and are still available.`;
}

// A generation that was interrupted — a server restart mid-run, say — would
// otherwise leave a row spinning on 'generating' forever. Listing lazily ages
// those out, which costs no cron.
const STALE_GENERATING_MS = 10 * 60 * 1000;

// COMPOSE_LOG_LEVEL / OPENAPI_LOG_LEVEL / KUBERNETES_LOG_LEVEL / SQL_SCHEMA_LOG_LEVEL /
// MANIFEST_LOG_LEVEL
//   = off | light | normal | verbose (default light)
//   light   — one line per draft created, naming the request, file and workspace
//   normal  — light, plus every refused request and every drop reason
//   verbose — normal, plus each proposed item
//
// One tier set per producer rather than one for all of them: a person debugging
// an OpenAPI import should not have to read every compose line to find it.
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };
function producerLogger(envVar, prefix) {
  return (level, msg) => {
    const active = LEVELS[process.env[envVar]] ?? LEVELS.light;
    if (active >= LEVELS[level]) console.log(`[${prefix}:${level}] ${msg}`);
  };
}

/**
 * DRAFT_LIST_LOG_LEVEL = off | light | normal | verbose (default light)
 *   light   — every page of `GET /drafts`: the limit and cursor it ran with, how
 *             many rows came back, the cursor it hands out next, and the query
 *             string all of that was read from. Also every refused cursor, and
 *             every sweep of stuck `generating` rows with what it changed. A page
 *             boundary that drops or repeats a draft leaves no other trace — the
 *             client concatenates pages and shows a list, so a missing draft
 *             looks like a missing draft, and this list's entire content is a
 *             session that has already ended.
 *   normal  — light, plus the unpaged (bare array) reads, with their row count
 *   verbose — normal, plus the first and last id on each page, which is what a
 *             boundary bug is visible in
 *
 * Its own tier set rather than a producer's: a person debugging a page boundary
 * is not reading import lines.
 */
const listLog = producerLogger('DRAFT_LIST_LOG_LEVEL', 'drafts:list');

/** The source fingerprint every producer stores, so identical input is recognisable across them. */
const hashText = text => `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;

async function expireStuckGenerations(workspaceId, source) {
  const cutoff = new Date(Date.now() - STALE_GENERATING_MS);
  const result = await Draft.updateMany(
    { workspaceId, status: 'generating', createdAt: { $lt: cutoff } },
    {
      $set: {
        status: 'failed',
        // A sentence of ours about a run nobody caught an error for, so it
        // needs no sanitising — but it carries a code like every other stored
        // failure, so a client branches on one field whatever killed the run.
        'diagnostics.error': 'Generation did not complete (interrupted or timed out).',
        'diagnostics.errorCode': 'GENERATION_INTERRUPTED',
      },
    }
  );
  // A row that changed status between two pages of one walk is the hardest
  // thing to explain afterwards, so the sweep says when it moved one and what
  // asked it to — not just that a row is `failed` now.
  if (result.modifiedCount) {
    listLog('light', `swept ${result.modifiedCount} stuck generating row(s) of workspace ${workspaceId} into failed, older than ${STALE_GENERATING_MS / 60000} min (source: ${source})`);
  }
}

/**
 * The page sizes `GET /drafts` will serve, and the cap the unpaged form keeps.
 *
 * 50 is the number this route has always answered with, kept rather than raised:
 * what KOL-172 changes is not how much one request serves but whether there is
 * anything *after* it. Below the minimum is no page size at all (see
 * `boundedInteger`); above the maximum is clamped to it.
 */
export const DRAFT_LIMIT_MIN = 1;
export const DRAFT_LIMIT_MAX = 50;

/**
 * GET /drafts — the workspace's drafts, newest first, `discarded` excluded, a
 * page at a time when a page is asked for.
 *
 * The contract is the one `GET /open-questions` answers (KOL-092), with a
 * bare-id cursor: `?limit=` opts into `{ items, nextAfter }`, no `?limit=` is
 * the bare array this route has always answered — still capped at
 * `DRAFT_LIMIT_MAX`, since an unbounded serialization of every draft a
 * workspace ever generated is not an improvement on a truncated one — `?after=`
 * is the previous page's `nextAfter` verbatim, and a present-but-unusable
 * cursor is 400 rather than a silent first page (a client that pages until
 * `nextAfter` is null would otherwise never stop).
 *
 * The sort moved from `createdAt: -1` to `_id: -1`, exactly as the question
 * list's did: an ObjectId leads with its creation timestamp, so descending
 * `_id` is the same newest-first order, over a field that is unique — two
 * drafts created in the same millisecond cannot straddle a page boundary and
 * lose one of themselves — and already indexed, so this needs no new index.
 *
 * Items are omitted; the list view only needs counts, and a draft's items can
 * be large.
 */
router.get('/', async (req, res, next) => {
  try {
    const source = req.originalUrl.includes('?')
      ? `?${req.originalUrl.split('?').slice(1).join('?')}`
      : '(no query string)';

    // `?limit=` through the same typing rule as every other query-string value
    // that becomes a query: `?limit[$gt]=1` arrives as an object and
    // `?limit=1&limit=2` as an array, and either reaching `.limit()` is a 500
    // rather than a page. Absent, unusable, or below the minimum all mean *no
    // limit*: today's bare array, unchanged.
    const limit = boundedInteger(req.query.limit, { min: DRAFT_LIMIT_MIN, max: DRAFT_LIMIT_MAX });

    const cursor = idCursor(req.query.after);
    if (cursor.error) {
      listLog('light', `refused 400 — ${cursor.error} (source: ${source}, after=${JSON.stringify(req.query.after)})`);
      return res.status(400).json({ error: cursor.error });
    }
    const after = cursor.after;

    // First page only. The sweep is a per-workspace pass, not a per-page one:
    // re-running it on every continued page would cost an extra write query per
    // page, and — worse — a run that started *during* the walk would be aged
    // into `failed` by the walk that is reading past it.
    if (!after) await expireStuckGenerations(req.workspaceId, `GET /drafts ${source}`);

    const filter = {
      workspaceId: req.workspaceId,
      status: { $ne: 'discarded' },
    };
    // `$lt`, not `$gt`: the sort is descending, so the next page is the rows
    // *below* the cursor.
    const query = Draft.find(after ? { ...filter, _id: { $lt: after } } : filter)
      .select('-items -source.text -diagnostics.rawOutput -grounding.systemPrompt')
      .sort({ _id: -1 });
    // One row past the page, so whether a next page exists is a fact about what
    // came back rather than something inferred from a second count query.
    query.limit(limit ? limit + 1 : DRAFT_LIMIT_MAX);

    const rows = await query.lean();

    if (!limit) {
      listLog('normal', `unpaged list → ${rows.length} draft(s), bare array capped at ${DRAFT_LIMIT_MAX} (source: ${source})`);
      return res.json(rows);
    }

    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const nextAfter = rows.length > limit && last ? String(last._id) : null;

    listLog('light', `page → limit ${limit}, after ${after ?? '(none)'}, ${items.length} draft(s), next ${nextAfter ?? '(none)'} (source: ${source})`);
    listLog('verbose', `page ids: ${items.length ? `${items[0]._id} … ${last._id}` : '(empty)'}`);

    res.json({ items, nextAfter });
  } catch (err) {
    next(err);
  }
});

// GET /drafts/quota — remaining AI allowance for the account that owns this
// workspace. One pot per account, shared by every workspace it owns (KOL-132).
router.get('/quota', async (req, res, next) => {
  try {
    res.json(quotaBody(await getBudgets(req.workspaceId)));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /drafts — generate a draft, streaming progress over SSE.
 *
 * The Draft row is persisted with status 'generating' BEFORE the first
 * model call, so a run is never invisible: if the connection drops or the
 * process restarts, the row is already there to be found and (by the lazy
 * sweep in GET /) eventually marked failed.
 *
 * Generation deliberately continues after a client disconnect. The provider
 * has already been paid for the tokens by then, so abandoning the work would
 * bill the user for nothing.
 */
router.post('/', async (req, res, next) => {
  const { text, provider, roleStyle } = req.body ?? {};

  // Validate before opening the stream, so failures are ordinary JSON errors
  // rather than an SSE frame the client has to special-case.
  const source = String(text ?? '').trim();
  if (!source) return res.status(400).json({ error: 'text is required' });
  if (source.length > MAX_CHARS) {
    return res.status(400).json({
      error: `Input is ${source.length.toLocaleString()} characters; the limit is ${MAX_CHARS.toLocaleString()}.`,
    });
  }

  // Escape hatch for a provider that genuinely costs nothing. FREE_PROVIDERS is
  // empty today — self-hosted has its own (cheap) rate and, since KOL-018, its
  // own allowance rather than a zero price. Kept as the hook a sponsored tier
  // would use.
  const isFree = FREE_PROVIDERS.has(provider) && isConfigured(provider);

  // Which allowance pays depends on where the run actually goes, so the gate
  // resolves the route first rather than reading the requested provider.
  // `pickRoute` falls through its chain when the requested provider is not
  // configured or has nothing to serve, so a request that asked for `ollama`
  // on a box with nothing pulled lands on a cloud provider — and a gate that
  // believed the request would clear it against the self-hosted pot and then
  // charge the exhausted cloud one. The resolved provider is handed to
  // `generateDraft` for the same reason: the two must not pick separately.
  const route = await pickRoute(provider);
  const effectiveProvider = route?.provider ?? provider;
  const lane = laneFor(effectiveProvider);
  const floor = lane === LANE_SELF_HOSTED ? MIN_SELF_HOSTED_RUN_MICROS : MIN_RUN_MICROS;

  const budget = await checkBudget(req.workspaceId, floor, effectiveProvider);
  if (!isFree && !budget.allowed) {
    return res.status(402).json({
      error: budget.exhausted
        ? `Your ${laneName(lane)} AI allowance is used up (${budget.granted} total).${selfHostedHint(lane, budget)}`
        : `Not enough ${laneName(lane)} AI allowance left to start a run (${budget.remaining} remaining).${selfHostedHint(lane, budget)}`,
      ...budget,
    });
  }

  // One generation at a time per ACCOUNT. Cost is only known after a run
  // finishes, so without this N simultaneous requests all pass the same budget
  // check and spend N times the allowance — and since KOL-132 the allowance
  // being spent is the owner's, shared by every workspace they own, so a lock
  // held per workspace would allow one overshoot per workspace.
  if (!(await reserveGeneration(req.workspaceId))) {
    return res.status(409).json({ error: 'A generation is already running on your account.' });
  }

  const userId = await resolveUserId(req);

  let draft;
  try {
    draft = await Draft.create({
      workspaceId: req.workspaceId,
      createdBy: userId,
      title: source.slice(0, 60).replace(/\s+/g, ' ').trim(),
      status: 'generating',
      source: {
        producer: 'braindump',
        text: source,
        textHash: hashText(source),
      },
    });
  } catch (err) {
    // The lock is already held at this point; releasing it here stops a failed
    // create from locking the account out until the 10-minute staleness sweep.
    await releaseGeneration(req.workspaceId);
    // Still ahead of flushHeaders, so this is an ordinary JSON error rather
    // than a stream event — the error middleware can have it (KOL-075). What
    // it carried before was the driver's own text for a failed insert.
    return next(err);
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  let open = true;
  req.on('close', () => { open = false; });
  const send = (obj) => { if (open) { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { open = false; } } };

  send({ type: 'created', draftId: String(draft._id) });

  try {
    const result = await generateDraft({
      text: source,
      workspaceId: req.workspaceId,
      // The route the gate cleared, not the one the body asked for — see the
      // comment above the gate. `null` when nothing is configured, which
      // `generateDraft` still turns into GENERATOR_NOT_CONFIGURED.
      provider: effectiveProvider,
      roleStyle,
      onStage: (stage) => send({ type: 'stage', ...stage }),
    });

    draft.items = result.items;
    // The spans of the items the prune dropped as already in the graph. Source
    // coverage is the complement of the spans the draft cites
    // (client/src/lib/sourceCoverage.js), so without these the pane reports a
    // passage the model quoted — and whose entity is in the graph because of it
    // — as text the generator never read (KOL-140).
    draft.source.droppedSpans = result.droppedSpans ?? [];
    draft.route = result.route;
    draft.grounding = result.grounding;
    draft.diagnostics = {
      ...result.diagnostics,
      dropReasons: result.diagnostics.dropReasons ?? [],
    };
    draft.counts = {
      ...draft.counts,
      dropped: result.diagnostics.dropReasons?.length ?? 0,
    };
    draft.status = 'ready';
    draft.recountItems();
    await draft.save();

    await recordSpend(req.workspaceId, {
      provider: result.route.provider,
      model: result.route.model,
      promptTokens: result.diagnostics.usage?.promptTokens ?? 0,
      completionTokens: result.diagnostics.usage?.completionTokens ?? 0,
      reason: `draft ${draft._id}`,
    });

    send({
      type: 'done',
      draftId: String(draft._id),
      counts: draft.counts,
      route: draft.route,
      budget: quotaBody(await getBudgets(req.workspaceId)),
    });
  } catch (err) {
    // Never `err.message`: this is persisted, and GET /drafts/:id hands the
    // whole document back — so the provider's HTTP body, or a pool error from
    // the grounding read carrying a connection string, would reach a caller in
    // an ordinary JSON response, a request later (KOL-100). The real error goes
    // to the log, with the ref the note quotes. See lib/failureNote.js.
    const failure = describeFailure(err, `POST /drafts (draft ${draft._id})`);
    draft.status = 'failed';
    // Path by path, not `diagnostics = { ...diagnostics, error }`: spreading
    // the nested path yields a `usage` of undefined on a draft that never got
    // as far as a usage total, and the save then died on
    // `Cast to Object failed ... at path "diagnostics.usage"` — swallowed by
    // the catch below, so the row stayed on 'generating' until the lazy sweep
    // aged it out and no failure was ever recorded.
    draft.diagnostics.error = failure.message;
    draft.diagnostics.errorCode = failure.code;
    draft.diagnostics.errorRef = failure.ref;
    // A failed save here would strand the row on 'generating'; the lazy sweep
    // in GET / is the backstop for exactly that.
    await draft.save().catch(e => console.error('[drafts] could not record failure:', e.message));

    // Charge for whatever completed before the failure. Those tokens were paid
    // for regardless, and a run that dies on its last call is the expensive case.
    if (err.spend?.usage?.calls > 0) {
      await recordSpend(req.workspaceId, {
        provider: err.spend.provider,
        model: err.spend.model,
        promptTokens: err.spend.usage.promptTokens,
        completionTokens: err.spend.usage.completionTokens,
        reason: `failed draft ${draft._id}`,
      }).catch(e => console.error('[drafts] could not charge failed run:', e.message));
    }

    // The same note the row now holds, rather than a second, franker account
    // of the failure on the stream: the overlay prints this message, and a
    // frame is as public as a response body. The code is what a client should
    // branch on; the ref is what a person quotes in a bug report.
    send({ type: 'error', message: failure.message, code: failure.code, ref: failure.ref, draftId: String(draft._id) });
  } finally {
    await releaseGeneration(req.workspaceId);
    if (open) res.end();
  }
});

/**
 * The file producers' shared route: a structured file becomes a reviewable draft.
 *
 * Body { text, filename? }. The client reads the file in the browser, as it
 * does for a braindump import, so only the text ever reaches the server.
 *
 * Deterministic (lib/producers/*.js): no model call, so none of POST /drafts'
 * allowance check, generation lock or SSE — the draft is complete by the time
 * this responds, and arrives 'ready' for the same review and apply routes a
 * generated one goes through.
 *
 * Unlike a braindump, the client does NOT put this text in the textarea first:
 * the person importing the file never sees or edits what is uploaded. So the
 * credentials come out here, at the seam, before the text is hashed, parsed,
 * stored or logged (lib/producers/redactSecrets.js). Everything below this
 * point — source.text, every evidence quote, every log line — is the redacted
 * file, because Draft has no TTL and the exporter carries source.text and the
 * quotes out verbatim. A compose file carries POSTGRES_PASSWORD; an OpenAPI
 * document carries an example API key; a manifest carries a Secret's
 * `stringData`, and an env `value` whose credential is named by the `name:`
 * beside it. All the same problem, all redacted here.
 *
 * Written once for every producer rather than copied per producer: everything
 * here except the parse call itself — the redaction seam, the hash, the
 * block-pruning re-import pass, the category check, the draft row and its log
 * tiers — is the contract a producer plugs into, and a second copy of it is a
 * second place for the redaction to not happen.
 *
 * @param {object} spec
 * @param {string} spec.route            for log lines and refusals only
 * @param {string} spec.producer         Draft.source.producer
 * @param {string} spec.producerVersion  Draft.source.producerVersion
 * @param {Function} spec.parse          (text, { existingEntities, existingGroups, lineOffset }) => { items, dropReasons, dropped }
 * @param {Function} spec.ParseError     the error class `parse` throws for an unreadable file -> 400
 * @param {number} spec.maxChars         character cap on the uploaded text
 * @param {string} spec.defaultTitle     the draft's title when no filename is given
 * @param {string} spec.needs            names the import in the missing-types refusal
 * @param {string} spec.parsedVia        what read the file, for Draft.diagnostics.parsedVia
 * @param {Function} spec.log            this producer's tiered logger
 */
function fileProducerRoute({ route, producer, producerVersion, parse, ParseError, maxChars, defaultTitle, needs, parsedVia, log }) {
  return async (req, res, next) => {
    const { text, filename } = req.body ?? {};
    const refuse = (status, error, extra = {}) => {
      log('normal', `refused POST ${route} for workspace ${req.workspaceId} (file ${JSON.stringify(filename ?? null)}): ${status} ${error}`);
      return res.status(status).json({ error, ...extra });
    };

    if (typeof text !== 'string' || !text.trim()) return refuse(400, 'text is required');
    if (filename !== undefined && filename !== null && typeof filename !== 'string') {
      return refuse(400, 'filename must be a string');
    }
    // Trimmed exactly as POST /drafts trims, so textHash means the same thing.
    const trimmed = text.trim();
    // Measured against what the person sent, so the message names the size of
    // the file they are looking at.
    if (trimmed.length > maxChars) {
      return refuse(400, `The file is ${trimmed.length.toLocaleString()} characters; the limit is ${maxChars.toLocaleString()}.`);
    }
    // `source` is the redacted text from here down, and it is the only version
    // of the file this process keeps. Redaction is deterministic and preserves
    // line count, so the hash still identifies the import and a parse error
    // still names the line the person sees in their editor.
    const { text: source, count: redactedCount } = redactSecrets(trimmed, { label: JSON.stringify(filename ?? defaultTitle) });
    // Lines trimmed off the top, so a parse error names the line in the user's file.
    const lineOffset = (text.slice(0, text.length - text.trimStart().length).match(/\n/g) ?? []).length;

    try {
      const started = Date.now();
      const roster = await Entity.find({ workspaceId: req.workspaceId }).select('_id title updatedAt').lean();
      // The links the workspace already has, so re-importing an unchanged file
      // proposes updates to them rather than a second copy of every edge. Only
      // the label and the members' ids and roles are needed to recognise one.
      const groups = await RelationshipGroup.find({ workspaceId: req.workspaceId })
        .select('_id label members.refId members.refModel members.label').lean();

      const parsed = parse(source, { existingEntities: roster, existingGroups: groups, lineOffset });
      let { items } = parsed;
      const { dropReasons } = parsed;
      let { dropped } = parsed;
      // Where the items this route drops below were located in the file — see
      // `draft.source.droppedSpans` and lib/draftTarget.js.
      let droppedSpans = [];

      // Updates append blocks, so a re-import must see which attributes its
      // targets already carry. Fetched for the matched entities alone rather than
      // loading every entity's blocks up front, then pruned off the items already
      // parsed. This used to re-run the parse against the enriched roster,
      // which doubled the cost of every re-import — the parse and the
      // near-miss scan over the whole workspace roster included — for a pass that
      // only ever changes the `blocks` of items already identified as updates.
      // The same pass also drops an update left writing nothing — see
      // lib/draftTarget.js — which is why it asks for tags and summary too.
      const targetIds = items.filter(i => i.targetEntityId).map(i => i.targetEntityId);
      if (targetIds.length) {
        const targets = await Entity.find({ _id: { $in: targetIds }, workspaceId: req.workspaceId })
          .select('_id blocks tags summary').lean();
        const pruned = pruneAgainstTargets(items, new Map(targets.map(e => [String(e._id), e])), { log });
        items = pruned.items;
        // Appended rather than merged into the parse's own list: these drops
        // happened after it, and `dropped` is the whole count while the reasons
        // the parse listed are capped (MAX_DROP_REASONS).
        dropReasons.push(...pruned.dropReasons);
        dropped += pruned.dropReasons.length;
        droppedSpans = pruned.droppedSpans;
      }

      // Checked here rather than left to apply, where every entity would fail
      // one at a time on a type the workspace does not have.
      const categories = await getCategories(req.workspaceId);
      const missing = [...new Set(items.filter(i => i.kind === 'entity').map(i => i.proposed.category))]
        .filter(c => !categories.includes(c));
      if (missing.length) {
        return refuse(400,
          `This workspace has no ${missing.map(c => `"${c}"`).join(', ')} entity type${missing.length === 1 ? '' : 's'}, ` +
          `which ${needs} needs. Add them, or import into a Software Architecture workspace.`,
          { missingCategories: missing });
      }

      const draft = new Draft({
        workspaceId: req.workspaceId,
        createdBy: await resolveUserId(req),
        title: (typeof filename === 'string' && filename.trim() ? filename.trim() : defaultTitle).slice(0, 60),
        status: 'ready',
        source: {
          producer,
          producerVersion,
          text: source,
          textHash: hashText(source),
          redactedCount,
          droppedSpans,
        },
        grounding: {
          categories,
          rosterCount: roster.length,
          rosterTruncated: false,
        },
        route: { provider: null, model: null, strategy: 'deterministic' },
        items,
        diagnostics: {
          // What read the file. The three YAML producers share one reader —
          // JSON is YAML, which is what lets one path give both line numbers —
          // the SQL one lexes the dump itself, and the manifest one reads four
          // formats through two of its own, so each producer names its own.
          parsedVia: [parsedVia],
          dropReasons,
          passes: 1,
          generationMs: Date.now() - started,
        },
        // `dropped`, not dropReasons.length: past MAX_DROP_REASONS the reasons
        // are capped so the document stays reviewable, but the count is whole.
        counts: { dropped },
      });
      draft.recountItems();
      await draft.save();

      const entityItems = items.filter(i => i.kind === 'entity');
      log('light',
        `draft ${draft._id} created for workspace ${req.workspaceId} (source: POST ${route}, file ${JSON.stringify(draft.title)}, ` +
        `${source.length} chars, ${redactedCount} credential${redactedCount === 1 ? '' : 's'} redacted): ` +
        `${entityItems.length} entities (${entityItems.filter(i => i.op === 'update').length} updates), ` +
        `${items.length - entityItems.length} relationships ` +
        `(${items.filter(i => i.kind === 'relationship' && i.op === 'update').length} already in the graph, ` +
        `matched against ${groups.length} existing group${groups.length === 1 ? '' : 's'}), ` +
        `${dropped} dropped (${dropReasons.length} reasons listed, ` +
        `${droppedSpans.length} source span(s) kept for dropped items)`);
      for (const reason of dropReasons) log('normal', `draft ${draft._id} dropped: ${reason}`);
      for (const i of items) {
        log('verbose', `draft ${draft._id} ${i.localKey} ${i.kind} ${i.op} ${JSON.stringify(i.proposed.title ?? i.proposed.label)} (line: ${JSON.stringify(i.input.evidence.quote)})`);
      }

      res.status(201).json(draft.toObject());
    } catch (err) {
      if (err instanceof ParseError) return refuse(400, err.message, { line: err.line });
      console.error(`[drafts] ${producer} draft failed:`, err.message);
      next(err);
    }
  };
}

/** POST /drafts/compose — a docker-compose file becomes a reviewable draft. */
router.post('/compose', fileProducerRoute({
  route: '/drafts/compose',
  producer: COMPOSE_PRODUCER,
  producerVersion: COMPOSE_PRODUCER_VERSION,
  parse: parseCompose,
  ParseError: ComposeParseError,
  maxChars: MAX_COMPOSE_CHARS,
  defaultTitle: 'docker-compose',
  needs: 'a docker-compose import',
  parsedVia: 'yaml',
  log: producerLogger('COMPOSE_LOG_LEVEL', 'drafts:compose'),
}));

/**
 * POST /drafts/openapi — an OpenAPI 3.x or Swagger 2.0 document, as JSON or
 * YAML, becomes a reviewable draft: a Service for `info.title`, an API per tag
 * and an External Dependency per server host that is not the service's own.
 */
router.post('/openapi', fileProducerRoute({
  route: '/drafts/openapi',
  producer: OPENAPI_PRODUCER,
  producerVersion: OPENAPI_PRODUCER_VERSION,
  parse: parseOpenApi,
  ParseError: OpenApiParseError,
  maxChars: MAX_OPENAPI_CHARS,
  defaultTitle: 'openapi',
  needs: 'an OpenAPI import',
  parsedVia: 'yaml',
  log: producerLogger('OPENAPI_LOG_LEVEL', 'drafts:openapi'),
}));

/**
 * POST /drafts/kubernetes — a `---` stream of Kubernetes manifests becomes a
 * reviewable draft: a Service (or Data Store, by image) per Deployment,
 * StatefulSet or DaemonSet, an API per Service port exposed by the workload its
 * selector matches, a Data Store per PersistentVolumeClaim, and Calls / Depends
 * on per env URL. A `kind` with no reading is a drop reason, not a refusal.
 */
router.post('/kubernetes', fileProducerRoute({
  route: '/drafts/kubernetes',
  producer: K8S_PRODUCER,
  producerVersion: K8S_PRODUCER_VERSION,
  parse: parseKubernetes,
  ParseError: KubernetesParseError,
  maxChars: MAX_KUBERNETES_CHARS,
  defaultTitle: 'kubernetes',
  needs: 'a Kubernetes import',
  parsedVia: 'yaml',
  log: producerLogger('KUBERNETES_LOG_LEVEL', 'drafts:kubernetes'),
}));

/**
 * POST /drafts/sql — a SQL schema dump becomes a reviewable draft: a Data Store
 * per `CREATE TABLE` with its columns as attribute blocks, and a Depends on
 * group per foreign key, inline, table-level or in the trailing `ALTER TABLE …
 * ADD CONSTRAINT` form pg_dump emits. A statement it cannot read is a drop
 * reason; a file with no readable `CREATE TABLE` is the refusal.
 */
router.post('/sql', fileProducerRoute({
  route: '/drafts/sql',
  producer: SQL_PRODUCER,
  producerVersion: SQL_PRODUCER_VERSION,
  parse: parseSqlSchema,
  ParseError: SqlParseError,
  maxChars: MAX_SQL_CHARS,
  defaultTitle: 'sql-schema',
  needs: 'a SQL schema import',
  parsedVia: 'sql',
  log: producerLogger('SQL_SCHEMA_LOG_LEVEL', 'drafts:sql'),
}));

/**
 * POST /drafts/manifest — one dependency manifest becomes a reviewable draft:
 * a Service for the module the manifest declares (its name, version and runtime
 * as attributes, its own description as a text block) and an External
 * Dependency plus a `Depends on` group per DIRECT RUNTIME dependency. The
 * format — package.json, pyproject.toml, go.mod or Cargo.toml — is read off the
 * file's content, as the OpenAPI producer reads its dialect. A dev, test,
 * optional-extra or transitive dependency is a drop reason on an otherwise
 * ready draft; a file that is none of the four formats is the refusal.
 */
router.post('/manifest', fileProducerRoute({
  route: '/drafts/manifest',
  producer: MANIFEST_PRODUCER,
  producerVersion: MANIFEST_PRODUCER_VERSION,
  parse: parseManifest,
  ParseError: ManifestParseError,
  maxChars: MAX_MANIFEST_CHARS,
  defaultTitle: 'package-manifest',
  needs: 'a package manifest import',
  parsedVia: 'manifest',
  log: producerLogger('MANIFEST_LOG_LEVEL', 'drafts:manifest'),
}));

// ─── Decision routes ─────────────────────────────────────────────────────────
//
// These record the HUMAN LABEL and write nothing to the graph. Applying is a
// separate, explicit step. The split is deliberate: a person reviewing 30 items
// and then abandoning the draft has still produced 30 labelled examples, and
// those are the point of the corpus.

// Written only by the applier. Accepting them from a request body would let a
// client forge the record of what happened to a change.
const SYSTEM_KEYS = ['applyState', 'resultId', 'changeLogId', 'applyError', 'appliedAt'];

/**
 * PATCH /drafts/:id/items/:itemId — accept, edit or reject one item.
 *
 * Guarded on applyState 'pending' in the query itself rather than checked
 * first: a decision must not be able to change out from under an item that is
 * already being applied.
 */
router.patch('/:id/items/:itemId', async (req, res, next) => {
  try {
    const { decision, payload, note } = req.body ?? {};

    if (!['accepted', 'edited', 'rejected'].includes(decision)) {
      return res.status(400).json({ error: "decision must be 'accepted', 'edited' or 'rejected'" });
    }
    const forged = SYSTEM_KEYS.filter(k => k in (req.body ?? {}));
    if (forged.length) {
      return res.status(400).json({ error: `These are set by the applier, not the client: ${forged.join(', ')}` });
    }

    const draft = await Draft.findOne({ _id: req.params.id, workspaceId: req.workspaceId });
    if (!draft) return res.status(404).json({ error: 'Not found' });

    const item = draft.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (item.applyState !== 'pending') {
      return res.status(409).json({
        error: `This item was already applied (${item.applyState}) and cannot be re-decided.`,
      });
    }

    let accepted = null;
    if (decision === 'accepted') {
      // Copied verbatim rather than left null so the exporter stays a
      // single-pass map, and stays correct even if the normalizer changes.
      accepted = JSON.parse(JSON.stringify(item.proposed));
    } else if (decision === 'edited') {
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ error: 'An edited item requires a payload' });
      }
      const check = await validateItemPayload(item.kind, payload, req.workspaceId);
      if (!check.ok) return res.status(400).json({ error: check.error });
      accepted = check.value;
    }

    item.decision = decision;
    item.decisionVia = 'individual';
    item.decisionNote = typeof note === 'string' ? note : null;
    item.decidedBy = await resolveUserId(req);
    item.decidedAt = new Date();
    item.accepted = accepted;   // null for a rejection — the row itself survives

    draft.recountItems();
    await draft.save();

    res.json({ item: draft.items.id(req.params.itemId), counts: draft.counts });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /drafts/:id/items/:itemId/retarget — point a create at an existing
 * entity instead, turning it into an update.
 *
 * This is the manual resolution of a `duplicate_candidate`: fuzzy matches are
 * flagged and never merged automatically, so a person decides.
 */
router.post('/:id/items/:itemId/retarget', async (req, res, next) => {
  try {
    const { targetEntityId } = req.body ?? {};

    const draft = await Draft.findOne({ _id: req.params.id, workspaceId: req.workspaceId });
    if (!draft) return res.status(404).json({ error: 'Not found' });

    const item = draft.items.id(req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (item.kind !== 'entity') return res.status(400).json({ error: 'Only entity items can be retargeted' });
    if (item.applyState !== 'pending') {
      return res.status(409).json({ error: `Already applied (${item.applyState}).` });
    }

    if (targetEntityId === null) {
      item.op = 'create';
      item.targetEntityId = null;
      item.baseUpdatedAt = null;
      item.matchedBy = 'none';
    } else {
      // Scoped: an id from another workspace must not become a merge target.
      const target = await Entity.findOne({ _id: targetEntityId, workspaceId: req.workspaceId })
        .select('_id updatedAt').lean();
      if (!target) return res.status(404).json({ error: 'Target entity not found' });

      item.op = 'update';
      item.targetEntityId = target._id;
      item.baseUpdatedAt = target.updatedAt;   // staleness baseline for the applier
      item.matchedBy = 'manual';
    }

    // The duplicate flag has been resolved either way; the candidate reference
    // stays for the record.
    item.flags = item.flags.filter(f => f !== 'duplicate_candidate');
    await draft.save();

    res.json({ item: draft.items.id(req.params.itemId) });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /drafts/:id/decide-clean — accept every unflagged pending item.
 *
 * Deliberately refuses flagged items and reports how many it skipped. A bulk
 * action that swept up duplicates, coerced categories and dropped members would
 * be a rubber stamp, which is exactly what the human-approval requirement
 * exists to prevent.
 */
router.post('/:id/decide-clean', async (req, res, next) => {
  try {
    const draft = await Draft.findOne({ _id: req.params.id, workspaceId: req.workspaceId });
    if (!draft) return res.status(404).json({ error: 'Not found' });

    const decidedBy = await resolveUserId(req);
    const now = new Date();
    let accepted = 0, skippedFlagged = 0, skippedApplied = 0;

    for (const item of draft.items) {
      if (item.decision !== 'pending') continue;
      if (item.applyState !== 'pending') { skippedApplied++; continue; }
      if (item.flags?.length) { skippedFlagged++; continue; }

      item.decision = 'accepted';
      item.decisionVia = 'bulk';
      item.decidedBy = decidedBy;
      item.decidedAt = now;
      item.accepted = JSON.parse(JSON.stringify(item.proposed));
      accepted++;
    }

    draft.recountItems();
    await draft.save();

    res.json({
      accepted,
      skippedFlagged,
      skippedApplied,
      counts: draft.counts,
      message: skippedFlagged
        ? `Accepted ${accepted}. ${skippedFlagged} item(s) need a look — they were flagged.`
        : `Accepted ${accepted}.`,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /drafts/:id/apply — write the accepted items into the graph.
 *
 * The only endpoint in this feature that touches entities. Locked via
 * applyingAt with a conditional update, so check-and-claim is atomic and two
 * simultaneous applies cannot both run and double-write.
 */
router.post('/:id/apply', requireActor, async (req, res, next) => {
  const STALE_APPLY_MS = 5 * 60 * 1000;
  const cutoff = new Date(Date.now() - STALE_APPLY_MS);

  let claimed;
  try {
    claimed = await Draft.findOneAndUpdate(
      {
        _id: req.params.id,
        workspaceId: req.workspaceId,
        status: { $in: ['ready', 'partially_applied', 'applied'] },
        $or: [
          { applyingAt: null },
          { applyingAt: { $exists: false } },
          { applyingAt: { $lt: cutoff } },   // crashed mid-apply
        ],
      },
      { $set: { applyingAt: new Date() } },
      { new: true }
    );
  } catch (err) {
    return next(err);
  }

  if (!claimed) {
    // Either it does not exist here, or an apply is already in flight.
    const exists = await Draft.findOne({ _id: req.params.id, workspaceId: req.workspaceId })
      .select('_id applyingAt status').lean();
    if (!exists) return res.status(404).json({ error: 'Not found' });
    if (exists.applyingAt) return res.status(409).json({ error: 'This draft is already being applied.' });
    return res.status(409).json({ error: `A draft with status '${exists.status}' cannot be applied.` });
  }

  try {
    const actor = req.actor;   // set by requireActor; handles both session and MCP callers

    const summary = await applyDraft(claimed, { workspaceId: req.workspaceId, actor });

    // One event for the whole apply rather than a burst of per-entity ones, so
    // a 30-item apply does not flood every open tab.
    broadcast('draft:applied', {
      draftId: String(claimed._id),
      ...summary,
      actor: { label: actor.label, type: actor.type },
    }, { workspaceId: req.workspaceId, excludeClientId: req.headers['x-sse-client-id'] ?? null });

    res.json({ ...summary, status: claimed.status, counts: claimed.counts });
  } catch (err) {
    console.error('[drafts] apply failed:', err.message);
    next(err);
  } finally {
    await Draft.updateOne({ _id: req.params.id }, { $set: { applyingAt: null } })
      .catch(e => console.error('[drafts] could not clear apply lock:', e.message));
  }
});

/**
 * GET /drafts/:id/export — this draft as one JSONL training record.
 *
 * Pseudonymised on the way out even though the caller owns the data, because
 * the point of the endpoint is producing something safe to move *out* of the
 * app — into a corpus, a fine-tune job, a bug report. An export that carried
 * real ids would be unsafe to hand anywhere, which would defeat it.
 *
 * Runs no query beyond fetching the draft: if this ever needs a join, the
 * Draft schema is missing something and that is the bug to fix.
 */
router.get('/:id/export', async (req, res, next) => {
  try {
    let pseudonym;
    try {
      pseudonym = makePseudonymizer(process.env.EXPORT_HMAC_SECRET);
    } catch (err) {
      // 503 as before — the endpoint is unconfigured, not the request wrong —
      // but as a code rather than the thrown sentence, which named the
      // environment variable the deployment is missing (KOL-075). The reason
      // is worth saying once, to the log, where the operator can act on it.
      errorLog('light', `GET /drafts/${req.params.id}/export → 503 EXPORT_NOT_CONFIGURED (source: makePseudonymizer refused: ${err.message})`);
      return res.status(503).json({ error: 'EXPORT_NOT_CONFIGURED' });
    }

    const draft = await Draft.findOne({ _id: req.params.id, workspaceId: req.workspaceId }).lean();
    if (!draft) return res.status(404).json({ error: 'Not found' });

    const line = toJsonl(draft, {
      pseudonym,
      includeRawOutput: req.query.raw === '1',
    });

    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', `attachment; filename="draft-${req.params.id}.jsonl"`);
    res.send(line + '\n');
  } catch (err) {
    // A tripwire hit lands here. 500 is right: the record could not be produced
    // safely, and returning a partial one would be worse than failing.
    console.error('[drafts] export failed:', err.message);
    next(err);
  }
});

// GET /drafts/:id — the full draft including items and source text.
router.get('/:id', async (req, res, next) => {
  try {
    const draft = await Draft.findOne({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    }).lean();
    // 404 rather than 403 for a foreign id, matching the entities routes: the
    // API should not confirm that an id exists in someone else's workspace.
    if (!draft) return res.status(404).json({ error: 'Not found' });
    res.json(draft);
  } catch (err) {
    next(err);
  }
});

// DELETE /drafts/:id — soft. The row is the training corpus; discarding is
// a UI concern, and a discarded draft that was reviewed still carries a
// complete set of human labels.
router.delete('/:id', async (req, res, next) => {
  try {
    const draft = await Draft.findOneAndUpdate(
      { _id: req.params.id, workspaceId: req.workspaceId },
      { $set: { status: 'discarded' } },
      { new: true }
    ).select('_id status').lean();
    if (!draft) return res.status(404).json({ error: 'Not found' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
