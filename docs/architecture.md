# Kol Emet — Architecture

A multi-tenant wiki/CMS platform. Daniel's World Train instance is the first deployment; every
decision targets the public SaaS product, not the single-user case.

```
┌─────────────┐     REST + SSE      ┌──────────────┐     Mongoose      ┌──────────┐
│  Vue 3 SPA  │ ◄─────────────────► │  Express API │ ◄───────────────► │ MongoDB  │
│  (client/)  │                     │  (server/)   │                   │  Atlas   │
└─────────────┘                     └──────┬───────┘                   └──────────┘
                                           │  HTTP MCP + OAuth
                                    ┌──────┴───────┐
                                    │  Claude / AI │
                                    │   clients    │
                                    └──────────────┘
```

The MCP integration and the in-app AI chat both go **through the same REST/data layer** the frontend
uses — no path bypasses validation, changelog, or auth.

## Components

### Frontend — `client/` (Vue 3 + Vite)
Single-page app. `LoginView` gates an authenticated `WikiLayout` shell. Key pieces:

- **Entity browsing/editing** — `EntitySidebar`, `SidebarCard`, `EntityDetail`, `EntityEditor`,
  `EntityHeader`, `BlockList` and the `blocks/` renderers (`TextBlock`, `TimelineEventBlock`,
  `AttributeBlock`, `QuoteBlock`, `GalleryBlock`). Blocks are drag-reorderable (vuedraggable).
- **Relationships** — `RelationshipsSection`, with type autocomplete backed by Fuse.js.
- **Graph** — `GraphView` renders the relationship network (force-directed).
- **AI** — `ChatPanel` streams from `/chat` over SSE.
- **Chrome** — `BreadcrumbBar`, `WikiLayout`, `VirtualList` (windowed list for large wikis),
  `ToastNotification`.
- **Composables** — `useEntities`, `useEntityTypes` (the workspace's entity types: category pills,
  pickers and colours), `useEvents` (SSE sync), `useFilters`, `useNavigation`, `useToasts`.
- Dev server proxies the API to `localhost:3004`.

### Backend — `server/` (Node + Express)
REST API over MongoDB (Mongoose). Cross-cutting libs in [`server/src/lib/`](../server/src/lib):

- `changeLogger.js` — writes `ChangeLog` entries on entity create/update/delete, and broadcasts the
  `entity:*` frames from the same call.
- `broadcaster.js` — fans out live updates to connected SSE clients (`/events`).
- `questionEvents.js`, `relationshipEvents.js` — the `question:*` and `group:*` frames: the
  collections with no `ChangeLog` broadcast their own vocabulary (see *Live sync*).
- `relationshipResolver.js` — resolves group member labels for an entity's relationship view.
- `aiProviders.js` — provider registry + OpenAI-compatible client factory.
- `mcpUserStore.js` — reads/writes `Settings.mcpUserId` (the account the legacy env tokens act as).
- `mcpGrants.js` — per-authorization connector tokens (KOL-014): minting, resolution, revocation,
  and the async-local store that carries the acting grant down to the MCP tools.

See [api.md](api.md) for the full route list and [data-model.md](data-model.md) for the schemas.

### MCP integration
The MCP server is **not** a standalone stdio process — it is a Streamable-HTTP MCP endpoint mounted at
`/mcp` inside the Express app, with an OAuth authorization-code (PKCE) flow so the Claude.ai connector
can authorize. A token minted by that flow is a **per-authorization grant** (`McpGrant`, KOL-014):
opaque, `kmg_`-prefixed, stored with the account and workspace that approved it, so two users'
connectors are two identities. Writes are attributed to that account — or, for the shared env tokens
`MCP_BEARER_TOKEN` / `BEARER_TOKEN`, which cannot name a user, to `Settings.mcpUserId` — and recorded
in the changelog with `actorType: 'mcp'`. An MCP session is bound to the credential that opened it:
presenting a session id with a different grant is a 403.

Approving the connector (`POST /authorize`) is what *mints* a grant, so it requires a
live, unrevoked login session (`requireLoginSession`, KOL-098) — not a bearer token, and not nothing.
A device signed out by `POST /auth/sessions/revoke-all` keeps its cookie until a guarded route
notices, and this route used to read `req.session.userId` itself: the lost laptop could re-point the
identity and read and write the whole workspace through `/mcp`.

The endpoint has its own bearer gate (`MCP_BEARER_TOKEN`), read once at process start:
configured → the token is required; unset outside production → open, so a local Claude Code session
needs no secret; unset **in** production → the endpoint is disabled and every request answers `503`,
with the reason logged once at startup. An unset token in a deployed process is a misconfiguration,
not an invitation — treating it as "no auth needed" would publish every tool above to the internet
unauthenticated.

**Refusals** (both endpoints, [`lib/mcpFailure.js`](../server/src/lib/mcpFailure.js), KOL-047). Every
refused request answers a JSON-RPC error body whose `data` carries a machine-readable `reason` and a
`retry` directive, plus a sentence a client can show a person:

```json
{ "jsonrpc": "2.0", "id": 7, "error": { "code": -32001,
  "message": "This server has no record of that MCP session — …",
  "data": { "reason": "session_unknown", "retry": "reinitialize", "endpoint": "/mcp", "status": 404 } } }
```

`retry` is the field a client branches on: `reinitialize` (run `initialize` again and replay the
call), `after_delay` (the server cannot serve this right now — not configured, or it failed building
a session), `never` (a human has to act: a bad token, or a method this endpoint does not answer).
A chat that cannot tell those apart goes quiet instead of re-handshaking, which is the incident this
came from. Statuses are unchanged — `401` wrong/absent token, `403` session scope mismatch, `404`
session not found, `405` GET, `503` not configured, and `400` for a non-initialize request with no
session id — only the body says why.

Each refusal also emits exactly one JSON log record at the `light` tier (`MCP_LOG_LEVEL`,
`BRIDGE_LOG_LEVEL`): `event`, endpoint, JSON-RPC method, **tool**, caller (ip, user-agent, client,
and whether a bearer header was presented — never its value), status, code, `reason`, and `source`,
the sentence saying why this request was rejected. `reason` is finer than the wire answer on purpose:
`session_unknown` and `session_closed` are the same 404, but only one means this process issued the
session and let it go, so `/mcp` keeps a bounded ledger of the ids it closed. `/bridge/mcp` is
stateless and ignores a session id it is sent, recording that as
`bridge_session_header_ignored` / `stateless_server_mismatch`; a bridge tool that refuses its
arguments records `bridge_tool_failed` with its tool name.

Every field of that record the *caller* chooses is capped where the record is built (KOL-146): the
JSON-RPC `id`, the `user-agent`, the announced `clientInfo`, the method and tool names, the
address (`trust proxy` is set, so a forwarding header can supply it) — and `source` itself
(KOL-153), which is this module's sentence at most call sites but is built out of the caller's text
at two: `/mcp`'s `session_missing` branch interpolates the JSON-RPC method into it, and a bridge
tool failure puts its arguments in it. `source` gets a sentence's ceiling rather than an
identifier's, several times the longest one this codebase writes. A value that was cut carries
the marker `…(+N)`, N being the characters dropped, so an operator can tell a value the server
shortened from one the caller sent short; an `id` that is neither a string nor a number is recorded
as its type (`<object>`, `<array>`) rather than stringified whole, because an id that is an object
is not an id. The record is emitted at `light` — the tier a deployment runs — and on `/mcp` the
bearer gate refuses *with* it before any credential has been accepted, while the app parses bodies
at `express.json()`'s ~100 kB default: uncapped, an unauthenticated `POST /mcp` carrying
`{"id": "<100 kB of chosen text>"}` chose what a deployed log said, 100 kB per request, where the
old bare 401 printed one fixed line. The caps are on the record only — the error body still echoes
the `id` the caller sent, which is how a client matches an answer to its call. Ceilings live in
`MCP_RECORD_LIMITS` ([`lib/mcpFailure.js`](../server/src/lib/mcpFailure.js)); the `verbose` tier's
payload logging is opt-in and deliberately uncapped, since the payload is the point of it. A call
site's `extra` is spread *before* the fields that have a ceiling, so naming one of them there fills
it only when the body carried nothing for it, and through the same cap — it cannot replace a capped
value with an uncapped one.

The root [`.mcp.json`](../.mcp.json) points Claude Code at the local dev endpoint
(`http://localhost:3004/mcp`) via the HTTP transport. (The old standalone stdio package and its
config were removed.)

MCP tools exposed (defined in [`routes/mcp.js`](../server/src/routes/mcp.js)):

| Tool | Purpose |
|------|---------|
| `search_entities` | Search by keyword, tag, or category |
| `get_entity` | Fetch one entity (with resolved relationships) |
| `list_entity_types` | List the workspace's entity types — the valid category names |
| `list_relationship_types` | List the workspace's relationship-label vocabulary (`name`, `scope`) |
| `create_entity` | Create an entity (blocks-aware) |
| `update_entity` | Update an entity |
| `add_open_question` | Attach/update an open question |
| `list_open_questions` | List open questions (filter by status) |
| `add_relationship` | Create a relationship group between entities |
| `add_member_to_relationship` | Add an entity to an existing group |
| `update_group_label` | Rename a relationship group |
| `remove_relationship` | Remove a relationship (deletes orphaned groups) |
| `update_relationship_label` | Change a member's role label |
| `add_subgroup_to_relationship` | Nest a subgroup under a group |
| `remove_subgroup_from_relationship` | Un-nest a subgroup |

Tool descriptions instruct AI clients to use gender/role-specific member labels ("brother"/"sister",
not "sibling") and to model relationships via these tools, not via blocks.

`list_relationship_types` is to a relationship label what `list_entity_types` is to a category
(KOL-203): the `RelationshipType` registry is each workspace's own label vocabulary, so the three
label-taking tools (`add_relationship`, `add_member_to_relationship`,
`update_relationship_label`) point the model at it the way `create_entity` points at
`list_entity_types`. It answers `name` and `scope` — `group` for the word that names the group,
`member` for a member's role in it — sorted by name, exactly as `GET /relationship-types` sorts
them. The one difference from entity types is the write: a category outside the registry is
*refused*, while a label outside the vocabulary still writes, because a label is a free string by
design. So this is a hint and not a gate, and it is the only one the connector has — before it, a
claude.ai session could not see the list the generator has been reading since KOL-159. Being a read,
it registers with `server.tool` and belongs to `MCP_READ_TOOLS`, so a read-only session — the in-app
assistant's relay — is offered it too.

### Steadfast bridge — `/bridge/mcp`
A second, unrelated MCP endpoint that relays messages between a claude.ai chat and the Claude Code
sessions on Daniel's steadfast-ai box (defined in [`routes/bridge.js`](../server/src/routes/bridge.js)).
Neither end can reach the other — the box is tailnet-only, a chat has no filesystem — but both
already reach this server, so it holds the mailbox. Its own collections (`BridgeMessage`,
`BridgePresence`) reference nothing in the knowledge graph and write nothing to the changelog.

Its own token, `BRIDGE_TOKEN`, on purpose: the box executes what it receives, so whoever can write a
bridge message can run code there. `MCP_BEARER_TOKEN` guards wiki content and must never double as
that credential. Unset → every request answers 503 in every environment (no dev-mode open door).
Identity is shared: the bridge acts as `Settings.mcpUserId` and scopes to that workspace like `/mcp`.

Claude.ai authorizes it with the same authorization-code + PKCE shape as the wiki connector, issuing
`BRIDGE_TOKEN`, reachable two ways: a 401 names `/.well-known/oauth-protected-resource/bridge/mcp`,
which points at the path-based issuer `/bridge` (own RFC 8414 document, `/bridge/authorize`,
`/bridge/oauth/token`); or the origin's `/authorize` with `resource=…/bridge/mcp` (RFC 8707).
Either path's approval form takes a live login session (`requireLoginSession`, KOL-098) — the same
gate as the wiki connector's, on an endpoint whose token runs commands on the box.

| Tool | Purpose |
|------|---------|
| `bridge_send` | Send to `box` (a named session) or `chat`; `kind: command` carries a payload the box executes |
| `bridge_poll` | One side's pending messages, marked delivered once; `wait_seconds` long-polls |
| `bridge_ack` | Mark delivered messages handled |
| `bridge_announce` | Box side: publish the host's live sessions (replaces the previous announcement) |
| `bridge_status` | Every host's last announcement plus pending counts per side |
| `bridge_history` | Recent messages both ways, oldest first, optionally for one session |
| `bridge_sync_routine` | Box side: replace one repo's routine facts (counts, last completed/blocked/fire, every item's ledger + review status). Applied directly — no Draft |
| `bridge_kb_status` | Chat side, answer from here first: where each repo's routine stands as last synced, with `checked_at` (when the box last read the queue) |
| `bridge_kb_items` | Chat side: items filtered by state, needs-human, proposed, unreviewed, ungraded, or keyword |
| `bridge_kb_item` | Chat side: one item's state, merge sha, blocked detail, review/grade counts |
| `bridge_sync_live` | Box side: replace the host's live view (fires running and what each is on, slot waits, next fire, the last 50 fires, when each repo's queue was last read). Applied directly |
| `bridge_routine_now` | Chat side: what the routine is doing right now, the next fire, and why the last fire stopped; says how old the view is |
| `bridge_routine_runs` | Chat side: recent fires, newest first, with each one's repo, decision, reasons and item outcomes |
| `bridge_queue_add` / `_promote` / `_prioritize` / `_demote` / `_ack` | Chat side: typed queue writes. Each is a `bridge_send` command with its arguments checked first (id said twice, title/body caps, a repo the knowledge base knows); waits up to 20 s for the box's answer |
| `bridge_wait_reply` | Chat side: wait for the answer to one message by id, with its ⏳ progress lines; marks what it read delivered |
| `bridge_item_status` | Chat side: "has the routine started on these?" One plain status per id: running, done, blocked, claimed, queued (place in line), waiting, needs-human, proposed, unknown |

The `bridge_kb_*` tools read the **routine knowledge base** — `RoutineRepo` and `RoutineItem`, filled by
the steadfast-ai box every few minutes from each repo's `ops/routine` ledger and review files. The box
is the source of truth; this is its cache, so a chat answers "where does the routine stand" without a
round trip to the box and reaches for `bridge_send` only for what the cache cannot hold (an item's
body, a diff, review text, a live session). Nothing in it is a Draft: a machine transcribing a
machine's ledger is not a model's guess, so it applies directly (decision log, 2026-09-22).

`bridge_routine_now`, `bridge_routine_runs` and `bridge_item_status` add the **live view** —
`RoutineLive`, one document per host, pushed by the box's poller every few minutes and at each
claim and fire end. The knowledge base says what the queue and ledger hold; the live view says what
is moving, and `bridge_item_status` folds the two into one answer per item (2026-12-14). The live
view also lists queue edits waiting for a fire to release their repo, so an add made mid-fire is
visible before it has an id.

The server sends MCP `instructions` on connect (`BRIDGE_INSTRUCTIONS` in `routes/bridge.js`): read the
cached tools first, write through the typed queue tools, check what you filed with
`bridge_item_status`.

**The admin's Routine view** (2026-12-18, `routes/routineView.js`): the Steadfast Code site's
`/admin/routine` page reads the same cache over REST, `GET /bridge/routine` (the live view, usage,
the gate, the checks, and each repo's open items with proposal bodies and its backlog audit), and
sends the tailnet dashboard's buttons, `POST /bridge/routine/queue` (promote, demote, prioritize,
ack, fire, cancel, retry, check, resupply), reading the box's answer at `GET /bridge/routine/reply/:id`. It
has its own token, `ROUTINE_VIEW_TOKEN`, because `BRIDGE_TOKEN` is a remote-execution credential and
the site's Pages project holds public functions too: this one can send only those typed commands and
read only replies to its own messages (session label `admin-routine`). No free text, no sessions,
no deploys or restarts. The box pushes its live view every 20 s while a fire runs and at least every 2
minutes otherwise, so the page is about half a minute behind the box at most.

## Auth
Session cookies (bcrypt, 12 rounds) for browsers plus WebAuthn passkeys; bearer token for MCP.
Registration is open. Details in [api.md](api.md#authentication).

The cookie is `sameSite: 'none'` in production (client and API are sibling subdomains), so a browser
sends it cross-site and CORS alone never stopped a forged write. `middleware/originGuard.js` is
mounted after the session middleware and ahead of every router: an unsafe method from a signed-in
session must carry an `Origin` (or `Referer`) of `CLIENT_ORIGIN` or the API's own origin, else 403
`CROSS_ORIGIN_REQUEST`. Bearer callers are exempt. As a second layer there is no app-wide
`express.urlencoded`; the four form-encoded OAuth endpoints mount it themselves, the bridge's two
inside the bridge router.

## Live sync
`/events` is an SSE channel. On connect the server sends the client a `clientId`; clients tag their
writes with `x-sse-client-id` so the broadcaster can echo changes to every *other* tab/device without
bouncing them back to the originator.

**Each collection broadcasts its own vocabulary.** The `entity:*` frames come out of
[`lib/changeLogger.js`](../server/src/lib/changeLogger.js), where the audit row and the broadcast are
one call — so a collection with no `ChangeLog` had no live sync at all, silently, and its writes were
invisible in every other open tab however faithfully the browser echoed `x-sse-client-id`. Those
collections therefore emit from a module of their own, shaped like the changeLogger minus the audit
row: [`lib/questionEvents.js`](../server/src/lib/questionEvents.js) for `question:*` (KOL-116) and
[`lib/relationshipEvents.js`](../server/src/lib/relationshipEvents.js) for `group:*` (KOL-149). Both
follow the same two rules: the payload carries the row **and the ids it links to** — `entry_ids` for
a question, `entityIds` for a group — so a listener decides whether what it is showing is affected
without a refetch, and those ids are always bare strings, never the populated rows one write happens
to answer with. For a group the id list is *flattened through nested subgroups*, which is the part a
listener cannot compute: a subgroup is a reference, so the entities it contributes are not in the row
the frame carries. `GraphView` is the client that needs them most — relationships are the whole of
what it draws — and it redraws in place on a frame rather than being remounted. Frame names, payloads
and the writes that send them are listed in [api.md](api.md#the-frames).

## Shutdown
A host sends SIGTERM at every deploy, so `index.js` wires SIGTERM and SIGINT to the sequence in
[`lib/shutdown.js`](../server/src/lib/shutdown.js) rather than letting the signal's default action
kill the process where it stands — which cut a write in half between its Mongo call and its
`ChangeLog` append, and killed every `/events` stream at the socket with no close frame, something
`useEvents.js` can only read as a network error. Four stages run in order, each awaited: stop
accepting connections (`server.close`); end every live stream with `broadcaster.closeAllStreams`,
which writes `{ error: 'server-restarting' }` to each one first (and is also what lets the listener
drain at all, since an SSE socket is held open for hours); wait for in-flight requests, up to
`SHUTDOWN_GRACE_MS` (default 10s); disconnect Mongoose. The server, the stream closer, the
disconnect and the exit are injected, so `tests/unit/shutdown.test.js` drives the real sequencing
with no listener, no signal and no exit. The handler is idempotent — a second signal joins the
running shutdown instead of starting another — and the sequence always ends in an explicit exit (0
clean, 1 forced); see the Decision Log for why both. `SHUTDOWN_LOG_LEVEL` (off | light | normal |
verbose, default light) is the only account of a shutdown that exists afterwards.

## AI chat
`/chat` streams completions over SSE from whichever provider this deployment has configured, all
through one OpenAI-compatible client ([`aiProviders.js`](../server/src/lib/aiProviders.js)):

- **OpenRouter** — the primary SaaS path: one key, every model, per-request cost data.
- **Native** — Claude (Anthropic), xAI (Grok), OpenAI and Google Gemini, each on its own key, for
  power users and self-hosted deployments.
- **`steadfast`** — self-hosted Ollama models on the steadfast-ai box, behind an OpenAI-compatible
  gateway. Reachable only over the tailnet, so it is a local-dev / self-hosted option rather than a
  production default; `STEADFAST_AI_BASE_URL` overrides the gateway address.
- **`ollama`** — a model server running beside this API. **Configured by address, not by key**
  (KOL-125): Ollama's OpenAI-compatible endpoint ignores `Authorization`, so `OLLAMA_BASE_URL`
  alone makes it usable and unset means it is not offered at all. The registry's
  `http://127.0.0.1:11434/v1` is a documented default, deliberately *not* configuration — a cloud
  deploy has nothing listening there.

Two shapes of registry entry, therefore, and `isConfigured` is the one place that knows the
difference: an entry with an `envKey` needs that key, an entry with `envKey: null` needs its
`baseUrlEnvKey`. The second rule never widens the first — `steadfast` has both fields and still
needs its key, or the gateway would be sent unauthenticated requests.

`ollama`'s **model list is discovered, not curated**: `GET {baseURL}/models` when the picker is
built, cached for a minute (`AI_MODEL_CACHE_MS`) and keyed by address so re-pointing the variable
asks the new box. A server that is unreachable or empty yields an empty list and never an error —
"not started yet" and "nothing pulled yet" are the ordinary states of a local box, and the picker
says *no models pulled* rather than the provider disappearing. `AI_PROVIDER_LOG_LEVEL`
(off | light | normal | verbose, default light) is the account of every discovery and the address
it used. Metering treats it as what it is: `ollama` is in `SELF_HOSTED_PROVIDERS`, charged the
electricity-derived rate rather than zero or the cloud fallback.

The layer is provider-agnostic by design — any OpenAI-compatible endpoint is one more registry
entry. Conversations persist per user (`Conversation`).

Tool calling has two strategies and both are **read-only**. With `MCP_SERVER_URL` set, a provider
whose registry entry says `responsesApi: true` is sent this deployment's own `/mcp` endpoint and
calls it directly; everything else gets three function tools the route executes itself against the
caller's workspace. The relay carries `MCP_BEARER_TOKEN`, which is the *connector's* identity rather
than the chatter's, so it is restricted at both ends — `allowed_tools` on the tool definition and a
`x-kol-emet-mcp-scope: read` header that makes `/mcp` register no write tools on that session
(KOL-113, [`lib/mcpScope.js`](../server/src/lib/mcpScope.js)). The Claude.ai connector sends no such
header and is unchanged.

## Data migrations
One-off scripts in [`server/scripts/`](../server/scripts): `seed.js` (18 initial World Train
entries), `migrate-blocks.js` (body → blocks), `migrate-entries-to-entities.js`, and
`migrate-unified-members.js` (dual relationship arrays → unified `members` array).
