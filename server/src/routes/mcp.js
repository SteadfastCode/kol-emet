import { Router } from 'express';
import { randomUUID } from 'crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import Entity, { BLOCK_TYPES, blockDataError } from '../models/Entity.js';
import RelationshipGroup from '../models/RelationshipGroup.js';
import { resolveGroupLabels } from '../lib/relationshipResolver.js';
import OpenQuestion from '../models/OpenQuestion.js';
import { mcpWorkspaceId, mcpWriteWorkspaceId, resolveMcpActor } from '../lib/mcpWorkspace.js';
// One shape, and one JSON log record, for every refused MCP request (KOL-047).
import { refuseMcp, mcpLogRecord, shortSession } from '../lib/mcpFailure.js';
import { MCP_READ_SCOPE, MCP_SCOPE_HEADER, isReadScopeRequest } from '../lib/mcpScope.js';
// Per-authorization connector identity (KOL-014).
import { isGrantToken, resolveGrant, runWithGrant } from '../lib/mcpGrants.js';
import EntityType from '../models/EntityType.js';
import RelationshipType from '../models/RelationshipType.js';
import { getCategories } from '../config/categories.js';
import { logCreate, logUpdate } from '../lib/changeLogger.js';
import { broadcastQuestionCreated } from '../lib/questionEvents.js';
import { openQuestionsIn, entriesIn, ownEntryIds } from '../lib/scopedPopulate.js';
import { searchTerm, keywordFilter } from '../lib/searchFilter.js';

const router = Router();

// Named in every refusal record and error body, so a log or a client can tell
// which of the two MCP endpoints answered (the other is /bridge/mcp).
const ENDPOINT = '/mcp';

// Actor and workspace resolution live in lib/mcpWorkspace.js, shared with /bridge/mcp.

// ─── Auth ────────────────────────────────────────────────────────────────────

// off | light | normal | verbose — the gate's behaviour depends on process
// configuration that only exists on the deployed box, so the default tier
// records the decision it reached and every refusal, and says where each came
// from. Resolved per call, not at module load, so it can't depend on import
// order.
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };
function log(level, msg) {
  const active = LEVELS[process.env.MCP_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[mcp:${level}] ${msg}`);
}

// Both read once, at module load: the gate's answer is a property of how the
// process was started, not of the request, so it is decided and logged exactly
// once here rather than re-derived per request.
const MCP_TOKEN = process.env.MCP_BEARER_TOKEN;
const IS_PROD = process.env.NODE_ENV === 'production';

/**
 * With no token configured there is nothing to compare against, and the two
 * defensible answers differ by environment:
 *
 *   development — stay open, so a local Claude Code session can talk to the
 *                 endpoint without a secret. This is the long-standing
 *                 "dev mode" and is unchanged.
 *   production  — refuse. `/mcp` is the second front door into tenant content
 *                 and the only one not behind `requireAuth`; reading an unset
 *                 token as "no auth needed" publishes every tool below to the
 *                 internet unauthenticated. An unset token in a deployed
 *                 process is a misconfiguration, and 503 says exactly that:
 *                 the endpoint exists and is not configured to serve.
 */
const DISABLED = !MCP_TOKEN && IS_PROD;

if (DISABLED) {
  log('light', 'gate is DISABLED: MCP_BEARER_TOKEN unset while NODE_ENV=production (source: process.env at module load) — every /mcp request answers 503 until the token is set and the process restarts');
} else if (!MCP_TOKEN) {
  log('light', `gate is OPEN: MCP_BEARER_TOKEN unset while NODE_ENV=${process.env.NODE_ENV ?? 'unset'} (source: process.env at module load) — dev mode, /mcp serves unauthenticated requests`);
} else {
  log('light', 'gate is ENFORCED: bearer token required (source: MCP_BEARER_TOKEN at module load)');
}

/**
 * ─── Two credentials, one gate (KOL-014) ─────────────────────────────────────
 * A request may present either:
 *
 *   a **grant token** — opaque, `kmg_`-prefixed, minted by one `POST
 *     /oauth/token` and stored with the account and workspace that approved it
 *     (lib/mcpGrants.js). This is what the Claude.ai connector gets now, and
 *     it is the only credential that names *a user*: the grant rides the
 *     request in an async-local store so every tool below resolves its
 *     workspace from the identity that authorized, not from a global.
 *   the **env token** `MCP_BEARER_TOKEN` — one shared secret for the whole
 *     deployment, which cannot name a user and therefore still falls back to
 *     `Settings.mcpUserId`. Kept working on purpose: it is what the existing
 *     connector, the chat relay (KOL-113) and local tooling hold today, and
 *     rotating every one of them is not a precondition for closing the
 *     multi-tenant hole.
 *
 * `DISABLED` loses its old meaning of "nothing can get in": with grants in the
 * database a production process with no env token is perfectly able to serve
 * authorized connectors, so an unset `MCP_BEARER_TOKEN` now only means *that
 * credential* is unavailable. Unauthenticated access in production is still
 * refused — the dev-mode open door is still conditioned on NODE_ENV.
 */
router.use(async (req, res, next) => {
  log('normal', `${req.method} ${req.path} — session: ${req.headers['mcp-session-id'] ?? 'none'} — auth: ${req.headers['authorization'] ? 'present' : 'missing'}`);

  const auth = req.headers['authorization'];
  const presented = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null;

  // A grant token is tried first and on its own merits: it is recognizable by
  // its prefix, so this costs a query only for a credential shaped like ours.
  if (isGrantToken(presented)) {
    const grant = await resolveGrant(presented, { source: `${req.method} ${ENDPOINT}` });
    if (!grant) {
      return refuseMcp(req, res, {
        endpoint: ENDPOINT, reason: 'unauthorized', log,
        source: 'the presented connector grant is unknown or revoked — re-authorize the connector',
      });
    }
    req.mcpGrant = grant;
    log('light', `request authorized as user ${grant.userId} (source: connector grant ${grant.fingerprint}, pinned workspace ${grant.pinnedWorkspaceId ?? 'none'})`);
    return next();
  }

  if (MCP_TOKEN && presented === MCP_TOKEN) {
    log('normal', 'request authorized by the shared MCP_BEARER_TOKEN (source: the environment) — its identity is the global Settings.mcpUserId');
    return next();
  }

  if (DISABLED && !presented) {
    return refuseMcp(req, res, {
      endpoint: ENDPOINT, reason: 'not_configured', log,
      source: 'MCP_BEARER_TOKEN unset while NODE_ENV=production, read at module load, and the request presented no connector grant',
    });
  }
  if (!MCP_TOKEN && !IS_PROD && !presented) return next(); // dev mode: no token required

  // The rejected header is a credential someone typed; verbose only, so it
  // never lands in a deployed log by default. The record below says whether
  // one was presented at all, never its value.
  log('verbose', `rejected Authorization header: ${auth ?? '(none)'}`);
  return refuseMcp(req, res, {
    endpoint: ENDPOINT, reason: 'unauthorized', log,
    source: `Authorization header ${presented ? 'matched neither a connector grant nor MCP_BEARER_TOKEN' : 'absent'}`,
  });
});

// ─── Tool definitions ─────────────────────────────────────────────────────────

const BlockInput = z.object({
  type: z.enum(BLOCK_TYPES),
  order: z.number().optional(),
  data: z.record(z.unknown()),
});

// Category names are each workspace's own (the EntityType registry), and a
// session's tool schemas are fixed when it is created while its workspace is
// resolved per call — so the schemas take any string and point the model at
// list_entity_types. The write itself is the gate: Entity's categoryValidator
// refuses a name the workspace has no type for, and the tool returns its message.
const CATEGORY_HINT = 'call list_entity_types for the valid names';

// The same argument one field over, for relationship labels (KOL-203). The
// RelationshipType registry is this workspace's label vocabulary: the generator
// has read it into its prompt since KOL-159 and the Settings screen offers it to
// a human, but the connector — the other AI writer — could not see it, so a
// claude.ai session invented a label and a workspace's vocabulary split into
// `owns` / `Owns` / `owner of`. Unlike a category, the registry is NOT a gate:
// a member label is a free string by design (the registry pattern,
// docs/build-plan.md), so this is a hint and nothing stronger — the model is
// told where the existing words are, and an intentionally new one still writes.
const LABEL_HINT = 'call list_relationship_types for the words this workspace already uses';

// Reads are registered with `server.tool` and call mcpWorkspaceId(); the ten
// write tools are registered with the `writeTool` below and call
// mcpWriteWorkspaceId(), which is the same lookup plus the role the membership
// carries and a thrown refusal below `editor` (KOL-103). /mcp never passes
// through resolveWorkspace/requireWriteRole — it has its own bearer gate and
// every tool scopes itself — so this is where the write floor is enforced for
// the connector. A new write tool registered with `server.tool`, or reaching
// for mcpWorkspaceId(), is the mistake to look for; tests/http/writeRole.test.js
// drives every tool a viewer could call and fails on one that answers instead
// of refusing, and checks the read set against lib/mcpScope.js.
/**
 * @param {object}  [options]
 * @param {boolean} [options.readOnly] when true the ten write tools are not
 *   registered at all, so this session advertises — and can call — only
 *   MCP_READ_TOOLS. This is what the in-app assistant's relay gets (KOL-113):
 *   it reaches `/mcp` with the connector's bearer token, so without it a chat
 *   message could spend the connector's write access on behalf of a caller who
 *   has none. Not registering them, rather than refusing inside them, so the
 *   model is never offered a tool it cannot use. See lib/mcpScope.js.
 */
function createMcpServer({ readOnly = false } = {}) {
  const server = new McpServer({ name: 'kol-emet', version: '0.1.0' });

  /** How every write tool is registered: a no-op on a read-only session. */
  const writeTool = (...args) => (readOnly ? undefined : server.tool(...args));

  server.tool(
    'search_entities',
    'Search wiki entities by keyword, tag, or category. Returns id, title, category, summary, and tags.',
    {
      q: z.string().optional().describe('Keyword to search title, summary, and block content'),
      tag: z.string().optional().describe('Filter by tag'),
      category: z.string().optional().describe(`Filter by entity type name, exactly as spelled — ${CATEGORY_HINT}`),
    },
    async ({ q, tag, category }) => {
      const filter = { workspaceId: await mcpWorkspaceId() };
      // Shared with GET /entities and the chat assistant's copy of this tool.
      // searchTerm trims, caps and types each value; the keyword is escaped
      // before it is compiled, so `C++ (v2)` searches instead of throwing a
      // SyntaxError the model sees as a tool error. See lib/searchFilter.js.
      const [term, categoryName, tagName] = [q, category, tag].map(searchTerm);
      if (categoryName) filter.category = categoryName;
      if (tagName) filter.tags = tagName;
      if (term) Object.assign(filter, keywordFilter(term));
      const entities = await Entity.find(filter)
        .sort({ title: 1 })
        .populate(openQuestionsIn(filter.workspaceId));
      return { content: [{ type: 'text', text: JSON.stringify(entities, null, 2) }] };
    }
  );

  server.tool(
    'get_entity',
    'Retrieve a single wiki entity by its id, including all blocks and resolved relationship labels. ' +
    'Relationship labels in the response are already resolved using the sub-group label resolution system — ' +
    'use resolvedLabel on each member for the correct contextual label.',
    { id: z.string().describe('MongoDB ObjectId of the entity') },
    async ({ id }) => {
      const workspaceId = await mcpWorkspaceId();
      const entity = await Entity.findOne({ _id: id, workspaceId })
        .populate(openQuestionsIn(workspaceId)).lean();
      if (!entity) throw new Error(`Entity not found: ${id}`);
      const rawGroups = await RelationshipGroup.find({
        workspaceId,
        members: { $elemMatch: { refId: id, refModel: 'Entity' } },
      }).lean();
      const relationships = await resolveGroupLabels(rawGroups, id, workspaceId);
      return { content: [{ type: 'text', text: JSON.stringify({ ...entity, relationships }, null, 2) }] };
    }
  );

  server.tool(
    'list_entity_types',
    "List this workspace's entity types — the only valid values for an entity's category. " +
    'Returns name, icon, color and order for each, in display order. ' +
    'Call this before create_entity, or before changing a category with update_entity.',
    {},
    async () => {
      const workspaceId = await mcpWorkspaceId();
      // Sorted as GET /entity-types sorts them.
      let types = await EntityType.find({ workspaceId })
        .sort({ order: 1, name: 1 })
        .select({ _id: 0, name: 1, icon: 1, color: 1, order: 1 })
        .lean();
      if (!types.length) {
        // A workspace that predates the registry is held to the built-in names
        // (lib/entityTypeRegistry.js); getCategories() returns those, so the
        // list names exactly what create_entity would accept.
        const names = await getCategories(workspaceId);
        log('light', `list_entity_types: workspace ${workspaceId} has no entity types, so the built-in categories were listed (source: getCategories fallback; backfill with scripts/seed-entity-types.js)`);
        types = names.map((name, order) => ({ name, icon: null, color: { bg: null, text: null }, order }));
      }
      log('verbose', `list_entity_types: ${types.length} type(s) for workspace ${workspaceId}: ${types.map(t => t.name).join(', ')}`);
      return { content: [{ type: 'text', text: JSON.stringify(types, null, 2) }] };
    }
  );

  // Registered with `server.tool`, beside list_entity_types and for the exactly
  // symmetrical reason: it only reads, so it carries no role check and a
  // read-only session (lib/mcpScope.js) advertises it too — the in-app
  // assistant's relay reads the vocabulary on the same terms the connector does.
  server.tool(
    'list_relationship_types',
    "List this workspace's relationship-label vocabulary — the words it already uses for " +
    'relationships, so a new one reuses an existing word instead of coining a near-duplicate ' +
    "(\"owns\" / \"Owns\" / \"owner of\" are three entries nobody wanted). " +
    'Returns name and scope for each, sorted by name. ' +
    "scope says which of a relationship's two label positions the word belongs to: " +
    "'group' names the group itself (add_relationship's groupLabel, update_group_label), " +
    "'member' names one member's role in it (add_relationship's members[].label, " +
    'add_member_to_relationship, update_relationship_label). ' +
    'Call this before add_relationship, add_member_to_relationship or update_relationship_label. ' +
    'Unlike list_entity_types this is advice, not a constraint: a label outside the list still ' +
    'writes, so coin a new word when the existing ones genuinely do not fit — and reuse one when they do.',
    {},
    async () => {
      const workspaceId = await mcpWorkspaceId();
      // Sorted and shaped as GET /relationship-types sorts them (by name), and
      // projected to the two fields the generator reads for the same job
      // (lib/generator.js) — the vocabulary is the words and their position,
      // and ids, categories and timestamps are nothing the model can act on.
      const types = await RelationshipType.find({ workspaceId })
        .sort({ name: 1 })
        .select({ _id: 0, name: 1, scope: 1 })
        .lean();
      // An empty vocabulary is an answer, not an error: a workspace seeded from
      // a template with no relationshipTypes, or one whose types were all
      // deleted, has nothing to reuse and the model should coin freely. Said at
      // 'light' because the silent version of this is indistinguishable from a
      // workspace lookup that went to the wrong tenant.
      if (!types.length) {
        log('light', `list_relationship_types: workspace ${workspaceId} holds no relationship types, so an empty vocabulary was listed (source: RelationshipType.find returned nothing; seed with lib/workspaceSeeder.js or POST /relationship-types)`);
      }
      log('verbose', `list_relationship_types: ${types.length} type(s) for workspace ${workspaceId}: ${types.map(t => `${t.name} (${t.scope})`).join(', ')}`);
      return { content: [{ type: 'text', text: JSON.stringify(types, null, 2) }] };
    }
  );

  writeTool(
    'create_entity',
    'Add a new wiki entity. Use blocks for structured content. ' +
    "category must name one of this workspace's entity types exactly — call list_entity_types first; any other name is refused.",
    {
      title: z.string(),
      category: z.string().describe(`Entity type name, exactly as list_entity_types returns it — ${CATEGORY_HINT}`),
      summary: z.string().optional().describe('One-line description'),
      tags: z.array(z.string()).optional(),
      blocks: z.array(BlockInput).optional().describe(
        'Content blocks. Types: text ({markdown}), attribute ({label, value}), ' +
        'quote ({text, attribution?}), timeline_event ({date, description, sortKey?, era?, linkedEntryId?}). ' +
        'If omitted, a single empty text block is created. ' +
        'IMPORTANT: Relationships between entities are NOT created via blocks — use add_relationship instead.'
      ),
    },
    async (data) => {
      if (data.blocks) {
        data.blocks = [...data.blocks]
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map((b, i) => ({ ...b, order: i }));
        // `BlockInput.data` is `z.record(z.unknown())` — the schema says "an
        // object" and nothing further, so the per-type shape rules (KOL-142)
        // are asked here: the same leaf routes/entities.js, the draft applier
        // and the importer call. This path writes with Entity.create rather
        // than through POST /entities, so without it the connector is the one
        // writer that can still plant a gallery no reader will show.
        const blockError = data.blocks.map(b => blockDataError(b)).find(Boolean);
        if (blockError) throw new Error(blockError);
      }
      const entity = await Entity.create({ ...data, workspaceId: await mcpWriteWorkspaceId() });
      const actor = await resolveMcpActor();
      if (actor) {
        logCreate(entity.toObject(), actor).catch(err => console.error('[changelog] logCreate failed:', err));
      }
      return { content: [{ type: 'text', text: JSON.stringify(entity, null, 2) }] };
    }
  );

  writeTool(
    'update_entity',
    'Edit an existing wiki entity. Only provided fields are updated. To update blocks, pass the full blocks array — unlisted blocks are removed. ' +
    "A new category must name one of this workspace's entity types exactly — call list_entity_types first; any other name is refused.",
    {
      id: z.string().describe('MongoDB ObjectId of the entity'),
      title: z.string().optional(),
      category: z.string().optional().describe(`Entity type name, exactly as list_entity_types returns it — ${CATEGORY_HINT}`),
      summary: z.string().optional(),
      tags: z.array(z.string()).optional(),
      blocks: z.array(BlockInput).optional(),
    },
    async ({ id, ...data }) => {
      if (data.blocks) {
        data.blocks = [...data.blocks]
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map((b, i) => ({ ...b, order: i }));
        // `BlockInput.data` is `z.record(z.unknown())` — the schema says "an
        // object" and nothing further, so the per-type shape rules (KOL-142)
        // are asked here: the same leaf routes/entities.js, the draft applier
        // and the importer call. This path writes with Entity.create rather
        // than through POST /entities, so without it the connector is the one
        // writer that can still plant a gallery no reader will show.
        const blockError = data.blocks.map(b => blockDataError(b)).find(Boolean);
        if (blockError) throw new Error(blockError);
      }
      const workspaceId = await mcpWriteWorkspaceId();
      const before = await Entity.findOne({ _id: id, workspaceId }).lean();
      if (!before) throw new Error(`Entity not found: ${id}`);
      const after = await Entity.findOneAndUpdate({ _id: id, workspaceId }, data, { new: true, runValidators: true })
        .populate(openQuestionsIn(workspaceId));
      if (!after) throw new Error(`Entity not found: ${id}`);
      const actor = await resolveMcpActor();
      if (actor) {
        logUpdate(before, after.toObject(), actor).catch(err => console.error('[changelog] logUpdate failed:', err));
      }
      return { content: [{ type: 'text', text: JSON.stringify(after, null, 2) }] };
    }
  );

  writeTool(
    'add_open_question',
    'Create a new open question and link it to one or more entities.',
    {
      question: z.string().describe('The unresolved question'),
      entry_ids: z.array(z.string()).describe('MongoDB ObjectIds of entities to link this question to'),
    },
    async ({ question, entry_ids: requested }) => {
      const workspaceId = await mcpWriteWorkspaceId();
      // Same rule as POST /open-questions: only this workspace's entities.
      const entry_ids = await ownEntryIds(requested, workspaceId);
      const oq = await OpenQuestion.create({ question, entry_ids, workspaceId });
      if (entry_ids.length) {
        await Entity.updateMany(
          { _id: { $in: entry_ids }, workspaceId },
          { $addToSet: { open_questions: oq._id } }
        );
      }
      // This tool writes the collection directly rather than through
      // `POST /open-questions`, so it emits that route's frame itself — a
      // question an agent raised appearing in the open tab is the whole point
      // of the feature (KOL-116). No client to exclude: the caller is an MCP
      // session, not a browser holding an `/events` stream.
      broadcastQuestionCreated(oq, { workspaceId, source: 'MCP add_open_question' });
      return { content: [{ type: 'text', text: JSON.stringify(oq, null, 2) }] };
    }
  );

  server.tool(
    'list_open_questions',
    'Return all open questions, optionally filtered by status',
    {
      status: z.enum(['open', 'resolved']).optional(),
    },
    async ({ status }) => {
      const filter = { workspaceId: await mcpWorkspaceId() };
      if (status) filter.status = status;
      const questions = await OpenQuestion.find(filter)
        .sort({ createdAt: -1 })
        .populate(entriesIn(filter.workspaceId));
      return { content: [{ type: 'text', text: JSON.stringify(questions, null, 2) }] };
    }
  );

  // ─── Relationships ───────────────────────────────────────────────────────────
  //
  // RELATIONSHIP DATA MODEL
  // ─────────────────────────────────────────────────────────────────────────
  // Relationships are stored as RelationshipGroups — named groups of 2+ entities
  // where each member has a label (their role in the group) and optional notes.
  //
  // Groups can be nested: a sub-group is a more specific slice of a parent group.
  // When displaying co-members, the label from the MOST SPECIFIC shared group wins.
  // "Most specific" = deepest in the tree; tie-break = smallest group.
  // CRITICAL: both the viewer AND the co-member must be in a sub-group for that
  // sub-group's label to apply. Add every person to every group they belong to —
  // this feels redundant but is required for correct label resolution.
  //
  // BUILDING TIERED RELATIONSHIPS — the Elias family as a worked example:
  //
  // Target tree:
  //   Elias Family                          ← top-level group (all family members)
  //   ├── Eldan-Ruth Marriage               ← sub-group (only Eldan + Ruth)
  //   └── Elias Parentage                   ← sub-group (parents + all children)
  //       └── Elias Siblings                ← sub-group (children only)
  //           └── Elias Twins               ← sub-group (only the twin pair)
  //
  // Step 1 — Create every group in one add_relationship call each.
  //          Pass all members upfront; use add_member_to_relationship only
  //          if you discover additional members later.
  //
  //   add_relationship(groupLabel:"Elias Family", members:[
  //     {entityId:Eldan, label:"father"}, {entityId:Ruth,  label:"mother"},
  //     {entityId:Ethan, label:"son"},    {entityId:Naomi, label:"daughter"},
  //     {entityId:TwinA, label:"son"},    {entityId:TwinB, label:"son"} ])
  //
  //   add_relationship(groupLabel:"Eldan-Ruth Marriage", members:[
  //     {entityId:Eldan, label:"husband"}, {entityId:Ruth, label:"wife"} ])
  //
  //   add_relationship(groupLabel:"Elias Parentage", members:[
  //     {entityId:Eldan, label:"father"}, {entityId:Ruth,  label:"mother"},
  //     {entityId:Ethan, label:"son"},    {entityId:Naomi, label:"daughter"},
  //     {entityId:TwinA, label:"son"},    {entityId:TwinB, label:"son"} ])
  //
  //   add_relationship(groupLabel:"Elias Siblings", members:[
  //     {entityId:Ethan, label:"brother"}, {entityId:Naomi, label:"sister"},
  //     {entityId:TwinA, label:"brother"}, {entityId:TwinB, label:"brother"} ])
  //
  //   add_relationship(groupLabel:"Elias Twins", members:[
  //     {entityId:TwinA, label:"twin brother"}, {entityId:TwinB, label:"twin brother"} ])
  //
  // Step 2 — Link sub-groups (build bottom-up so each link is already valid):
  //   add_subgroup_to_relationship(siblingsGroupId, twinsGroupId)      // twins ⊂ siblings
  //   add_subgroup_to_relationship(parentageGroupId, siblingsGroupId)  // siblings ⊂ parentage
  //   add_subgroup_to_relationship(familyGroupId, parentageGroupId)    // parentage ⊂ family
  //   add_subgroup_to_relationship(familyGroupId, marriageGroupId)     // marriage ⊂ family
  //
  // How label resolution plays out when any member views "Elias Family":
  //   • Ethan viewing Naomi  → siblings (depth 2 via parentage) → "sister" ✓
  //   • Ethan viewing TwinA  → twins (depth 3) → "twin brother" ✓
  //   • Ethan viewing Eldan  → marriage doesn't apply (Ethan isn't in it);
  //                            parentage (depth 1) → "father" ✓
  //   • Eldan viewing Ruth   → both in marriage (depth 1, 2 members) AND parentage
  //                            (depth 1, larger); marriage wins the tie by being
  //                            smaller → "wife" ✓
  //   • Eldan viewing Ethan  → siblings doesn't apply (Eldan isn't in it);
  //                            parentage (depth 1) → "son" ✓
  // ─────────────────────────────────────────────────────────────────────────

  writeTool(
    'add_relationship',
    'Create a relationship group with all its members in one call. This is the ONLY way to link entities — never use blocks for this. ' +
    'Pass every member upfront in the members array (minimum 2). Each member needs an entityId and a role label. ' +
    'Be specific with labels: use "brother"/"sister" not "sibling", "twin brother" not "twin". ' +
    'Reuse the words this workspace already has rather than coining a near-duplicate — ' +
    'call list_relationship_types first, as you would call list_entity_types before create_entity. ' +
    'groupLabel names the group itself (e.g. "Elias Family"). ' +
    'For tiered families (where siblings should show as "brother"/"sister" rather than "son"/"daughter"), follow the BUILDING TIERED RELATIONSHIPS guide in the relationship tools section. ' +
    'Returns the created group with its _id — save it for add_member_to_relationship and add_subgroup_to_relationship calls.',
    {
      groupLabel: z.string().optional().describe(`Name for the relationship group, e.g. "Elias Family" — ${LABEL_HINT} (scope 'group')`),
      members: z.array(z.object({
        entityId: z.string().describe('MongoDB ObjectId of the entity'),
        label:    z.string().optional().describe(`Role label, e.g. "father", "sister", "twin brother" — ${LABEL_HINT} (scope 'member')`),
        notes:    z.string().optional().describe('Optional notes on this membership'),
      })).min(2).describe('All members of the group. Minimum 2.'),
    },
    async ({ groupLabel, members }) => {
      const workspaceId = await mcpWriteWorkspaceId();
      const group = await RelationshipGroup.create({
        label: groupLabel ?? null,
        workspaceId,
        members: members.map(m => ({ refId: m.entityId, refModel: 'Entity', label: m.label ?? null, notes: m.notes ?? null })),
      });
      await Entity.updateMany(
        { _id: { $in: members.map(m => m.entityId) }, workspaceId },
        { $addToSet: { relationships: group._id } }
      );
      return { content: [{ type: 'text', text: JSON.stringify(group, null, 2) }] };
    }
  );

  writeTool(
    'add_member_to_relationship',
    'Add one or more members to an existing relationship group in a single call. ' +
    'Use this when you have additional members to add after the group was created, or when adding the same person to multiple groups as part of building a tiered structure. ' +
    'Labels must be specific to each person\'s gender and role (e.g. "brother" or "sister", not "sibling"; "twin brother" not "twin"), ' +
    'and should reuse this workspace\'s existing vocabulary — call list_relationship_types first. ' +
    'When building tiered relationships, add the same person to BOTH the broad group and the narrow sub-group — each with the label appropriate to that group\'s level of specificity.',
    {
      groupId: z.string().describe('MongoDB ObjectId of the relationship group'),
      members: z.array(z.object({
        entityId: z.string().describe('MongoDB ObjectId of the entity to add'),
        label:    z.string().optional().describe(`Role label for this entity, e.g. "daughter", "brother" — ${LABEL_HINT} (scope 'member')`),
        notes:    z.string().optional().describe('Optional notes on this membership'),
      })).min(1).describe('One or more members to add. All must be new to this group.'),
    },
    async ({ groupId, members }) => {
      const workspaceId = await mcpWriteWorkspaceId();
      const group = await RelationshipGroup.findOne({ _id: groupId, workspaceId });
      if (!group) throw new Error(`Relationship group not found: ${groupId}`);
      const existingIds = new Set(
        group.members.filter(m => m.refModel === 'Entity').map(m => String(m.refId))
      );
      const duplicates = members.filter(m => existingIds.has(String(m.entityId)));
      if (duplicates.length) {
        throw new Error(`Already a member of this group: ${duplicates.map(m => m.entityId).join(', ')}`);
      }
      for (const m of members) {
        group.members.push({ refId: m.entityId, refModel: 'Entity', label: m.label ?? null, notes: m.notes ?? null });
      }
      await group.save();
      await Entity.updateMany(
        { _id: { $in: members.map(m => m.entityId) }, workspaceId },
        { $addToSet: { relationships: group._id } }
      );
      return { content: [{ type: 'text', text: JSON.stringify(group, null, 2) }] };
    }
  );

  writeTool(
    'update_group_label',
    'Rename or clear the label of a relationship group (e.g. rename "parentage" to "Elias Family", or pass null to remove the label).',
    {
      groupId: z.string().describe('MongoDB ObjectId of the relationship group'),
      label:   z.string().nullable().describe('New group label, or null to clear it'),
    },
    async ({ groupId, label }) => {
      const group = await RelationshipGroup.findOneAndUpdate(
        { _id: groupId, workspaceId: await mcpWriteWorkspaceId() },
        { label: label ?? null },
        { new: true, runValidators: true }
      );
      if (!group) throw new Error(`Relationship group not found: ${groupId}`);
      return { content: [{ type: 'text', text: JSON.stringify(group, null, 2) }] };
    }
  );

  writeTool(
    'remove_relationship',
    "Remove an entity's membership from a relationship group. If the group drops below 2 members it is automatically deleted. " +
    "Does NOT remove the entity from any sub-groups — use remove_subgroup_from_relationship first if you are dismantling a tiered structure.",
    {
      groupId:  z.string().describe('MongoDB ObjectId of the relationship group'),
      entityId: z.string().describe('MongoDB ObjectId of the entity to remove'),
    },
    async ({ groupId, entityId }) => {
      const workspaceId = await mcpWriteWorkspaceId();
      const group = await RelationshipGroup.findOne({ _id: groupId, workspaceId });
      if (!group) throw new Error(`Relationship group not found: ${groupId}`);
      group.members = group.members.filter(
        m => !(m.refModel === 'Entity' && String(m.refId) === String(entityId))
      );
      await Entity.updateOne({ _id: entityId, workspaceId }, { $pull: { relationships: group._id } });
      const entityMembers = group.members.filter(m => m.refModel === 'Entity');
      if (entityMembers.length < 2) {
        for (const m of entityMembers) {
          await Entity.updateOne({ _id: m.refId, workspaceId }, { $pull: { relationships: group._id } });
        }
        await group.deleteOne();
        return { content: [{ type: 'text', text: 'Relationship removed and orphaned group deleted.' }] };
      }
      await group.save();
      return { content: [{ type: 'text', text: 'Relationship removed.' }] };
    }
  );

  writeTool(
    'update_relationship_label',
    "Update a specific member's label or notes within a relationship group. " +
    "Use this to correct a label after creation (e.g. change 'son' to 'adopted son'). " +
    'Call list_relationship_types first and correct it to a word this workspace already uses, ' +
    'rather than to a second spelling of one. ' +
    "Remember: when sub-groups are in play, the displayed label uses the most specific shared group — " +
    "updating a label in the parent group may have no visible effect if a sub-group label takes precedence.",
    {
      groupId:  z.string().describe('MongoDB ObjectId of the relationship group'),
      entityId: z.string().describe('MongoDB ObjectId of the entity whose label to update'),
      label:    z.string().nullable().optional().describe(`New label, or null to clear it — ${LABEL_HINT} (scope 'member')`),
      notes:    z.string().nullable().optional().describe('New notes, or null to clear them'),
    },
    async ({ groupId, entityId, label, notes }) => {
      const group = await RelationshipGroup.findOne({ _id: groupId, workspaceId: await mcpWriteWorkspaceId() });
      if (!group) throw new Error(`Relationship group not found: ${groupId}`);
      const member = group.members.find(
        m => m.refModel === 'Entity' && String(m.refId) === String(entityId)
      );
      if (!member) throw new Error(`Member ${entityId} not found in group ${groupId}`);
      if (label !== undefined) member.label = label;
      if (notes !== undefined) member.notes = notes;
      await group.save();
      return { content: [{ type: 'text', text: JSON.stringify(group, null, 2) }] };
    }
  );

  writeTool(
    'add_subgroup_to_relationship',
    'Link an existing relationship group as a sub-group of a broader group, enabling context-correct label display. ' +
    'When viewing a co-member, the label comes from the most specific (deepest) group that contains BOTH the viewer and that co-member. ' +
    'Sub-groups are more specific than their parent, so their labels take precedence. ' +
    '\n\nOptional linkLabel: if provided, the sub-group is shown as a collapsed reference row in the parent ' +
    '(e.g. linkLabel "Inhabitant" on an "Elias Family" sub-group shows "Inhabitant: Elias Family" in the parent view, ' +
    'and individual family members are NOT shown as direct co-members of the parent). ' +
    'If omitted, the sub-group is hidden from the top-level view and its members merge into the parent for display.' +
    '\n\nEXAMPLE — the Elias family tree (build all groups first, then link bottom-up):\n' +
    '  add_subgroup_to_relationship(siblingsGroupId, twinsGroupId)      // twins ⊂ siblings\n' +
    '  add_subgroup_to_relationship(parentageGroupId, siblingsGroupId)  // siblings ⊂ parentage\n' +
    '  add_subgroup_to_relationship(familyGroupId, parentageGroupId)    // parentage ⊂ family\n' +
    '  add_subgroup_to_relationship(familyGroupId, marriageGroupId)     // marriage ⊂ family\n' +
    '  → Ethan viewing Naomi in the family group shows "sister" (from siblings, depth 2)\n' +
    '    not "daughter" (from family/parentage, depth 0-1). TwinA viewing TwinB shows\n' +
    '    "twin brother" (from twins, depth 3).\n' +
    '\nKEY REQUIREMENT: members must be in BOTH the parent group and the sub-group. ' +
    'If a member is only in the sub-group they will not appear in the parent group view at all.',
    {
      parentGroupId: z.string().describe('MongoDB ObjectId of the broader/parent group'),
      subGroupId:    z.string().describe('MongoDB ObjectId of the narrower group to nest inside the parent'),
      linkLabel:     z.string().optional().describe(
        'Optional label for this sub-group link (e.g. "Inhabitant"). ' +
        'If set, the sub-group appears as a collapsed reference row in the parent view and its members are excluded from the parent\'s direct member list. ' +
        'If omitted, the sub-group is hidden from top-level and its members merge into the parent display.'
      ),
    },
    async ({ parentGroupId, subGroupId, linkLabel }) => {
      const workspaceId = await mcpWriteWorkspaceId();
      const parent = await RelationshipGroup.findOne({ _id: parentGroupId, workspaceId });
      if (!parent) throw new Error(`Parent group not found: ${parentGroupId}`);
      const child = await RelationshipGroup.findOne({ _id: subGroupId, workspaceId });
      if (!child) throw new Error(`Sub-group not found: ${subGroupId}`);
      if (String(parent._id) === String(child._id)) throw new Error('A group cannot be its own sub-group');
      const alreadyLinked = parent.members.some(
        m => m.refModel === 'RelationshipGroup' && String(m.refId) === String(subGroupId)
      );
      if (alreadyLinked) throw new Error('Group is already a sub-group of this parent');
      parent.members.push({ refId: subGroupId, refModel: 'RelationshipGroup', label: linkLabel ?? null, notes: null });
      await parent.save();
      return { content: [{ type: 'text', text: JSON.stringify(parent, null, 2) }] };
    }
  );

  writeTool(
    'remove_subgroup_from_relationship',
    'Unlink a sub-group from its parent relationship group. ' +
    'Any members of the sub-group who are not already direct members of the parent group will be automatically re-added to the parent (using the label they had in the sub-group) so no one disappears from the parent view.',
    {
      parentGroupId: z.string().describe('MongoDB ObjectId of the parent relationship group'),
      subGroupId:    z.string().describe('MongoDB ObjectId of the sub-group to unlink'),
    },
    async ({ parentGroupId, subGroupId }) => {
      const workspaceId = await mcpWriteWorkspaceId();
      const parent = await RelationshipGroup.findOne({ _id: parentGroupId, workspaceId });
      if (!parent) throw new Error(`Parent group not found: ${parentGroupId}`);
      const linked = parent.members.some(
        m => m.refModel === 'RelationshipGroup' && String(m.refId) === String(subGroupId)
      );
      if (!linked) throw new Error(`Group ${subGroupId} is not a sub-group of ${parentGroupId}`);
      parent.members = parent.members.filter(
        m => !(m.refModel === 'RelationshipGroup' && String(m.refId) === String(subGroupId))
      );
      const subGroup = await RelationshipGroup.findOne({ _id: subGroupId, workspaceId });
      const reAdded = [];
      if (subGroup) {
        const existingEntityIds = new Set(
          parent.members.filter(m => m.refModel === 'Entity').map(m => String(m.refId))
        );
        for (const subMember of subGroup.members.filter(m => m.refModel === 'Entity')) {
          if (!existingEntityIds.has(String(subMember.refId))) {
            parent.members.push({ refId: subMember.refId, refModel: 'Entity', label: subMember.label, notes: subMember.notes });
            await Entity.updateOne({ _id: subMember.refId, workspaceId }, { $addToSet: { relationships: parent._id } });
            reAdded.push(String(subMember.refId));
          }
        }
      }
      await parent.save();
      const msg = reAdded.length
        ? `Sub-group unlinked. Re-added ${reAdded.length} member(s) to parent: ${reAdded.join(', ')}`
        : 'Sub-group unlinked. No members needed to be re-added.';
      return { content: [{ type: 'text', text: msg }] };
    }
  );

  return server;
}

// ─── Session management ───────────────────────────────────────────────────────

// sessionId -> { transport, readOnly }. The scope is bound to the session
// rather than re-read per request: it is a property of the client that
// initialized it (the connector, or chat's read-only relay — see
// lib/mcpScope.js), and the tools it may call were decided then.
const sessions = new Map();

// Session ids this process issued and has since closed, newest last, capped.
// A refusal can then say *which* kind of session loss happened: an id this
// process closed (a client that kept using a session after DELETE, or after
// its transport dropped) logs `session_closed`, while one it never had logs
// `session_unknown` — a restart, a second instance, or a made-up id. Both
// answer the same 404 asking for a re-handshake; only the record tells them
// apart, and that distinction is what KOL-047 was filed to recover.
const CLOSED_SESSION_MEMORY = 256;
const closedSessions = new Map(); // sessionId -> { closedAt, source }

function rememberClosed(sessionId, source) {
  if (!sessionId) return;
  closedSessions.delete(sessionId);
  closedSessions.set(sessionId, { closedAt: new Date().toISOString(), source });
  // Bounded: this is a diagnostic, never a reason to hold memory for a client
  // that is gone. Oldest out first.
  while (closedSessions.size > CLOSED_SESSION_MEMORY) {
    closedSessions.delete(closedSessions.keys().next().value);
  }
}

router.post('/', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  console.log('[mcp] POST body:', JSON.stringify(req.body)?.slice(0, 200));

  if (sessionId && sessions.has(sessionId)) {
    console.log('[mcp] existing session:', sessionId);
    const { transport, readOnly, grantId } = sessions.get(sessionId);

    // A session is bound to the credential that opened it. Two connectors are
    // two accounts now (KOL-014), so a session id presented with a different
    // grant than the one it was initialized under would read and write the
    // first account's workspace with the second one's token. It cannot happen
    // legitimately — a session id is a secret handed to one client — so it
    // fails closed rather than re-resolving.
    const currentGrantId = req.mcpGrant ? String(req.mcpGrant._id) : null;
    if (currentGrantId !== (grantId ?? null)) {
      return refuseMcp(req, res, {
        endpoint: ENDPOINT, reason: 'session_identity_mismatch', log,
        source: `session ${shortSession(sessionId)} was initialized by ${grantId ? `connector grant ${grantId}` : 'the shared env token'} and this request presented ${currentGrantId ? `connector grant ${currentGrantId}` : 'the shared env token'}`,
      });
    }

    // Fails closed on the one mismatch that would be an escalation: a request
    // asking for read scope landing on a session that can write. It cannot
    // happen legitimately — a relay whose session this process forgot gets a
    // 404 below and initializes a new, read-only one — so the only ways here
    // are a session id reused across scopes or a caller trying to borrow the
    // connector's. The reverse is allowed: a request with no scope header on a
    // read-only session is narrower than it asks for, and that session has no
    // write tools registered to reach anyway.
    if (isReadScopeRequest(req.headers) && !readOnly) {
      return refuseMcp(req, res, {
        endpoint: ENDPOINT, reason: 'session_scope_mismatch', log,
        source: `${MCP_SCOPE_HEADER}: ${MCP_READ_SCOPE} on session ${shortSession(sessionId)}, which was initialized with write access`,
      });
    }

    // Intercept response to log what we're actually sending back
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let responseBody = '';
    res.write = (chunk, ...args) => { responseBody += chunk; return origWrite(chunk, ...args); };
    res.end = (chunk, ...args) => {
      if (chunk) responseBody += chunk;
      console.log(`[mcp] response for ${req.body?.method}: status=${res.statusCode} body=${responseBody.slice(0, 500)}`);
      return origEnd(chunk, ...args);
    };

    await runWithGrant(req.mcpGrant, () => transport.handleRequest(req, res, req.body));
    return;
  }

  if (!sessionId && isInitializeRequest(req.body)) {
    console.log('[mcp] new session — creating McpServer');
    // Whether this session may write is decided here, from the headers of the
    // request that opens it, and not revisited: chat's relay marks itself
    // read-only (KOL-113) while the Claude.ai connector sends no scope header
    // and keeps the write tools it has always had.
    const readOnly = isReadScopeRequest(req.headers);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (id) => {
        console.log('[mcp] session initialized:', id);
        sessions.set(id, { transport, readOnly, grantId: req.mcpGrant ? String(req.mcpGrant._id) : null });
      },
    });
    transport.onclose = () => {
      console.log('[mcp] session closed');
      for (const [k, v] of sessions) {
        if (v.transport !== transport) continue;
        sessions.delete(k);
        rememberClosed(k, 'the transport for this session closed');
        log('normal', `session ${shortSession(k)} closed (source: transport onclose) — ${sessions.size} live session(s) remain`);
      }
    };

    let server;
    try {
      server = createMcpServer({ readOnly });
      const toolNames = Object.keys(server._registeredTools ?? {});
      console.log('[mcp] registered tools:', toolNames.length ? toolNames : '(none)');
      // Light tier: which scope a session was opened in, and what asked for
      // it. A read-only session that should have been able to write — or a
      // writable one that should not have been — is invisible afterwards
      // otherwise, since the only trace is a tool the model never saw.
      log('light', `session opened ${readOnly ? 'READ-ONLY' : 'with write access'} (source: ${readOnly ? `${MCP_SCOPE_HEADER}: ${MCP_READ_SCOPE} on the initialize request` : 'no read scope header on the initialize request'}) — ${toolNames.length} tool(s) registered`);
    } catch (err) {
      console.error('[mcp] createMcpServer() threw:', err.message);
      return refuseMcp(req, res, {
        endpoint: ENDPOINT, reason: 'init_failed', log,
        source: `createMcpServer() threw: ${err.message}`,
      });
    }
    await server.connect(transport);
    await runWithGrant(req.mcpGrant, () => transport.handleRequest(req, res, req.body));
    return;
  }

  if (sessionId) {
    // Unknown session: 404 so the client re-initializes (MCP spec), instead of a 400 that stops it.
    // Sessions are in memory and every deploy forgets them; see routes/bridge.js for the incident.
    const closed = closedSessions.get(sessionId);
    return refuseMcp(req, res, {
      endpoint: ENDPOINT, reason: closed ? 'session_closed' : 'session_unknown', log,
      source: closed
        ? `this process issued the session and closed it at ${closed.closedAt} (${closed.source})`
        : "not in this process's session map and not among the sessions it closed — issued by another process, or lost when this one restarted",
      extra: { liveSessions: sessions.size },
    });
  }
  // The bare 400 from this branch was the incident (see lib/mcpFailure.js): a
  // client that believes it has a session, sending none, told only "missing or
  // invalid session ID" with no way to read "re-handshake" out of it.
  return refuseMcp(req, res, {
    endpoint: ENDPOINT, reason: 'session_missing', log,
    source: `no mcp-session-id header and the request was ${req.body?.method ? `method "${req.body.method}"` : 'not a JSON-RPC request'}, not initialize`,
  });
});

// JSON response mode does not use a persistent GET SSE stream
router.get('/', (req, res) => refuseMcp(req, res, {
  endpoint: ENDPOINT, reason: 'method_not_allowed', log, headers: { Allow: 'POST' },
  source: 'GET on /mcp: this endpoint runs in JSON response mode and opens no standalone SSE stream',
}));

router.delete('/', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'];
  console.log('[mcp] DELETE session:', sessionId);
  if (sessionId && sessions.has(sessionId)) {
    await sessions.get(sessionId).transport.close();
    sessions.delete(sessionId);
    rememberClosed(sessionId, 'DELETE /mcp from the client');
    log('light', `session ${shortSession(sessionId)} ended (source: DELETE ${ENDPOINT} from the client) — ${sessions.size} live session(s) remain`);
  } else if (sessionId) {
    // Not an error (the spec's DELETE is idempotent), but worth a record: a
    // client tearing down a session this process never had is the same loss
    // that makes its next call a 404.
    log('normal', mcpLogRecord({
      event: 'mcp_delete_unknown_session', endpoint: ENDPOINT, req, status: 204,
      source: "DELETE for a session id not in this process's session map",
      extra: { liveSessions: sessions.size },
    }));
  }
  res.status(204).send();
});

export default router;
