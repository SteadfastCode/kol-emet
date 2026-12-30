# Kol Emet — Roadmap

## Phase 1 — Local Foundation ✅
- Project scaffold (Express API, Vue 3 frontend, MCP stub)
- MongoDB Atlas setup and seed data (18 World Train entries)
- Full CRUD API
- Frontend UI — dark mode, filtering, search, expandable cards, add/edit/delete

## Phase 2 — Deployment ✅
- Session cookie auth with bcrypt (12 rounds), open registration, WebAuthn/passkeys
- Deployed frontend to Netlify (kol-emet.danielecker.dev)
- Deployed API to Railway (api.kol-emet.danielecker.dev)
- Block-based entity model (text, timeline_event, attribute, quote, gallery)
- Body→block migration script run against Atlas
- Full frontend rebuild: virtual list, sliding detail panel, breadcrumb navigation,
  inline wiki links, RelationshipTypeInput with Fuse.js, vuedraggable reordering,
  right-edge minimized-panel taskbar (auto-hide on hover)

## Phase 3 — Relationships, History & AI ✅
- Relationship system: `RelationshipGroup` model with a unified member array
  (`refModel` discriminator) supporting entity + subgroup nesting; dedicated
  relationship-group and relationship-type endpoints
- Migration to the unified `members` array (`migrate-unified-members.js`)
- Change history: `ChangeLog` model (30-day TTL), per-entity history view, and
  snapshot-based rollback; writes attributed to `user` vs. `mcp` actors
- Live multi-client sync over SSE (`/events` + broadcaster)
- In-app AI chat: `/chat` streaming, multi-provider (xAI, OpenAI, Gemini via an
  OpenAI-compatible client), saved `Conversation` history
- **Relationship graph view** (`GraphView.vue`) — force-directed network with
  hover highlighting and drag anchoring

## Phase 4 — MCP over HTTP + OAuth ✅
- MCP served as a Streamable-HTTP endpoint at `/mcp` inside the Express app
  (replaced the standalone stdio stub)
- OAuth authorization-code + PKCE flow for the Claude.ai connector
- 13 tools: entity CRUD, open questions, and the full relationship toolset
  (see [architecture.md](architecture.md#mcp-integration))
- Legacy `body` field dropped from the Entity schema
- Repointed `.mcp.json` at the HTTP `/mcp` endpoint; pruned the dead `mcp/` stub
  directory and the leftover `body` clause in the entities search filter

## Phase 5 — Polish (current)
- Entity detail panel UI polish
- ✅ **Gallery block, the half that needs no storage credential** (KOL-142) — `data.images` is
  `[{ url, caption }]` validated on every write path (`http:`/`https:` only, parsed not
  pattern-matched, capped), rendered with captions, `loading="lazy"`, a caption-derived `alt`
  and `referrerpolicy="no-referrer"`; a dead URL names its host instead of showing a broken
  glyph. Editable in the detail panel since KOL-201: a pencil opens the same row list the
  whole-entity editor has, arming the one-at-a-time lock (KOL-166) like every other block type,
  and both surfaces refuse a bad row *before* sending it from one shared
  `client/src/lib/galleryRows.js`, naming the row rather than the block. **Uploads and hosting
  remain open.**

---

> **Direction (from here on).** Kol Emet is repositioning from a worldbuilding wiki to an
> **AI-maintained knowledge graph for interconnected systems** (see the Product Direction section of
> [`../kol_emet_spec.md`](../kol_emet_spec.md)). Worldbuilding is the *beachhead* — it already works
> and proves the graph+agent loop cheaply; **software/system architecture** is the commercial
> expansion, and the generalization work below is what carries the engine from one to the other.

## Phase 6 — Generalize the engine ✅
- ✅ **User-defined entity types per workspace** — replace the hardcoded `category` enum (in the Entity
  schema, MCP tools, and client config) with per-workspace types. A type = name + icon/color now; an
  optional light field-schema later. This single change unblocks every vertical. **Shipped
  2026-09-10 → 2026-09-17**: the `EntityType` registry and `/entity-types` routes (KOL-020), the
  in-use guard (KOL-022), the `Entity` category enum dropped so the registry alone gates every
  category write (KOL-027), MCP and chat reading the registry (KOL-028), and the client's pills,
  filters and pickers (KOL-029).
- ✅ **Templates** — a workspace is seeded from a template = a bundle of entity types + relationship
  types (+ starter structure). `RelationshipType` is already data-driven, so this is mostly config.
  Ship two: **Worldbuilding** (today's defaults) and **Software Architecture** (Services, Data
  Stores, APIs, Teams; relationships like *depends-on*, *owned-by*, *calls*). **Shipped 2026-09-17**
  (KOL-030), with the template picker on signup (KOL-031).

## Phase 7 — Assistant → Generator + continuous sync (the hook) (next)
- ✅ **Graph generation from unstructured input** — paste text / upload a `.txt`/`.md`/`.docx` →
  the agent proposes entities + relationships → the user reviews and accepts. **Never silent bulk
  writes** — always a reviewable diff (see approval model below). **Shipped 2026-09-06 as Generator
  v1**; design and remaining stretch items in [generator-v1-plan.md](generator-v1-plan.md).
- ✅ **Vertical ingestion** — for architecture: repo / OpenAPI / docker-compose / k8s / DB-schema →
  proposed system graph. ("Point it at your repo and watch it map your services.") All five
  producers are built — docker-compose (**shipped 2026-09-17**, KOL-033), OpenAPI (**shipped
  2026-10-06**, KOL-051), k8s (**shipped 2026-10-21**, KOL-089 —
  `server/src/lib/producers/kubernetes.js`, `POST /drafts/kubernetes`), DB-schema (**shipped
  2026-10-26**, KOL-121 — `server/src/lib/producers/sqlSchema.js`, `POST /drafts/sql`) and the repo
  one (✅ **shipped 2026-11-04**, KOL-126 — `server/src/lib/producers/packageManifest.js`,
  `POST /drafts/manifest`). The last two need no credential at all: a schema dump and a dependency
  manifest are files the customer already has. The repo producer reads the part of a repo that can
  be handed over as a file — its **manifest**, in any of `package.json`, `pyproject.toml`, `go.mod`
  or `Cargo.toml` — which leaves **pointing at a live repo or cluster** (a Git credential, a
  kubeconfig, a database URL) as the open half of this promise, alongside drift detection below.
- **Continuous sync / drift detection** — the graph is derived from connected sources; when a source
  changes, the system finds the delta and *proposes* an update. The promise: **the model never goes
  stale.** This is the generator pointed at *changes* rather than a one-time import. Not built;
  **next**, alongside the remaining producers above.

## Versioning & Git-native (cross-cutting track, feeds Phases 7–8)
The approval model, drift detection, and version control are **one mechanism**: a proposed change is
a *pull request against the graph*. Build order:
- Grow `ChangeLog` (snapshots + rollback, today) into whole-graph, diffable, **permanent** history —
  the 30-day TTL must be lifted for versioned workspaces (can't expire the product).
- ✅ Add a **"proposed / draft" change state** — the reviewable diff that every generated or drift
  update lands in before a human merges it. Built as the `Draft` collection; `source.producer` is
  the seam where drift and repo ingestion become new producers rather than new collections.
- **Repo-resident graph (dual-mode, DB-canonical first):** give the graph a canonical serializable
  form; a Git connector round-trips it into the customer's repo so it is versioned by *their* Git,
  reviewed in *their* PRs, and updated by *their* CI. For software teams this is the positioning:
  "it lives in your repo and versions itself." (Revisit repo-canonical for pure-dev customers later.)

## Phase 8 — Commercialize (architecture unlock)
- ✅ **Enforce `workspaceId` in every query** — the multi-tenancy gate. **Shipped 2026-09-03**:
  `resolveWorkspace` scopes every tenant-content route, the MCP tools scope themselves, and
  `server/tests/http/tenancy.test.js` pins isolation between two registered users. The one known
  gap, unscoped `populate()` of `open_questions` and `entry_ids`, was closed 2026-09-17 (KOL-032):
  both are populated with `match: { workspaceId }` and neither accepts a foreign id on write — see
  [data-model.md](data-model.md#workspace).
- **Workspace management, collaborator invites, billing** — invites **shipped 2026-10-31**
  (KOL-124): a `WorkspaceInvite` keyed by email address, accepted by the invitee from their own
  Settings, plus role changes and member removal for an owner, with the floor that a workspace
  always keeps one owner. No mail is sent and no invite link is minted — an outbound mail
  credential is out of scope — so the inviter passes the word on themselves. See
  [api.md](api.md#collaborators). Workspace *creation* and the switcher shipped with KOL-090 and
  KOL-123, and **deleting one shipped 2026-11-20** (KOL-133): `DELETE /workspaces/:id`, owner-only
  and hard, sweeping the same collections account deletion does and refusing the caller's last
  workspace (409 `LAST_WORKSPACE`) so nobody can delete their way out of the product. Seat billing
  and per-plan limits are still open
- Separate product name and branding under Steadfast Code
- Public-facing marketing site
- ✅ **Local AI support via Ollama** — **shipped 2026-12-26** (KOL-125): an `ollama` provider
  configured by `OLLAMA_BASE_URL` rather than by an API key, whose model list is read from the
  server itself and whose inference is metered at the self-hosted rate. A deployment running
  `ollama serve` beside the API needs no key and no dummy key. See
  [architecture.md](architecture.md#ai-chat)
