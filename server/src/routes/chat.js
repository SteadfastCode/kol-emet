/**
 * Multi-provider AI chat endpoint with wiki tool calling.
 *
 * Two tool-calling strategies are supported transparently:
 *
 *   Responses API  — providers with responsesApi:true, MCP_SERVER_URL configured,
 *                    AND the MCP connector standing in the caller's own
 *                    workspace (KOL-114 — see relayDecision). Uses
 *                    client.responses.create with type:'mcp'; the provider
 *                    calls the MCP server directly on our behalf.
 *
 *   Completions API — universal fallback, and the only path for a caller whose
 *                    workspace is not the connector's. Uses
 *                    client.chat.completions.create with type:'function' tools
 *                    executed server-side against req.workspaceId.
 *
 * Both paths emit identical SSE events to the client:
 *   { type: 'delta',   content: string }  — text chunk
 *   { type: 'done' }                      — stream complete
 *   { type: 'error',   message: string }  — fatal error
 *
 * When conversationId is provided the new user message and assistant response
 * are appended to the stored Conversation document after streaming completes.
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { resolveWorkspace } from '../middleware/workspace.js';
import {
  PROVIDERS, makeClient, isConfigured, listModels, missingConfig, resolveDefaultModel,
} from '../lib/aiProviders.js';
import Conversation from '../models/Conversation.js';
import UserMemory from '../models/UserMemory.js';
import Entity from '../models/Entity.js';
import RelationshipGroup from '../models/RelationshipGroup.js';
import { resolveGroupLabels } from '../lib/relationshipResolver.js';
import { getCategories } from '../config/categories.js';
import { TEMPLATES, hasTemplate } from '../config/templates.js';
import Workspace from '../models/Workspace.js';
import { extractAndSaveMemories, loadMemories } from '../lib/memoryExtractor.js';
import { personalScope } from '../lib/personalScope.js';
import { checkBudget, recordSpend } from '../lib/usageMeter.js';
import { LANE_CLOUD, LANE_SELF_HOSTED } from '../config/pricing.js';
import { searchTerm, keywordFilter } from '../lib/searchFilter.js';
import { MCP_READ_SCOPE, MCP_READ_TOOLS, MCP_SCOPE_HEADER } from '../lib/mcpScope.js';
import { mcpWorkspaceId } from '../lib/mcpWorkspace.js';

const router = Router();

/**
 * ─── Tiered debug logging ────────────────────────────────────────────────────
 * CHAT_LOG_LEVEL = off | light | normal | verbose (default light).
 *
 * The system prompt is the one part of a turn that leaves no trace: it is sent
 * to the provider and never stored, so an assistant answering as though it
 * were in the wrong workspace — the failure KOL-105 is about — looks identical
 * afterwards to one that simply got the question wrong. The light tier
 * therefore names the **source** of each domain sentence, not merely the text
 * it produced: whether the subject came from a stored template key or was
 * skipped for want of one, how many type names `getCategories()` supplied, and
 * how many remembered facts were appended.
 *   off     — nothing
 *   light   — one line per prompt build: the workspace, where each sentence
 *             came from, and the number of memories
 *   normal  — light, plus the domain sentences themselves
 *   verbose — normal, plus the whole prompt. Not a default at any tier: the
 *             remembered-context block is the user's own facts, and these logs
 *             outlive the chat.
 */
const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

/** Resolved per call, not at import, so a test can change the level. */
function chatLog(level, msg) {
  const active = LEVELS[process.env.CHAT_LOG_LEVEL] ?? LEVELS.light;
  if (active >= LEVELS[level]) console.log(`[chat:${level}] ${msg}`);
}

/**
 * Accumulates token usage across the several model calls one chat turn can make
 * (tool phase, then final answer). Charged once at the end of the turn rather
 * than per call, so one exchange is one ledger entry.
 */
function tally(ctx, usage) {
  if (!ctx?.usage || !usage) return;
  ctx.usage.promptTokens     += usage.prompt_tokens ?? 0;
  ctx.usage.completionTokens += usage.completion_tokens ?? 0;
  ctx.usage.calls            += 1;
}

// ─── System prompt ────────────────────────────────────────────────────────────

/**
 * The instructions that are true whatever the workspace holds. Every one of
 * them — search before answering, never invent, cite names — reads the same
 * for a wiki of invented worlds, a service catalogue or a case file, which is
 * why they are a constant while the sentences above them are built per
 * request. The two clauses that were specific to fiction are gone: the opening
 * "a world-building wiki", and "places, or lore" in the never-invent rule
 * (KOL-105).
 */
const DOMAIN_NEUTRAL_RULES =
  'You have access to wiki search tools — use them. ' +
  'ALWAYS call search_entities before answering questions about wiki content. ' +
  'Use get_entity when you need full details on a specific entity. ' +
  'NEVER invent entity names, relationships, or details the tools did not return. ' +
  'If search returns nothing, say so — do not fill the gap with invented content. ' +
  'Be concise. Cite entity names when referencing wiki content. ' +
  'You also have a save_memory tool — use it when the user shares something important ' +
  'or explicitly asks you to remember something.';

/**
 * What this workspace *is*, in sentences built from the request.
 *
 * Three facts, each only included when it is known, so the prompt never
 * contains an empty list or a guess:
 *
 *   - **its name**, which `PATCH /workspace` lets an owner set and which the
 *     prompt never carried, so the assistant could not say where it was;
 *   - **the template it was seeded from**, when the workspace recorded one
 *     (`Workspace.template`). The template's own `description` is the single
 *     sentence that says what the subject is. A workspace from before that was
 *     stored carries null and simply skips this line — `getTemplate()`'s
 *     fallback is deliberately *not* used here, because falling back to the
 *     default template's description would state the worldbuilding subject as
 *     fact for a workspace nobody seeded that way, which is the bug;
 *   - **its entity type names**, from the same `getCategories()` the tool
 *     schema's category enum is built from, so the prose and the enum cannot
 *     name different vocabularies.
 *
 * @param {{name?: string, template?: string|null, categories?: string[]}} workspace
 * @returns {{ text: string, source: string }} the sentences, and where each
 *   came from — the light log tier names the source, not just the result
 */
function describeWorkspace({ name, template, categories = [] } = {}) {
  const sentences = [];
  const sources = [];

  const title = typeof name === 'string' && name.trim() ? name.trim() : null;
  if (title) {
    sentences.push(`You are answering inside the workspace "${title}".`);
    sources.push('name from Workspace.name');
  } else {
    sources.push('no workspace name available');
  }

  const subject = hasTemplate(template) ? TEMPLATES[template].description : null;
  if (subject) {
    sentences.push(`Its subject: ${subject}`);
    sources.push(`subject from template "${template}"`);
  } else {
    sources.push(`no subject sentence (Workspace.template is ${template === undefined ? 'absent' : JSON.stringify(template)}, which names no template)`);
  }

  const types = categories.filter(c => typeof c === 'string' && c.trim());
  if (types.length) {
    sentences.push(`Its entities are of these types: ${types.join(', ')}.`);
    sources.push(`${types.length} type name(s) from getCategories()`);
  } else {
    sources.push('no type names (getCategories returned nothing)');
  }

  return { text: sentences.join(' '), source: sources.join('; ') };
}

/**
 * @param {string[]} memories facts recalled for this user and workspace
 * @param {{name?: string, template?: string|null, categories?: string[]}} workspace
 */
function buildSystemPrompt(memories = [], workspace = {}) {
  const domain = describeWorkspace(workspace);
  chatLog('light', `system prompt built for workspace ${workspace.id ?? 'unknown'} (source: ${domain.source}; ${memories.length} remembered fact(s))`);
  chatLog('normal', `domain sentences: ${domain.text || '(none)'}`);

  const base = [
    'You are an AI assistant integrated into Kol Emet, a wiki and knowledge graph.',
    domain.text,
    DOMAIN_NEUTRAL_RULES,
  ].filter(Boolean).join(' ');

  if (memories.length === 0) {
    chatLog('verbose', `system prompt: ${base}`);
    return base;
  }

  const memBlock =
    '\n\nREMEMBERED CONTEXT (from past conversations):\n' +
    memories.map(f => `- ${f}`).join('\n');

  chatLog('verbose', `system prompt: ${base + memBlock}`);
  return base + memBlock;
}

// ─── Responses API path (MCP tools) ──────────────────────────────────────────

/**
 * The deployment's own MCP endpoint, as a tool the provider calls for us —
 * **restricted to the read tools** (KOL-113).
 *
 * This hands a third party a credential into tenant content with
 * `require_approval: 'never'`, and `MCP_BEARER_TOKEN` is the *connector's*
 * identity: every tool behind it resolves its workspace and its role from
 * `Settings.mcpUserId`, not from whoever is chatting. Unrestricted, that made
 * `POST /chat` a way around the write floor — a viewer refused every write by
 * `requireWriteRole` could ask the assistant to create or delete an entity and
 * the write landed with the MCP user's role. Both halves of the restriction are
 * here: `allowed_tools`, which is the provider's to honour, and the scope
 * header, which routes/mcp.js honours by registering no write tools on this
 * session at all. See lib/mcpScope.js for why read-only is the floor until the
 * relay can carry the caller's own identity.
 *
 * Read-only is not by itself enough, because the *reads* are the connector's
 * too: `relayDecision()` below is what decides this definition is ever built,
 * and it only is when the connector stands in the caller's own workspace
 * (KOL-114).
 */
function mcpToolDef() {
  // Light tier: the relay's restriction is otherwise invisible — a write that
  // did not happen leaves nothing behind, and neither does a read tool chat
  // silently stopped offering because it is missing from MCP_READ_TOOLS.
  chatLog('light', `responses-api relay offering ${MCP_READ_TOOLS.length} read-only MCP tool(s) — ${MCP_READ_TOOLS.join(', ')} (source: MCP_READ_TOOLS in lib/mcpScope.js, sent as allowed_tools and ${MCP_SCOPE_HEADER}: ${MCP_READ_SCOPE})`);
  return {
    type: 'mcp',
    server_label: 'kol-emet',
    server_url: process.env.MCP_SERVER_URL,
    headers: {
      Authorization: `Bearer ${process.env.MCP_BEARER_TOKEN}`,
      [MCP_SCOPE_HEADER]: MCP_READ_SCOPE,
    },
    allowed_tools: [...MCP_READ_TOOLS],
    require_approval: 'never',
  };
}

/**
 * Whether this turn may take the Responses-API path — a tenancy question, not
 * only a capability one (KOL-114).
 *
 * The relay hands a third party `MCP_BEARER_TOKEN`, and that token is the
 * *connector's* identity: every tool behind it resolves its workspace from
 * `Settings.mcpUserId` (lib/mcpWorkspace.js), never from `req.workspaceId`.
 * KOL-113 closed the write half of that and left the read half open, which is
 * a tenancy bug of its own: a member of workspace B asking a question had
 * `search_entities` and `get_entity` answered out of workspace A — content
 * they are not a member of, reached through their own session, on an endpoint
 * every other route scopes to them. On a deployment with one account it is
 * invisible; on the multi-tenant product it is a cross-tenant read.
 *
 * So the relay is offered only when the connector **stands in the caller's own
 * workspace**, and every other turn takes the Chat Completions path, whose
 * tools this route executes itself against `req.workspaceId` (`executeTool`)
 * and which is therefore scoped to the caller by construction. The fallback is
 * a working path and not a degradation of principle: the caller keeps
 * `search_entities`, `get_entity` and `save_memory`, correctly scoped, and
 * loses only `list_entity_types` / `list_open_questions`, which the Completions
 * path has never offered.
 *
 * Chosen over three alternatives:
 *
 *   - **Naming the caller's workspace in a header on the relay.** Chat sets
 *     those headers, so the model cannot reach them — but the credential
 *     beside them is the connector's, so anyone holding `MCP_BEARER_TOKEN`
 *     could then name *any* workspace and read it. That widens the token from
 *     one workspace to all of them in order to fix a leak of one.
 *   - **Refusing the turn.** A 4xx for a question the Completions path answers
 *     correctly takes a working feature away from every caller whose workspace
 *     is not the connector's — which, on a real deployment, is almost all of
 *     them.
 *   - **Documenting it and moving on.** KOL-113's Decision Log entry called
 *     the `MCP_SERVER_URL` path "a single-tenant deployment option", but the
 *     only action that advice leaves a multi-tenant operator is to unset the
 *     variable, which turns the relay off for the one workspace where it was
 *     sound as well.
 *
 * Fails closed. A connector that was never authorized, or whose user has no
 * workspace, throws out of `mcpWorkspaceId()` and takes the fallback too —
 * which is also the better answer there, since every relayed tool call would
 * have come back carrying that same error as its result.
 *
 * Restoring the relay for everyone is still the work KOL-113 named: it has to
 * carry the *caller's* identity rather than the connector's.
 *
 * @param {{responsesApi?: boolean}} providerCfg the PROVIDERS entry for this turn
 * @param {string} providerId its key, for the log line
 * @param {import('mongoose').Types.ObjectId|string} workspaceId `req.workspaceId`
 * @returns {Promise<{relay: boolean, reason: string}>} `reason` names the input
 *   that decided it — the source of the verdict, not the verdict restated
 */
async function relayDecision(providerCfg, providerId, workspaceId) {
  if (providerCfg?.responsesApi !== true) {
    return { relay: false, reason: `provider "${providerId}" is responsesApi: false in lib/aiProviders.js` };
  }
  if (!process.env.MCP_SERVER_URL) {
    return { relay: false, reason: 'MCP_SERVER_URL is unset, so there is no endpoint to relay to' };
  }

  let connectorWorkspaceId;
  try {
    connectorWorkspaceId = String(await mcpWorkspaceId());
  } catch (err) {
    return {
      relay: false,
      reason: `the connector's workspace could not be resolved from Settings.mcpUserId (${err.message})`,
    };
  }

  if (connectorWorkspaceId !== String(workspaceId)) {
    return {
      relay: false,
      reason: `the connector stands in workspace ${connectorWorkspaceId} (Settings.mcpUserId) and this turn is in ${workspaceId} (resolveWorkspace), so a relayed read would answer out of another tenant's graph`,
    };
  }

  return {
    relay: true,
    reason: `the connector's workspace (Settings.mcpUserId) is this turn's own workspace ${connectorWorkspaceId}`,
  };
}

/**
 * Stream via Responses API (MCP tools). Returns the full assistant text.
 */
async function streamViaResponsesApi(client, model, systemPrompt, messages, send, ctx = {}) {
  const input = messages.filter((m) => m.role !== 'system');

  // No stream_options here: that is a Chat Completions parameter. The Responses
  // API reports usage on its response.completed event without being asked.
  const stream = await client.responses.create({
    model,
    instructions: systemPrompt,
    input,
    tools: [mcpToolDef()],
    stream: true,
  });

  let assistantText = '';
  for await (const event of stream) {
    if (event.type === 'response.completed' && event.response?.usage) {
      // Responses API reports usage in its own shape.
      tally(ctx, {
        prompt_tokens: event.response.usage.input_tokens,
        completion_tokens: event.response.usage.output_tokens,
      });
    }
    if (event.type === 'response.output_text.delta') {
      assistantText += event.delta;
      send({ type: 'delta', content: event.delta });
    }
  }
  return assistantText;
}

// ─── Completions API path (function tools, local execution) ──────────────────


/**
 * The function tools offered to the model. Built per request because the
 * category filter lists the requesting workspace's entity types (the EntityType
 * registry, via getCategories), not a fixed set.
 */
const wikiTools = categories => [
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description:
        'Save an important fact to long-term memory for future conversations. ' +
        'Use when the user shares something important about themselves, their preferences, ' +
        'or when they explicitly ask you to remember something.',
      parameters: {
        type: 'object',
        properties: {
          fact: { type: 'string', description: 'The fact to remember, as a clear self-contained statement' },
        },
        required: ['fact'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_entities',
      description:
        'Search wiki entities by keyword, tag, or category. ' +
        'Call this before answering any question about wiki content. ' +
        'Returns id, title, category, and summary for each match.',
      parameters: {
        type: 'object',
        properties: {
          q:        { type: 'string', description: 'Keyword to search titles, summaries, and content' },
          category: { type: 'string', enum: categories, description: 'Filter to a specific category' },
          tag:      { type: 'string', description: 'Filter by tag' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_entity',
      description:
        'Get the full details of a single wiki entity by its ID, ' +
        'including all content blocks and resolved relationship labels. ' +
        'Use after search_entities to get the full picture on a specific result.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'MongoDB ObjectId of the entity (from search_entities results)' },
        },
        required: ['id'],
      },
    },
  },
];

async function executeTool(name, args, ctx = {}) {
  if (name === 'save_memory') {
    if (!args.fact || !ctx.userId) return { error: 'Missing fact or user context' };
    // Scoped to the workspace this turn is answering from (KOL-091), the same
    // one the search tools below read — a fact learned in one wiki is not a
    // fact about another. See lib/personalScope.js.
    await UserMemory.create({
      userId: ctx.userId,
      workspaceId: ctx.workspaceId ?? null,
      fact: args.fact,
      sourceId: ctx.conversationId,
    });
    return { saved: true };
  }

  if (name === 'search_entities') {
    const filter = { workspaceId: ctx.workspaceId };
    // Same helpers as the MCP tool this mirrors: the model chose these strings,
    // so each is trimmed, capped and typed, and the keyword is escaped before
    // it is compiled. An unescaped `C++ (v2)` threw a SyntaxError the model saw
    // as a tool error rather than as its own results. See lib/searchFilter.js.
    const [term, categoryName, tagName] = [args.q, args.category, args.tag].map(searchTerm);
    if (categoryName) filter.category = categoryName;
    if (tagName)      filter.tags = tagName;
    if (term) Object.assign(filter, keywordFilter(term));
    const results = await Entity.find(filter)
      .sort({ title: 1 })
      .select('_id title category summary tags')
      .lean();
    return results.length ? results : { message: 'No entities matched that search.' };
  }

  if (name === 'get_entity') {
    const entity = await Entity.findOne({ _id: args.id, workspaceId: ctx.workspaceId }).lean();
    if (!entity) return { error: `Entity not found: ${args.id}` };
    const rawGroups = await RelationshipGroup.find({
      workspaceId: ctx.workspaceId,
      members: { $elemMatch: { refId: args.id, refModel: 'Entity' } },
    }).lean();
    const relationships = await resolveGroupLabels(rawGroups, args.id, ctx.workspaceId);
    return { ...entity, relationships };
  }

  return { error: `Unknown tool: ${name}` };
}

/**
 * Stream via Chat Completions API (function calling, local execution).
 * Returns the full assistant text (from whichever phase produced it).
 */
async function streamViaCompletions(client, model, systemPrompt, messages, send, ctx = {}, tools) {
  let currentMessages = [
    { role: 'system', content: systemPrompt },
    ...messages,
  ];

  // Phase 1: stream with tools available
  const firstStream = await client.chat.completions.create({
    model,
    messages:    currentMessages,
    tools:       tools,
    tool_choice: 'auto',
    stream:      true,
    stream_options: { include_usage: true },
  });

  let assistantContent = '';
  const pendingToolCalls = {};

  for await (const chunk of firstStream) {
    if (chunk.usage) tally(ctx, chunk.usage);
    const choice = chunk.choices?.[0];
    const delta  = choice?.delta;

    if (delta?.content) {
      assistantContent += delta.content;
      send({ type: 'delta', content: delta.content });
    }

    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        if (!pendingToolCalls[tc.index]) {
          // Every field starts empty and is filled by the accumulation below,
          // including the name — seeding it from this same chunk left it
          // doubled, because the `+=` that follows ran on the chunk that
          // created the slot as well. A provider sends the function name in
          // the first `tool_calls` delta, so *every* tool call on this path
          // arrived as `search_entitiessearch_entities` and came back
          // "Unknown tool". Nothing covered it until KOL-114 drove this path
          // for a caller the relay may not answer.
          pendingToolCalls[tc.index] = {
            id:       '',
            type:     'function',
            function: { name: '', arguments: '' },
          };
        }
        const slot = pendingToolCalls[tc.index];
        if (tc.id)                  slot.id = tc.id;
        if (tc.function?.name)      slot.function.name      += tc.function.name;
        if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
      }
    }
  }

  const toolCallsList = Object.values(pendingToolCalls);
  if (toolCallsList.length === 0) return assistantContent;

  // Phase 2: execute tools and stream the final answer
  currentMessages = [
    ...currentMessages,
    { role: 'assistant', content: assistantContent || null, tool_calls: toolCallsList },
  ];

  for (const tc of toolCallsList) {
    let result;
    try {
      const args = JSON.parse(tc.function.arguments);
      result = await executeTool(tc.function.name, args, ctx);
    } catch (err) {
      result = { error: `Tool execution failed: ${err.message}` };
    }
    currentMessages.push({
      role:         'tool',
      tool_call_id: tc.id,
      content:      JSON.stringify(result),
    });
  }

  const finalStream = await client.chat.completions.create({
    model,
    messages: currentMessages,
    stream:   true,
    stream_options: { include_usage: true },
  });

  let finalContent = '';
  for await (const chunk of finalStream) {
    if (chunk.usage) tally(ctx, chunk.usage);
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      finalContent += delta.content;
      send({ type: 'delta', content: delta.content });
    }
  }
  return finalContent || assistantContent;
}

// ─── GET /chat/providers ──────────────────────────────────────────────────────

/**
 * The providers this deployment can actually reach.
 *
 * `isConfigured` rather than a key lookup, because a key is no longer the only
 * way a provider is configured: a local model server is configured by its
 * address (KOL-125), and `process.env[null]` reads as "unconfigured" for every
 * one of them.
 *
 * `models` is resolved through `listModels`, so a curated entry answers from
 * the registry and a discovered one asks its server. A discovery that fails
 * yields an empty list, NOT an error: the provider stays on the menu and the
 * picker says it has no models pulled, which is the truthful thing to say
 * about a local server that is not running or has nothing on it. One slow box
 * must not take the whole list down, so the lookups run together.
 */
router.get('/providers', requireAuth, async (req, res) => {
  const configured = Object.keys(PROVIDERS).filter((id) => isConfigured(id));
  const available = await Promise.all(configured.map(async (id) => {
    const p = PROVIDERS[id];
    const models = await listModels(id);
    return {
      id,
      name: p.name,
      models,
      // A discovered provider has no curated default; the first model the
      // owner pulled stands in, and `null` means there are none to offer.
      defaultModel: p.defaultModel ?? models[0] ?? null,
    };
  }));
  res.json(available);
});

// ─── POST /chat ───────────────────────────────────────────────────────────────

router.post('/', requireAuth, resolveWorkspace, async (req, res) => {
  const { provider = 'xai', model, messages = [], systemPrompt, conversationId } = req.body;

  const providerCfg = PROVIDERS[provider];
  if (!providerCfg) return res.status(400).json({ error: `Unknown provider: ${provider}` });

  // Same 503, phrased for whichever kind of configuration is missing: a key
  // for the SaaS providers, an address for a local model server (KOL-125).
  const unconfigured = missingConfig(provider);
  if (unconfigured) return res.status(503).json({ error: unconfigured });

  // A discovered provider has no curated default, so the fallback is whatever
  // its server actually has. None pulled is a 503 with a sentence that says
  // so, rather than a request sent with `model: null`.
  const effectiveModel = model || (await resolveDefaultModel(provider));
  if (!effectiveModel) {
    return res.status(503).json({ error: `${providerCfg.name} has no models pulled` });
  }

  // Validate conversation ownership if provided. Scoped on the workspace as
  // well as the user (KOL-091): the turn's graph tools read req.workspaceId and
  // its spend is billed to it, so a chat started in another workspace must not
  // be answerable — and continuable — from this one. Unreachable is 404, the
  // same answer the conversation routes give, so the two cannot disagree about
  // which chats exist here.
  const userId = req.session?.userId;
  let conversation = null;
  if (conversationId && userId) {
    conversation = await Conversation.findOne({
      _id: conversationId,
      ...personalScope(userId, req.workspaceId),
    });
    if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  }

  // The requesting workspace's entity type names, read once and used twice:
  // the system prompt's domain sentences below, and the `search_entities`
  // category enum further down (wikiTools). One query — hoisted here from the
  // tool-schema call site rather than repeated, since the prompt and the enum
  // must describe the same vocabulary or the model is offered a filter value
  // the prose never mentioned.
  const categories = await getCategories(req.workspaceId);

  // Load memories and build system prompt (skip if caller supplied a custom one)
  let effectiveSystem = systemPrompt;
  if (!effectiveSystem) {
    const memories = userId ? await loadMemories(userId, req.workspaceId) : [];
    // Name and template only: everything else on the document — members, the
    // allowance — has no business in a prompt. A workspace deleted between
    // resolveWorkspace and here leaves null, and describeWorkspace drops the
    // sentences it cannot support rather than inventing them.
    const workspace = await Workspace.findById(req.workspaceId).select('name template').lean();
    effectiveSystem = buildSystemPrompt(memories, {
      id:         req.workspaceId,
      name:       workspace?.name,
      template:   workspace?.template ?? null,
      categories,
    });
  }

  const ctx = {
    userId, conversationId, workspaceId: req.workspaceId,
    usage: { promptTokens: 0, completionTokens: 0, calls: 0 },
  };

  // Chat draws on the same allowances as generation. Checked before the stream
  // opens so an exhausted allowance is an ordinary 402 rather than an SSE frame.
  // No concurrency lock here, unlike generation: a chat turn costs a fraction
  // of a cent, so parallel turns can overshoot only trivially.
  //
  // Which allowance is read comes from `provider`, which is settled by here —
  // validated, configured, and with a model resolved — so unlike the generator
  // there is no route to pick first: a turn on `ollama` or `steadfast` is
  // gated on, and charged to, the self-hosted lane (KOL-018), and a used-up
  // cloud trial no longer ends chat on a deployment that hosts its own model.
  const budget = await checkBudget(req.workspaceId, 0, provider);
  const selfHosted = budget.lanes?.[LANE_SELF_HOSTED];
  if (!budget.allowed) {
    const fallback = budget.lane === LANE_CLOUD && selfHosted?.remainingMicros > 0
      ? ' A self-hosted model, where this server offers one, draws on a separate allowance'
        + ` (${selfHosted.remaining} left).`
      : '';
    return res.status(402).json({
      error: `Your ${budget.lane === LANE_SELF_HOSTED ? 'self-hosted' : 'cloud'} AI allowance is used up`
        + ` (${budget.granted} total). Chat and generation both draw on it.${fallback}`,
      ...budget,
    });
  }

  // Set up SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  try {
    const client = makeClient(provider);

    // Which tool-calling strategy this turn gets, and why. Light tier because
    // the choice is otherwise invisible from the outside — both paths emit the
    // same SSE events and answer in the same voice, so a relayed turn reading
    // the wrong tenant's graph (the bug KOL-114 is about) and a locally
    // executed one reading the right one look identical afterwards. The line
    // names the input that decided it, not just the path taken.
    const relay = await relayDecision(providerCfg, provider, req.workspaceId);
    chatLog('light', relay.relay
      ? `tool path: Responses-API MCP relay — ${relay.reason}`
      : `tool path: Chat Completions, tools executed here against workspace ${req.workspaceId} — no relay because ${relay.reason}`);

    const assistantText = relay.relay
      ? await streamViaResponsesApi(client, effectiveModel, effectiveSystem, messages, send, ctx)
      : await streamViaCompletions(client, effectiveModel, effectiveSystem, messages, send, ctx,
          wikiTools(categories));

    // Persist the new exchange to the conversation
    if (conversation && assistantText) {
      const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
      if (lastUserMsg) {
        conversation.messages.push(
          { role: 'user',      content: lastUserMsg.content },
          { role: 'assistant', content: assistantText },
        );
        await conversation.save();

        // Fire-and-forget: extract memorable facts from this exchange.
        // Charges the allowance itself — it picks its own cheap route.
        extractAndSaveMemories(
          userId,
          conversation._id,
          lastUserMsg.content,
          assistantText,
          provider,
          req.workspaceId,
        );
      }
    }

    send({ type: 'done' });
    res.end();
  } catch (err) {
    send({ type: 'error', message: err.message });
    res.end();
  } finally {
    // Charged in `finally` so a turn that streamed some tokens and then failed
    // is still billed — the provider was paid for what it produced either way.
    if (ctx.usage.calls > 0) {
      await recordSpend(req.workspaceId, {
        provider,
        model: effectiveModel,
        promptTokens: ctx.usage.promptTokens,
        completionTokens: ctx.usage.completionTokens,
        reason: `chat${conversationId ? ` ${conversationId}` : ''}`,
      }).catch(e => console.error('[chat] could not record spend:', e.message));
    }
  }
});

export default router;
