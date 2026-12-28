# Kol Emet — Data Model

The source of truth is the Mongoose schemas under [`server/src/models/`](../server/src/models). This
document mirrors them. When the code and this file disagree, the code wins — update this file.

MongoDB collections:

| Model | Collection | Purpose |
|-------|-----------|---------|
| `Entity` | `entities` | Wiki entries (characters, worlds, etc.), built from ordered content blocks |
| `RelationshipGroup` | `relationshipgroups` | Links between entities; unified member array supports nesting |
| `RelationshipType` | `relationshiptypes` | Vocabulary of relationship labels, optionally category-scoped |
| `EntityType` | `entitytypes` | Per-workspace registry of entity types (name, icon, colours, order) |
| `OpenQuestion` | `openquestions` | Unresolved questions, each linked to one or more entities |
| `ChangeLog` | `changelogs` | Audit trail of entity writes (TTL 30 days) |
| `Draft` | `drafts` | Generated changes awaiting human review; also the fine-tune corpus (**no TTL**) |
| `Conversation` | `conversations` | Saved AI chat sessions — one user, one workspace |
| `UserMemory` | `usermemories` | Facts the assistant remembers about a user, per workspace |
| `Workspace` | `workspaces` | Tenancy boundary (the AI allowance is on `User`) |
| `User` | `users` | Accounts: email + bcrypt hash + WebAuthn passkeys |
| `Settings` | `settings` | Singleton global config (`_id: 'global'`) |

---

## Entity

The central document. Replaces the original flat `title`/`summary`/`body`/`tags` entry shape — long-form
content now lives in an ordered `blocks` array, and there is **no `body` field**.

```js
{
  _id:        ObjectId,
  title:      String,          // required
  category:   String,          // required, an entity type name (see below)
  summary:    String,          // required, one-line description
  tags:       [String],        // queryable string array (default [])
  blocks:     [Block],         // ordered content blocks (default [])
  relationships: [ObjectId],   // refs → RelationshipGroup (back-reference; see note)
  open_questions: [ObjectId],  // refs → OpenQuestion
  workspaceId: ObjectId | null,// multi-tenancy key; enforced per request (see Workspace)
  createdAt:  Date,
  updatedAt:  Date,
}
```

**`category`** must name a type in the entity's workspace [registry](#entitytype), exactly as
spelled, checked on every create and validated update. There is no enum: a workspace's types are
its own. A workspace with no types is held to the built-in `Characters`, `Worlds`,
`Organizations`, `Lore & Mechanics`, `Timeline`, `Open Questions`.

### Block

Blocks are embedded subdocuments (each has its own `_id`). `data` is a free-form object whose shape
depends on `type`.

```js
{
  _id:   ObjectId,
  type:  String,   // enum: text | timeline_event | attribute | quote | gallery
  order: Number,   // 0-based; normalized densely on every create/update
  data:  Mixed,    // shape depends on type
}
```

#### `data` by type

| `type` | `data` |
|--------|--------|
| `text` | `{ markdown: String }` |
| `timeline_event` | `{ date: String, sortKey: Number, era: String, description: String, linkedEntryId: ObjectId \| null }` |
| `attribute` | `{ label: String, value: String }` |
| `quote` | `{ text: String, attribution: String }` |
| `gallery` | `{ images: [{ url: String, caption: String }] }` |

Only `gallery` has its shape **enforced** today, by `blockDataError(block)` exported from
[`Entity.js`](../server/src/models/Entity.js) and called by every write path (the entity routes, the
draft applier, the importer, the MCP write tools). The others are conventions the editor and the
block components follow; `data` stays `Mixed`, because a block type's payload is the type's business.

**Gallery rules** (KOL-142) — a gallery holds images the user already hosts somewhere; there is no
upload path:
- `url` is **required**, parsed with `new URL` (never regex-matched) and must be `http:` or `https:`
  — a `javascript:` or `data:` URL is refused by every writer, with a message naming the block;
- `url` is capped at 2048 characters, `caption` (optional) at 300, and a block at 24 images;
- `images` absent or `null` is an **empty gallery, not a refusal**, so a block written before these
  rules cannot make an existing entity unsaveable. A *present* non-array is refused.

`BLOCK_TYPES` is exported from [`Entity.js`](../server/src/models/Entity.js) and validated on write.
**Relationships are not a block type** — they are a separate collection (below). On create/update the
API sorts blocks by `order` and rewrites them to a dense `0..n-1` sequence, so `order` gaps never
persist.

---

## RelationshipGroup

A relationship is a *group of members*, not a directed edge. A simple pairwise link is just a group
with two members; a family or faction is a group with many. Members use a **unified array with a
`refModel` discriminator**, so a group can contain both entities and other groups (nesting) — array
position is the display order.

```js
{
  _id:     ObjectId,
  label:   String | null,      // e.g. "House Xitren", "the twins"
  members: [{
    refId:    ObjectId,        // required
    refModel: 'Entity' | 'RelationshipGroup',  // required — discriminator
    label:    String | null,   // this member's role, e.g. "father", "twin sister"
    notes:    String | null,
  }],
  entityId: ObjectId | null,   // LEGACY, unused — do not read/write
  createdAt: Date,
}
```

Design notes:
- **The group's `members` array is the source of truth for who is related**, not the `relationships`
  back-reference on `Entity`. Reads query `RelationshipGroup` by `members.refId`
  (indexed) rather than trusting the back-reference, which is kept only as a convenience/cache.
- Member `label`s should be specific to each member's role and gender: `"brother"`/`"sister"`, not
  `"sibling"`; `"twin brother"`, not `"twin"`. The MCP tool descriptions enforce this convention.
- Deleting an entity prunes it from every group's `members`; a group left with fewer than two entity
  members is deleted and its back-references cleaned up.

---

## RelationshipType

The controlled vocabulary the label fields suggest from
(`client/src/components/RelationshipsSection.vue`, KOL-159) and the generator names its edges with.
Optionally scoped to source/target categories.

```js
{
  _id:            ObjectId,
  name:           String,        // required, trimmed
  scope:          'group' | 'member',   // default 'member'
  sourceCategory: String | null,
  targetCategory: String | null,
  workspaceId:    ObjectId | null,
  createdAt:      Date,
  updatedAt:      Date,
}
```

`scope` is which of a relationship's two label positions the name belongs to, and they are different
vocabularies: a **group** label names the whole relationship ("Marriage", "Depends on") and a
**member** label names one end of it ("Wife", "Dependency"). `member` is the default because it is
the larger vocabulary and the one pre-discriminator rows were mostly used for. A label field offers
only its own position's half, so a group label is never offered a member role.

`sourceCategory`/`targetCategory` are entity type names. When set, they must name a type in the
workspace's [registry](#entitytype), and they count as uses of that type.

Indexed on `{ name, workspaceId }` — names are intended to be unique per workspace. Each workspace
has its own vocabulary: reads filter on the caller's workspace, so a `null` row is visible to no one
rather than global.

---

## EntityType

The per-workspace registry of entity types — Phase 6 of making categories user-defined
([build plan](build-plan.md), Part A). Mirrors `RelationshipType`: the registry is what a picker
offers, while `Entity.category` holds a type's **name** as a plain string.

```js
{
  _id:         ObjectId,
  name:        String,          // required, trimmed; unique per workspace, case-insensitively
  icon:        String | null,   // emoji or icon key; null = the client's default
  color:       { bg: String | null, text: String | null },  // pill background / text
  order:       Number,          // display order, ascending (default 0)
  workspaceId: ObjectId | null,
  createdAt:   Date,
  updatedAt:   Date,
}
```

- Unique index on `{ workspaceId, name }` with a case-insensitive collation: entities reference a
  type by name, so two same-named types in one workspace would make those entities ambiguous.
- Registration seeds the template's types ([`templates.js`](../server/src/config/templates.js); the
  `template` field of `POST /auth/register`, default `worldbuilding`). For worldbuilding: the six
  current categories with the client's pill colours. For `software-architecture`: Service, Data
  Store, API, Team and External Dependency, with its own colours. A key that names no template seeds
  worldbuilding. `server/scripts/seed-entity-types.js` backfills workspaces created before the
  registry (dry-run by default, `--apply` to write; adds only missing names).
- **The only gate on category names** ([`entityTypeRegistry.js`](../server/src/lib/entityTypeRegistry.js)).
  `Entity.category` has no enum (Phase 6 step 2). These rules keep the registry and the data from
  drifting apart:
  - `Entity.category`, `RelationshipType.sourceCategory` and `RelationshipType.targetCategory` must
    name a type in the writer's workspace, exactly as spelled, on create and on validated update.
    This covers every write path, including MCP, draft apply and rollback.
  - Any non-blank name can be a type, so any registered type can be used.
  - Renaming a type cascades: the workspace's entities and relationship types that named the old
    name are moved to the new one.
  - A type that an entity or relationship type in the workspace names cannot be deleted (409).
  - A workspace's last type cannot be deleted (409).
  - A workspace with **no** types predates the registry, or its seeding failed. It is checked
    against the six built-in categories (`CATEGORIES`) until `seed-entity-types.js` backfills it.
    Refusing to delete the last type is what stops a user from switching the gate off this way.
  - The server reads the registry wherever it offers category names: `getCategories(workspaceId)`
    for the generator, draft edits and the in-app chat's `search_entities` enum, and the MCP
    `list_entity_types` tool, whose category parameters are free strings the write validates. The
    client still offers the six built-in names, so it can offer a type the workspace has deleted
    or renamed (writing it is refused), and does not offer a user-defined type yet.

---

## OpenQuestion

An unresolved question, linked to the entities it concerns. Replaces the old inline
`open_question` string field on entries.

```js
{
  _id:       ObjectId,
  question:  String,               // required
  status:    'open' | 'resolved',  // default 'open'
  entry_ids: [ObjectId],           // refs → Entity
  createdAt: Date,
  updatedAt: Date,
}
```

---

## ChangeLog

Append-only audit record written on every entity create/update/delete. Documents **auto-expire 30
days after creation** via a TTL index — this is recent-history/undo, not permanent provenance.

```js
{
  _id:         ObjectId,
  entityId:    ObjectId,   // ref → Entity (indexed)
  entityTitle: String,
  changeType:  'created' | 'updated' | 'deleted',
  actorId:     ObjectId | null,     // ref → User
  actorType:   'user' | 'mcp' | 'generator',   // human · AI-via-MCP · applied from a draft
  actorLabel:  String,              // e.g. "alice@example.com" or "alice@example.com via AI"

  // Set only when the write came from an accepted draft item, so a generated
  // change is traceable back to the draft and the item a human approved.
  origin: {
    kind:     'draft' | null,
    draftId:  ObjectId | null,   // ref → Draft
    itemId:   ObjectId | null,   // the item within that draft
    producer: String | null,     // e.g. 'braindump'
  },
  changes: {
    fieldsChanged: [String],
    blocksAdded:   [{ type, order }],
    blocksUpdated: [{ type, order }],
    blocksDeleted: [{ type, order }],
  },
  snapshot:    Mixed | null,   // pre-change snapshot, enables rollback
  createdAt:   Date,
}
```

`actorType` distinguishes **who made a change and why** — a human edit in the UI vs. an automated MCP
write from an AI client — so the history view can tell an intentional action apart from a background
one. Rollback restores from `snapshot` (see [`POST /entities/:id/rollback/:logId`](api.md)).

`generator` was added for draft applies. The person who clicked Apply is still in `actorId` and
`actorLabel`, but the *change itself* was written by the generator and reviewed by them — recording
it as an ordinary user edit would make a 30-item apply indistinguishable from thirty hand edits.
`origin` carries the back-reference, so any generated change in the history can be traced to the
draft item it came from. Both are set by the applier.

**A workspace-wide write is one `updated` entry per entity, not one entry for the write.** Three
routes change many entities at once — a [tag](api.md#tags) rename or removal (KOL-053), and an
[entity-type](api.md#entity-types) rename (KOL-151), whose cascade moves the `category` of every
entity that held the old name. Each writes one entry per entity it changed, through the same
`logUpdate` a single hand edit goes through, so each of those entities rolls back individually from
its own snapshot and no new `changeType` has to be invented for a bulk write — every row of such a
cascade *is* an update. That is also why both routes bound their batch (**200** entities, 413 past
it): an unbounded workspace-wide write would mean an unbounded burst of these documents, each
carrying a whole entity in `snapshot`, plus an SSE frame each.

A rename's own entries are the clearest case of a snapshot naming a type the registry no longer
has: the entry records the name the rename just retired. Snapshots are never rewritten to keep up
(Decision Log, KOL-059), so the rollback route asks the caller for a category instead — see
[Changelog / history](api.md#changelog--history).

**The collection is read two ways, and only one of them carries `snapshot`.** Per entity it is
`GET /entities/:id/history` — the list inside an entity panel, where a snapshot is what a rollback
restores from. Across the workspace it is
[`GET /activity`](api.md#the-workspaces-whole-trail) (KOL-163), the trail a workspace with
collaborators reads: `workspaceId` scoped, sorted by `_id` descending (newest first over a field
that is unique and already indexed, unlike `createdAt`), paged on a bare `_id` cursor, and
**projected without `snapshot`** — a snapshot is a whole entity, so a page of 50 would otherwise
carry 50 of them. `actorLabel`, `actorType`, `changes` and `origin` are what make such a row
readable without one: who, how, what moved, and for a generated write, which draft and producer it
came from. **Retention is therefore also the feed's horizon**, which the route states on every page
(`horizonDays`) rather than leaving it to be discovered — the workspace's own
`historyRetentionDays`, and `null` for one that keeps everything.

**Expiry is per row, not per collection (KOL-019).** Each entry carries `expiresAt`, a date or
null, and the collection has one TTL index — `{ expiresAt: 1 }` with `expireAfterSeconds: 0`, which
deletes a row when its own date passes and skips a row whose `expiresAt` is null. The date is
stamped at write time by a `pre('validate')` hook on the schema (so no writer can forget it) from
`Workspace.historyRetentionDays`: a whole number of days, **default 30**, or `null` to keep history
forever. The Decision Log's git-native entry is why — once versioning is the product, history is
the product and cannot expire — and a collection-wide TTL had no way to exempt one tenant. An
owner changes it with `PATCH /workspace`, which also re-stamps the rows already written, so lifting
the limit keeps the history it was lifted for. A workspace created before the field exists has no
value at all, and an **absent** field reads as the default while an explicit **null** means forever
(`lib/historyRetention.js`). A deployment that ran before KOL-019 still has the old collection-wide
index until `scripts/migrate-changelog-retention.js --apply` drops it; the API logs a warning at
boot while it is there.

Relationship-group and open-question writes have **no `ChangeLog` row at all**, so neither appears
in either read. That is recorded rather than fixed here: see the out-of-scope notes on KOL-149 and
KOL-104.

---

## Draft

A generated set of proposed changes awaiting review — *a pull request against the graph*. Items are
**embedded**, not a separate collection: an export must be a single-pass map over one document, and
a join would mean the training triple lives in pieces that can drift apart.

This collection is also the **fine-tune corpus** (Decision Log, 2026-09-03), which drives three
choices that would otherwise look odd:

- **No TTL anywhere.** `ChangeLog` expires after 30 days because it is undo; this is the corpus and
  must be permanent. `DELETE` is a soft `status: 'discarded'`; the only hard delete is account
  deletion (see Workspace).
- **`accepted` is written at decision time, not apply time**, so a draft reviewed in full and then
  abandoned — the common outcome — still yields a complete set of labels.
- **A rejection never removes the item.** The negative example is the most valuable and the easiest
  to lose.

`workspaceId` is `required: true`, unlike `Entity.workspaceId` which is `default: null` to
accommodate pre-tenancy rows. A new collection has none, so it fails closed from row one.

```js
{
  _id:         ObjectId,
  workspaceId: ObjectId,   // ref → Workspace, REQUIRED (indexed)
  createdBy:   ObjectId,   // ref → User
  title:       String,     // first ~60 chars of the input, for the list view
  status: 'generating' | 'ready' | 'failed' | 'applied' | 'partially_applied' | 'discarded',

  // The producer seam: drift / repo / k8s become new enum values here
  // rather than new collections.
  source: {
    producer:        'braindump' | 'docker-compose' | 'openapi',
    producerVersion: String,      // 'braindump@1' | 'docker-compose@1' | 'openapi@1'
    text:            String,      // the input; for a file the user never reads
                                  //   (docker-compose, openapi), credentials already removed
    textHash:        String,      // 'sha256:…' of `text` as stored
    redactedCount:   Number,      // credentials taken out before storage
    // Where items dropped before storage had been located in `text`: an update
    // the graph already satisfies is dropped rather than queued as a decision
    // (lib/draftTarget.js), and source coverage is derived from the spans the
    // draft cites, so the span has to survive the item or the coverage pane
    // reports that passage as text the generator never read.
    droppedSpans:    [{ charStart: Number, charEnd: Number }],
  },

  // Exactly what the model was shown, so a training example is reproducible.
  grounding: {
    promptVersion, categories[], relationshipTypes[],
    rosterCount, rosterTruncated, systemPrompt,
  },

  route: { provider, model, strategy },
  items: [Item],           // see below
  counts: { proposed, accepted, edited, rejected, pending, dropped, applied, failed },

  // How much repair the raw model output needed — the signal for whether a
  // weaker self-hosted model is viable for this task.
  diagnostics: {
    parsedVia: [String], repairAttempted: Boolean, dropReasons: [String],
    rawOutput: String, passes: Number, error: String, generationMs: Number,
    usage: { promptTokens, completionTokens, calls },
  },

  applyingAt: Date | null,  // atomic apply lock; >5 min old is a crashed apply
  appliedAt:  Date | null,
  createdAt:  Date,
  updatedAt:  Date,
}
```

Indexes: `{ workspaceId, createdAt: -1 }` and `{ workspaceId, status }`.

### Draft item

Each item carries the fine-tune triple as three **separately written** parts.

```js
{
  _id:      ObjectId,
  localKey: String,   // server-assigned: 'e1', 'r1', 'q1'
  seq:      Number,
  kind:     'entity' | 'relationship' | 'open_question',
  op:       'create' | 'update',

  // ── part 1: INPUT — written at generation ────────────────────────────────
  input: {
    evidence: { quote, charStart, charEnd, chunkIndex },
    contextEntityIds: [ObjectId],   // what the model was shown
  },

  // ── part 2: PROPOSED — written at generation, post-validation. Frozen. ───
  proposed: Mixed,

  // ── part 3: ACCEPTED — written at DECISION time ──────────────────────────
  accepted: Mixed | null,

  // ── the HUMAN LABEL — written only by the decision routes ────────────────
  decision:    'pending' | 'accepted' | 'edited' | 'rejected',
  decisionVia: 'individual' | 'bulk' | null,
  decisionNote: String | null,
  decidedBy:   ObjectId | null,   // ref → User
  decidedAt:   Date | null,

  // ── targeting / dedup ────────────────────────────────────────────────────
  targetEntityId: ObjectId | null,   // set when op is 'update'
  baseUpdatedAt:  Date | null,       // staleness baseline for the applier
  matchedBy:      'exact-normalized-title' | 'same-members-and-label' | 'manual' | 'none',
  duplicateOf:    ObjectId | null,   // fuzzy candidate; NEVER auto-merged
  duplicateScore: Number | null,
  dependsOn:      [String],          // localKeys this item needs applied first
  flags:          [String],          // duplicate_candidate, category_coerced, …
  confidence:     Number | null,

  // ── the SYSTEM OUTCOME — written only by the applier ─────────────────────
  applyState:  'pending' | 'applied' | 'failed' | 'skipped' | 'blocked' | 'stale',
  resultId:    ObjectId | null,   // the Entity / RelationshipGroup created
  changeLogId: ObjectId | null,
  applyError:  String | null,
  appliedAt:   Date | null,
}
```

The split between the human label and the system outcome is load-bearing: the decision routes reject
any request body containing a system key, so **an apply failure can never overwrite the record that a
human said yes**. `accepted` is copied verbatim from `proposed` on a plain accept rather than left
null, so the exporter stays a single-pass map even if the normalizer changes later.

A **relationship** item is targeted from inside its payload instead: `proposed.targetGroupId` is the
group it was recognised as already being (`matchedBy: 'same-members-and-label'`), or `null` for a new
link. It travels with the members it was matched from, so an edit that re-points the members carries
or drops the target in the same object. The match is on the resolved member ids and the label,
ignoring order and roles; a group that *holds* those members matches, so a group someone has widened
by hand is still recognised, and the applier `$set`s only the members the proposal names — it never
removes one a person added. See `lib/draftNormalizer.js` (`relationshipGroupMatcher`).

Proposed relationship members are stored in the `RelationshipGroup` **model** shape
(`{ refId, refModel, label, notes }`), not the route's `{ entityId }` shape, because `refModel` is the
discriminator that supports nesting when subgroup drafts land. A member is either `localKey` (a
sibling item in this draft, not yet written) or `refId` (an entity that already exists) — never both.
Members also carry the `name` the model emitted, so a member that fails to resolve stays explainable
rather than silently vanishing.

### Export shape

[`lib/draftExporter.js`](../server/src/lib/draftExporter.js) maps a draft to one JSONL record
(`kol-emet/draft-export@1`) with **no queries** — that is the property proving the capture is
complete. ObjectIds never leave: sibling references become `local:<localKey>`, everything else a
keyed HMAC pseudonym. A raw ObjectId surviving the mapping fails the export rather than being
silently scrubbed, because a scrub would hide a field the mapper forgot.

---

## Conversation

Saved AI chat sessions (the in-app ChatPanel). One document per conversation, scoped to a user **and
to the workspace it was held in**.

```js
{
  _id:         ObjectId,
  workspaceId: ObjectId | null,  // ref → Workspace (indexed); null on pre-tenancy rows
  userId:      ObjectId,         // ref → User (indexed)
  provider:    String,           // e.g. 'xai', 'openai', 'gemini'
  model:       String,
  title:       String,           // default ''
  autoTitle:   Boolean,          // true until the user manually renames (default true)
  messages: [{
    role:      'user' | 'assistant',
    content:   String,
    createdAt: Date,
  }],
  createdAt: Date,
  updatedAt: Date,
}
```

---

## UserMemory

Facts the assistant remembers about a user between sessions. Written in the background after each
chat exchange by [`lib/memoryExtractor.js`](../server/src/lib/memoryExtractor.js), and by the
`save_memory` tool when the user asks for something to be remembered; read back into the `POST /chat`
system prompt (newest 50).

```js
{
  _id:         ObjectId,
  workspaceId: ObjectId | null,  // ref → Workspace (indexed); null on pre-KOL-091 rows
  userId:      ObjectId,         // ref → User (indexed)
  fact:        String,
  sourceId:    ObjectId,         // ref → Conversation it was extracted from
  createdAt: Date,
  updatedAt: Date,
}
```

### Both are scoped to a workspace, not just a user (closed 2026-10-21, KOL-091)

A chat is answered out of exactly one workspace: `POST /chat`'s graph tools read `req.workspaceId`
and the turn's spend is billed to it. But `GET /conversations` listed by `userId` alone, every by-id
lookup matched on `userId` alone, and `UserMemory` had no workspace at all — so a chat about one wiki
was listed, readable and continuable from another, and a fact extracted from one wiki's chat went
into another's system prompt. Invisible while every user had one workspace; KOL-090's switcher is
what made two of them ordinary.

Every query on either model now goes through
[`lib/personalScope.js`](../server/src/lib/personalScope.js), which returns **both** halves of the
filter in one call — `{ userId, workspaceId: { $in: [workspaceId, null] } }` — because the forgotten
half was the bug. A conversation is reachable (`GET`, `PATCH`, `DELETE`, `POST /:id/title`, and
`POST /chat` with its id) only from the workspace it was created in; anywhere else it is a 404.

**A `workspaceId: null` row reads as the caller's current workspace.** Rows written before this —
chats from before tenancy, memories from before KOL-091 — carry no workspace, and `$in: [id, null]`
matches them wherever the caller is acting, so nobody loses their history. There is no migration,
because a migration would have to *guess* which workspace such a row meant and there is nothing in
the row to guess from. Reading one does not adopt it either: a write that stamped it would make it
vanish from the user's other workspace. New writes always carry a workspace, so the null set only
shrinks. See the Decision Log entry for KOL-091.

Tenancy is not weakened: both halves are required, so another user's row stays unreachable whatever
workspace they share. What a null relaxes is only which of the caller's *own* workspaces one of
their *own* rows appears in. Covered by
[`tests/http/conversationScope.test.js`](../server/tests/http/conversationScope.test.js).

---

## Workspace

The tenancy boundary. Every piece of graph content belongs to exactly one, and a request may only
touch content in a workspace the caller is a member of — enforced by
[`middleware/workspace.js`](../server/src/middleware/workspace.js), which **fails closed** with a 403
rather than falling through to unscoped data. Rows written before tenancy carry `workspaceId: null`,
which no scoped query matches;
[`scripts/migrate-workspaces.js`](../server/scripts/migrate-workspaces.js) adopts them into a named
workspace.

**Populated id arrays are scoped too (closed 2026-09-17, KOL-032).** `Entity.open_questions` and
`OpenQuestion.entry_ids` used to be populated unscoped, so a caller who wrote another workspace's id
into either array could read back that row's question text or entity title. Now every populate of
either array (entity routes, changelog rollback, open-question routes, and the MCP
`search_entities`, `get_entity`, `update_entity` and `list_open_questions` tools) goes through
[`lib/scopedPopulate.js`](../server/src/lib/scopedPopulate.js) with `match: { workspaceId }`. An
unmatched id is dropped from the response, not returned as `null`. The write side is closed as
well. `POST`/`PUT /entities` strip `open_questions` and `relationships` from the body, since both
are back-references only the server writes. `POST`/`PUT /open-questions` and `add_open_question`
keep only the `entry_ids` that name entities in the caller's workspace.
[`tests/http/tenancy.test.js`](../server/tests/http/tenancy.test.js) and
[`tests/http/mcp.test.js`](../server/tests/http/mcp.test.js) test each side separately. The
read-side tests plant the foreign id with a direct model write, because the API no longer accepts
one.

Members are modelled from the start rather than a bare `ownerId`, so shared workspaces don't require
reshaping the schema later. Registration creates a personal workspace with the new user as sole owner.

**A workspace can have other members (KOL-124).** `members[].role` has carried
`owner | editor | viewer` since KOL-071 and every content write has been gated on it since KOL-103,
but nothing could produce a non-owner member until [`WorkspaceInvite`](#workspaceinvite) and the
routes in [Collaborators](api.md#collaborators). Two invariants come with them:

- **A workspace always keeps at least one `owner`.** The last one cannot be demoted or removed (409
  `LAST_OWNER`): with none, nobody could rename it, invite into it or manage it again.
- **`ownerId` always names a member who holds the `owner` role.** It is a separate field from the
  array, and it is what account deletion judges *sole* ownership by — so demoting or removing the
  user it names moves it to another owner. Left alone, it would point at someone who is not a
  member, and that person's own account could then never be deleted.

**A user may have more than one (KOL-123).** `POST /auth/register` was the only thing that had ever
created a `Workspace`, so every account had exactly one for life;
[`POST /workspaces`](api.md#workspaces) is the second caller and both go through
`createWorkspace()` in [`lib/workspaceSeeder.js`](../server/src/lib/workspaceSeeder.js), so the
`members` entry (`role: 'owner'` — the role every gate judges, not merely `ownerId`) and the
`template` key stored on the document cannot drift between the two paths. Two differences from
registration: `template: null` is accepted and stored as `null`, meaning **seeded with nothing** —
an empty workspace, the only kind [`POST /import`](api.md#import) will write into — and the number
one account may *own* is capped (`WORKSPACE_MAX_PER_OWNER`, default 10), counted on the `owner`
role so a membership somebody else owns never uses up a user's own allowance. Creating one does not
change which workspace a session acts in; `POST /workspaces/:id/select` remains the only writer of
that.

**A workspace can be deleted (KOL-133).** [`DELETE /workspaces/:id`](api.md#workspaces) is
owner-only and **hard**: the sweep is the same `WORKSPACE_SCOPED_MODELS` list account deletion uses
— lifted to the shared `deleteScopedContent()` in
[`lib/accountDeleter.js`](../server/src/lib/accountDeleter.js) rather than copied, so a model added
to the product reaches both paths — plus the `Workspace` row itself, run as the same two passes
either side of it for the race guarantee described below. The other members' `members` entries go
with the row they live in, so a collaborator loses access on their next request and keeps their own
workspaces; their `User`, and the owner's AI allowance (on `User` since KOL-132), are untouched.
There is no soft-delete store to undo from, and the [`ChangeLog`](#changelog) expiry cannot carry
one — even for a workspace that keeps its history forever (KOL-019), since the sweep deletes the
rows along with everything else. Its floor is the mirror of `LAST_OWNER` above: an account keeps **one workspace**, since
`resolveWorkspace` refuses an account with no membership at all (409 `LAST_WORKSPACE`).

**Account deletion** is a hard delete, drafts included
([`lib/accountDeleter.js`](../server/src/lib/accountDeleter.js), behind
[`DELETE /auth/account`](api.md#auth)). It removes the user,
every workspace they *solely* own (they are `ownerId` and no other member holds `owner`), every
document in those workspaces across every model carrying `workspaceId` — `UserMemory` and
`Conversation` among them since KOL-091 — and then those two again by `userId`, which is the only
pass that reaches a `workspaceId: null` row or an editor's chat in someone else's workspace. Since
KOL-124 it also drops every [`WorkspaceInvite`](#workspaceinvite) addressed to the account's own
email, wherever it is: an invite is keyed by address rather than by user id, so one left behind in a
workspace the account does not own would be offered to whoever next registered that address. It refuses, deleting nothing, while the user belongs to any workspace they
don't solely own, whether as editor, viewer or co-owner — the refusal collaborator invites make
reachable for the first time. A *pending* invite is not a membership and does not block a deletion. A write that races the deletion cannot
leave a row behind. Every model carrying `workspaceId` looks up its workspace after each insert, and
`UserMemory` and `Conversation` look up their user. A row whose owner is gone deletes itself
([`lib/ownerGuard.js`](../server/src/lib/ownerGuard.js)), and the deleter sweeps again after
deleting each owner. An *insert* there means `save` of a new document, `insertMany`, or an
**upserting `findOneAndUpdate`** — the one update that can bring a deleted row back, and since
KOL-135 guarded like any other insert, because the only path that creates a
[`WorkspaceInvite`](#workspaceinvite) is one. A non-upsert update stays unchecked: it cannot
insert, so an owner lookup on it would buy nothing. `updateMany` and `bulkWrite` can upsert and are
deliberately not hooked — no route uses one, and a route that starts to must hook it. So neither background memory extraction nor a content request that resolved
its workspace before the deletion can leave data behind. The same guard means content cannot be
inserted under a `workspaceId` that has no workspace behind it.

```js
{
  _id:     ObjectId,
  name:    String,
  ownerId: ObjectId,   // ref → User (indexed)
  members: [{ userId: ObjectId, role: 'owner' | 'editor' | 'viewer' }],

  // Which template seeded it (KOL-105), read by the assistant's system prompt —
  // the template's one-line description is the only sentence anywhere that says
  // what a workspace is about. `null` = unknown (a workspace created before the
  // key was recorded) or, since KOL-123, deliberately seeded with nothing. Not
  // an enum: a retired key must read as unknown, not make the document
  // unsaveable. No backfill.
  template: String | null,

  // How long this workspace's change log is kept (KOL-019): a whole number of
  // days (1-3650), or `null` to keep it forever. Default 30 — the TTL that
  // used to belong to the `ChangeLog` collection. **Absent is the default, an
  // explicit `null` is forever**: every workspace created before the field
  // exists has no value, and reading that absence as forever would have lifted
  // the TTL for the whole product silently. Owner-only, through
  // `PATCH /workspace`, which also re-stamps the rows already written.
  historyRetentionDays: Number | null,

  // NO aiBudget. The AI allowance is on `User` and every workspace meters
  // against its owner's (KOL-132) — see below.
  createdAt: Date,
  updatedAt: Date,
}
```

Indexes: `{ ownerId }` and `{ 'members.userId' }` — membership lookups drive every scoped request.

**The AI allowance is not here.** It was, with a schema default of `AI_TRIAL_GRANT_MICROS`, and while
`POST /auth/register` was the only thing in the product that had ever created a workspace that said
the same thing as "one allowance per account": every account had exactly one workspace for life, and
the IP-capped signup ceiling (KOL-050, KOL-081) bounded how many an address could mint.
`POST /workspaces` (KOL-123) ended that silently — an authenticated create loop capped at
`WORKSPACE_MAX_PER_OWNER` (10), whose cap was reasoned about as the cost of a template *seed* — so
any logged-in user could mint ten full allowances with ten cheap `template: null` creates and spend
about ten times the paid-provider money the trial exists to bound.

No per-workspace pot fixes that, which is why KOL-132 moved it rather than guarding it: whatever a
new workspace is granted, a user may have ten of it, and copying the owner's *remaining* balance into
each new one multiplies it just as well. So it lives on [`User`](#user), the one document an account
has exactly one of, and `lib/usageMeter.js` does an `ownerId` hop so every call site still passes the
`workspaceId` a request actually has. Adding a per-workspace allowance back is therefore a pricing
decision — a per-workspace *sub-limit* drawn from the account's pot would be one — and never a
default.

---

## WorkspaceInvite

```js
{
  _id:         ObjectId,
  workspaceId: ObjectId,  // required, ref Workspace — the workspace being joined
  email:       String,    // required, lowercased, trimmed — the invited address
  role:        String,    // 'owner' | 'editor' | 'viewer', default 'editor'
  invitedBy:   ObjectId,  // required, ref User — who asked, for the invitee to read
  createdAt:   Date,
  updatedAt:   Date
}
```

A pending invitation to join a workspace (KOL-124) — the row that makes `editor` and `viewer`
reachable on a real deployment. See [Collaborators](api.md#collaborators) for the routes.

**An invite names an email address and delivers nothing.** There is no token, no link and no mail:
an outbound mail credential is out of scope, so minting a link nobody could receive would be a
secret with no delivery channel and a second way into a workspace to secure. The invitee sees it
when they ask for their own (`GET /invites`), matched on `email` — the identifier registration
already keeps unique, stored here exactly as `User.email` is stored, so the match is an equality
test between two stored primitives rather than a regex built from a request.

- **One pending invite per address per workspace**, a unique index on `{ workspaceId, email }`.
  Re-inviting an address updates the waiting invite's `role` and `invitedBy` instead of writing a
  second row that disagrees with it.
- **An address with no account simply waits.** The row is valid, nothing resolves it, and it becomes
  visible the moment someone registers that address. There is **no expiry**: a pending invite is not
  a credential, so time does not make it dangerous — and an owner can withdraw one.
- **Accepting is the only thing that writes a membership**, and it spends the invite. The membership
  is pushed first and the invite deleted second, so a crash between them leaves a stale invite whose
  accept is idempotent rather than a spent invite with no membership.
- **Workspace-scoped data**, so it is in `WORKSPACE_SCOPED_MODELS` and carries
  [`ownerGuard`](../server/src/lib/ownerGuard.js) on `workspaceId`: invites go when their workspace
  does, and one written after that deletes itself. The guard covers the upsert above, which is the
  only way an invite is ever created and the only upsert on a guarded model in the server — before
  KOL-135 it hooked `save` and `insertMany` only, so this promise held for no production write.
  Invites addressed *to* a deleted account are swept by address — see [Workspace](#workspace).
- `invitedBy` is deliberately not required to still exist: an invite whose inviter deleted their
  account is stale, not invalid, and the workspace it points at is the authority.

---

## User

```js
{
  _id:          ObjectId,
  email:        String,   // required, unique, lowercased, trimmed
  passwordHash: String,   // required — bcrypt, 12 rounds
  passkeys: [{
    credentialID: String,   // base64url, exactly the id the browser sends
    publicKey:    Buffer,
    counter:      Number,
    transports:   [String],
    deviceType:   String,   // 'singleDevice' | 'multiDevice', from registration, refreshed by each sign-in
    backedUp:     Boolean,  // likewise
    createdAt:    Date,
    lastUsedAt:   Date,     // the last verified assertion (sign-in, or confirming an account deletion)
  }],
  webauthnUserHandle: String,   // the account's WebAuthn `user.id`: 32 random bytes base64url, one per account
  credentialsChangedAt: Date,   // "everything signed in before now is signed out" (KOL-076)

  // AI allowance in MICRO-DOLLARS (1_000_000 = $1.00). Integers, because this
  // is compared and decremented on every AI call and float cents drift. Per
  // account, shared by every workspace the account owns (KOL-132), in TWO
  // lanes that are refused independently (KOL-018).
  aiBudget: {
    grantedMicros:           Number,      // cloud lane; default AI_TRIAL_GRANT_MICROS ($3.50)
    spentMicros:             Number,
    selfHostedGrantedMicros: Number,      // steadfast/ollama; default AI_SELF_HOSTED_GRANT_MICROS ($1.00)
    selfHostedSpentMicros:   Number,
    generatingSince:         Date | null, // concurrency lock, both lanes; stale after 10 min
  },
  createdAt:    Date,
  updatedAt:    Date,
}
```

Registration is **open** — anyone can create an account. Passkeys (WebAuthn) are supported alongside
password login.

### aiBudget

A **total** allowance rather than a daily rate: the audience works in bursts, and a free Saturday
with three chapters of notes is the exact session a daily cap would block, while worst-case exposure
is identical either way. It covers everything that calls a provider we pay for — generation, in-app
chat, memory extraction, and self-hosted inference (cheap, but electricity is not free). It
deliberately does **not** cover MCP: Claude.ai runs that inference on the user's own subscription, so
it costs nothing here and stays free.

**Two lanes, refused independently** (KOL-018). `grantedMicros`/`spentMicros` is the cloud trial;
`selfHostedGrantedMicros`/`selfHostedSpentMicros` is a second pot that only the self-hosted
providers (`steadfast`, `ollama` — `SELF_HOSTED_PROVIDERS`) draw on. They are different money: the
first caps a provider invoice somebody receives, the second caps electricity on a box the operator
already owns and is already paying to idle, about $0.0008 a generation run. So an exhausted trial no
longer closes the local model with it, and self-hosted spend never draws the trial down either. The
lane is read from the provider's own rate class (`laneFor` in
[`config/pricing.js`](../server/src/config/pricing.js)) and never from anything a request asks for,
so the pot that is checked and the pot that is charged cannot disagree; an unknown provider reads as
cloud, the direction that assumes real money. The self-hosted pot is **bounded, not unlimited**,
because registration is open and a free lane with no ceiling is a stranger's workload on the
operator's GPU; `AI_SELF_HOSTED_GRANT_MICROS=0` is "stay blocked" and a large value is "effectively
open". `generatingSince` is ONE lock across both lanes — the lane split is about money, and the lock
is also what caps how much of a shared GPU one open registration can hold.

**On the account, not the workspace** (KOL-132 — see [Workspace](#workspace) for what a per-workspace
pot cost). Every workspace meters against its **owner's** budget, resolved from `Workspace.ownerId`
by [`lib/usageMeter.js`](../server/src/lib/usageMeter.js), which is why each of its functions still
takes a `workspaceId`: the owner, not the caller, because a collaborator invited into someone else's
workspace (KOL-124) is spending money that workspace's owner agreed to spend — and charging the
caller would make ten accepted invitations into ten allowances, the same hole in a different shape.
Every failure to resolve an account (no workspace, no `ownerId`, a deleted owner) reads as
**exhausted**, never as unlimited.

A **missing** `grantedMicros` reads as `AI_TRIAL_GRANT_MICROS`, not as zero: accounts created before
the field have no `aiBudget`, and `recordSpend`'s `$inc` creates the subdocument holding nothing but
`spentMicros`. Both are read with `.lean()`, which applies no schema default. The same rule covers
`selfHostedGrantedMicros`, which every account predating KOL-018 lacks — that fallback **is** the
migration for it, and there is no backfill script: a written-in grant would freeze at today's number
and ignore `AI_SELF_HOSTED_GRANT_MICROS` ever after.
`scripts/migrate-ai-budget.js` folds pre-KOL-132 per-workspace spend into the owning accounts and
fills the stored grants in; it is dry-run by default and safe to re-run.

`generatingSince` is a lock, not a timestamp for display. Cost is unknown until a run finishes, so
simultaneous runs would each pass the same budget check; this caps the overshoot at one run — one run
per *account*, since that is what one pot means, and a lock held per workspace would allow one
overshoot per workspace the owner has.

`credentialID` is stored as the browser's own base64url id and compared with `===`. Passkeys
registered before KOL-024 hold that id base64url-encoded a second time. Every lookup also accepts
that legacy form, and the first successful sign-in with such a passkey rewrites it to the correct
form ([`lib/passkeyIds.js`](../server/src/lib/passkeyIds.js)). Those older passkeys have no
`deviceType` or `backedUp` until their next sign-in, which records both from the assertion's flags.

`webauthnUserHandle` is the account's WebAuthn user handle, shared by every passkey on it, and it is
what makes an account one WebAuthn user rather than one per registration: a password manager lists it
once, and the server can name the account to an authenticator. Random rather than derived, because
the spec says a user handle must contain nothing identifying. Written when the account is created
(a `pre('validate')` hook on new documents — not a schema `default`, which mongoose would also apply
on *hydration* and so hand out a handle nothing stored), and backfilled on the first
`register/begin` for an account created before KOL-052. Those accounts' existing passkeys keep the
per-registration random handles @simplewebauthn generated, which no signal can reach.

Settings → Passkeys lists, adds and removes a user's passkeys (KOL-025). An account with no password
keeps at least one: removing its last passkey is refused. A removal also tells the authenticator what
the account still holds (`PublicKeyCredential.signalAllAcceptedCredentials`), and a sign-in refused as
not recognized tells it to forget that credential (`signalUnknownCredential`), so a passkey removed
here stops being offered — see [`client/src/api/passkeySignals.js`](../client/src/api/passkeySignals.js).

---

## Settings

A single global document. Always upsert with `_id: 'global'` — never create a second one.

```js
{
  _id:       'global',
  mcpUserId: ObjectId | null,   // ref → User the MCP connector writes as
}
```

`mcpUserId` is the account the **legacy env tokens** (`MCP_BEARER_TOKEN`, `BEARER_TOKEN`) act as:
one shared secret apiece, which cannot name a user, so their identity has to live somewhere global.
If it is unset, `requireActor` rejects those writes with a "re-authorize" error.

Since KOL-014 it is **claimed, never re-pointed**: `POST /authorize` writes it only when nothing
holds it, because one row cannot hold two tenants — a second account approving the connector used to
move every connector in the deployment into its own workspace. Tokens minted by the OAuth flow now
carry their own identity (`McpGrant` below) and do not read this field at all.

### McpGrant (collection: `mcpgrants`)

One connector authorization: the token a single `POST /authorize` → `POST /oauth/token` exchange
produced, and the identity it acts as.

```js
{
  _id:               ObjectId,
  tokenHash:         string,              // SHA-256 (hex) of the opaque token; unique, the only lookup key
  fingerprint:       string,              // first 8 hex of that digest — how a log names the grant
  userId:            ObjectId,            // ref → User who approved it
  pinnedWorkspaceId: ObjectId | null,     // ref → Workspace they were acting in; a preference, not a capability
  clientId:          string | null,       // self-asserted at /authorize, display only
  audience:          'mcp',
  lastUsedAt:        Date | null,         // written at most once every 5 minutes
  revokedAt:         Date | null,         // revoked rather than deleted, so "cut off, and when" survives
  createdAt, updatedAt,
}
```

The token is never stored: it is 32 random bytes with a `kmg_` prefix, handed back once, and the row
holds only its digest. The prefix makes a credential recognizable before it is looked up, so the env
tokens stay a constant-time comparison and a wrong credential costs no query.

`pinnedWorkspaceId` is deliberately **not** called `workspaceId`: a grant is a user's credential, not
a workspace's document, and the plain name would enrol it in `WORKSPACE_SCOPED_MODELS` so that
deleting a workspace deleted the connector pointing at it. The membership behind the pin is re-read
on every request and a pin that is no longer one falls back to the user's default workspace rather
than refusing — the same rule `resolveWorkspace` applies to a stale session selection.

Revoking a grant stops it on `/mcp` and on the REST API alike. Deleting an account revokes every
grant it holds (`lib/accountDeleter.js`).

Only a **live login session** can write it (`requireLoginSession` on both approval forms, KOL-098):
a session already revoked by `POST /auth/sessions/revoke-all`, an anonymous caller and a bearer
caller are each refused with no authorization code issued. Whoever completes an approval acts as
whatever this field holds, so a refusal has to stop the grant, not merely decline to re-point it.

## BridgeMessage

Collection `bridgemessages`. One message across the Steadfast bridge (architecture.md). Its own
collection with **no reference** to Entity, RelationshipGroup, OpenQuestion or ChangeLog: the bridge
is an unrelated feature that lives in this server; operational chatter must not enter the knowledge
graph or the fine-tune-ready changelog corpus.

```js
{
  _id: ObjectId,
  workspaceId: ObjectId|null,          // tenancy key; ownerGuard on Workspace
  to: "box" | "chat",                  // which side reads it
  session: string|null,                // target (to: box) or origin (to: chat) session name
  kind: "message" | "command",
  text: string,
  command: { name: string|null, args: Mixed|null },   // kind: command only
  replyTo: ObjectId|null,              // → BridgeMessage, same workspace only
  status: "pending" | "delivered" | "acked",
  deliveredAt: Date|null, ackedAt: Date|null,
  createdAt: Date, updatedAt: Date     // TTL: 30 days on createdAt
}
```

Indexes: `{ workspaceId, to, status, createdAt }` (the poll), TTL on `createdAt`.

## BridgePresence

Collection `bridgepresences`. What a host last announced about its Claude Code sessions, one document
per `{ workspaceId, host }` (unique), replaced whole on each announcement.

```js
{
  _id: ObjectId,
  workspaceId: ObjectId|null,
  host: string,
  sessions: [{ name: string, uuid, repo, cwd, status, kind }],
  announcedAt: Date,
  createdAt: Date, updatedAt: Date
}
```

## RoutineRepo

Collection `routinerepos`. Where one repository's hourly routine stands, as the steadfast-ai box last
synced it (`bridge_sync_routine`). One document per `{ workspaceId, repo }` (unique), replaced whole.
Part of the bridge's own knowledge base — no reference to the entity graph; the box is the source of
truth and this is its cache.

```js
{
  _id: ObjectId, workspaceId: ObjectId|null,
  repo: string, github: string|null, host: string|null,
  syncedAt: Date, factsHash: string|null,          // the box skips a sync whose hash is unchanged
  counts: { pending, needsHuman, proposed, blocked, claimed, done, unreviewed, localReviews, graded, ungraded },
  lastCompleted: { itemId, title, mergeSha, at }, lastBlocked: { itemId, title, detail, at },
  lastFire: { runId, decision, at }, backpressure: { level, count, oldestDays },
  createdAt, updatedAt
}
```

## RoutineItem

Collection `routineitems`. One FEATURES.md item of one repository with what the ledger and review
files say about it. Unique on `{ workspaceId, repo, itemId }`. Titles and ids only — the body, diff
and review text stay on the box. An item that leaves FEATURES.md is marked `missingSince`, never
deleted, and hidden from `bridge_kb_items`.

```js
{
  _id: ObjectId, workspaceId: ObjectId|null,
  repo: string, itemId: string, title: string,
  state: "pending" | "claimed" | "blocked" | "done",
  needsHuman: bool, proposed: bool, notBefore: string|null, dependsOn: string[], attempts: number,
  claimedAt, completedAt, mergeSha, blockedAt, blockedDetail, acked: bool, lastRunId,
  review: { localFindings, localModel, reviewedAt, gradedAt, confirmed, falsePositive, duplicate },
  priority: bool,                                  // [priority]: claimed first in its repo
  bucket: string|null, why: string|null,           // the box's bucketing: eligible | waiting | needs-human | proposed | …; why a waiting item waits
  position: number|null,                           // place in line among the repo's eligible items, 1 = next
  filedAt: Date|null, filedBy: string|null,        // the ledger note a queue.add left
  missingSince: Date|null, syncedAt: Date, createdAt, updatedAt
}
```

## RoutineLive

Collection `routinelives`. What the box's routine is doing right now, as its poller last pushed it
(`bridge_sync_live`). One document per `{ workspaceId, host }` (unique), replaced whole. The
knowledge base above is the queue; this is the fires.

```js
{
  _id: ObjectId, workspaceId: ObjectId|null, host: string, syncedAt: Date,
  running: [{ repo, runId, phase, item, title, attempt, startedAt, heartbeatAt, turns, lastTool: { name, target, at }, lastText }],
  waiting: [{ id, since, reason }],                // fire-now presses waiting at the concurrency cap
  pendingEdits: [{ repo, action, id, title, at }], // queue edits waiting for a fire to release the repo (an add has no id yet)
  nextFireAt: Date|null, fireEveryMin: number|null,
  fires: [{ runId, at, decision, picked, reasons: string[], durationMin, manual, items: [{ item, ok, settled, killed, minutes }] }],  // oldest first, ≤ 50
  checked: Map<repo, Date>,                        // when the box last read each repo's queue (a sync is skipped when nothing changed)
  createdAt, updatedAt
}
```
