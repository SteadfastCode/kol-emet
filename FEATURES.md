# FEATURES.md — kol-emet workqueue

This file is the ONLY source of automated work for kol-emet: an unattended hourly routine takes the first unchecked item under
Workqueue Items, implements exactly that one item, verifies it with the commands the item names, opens a PR, merges to `main`, and
moves the item to Completed Items. Priority is file position — nothing else. Ids are permanent and never renumbered; new items
continue the sequence. Every item serves the public multi-tenant product (CLAUDE.md): nothing here simplifies auth, gates
registration, or removes a feature.

## Workqueue Items


- [ ] **(KOL-012) GitHub Actions CI running both test suites and the client build** (needs KOL-003, KOL-010) [needs-human]
  Create `.github/workflows/ci.yml`: on push + pull_request, ubuntu-latest, Node 22 via `actions/setup-node` with yarn caching; job
  `server` = `yarn install --frozen-lockfile && yarn test` in `server/`; job `client` = the same plus `yarn build` in `client/`.
  Cache `~/.cache/mongodb-binaries` so `mongodb-memory-server` downloads once. Verify: `gh pr checks` on the routine's own PR shows
  both jobs green before merge. Out of scope: deploys, branch protection (a repo setting Daniel must flip — flag it in the PR).
  needs-human because `.github/**` is denylisted for automated runs (a run may never add or edit its own CI); Daniel adds this one.




- [ ] **(KOL-013) Refresh dependencies against the 50 open Dependabot advisories** (needs KOL-004, KOL-010, KOL-012)
  `yarn upgrade` within existing semver ranges in `server/` and `client/`; keep the `qs` 6.16.0 pin and express 4 (`_comment_qs_pin`
  in `server/package.json`); no major bumps. Verify: `yarn audit --level high` count drops, both `yarn test` suites and `yarn build`
  green, `yarn start` boots. Proposed because an unattended dependency refresh deserves one explicit nod from Daniel even with tests.





























- [ ] **(KOL-014) Per-user MCP identity instead of the global Settings.mcpUserId singleton** [needs-human]
  Today `POST /authorize` (`server/src/routes/oauth.js`) overwrites the single `Settings.mcpUserId` and `/oauth/token` hands every
  connector the same `MCP_BEARER_TOKEN` — a second user authorizing the Claude.ai connector re-points everyone's MCP traffic at their
  own workspace; `resolveUserId` in `server/src/middleware/workspace.js` inherits the same limit for `BEARER_TOKEN`. Proposal:
  per-authorization opaque tokens stored with `userId` + `workspaceId`, resolved by the `/mcp` middleware and `requireAuth`; env tokens
  keep working during migration. Design approval first (storage, rotation, re-authorization UX), then 2–3 workqueue items; verify with an extended `mcp.test.js` where A and B each authorize and see only their own entities.
  Routine 2026-12-26: needs a live session — Implemented, verified and pushed as PR #197 (head db2b5c7), which is green and MERGEABLE — but the routine could not merge it: 'gh pr merge 197 --merge' was refused twice by the Claude Code permission classifier (Destructive or Unwanted Actions, then Underm




- [ ] **(KOL-206) Backlog audit: file new candidates under Proposed** [not-before: 2027-01-03]
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).




## Proposed

- [ ] **(KOL-204) Third stale-doc sweep: ten lines that state a shipped decision as open** [proposed]
  KOL-079 and KOL-119 are the first two sweeps, filed for the reason this one is: a backlog audit reads these files
  first — KOL-200's own candidate list names `docs/roadmap.md`, `docs/generator-v1-plan.md` "Remaining work" and the
  Decision Log, in that order — so a line that calls a shipped thing unbuilt is how a shipped feature gets
  re-proposed. Three December merges left ten of them.
  **The ChangeLog TTL.** KOL-019 replaced the collection-wide 30-day TTL with a per-row `expiresAt` taken from the
  workspace's `historyRetentionDays` (30 days by default, `null` for never); `CLAUDE.md:82` and `docs/api.md:630`,
  `:661`, `:718` already say so. Still asserting the old fact: `docs/data-model.md:15` ("TTL 30 days"), `:231-232`
  ("Documents **auto-expire 30 days after creation** via a TTL index"), the `ChangeLog` schema block at `:235-259`
  (which lists neither `expiresAt` nor `workspaceId`, both of which `server/src/models/ChangeLog.js` carries),
  `:330`, `docs/roadmap.md:24`, `docs/generator-v1-plan.md:48`, and the undated architecture bullet
  `kol_emet_spec.md:170` ("Change history with a 30-day TTL"). `docs/roadmap.md:98` goes further and names it as
  work still to do — "the 30-day TTL must be lifted for versioned workspaces (can't expire the product)" — which is
  precisely the item KOL-019 was.
  **The self-hosted allowance.** KOL-018 settled the post-trial fallback (a second pot, `AI_SELF_HOSTED_GRANT_MICROS`
  — Decision Log, 2026-12-26) and KOL-132 moved the pot from the workspace to the account. `docs/generator-v1-plan.md:108-114`
  still reads "A **total** allowance per **workspace**" and "**Still open:** … Deferred by Daniel.", and `:180`, the
  last bullet of "Remaining work", is "**Post-trial self-hosted fallback** (item 1 above)."
  **Two more.** `docs/roadmap.md:91` closes the continuous-sync bullet with "Not built; **next**, alongside the
  remaining producers above", while the bullet immediately above marks all five producers ✅ (KOL-126 was the last,
  2026-11-04) — so drift detection is what is left, not drift detection alongside anything. And
  `docs/data-model.md:273` says "**Three routes** change many entities at once", naming a tag rename, a tag removal
  and an entity-type rename; `POST /tags/bulk` (KOL-192) and `POST /entities/bulk-category` (KOL-196) are the fourth
  and fifth and write one `updated` row per entity for the same reason, which is the paragraph's whole point.
  Build: correct each line to what the code does today, and where a line names work (`roadmap.md:91`, `:98`) mark it
  shipped with its item id, as the ✅ lines around it are marked.
  Files: `docs/data-model.md`, `docs/roadmap.md`, `docs/generator-v1-plan.md`, `kol_emet_spec.md` (line 170 only).
  Verify: `cd client && yarn build`; `cd client && yarn test --run`; `cd server && yarn test`; `cd server && node
  --check src/index.js` — all unchanged, since no code file is touched. Then
  `grep -rn "30-day TTL\|30 days" docs/ kol_emet_spec.md` leaves no line asserting a collection-wide expiry, and
  `grep -n "Still open\|Not built" docs/generator-v1-plan.md docs/roadmap.md` leaves only drift detection.
  Out of scope: rewriting the body of any dated Decision Log entry — each records what was decided when, and KOL-018's
  and KOL-019's entries already supersede the older ones; `docs/wishlist.md`, which each December item updated as it
  landed; and filing drift detection itself, which is Phase 7's remaining promise and a large item of its own.

- [ ] **(KOL-205) Your email address is the one account fact you cannot change** [proposed]
  `POST /auth/password` (KOL-074) lets an account change its password, confirmed by the current password *or* a
  passkey and throttled on the same budget as guessing it at the sign-in form. `DELETE /auth/account` (KOL-021) lets
  the account delete itself behind the same two doors. The address the account is *identified* by has no route at
  all: `server/src/routes/auth.js` mounts register, login, logout, `me`, the WebAuthn pairs, passkey list and remove,
  account deletion, password change and session revocation, and nothing writes `User.email` after registration. A
  typo at signup is permanent, a work address that is wound up strands the account, and `email` is `unique`
  (`server/src/models/User.js:17`) — so the only way out is to delete the account, which hard-deletes its workspaces
  and its drafts.
  It carries a second failure a single-user tool would not have. `WorkspaceInvite` is keyed by address rather than by
  user id (`server/src/models/WorkspaceInvite.js:53`, unique on `(workspaceId, email)`), and `GET
  /workspace/my-invites` resolves a caller's invites by their *current* address
  (`server/src/routes/workspace.js:1056-1085`). An address that cannot change is therefore an invite that cannot be
  redirected: an owner who invited `alice@old` and an alice who now reads `alice@new` have no path to each other but
  a withdraw and a re-invite.
  Build: `POST /auth/email { email, currentPassword | passkey }`, written against `POST /auth/password`
  (`auth.js:948-1067`) as its template — the same `passwordSessionUserId` gate (a bearer token is 403: this is a
  signed-in browser's write), the same two confirmation doors, the same `attemptLimiter` keys and source so a wrong
  password here spends the same budget it spends at the sign-in form, the same refusal-first ordering (an unusable or
  already-taken address costs no bcrypt compare), and tiered `EMAIL_LOG_LEVEL` logging that names what
  re-authenticated the change and never the credential. The new address is normalized exactly as the schema stores
  it (`emailKey`, lowercased and trimmed), and a collision answers the shape the register route answers, disclosing
  nothing the register form does not already disclose. Pending invites follow the account:
  `WorkspaceInvite.updateMany({ email: old }, { email: new })`, skipping any workspace that already holds an invite
  for the new address so the unique index is never violated, with the response saying how many moved.
  Client: a Change email group in Settings beside Change password (`client/src/components/WikiLayout.vue:486-525`),
  with `autocomplete="email"` on the input — CLAUDE.md's rule that auth forms never block credential tooling.
  Files: `server/src/routes/auth.js`, `server/src/lib/attemptLimiter.js` (read only), a new
  `server/tests/http/email.test.js` with `server/tests/http/password.test.js` as its template,
  `client/src/api/auth.js`, `client/src/components/WikiLayout.vue`, `client/src/components/WikiLayout.test.js`,
  `docs/api.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: a change confirmed by password and one confirmed by a passkey; a
  wrong password refused with the address unchanged and the attempt counted on the sign-in budget; a bearer token
  refused 403 and a signed-out caller 401; an address already held by another account refused with nothing written; a
  malformed and a non-string address each refused 400; the caller's own address re-submitted treated as a no-op
  rather than a collision with itself; signing in with the new address working and with the old one failing;
  `GET /auth/me` reporting the new one; and a pending invite to the old address readable from
  `GET /workspace/my-invites` afterwards, with a workspace that already held an invite for the new address left
  untouched. `cd client && yarn test --run`; `cd client && yarn build`.
  Out of scope: verifying the new address — no outbound mail credential exists (the same fact KOL-124's invites turn
  on), so this changes the address on the word of a re-authenticated session, which is what a product with no mail
  can honestly do; ending the account's other sessions on a change, which stays the user's own press of
  `POST /auth/sessions/revoke-all` exactly as it is after a password change (KOL-074); and rewriting the address in
  historical `ChangeLog.actorLabel` rows, which record what was true when the change was made.

## Blocked Items

## Completed Items

- [x] **(KOL-203) The relationship vocabulary is read by the generator and invisible to the MCP agent** (routine 2026-12-30, d09f2b5)
  KOL-159's Decision Log entry is titled "a vocabulary nobody can read is not a vocabulary". `RelationshipType` is
  seeded into every new workspace, read into the generator's prompt
  (`server/src/lib/generator.js:200`, `RelationshipType.find({ workspaceId }).select('name scope')`), and since
  KOL-158/KOL-159 has a Settings screen and a picker. The MCP agent — the other AI writer, and the client CLAUDE.md
  puts at the centre of the product — cannot see it. `server/src/routes/mcp.js` registers fourteen tools, seven of
  which write relationships; `add_relationship` (`:399`) takes `label` as a bare `z.string()` with the vocabulary
  nowhere in its description, as do `add_member_to_relationship` (`:430`) and `update_relationship_label` (`:514`).
  `list_entity_types` (`:184`) exists for the exactly symmetrical reason and says so in its own text ("Call this
  before create_entity"). So a claude.ai session linking two entities invents a label, and a workspace's vocabulary
  splits into `owns` / `Owns` / `owner of` — the near-duplicate drift KOL-165 closed one route over, reached from
  the one client that cannot read the list.
  Build: a `list_relationship_types` read tool beside `list_entity_types`, answering each type's `name` and `scope`
  in the order `GET /relationship-types` sorts them, workspace-scoped through `mcpWorkspaceId()` like every other
  tool in the file, and the three label-taking tools' descriptions pointing at it the way `create_entity`'s points at
  `list_entity_types`. It is a read, so it registers through `server.tool` rather than `writeTool` (`mcp.js:137`) and
  a read-only connector gets it too.
  Files: `server/src/routes/mcp.js`, `server/tests/http/mcp.test.js`, `docs/architecture.md:127-144` (the tool
  table), `CLAUDE.md` (the same table), the Decision Log.
  Verify: `cd server && yarn test` with cases for: the tool present in `tools/list` for both a read-only and a
  writing connector; its answer naming only the calling workspace's types, with a second workspace's vocabulary
  absent (the tenancy property `mcp.test.js` pins for every other tool); a workspace holding no relationship types
  answering an empty list rather than an error; and the order matching `GET /relationship-types`. `cd server && node
  --check src/index.js`. `cd client && yarn test --run` and `cd client && yarn build` unchanged — no client file is
  touched.
  Out of scope: validating a label against the vocabulary on write — the data holds a free string by design (the
  registry pattern, `docs/build-plan.md`), and making the registry a hard foreign key is a product decision rather
  than this item; the in-app chat's system prompt, which reads entity types and not relationship types and is its own
  surface; and any new write tool.
- [x] **(KOL-202) The selection can tag and re-type a dozen entities, and delete none of them** (routine 2026-12-30, 1adc20c)
  `docs/wishlist.md` records what KOL-192 and KOL-196 left: "**Still open on the same theme: bulk delete and bulk
  relationship writes** — delete especially, which needs its own confirmation and Recently-deleted story." Both
  halves of that story now exist. The confirmation surface is the selection bar itself
  (`client/src/components/EntitySidebar.vue:148-219`), which already carries a count, a Clear, two forms and a result
  line; the restore story is Settings → Recently deleted (`client/src/components/RecentlyDeleted.vue`, KOL-060),
  which puts an entity back from its own `deleted` row's snapshot. What is missing is the write. The ticks can send
  `POST /tags/bulk` and `POST /entities/bulk-category`, and the only way to remove the fifty entities a bad import
  left behind is still to open and delete each one — the same "no way to fix it short of opening every entity"
  KOL-053, KOL-192 and KOL-196 were each filed against, one verb over.
  Build: `POST /entities/bulk-delete { entityIds }`, modelled on `POST /entities/bulk-category`
  (`server/src/routes/entities.js:418-552`) property for property — `requireActor`, the same `MAX_BULK_IDS` (200)
  cap, the same 400s for a non-array, an empty array, an over-cap array and a member that is not an entity id, the
  same de-duplication so an id sent twice is one entity and one changelog row, and an answer in the shape the bar
  already renders (`{ deleted, notFound }`). Each entity goes through the body `DELETE /entities/:id` already runs
  (`entities.js:628-663`) rather than a second delete path: the relationship-group prune (a group left with fewer
  than two entity members is deleted and its back-references pulled) and `logDelete`, so every deleted entity has its
  own `ChangeLog` row and comes back on its own from Recently deleted, exactly as a single delete does. Client: a
  Delete control in the bar that asks first and names the count, gated on `canWrite` like the two forms beside it.
  Files: `server/src/routes/entities.js`, a new `server/tests/http/bulkDelete.test.js` with
  `server/tests/http/bulkCategory.test.js` as its template, `client/src/api/entities.js`,
  `client/src/composables/useSelection.js`, `client/src/components/EntitySidebar.vue`,
  `client/src/components/EntitySidebar.test.js`, `docs/api.md`, `docs/wishlist.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: two entities deleted with two `deleted` ChangeLog rows, two
  `entity:deleted` frames and the deleting tab left out of its own frames; another tenant's id reported `notFound`
  with that row and its workspace's history untouched; a viewer refused 403 and a signed-out caller 401; the cap
  allowed and exceeded; an id sent twice counted once; a group left with one entity member deleted and its
  back-reference pulled while a group left with two is kept; and each deleted entity still restorable from its own
  row afterwards. `cd client && yarn test --run` with the confirmation asked before anything is sent, a refusal
  keeping the ticks, and the result line naming what was deleted. `cd client && yarn build`.
  Out of scope: bulk relationship writes, the wishlist's other half; rebuilding the relationship groups a delete
  pruned, which is out of scope for the single delete too (Decision Log, KOL-060); selecting from the graph or the
  activity feed; and any "select everything matching this filter", since the selection is of ticked rows on purpose
  (`useSelection.js`).
- [x] **(KOL-201) The gallery is the one block type you cannot edit where you read it** (routine 2026-12-30, fa46470)
  Every other block type grew an inline editor in the detail panel: `TextBlock`, `AttributeBlock`, `QuoteBlock` and
  `TimelineEventBlock` each render a pencil behind `canEdit`, open in place, arm the one-at-a-time lock with
  `edit-start`/`edit-end` (KOL-166), and since KOL-156 keep the editor open with what was typed when a save is
  refused. `GalleryBlock.vue:68` declares `canEdit` and never reads it — it renders rows and nothing else — and
  `BlockList.vue:117-124` binds `@save` to a component that emits nothing, under a comment that states the gap as a
  settled fact ("GalleryBlock has no inline editor to open, so it takes no lock listeners"). So the only way to add,
  caption or drop an image is to leave the panel for the whole-entity editor (`EntityEditor.vue:139-150`), which
  rewrites the entity's entire `blocks` array — the exact round trip KOL-178 removed for reordering and KOL-186
  removed for questions, on the one block type neither covered.
  The second half is the item KOL-150 named and deliberately did not do: "client-side URL validation that would stop
  the gallery 400 before it is sent, which is a different item." The editor's save-time pass
  (`EntityEditor.vue:526-545`) trims rows and drops blank ones, so an empty row no longer loses a save; a row whose
  URL has no scheme (`images.example.test/x.jpg`) is still posted as written and refused by `blockDataError`
  (`server/src/models/Entity.js:90`), and the refusal names the block, not the row.
  Build: a pencil on `GalleryBlock` opening the same row list the whole-entity editor has (URL + caption, add and
  remove), emitting `save` with `{ images }` and the `edit-start`/`edit-end` pair every other inline editor emits, so
  the gallery joins the lock instead of being the one block that can be opened beside an open one. Both surfaces
  check a row before it is sent against the rules the server already states — `http:`/`https:` parsed rather than
  pattern-matched, `MAX_IMAGE_URL_LENGTH`, `MAX_IMAGE_CAPTION_LENGTH`, `MAX_GALLERY_IMAGES` rows
  (`server/src/models/Entity.js:133`) — and say which row is wrong beside that row. One shared helper, so the two
  surfaces cannot drift from each other.
  Files: `client/src/components/blocks/GalleryBlock.vue`, `client/src/components/BlockList.vue`,
  `client/src/components/EntityEditor.vue`, a new `client/src/lib/galleryRows.js`,
  `client/src/components/blocks/GalleryBlock.test.js`, `client/src/components/BlockList.test.js`,
  `client/src/components/EntityEditor.test.js`, `docs/wishlist.md` and `docs/roadmap.md` (both describe the gallery
  as rendered-only).
  Verify: `cd client && yarn test --run` with cases for: the pencil rendered for `canEdit` and absent without it;
  opening the gallery removing every other block's pencil, its ✕ and "+ Add block", and closing restoring them (the
  KOL-166 property, which has one case per block type so a fifth cannot be added without one); a refused save keeping
  the editor open with the typed rows (the KOL-156 property); a scheme-less URL refused in the form with the row
  named and nothing sent; `MAX_GALLERY_IMAGES + 1` rows refused; and a landed save sending exactly the rows on
  screen. `cd client && yarn build`. `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: uploads and hosting, the half of the wishlist's gallery line that needs a storage credential and a
  bill; drag-to-reorder of rows *within* a gallery; and any change to `blockDataError` itself — the client is being
  taught the rules the server already enforces, not given new ones.
- [x] **(KOL-200) Backlog audit: file new candidates under Proposed** (routine 2026-12-27, 2a5fe93)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-199) Two assertions the source makes about itself that its own code no longer honours** (routine 2026-12-27, e2432d6)
  Both were raised by the graders under `ops/routine/reviews/` and neither has been filed since. First,
  `server/src/routes/changelog.js:159` is `export const ACTIVITY_HORIZON_DAYS = 30;` under a comment reading "It is the
  `ChangeLog` TTL (models/ChangeLog.js) and nothing else", while the TTL is typed independently as
  `expireAfterSeconds: 30 * 24 * 60 * 60` in `server/src/models/ChangeLog.js:35`. Eight lines below the literal, `ACTOR_TYPES`
  and `CHANGE_TYPES` are read off the model precisely so a later edit needs no second one. KOL-019, in the queue above, is a
  decision to change that TTL; the day it lands `GET /activity` keeps publishing `horizonDays: 30`, `ActivityFeed.vue` keeps
  printing "The trail reaches back 30 days", and nothing fails — `server/tests/http/activity.test.js:340` asserts the response
  matches the route's own constant, which is the copy that would be wrong. (KOL-163's grader finding.) Second,
  `client/src/components/WikiLayout.vue:603` still says, over the `<EntityTypeSettings>` mount, "`changed` fires for a rename
  alone — the one write here that moves entities", which KOL-167 made false two lines above the handler that reads it:
  `remove()` emits `changed` with `{ from, to: null }` (`client/src/components/EntityTypeSettings.vue:393`), and
  `onEntityTypesChanged` is what repairs the category filter after a delete. Every other comment on that contract was updated
  in KOL-167; this is the one left, and a comment like it is how the KOL-151 "delete needs no emit" reasoning survived into
  KOL-167 in the first place. (KOL-167's grader finding.)
  Build: export the horizon from `server/src/models/ChangeLog.js` as the single value the TTL index is built from, derive
  `ACTIVITY_HORIZON_DAYS` from it in the route, and pin the agreement with a test that reads both rather than the route alone;
  correct the WikiLayout comment to what the two emits now are.
  Files: `server/src/models/ChangeLog.js`, `server/src/routes/changelog.js`, `server/tests/http/activity.test.js`,
  `client/src/components/WikiLayout.vue`, `docs/api.md:618-620` (which restates the horizon as "the `ChangeLog` TTL (30)").
  Verify: `cd server && yarn test` with a case asserting the published `horizonDays` is derived from the model's TTL seconds —
  change one and the other follows, which is the property the current test cannot have. `cd server && node --check src/index.js`;
  `cd client && yarn test --run`; `cd client && yarn build`.
  Out of scope: lifting or changing the TTL itself (KOL-019 — a data decision, and an Atlas index change); and
  `client/src/api/activity.js:42`'s own `ACTIVITY_HORIZON_DAYS`, which is documented as the value to show before the first
  page lands and is overridden by the server's answer, so it is a client default rather than a third copy of a server fact.
- [x] **(KOL-198) A workspace can only be read alphabetically: `GET /entities` has one sort, and the sidebar has no other** (routine 2026-12-27, e5d4c44)
  `GET /entities` sorts `{ title: 1, _id: 1 }` unconditionally and its cursor *is* that sort
  (`server/src/routes/entities.js:145-215`), so the sidebar — the one list of a whole workspace — is alphabetical and nothing
  else. For a graph this product's own positioning says is *maintained* rather than written once ("the model never goes
  stale", `docs/roadmap.md` Phase 7), "what did I touch last" has no surface at all: the activity feed is a 30-day trail of
  changelog rows, not a list of entities, and it cannot be narrowed by category or tag. `updatedAt` is already on every row
  and already in `LIST_FIELDS` (`entities.js:100`) — the data is there and only the order is missing.
  Build: `?sort=title|updated` on `GET /entities`, defaulting to `title` so every existing caller (the MCP tools, the chat
  tool, the graph view, `/export`) is untouched. `updated` sorts `{ updatedAt: -1, _id: -1 }` and pages on the compound cursor
  `/conversations` already ships for exactly this sort — copy `updatedCursor` (`server/src/routes/conversations.js:179-195`)
  or lift it into `lib/searchFilter.js`, rather than inventing a second one; `updatedAt` is not unique and `_id` is the
  tie-break. The sort name goes through the same typing as every other query value (see KOL-195) and an unusable one means
  the default, not a 400. `nextAfter`'s shape follows the sort, and a cursor whose shape does not match the sort it arrives
  with is the 400 this route already gives an unusable cursor, so a client that mixes them stops loudly instead of looping on
  page 1. Client: a two-way control above the sidebar list, kept with the rest of the list state, passed on every page of
  `useEntities`' walk.
  Files: `server/src/routes/entities.js`, `server/src/routes/conversations.js` and `server/src/lib/searchFilter.js` (if the
  cursor moves), `server/tests/http/entityList.test.js`, `client/src/composables/useEntities.js`,
  `client/src/composables/useEntities.test.js`, `client/src/components/EntitySidebar.vue`,
  `client/src/components/EntitySidebar.test.js`, `docs/api.md`.
  Verify: `cd server && yarn test` with cases for `?sort=updated` ordering newest-updated first; a full cursor walk under that
  sort returning every row exactly once; a title cursor sent with `?sort=updated` (and an updated cursor sent with the
  default) refused 400; `?sort=` absent, unusable, or an operator object all answering the alphabetical default; and the
  unpaged bare array unchanged. `cd client && yarn test --run`; `cd client && yarn build`.
  Out of scope: a `{ workspaceId: 1, updatedAt: -1 }` index — an index build on a live Atlas collection is not this item's to
  order, and `/conversations` has served its updated-sort unindexed since KOL-185; sorting by created date, category or
  relationship count; and any per-account memory of which sort was chosen.
- [x] **(KOL-197) The chat panel is 380px wide on every screen, and nothing can move it** (routine 2026-12-27, 55b4eed)
  KOL-190 gave the list/detail boundary a focusable `role="separator"` moved by a drag, by the arrow keys and by `Home`/`End`,
  with the width a clamped percentage kept per browser (`client/src/composables/useSplitWidth.js`,
  `client/src/components/WikiLayout.vue:46-60`). `docs/wishlist.md` records what it left: "**Resizing the chat panel, the
  generator overlay and the graph is still open**." The chat panel is `position: fixed; right: 0; width: 380px` with one
  `.sidebar-open { width: 560px }` step (`client/src/components/ChatPanel.vue:546-561`), so the surface that renders the
  assistant's markdown, code blocks and tool output is a narrow fixed column on a 34" monitor and two thirds of a laptop
  screen, and the only control over its width is whether the conversation list happens to be open.
  Build: the panel's left edge becomes a separator with the same three gestures and the same four decisions `useSplitWidth`
  records — a percentage rather than pixels, both bounds hard, stored per browser, and a stored value read but not trusted.
  The machinery is close but not a drop-in: `useSplitWidth` moves a flex basis inside a track and this panel is fixed against
  the viewport, so either generalize it into one composable parameterized by the track and the edge the pane grows from, or
  ship a sibling that shares `clampSplitWidth` and the storage helpers. What must not happen is two copies of the clamp-and-
  store rules. The conversation sidebar's 180px stays an inset of the panel, so `sidebar-open` adds to the stored width
  instead of replacing it, and the portrait single-column rule (`ChatPanel.vue:913`) renders no separator at all, as the
  layout's does not.
  Files: `client/src/composables/useSplitWidth.js` (and/or a new `usePaneWidth.js`), `client/src/components/ChatPanel.vue`,
  `client/src/components/ChatPanel.test.js`, `client/src/components/WikiLayout.test.js` (where KOL-190's separator cases
  live), `docs/wishlist.md`.
  Verify: `cd client && yarn test --run` with cases for the drag, one arrow press per step, `Home`/`End` reaching each bound,
  a stored width outside the bounds falling back to the default without rewriting the key, `aria-valuenow` reporting the same
  quantity that is stored, and no separator rendered under the portrait rule. `cd client && yarn build`.
  Out of scope: the generator overlay and the graph, the other two the wishlist names; a per-account width, which needs the
  user-preferences surface KOL-072's open half is also waiting on and which `useSplitWidth.js:26-33` argues against as a
  default; and any change to what the conversation sidebar is or how it opens.
- [x] **(KOL-196) Selection mode can tag a dozen entities and re-type none of them** (routine 2026-12-27, 17328c2)
  KOL-192 built the sidebar's selection mode and `POST /tags/bulk`, and `docs/wishlist.md` records what it left: "Still open
  on the same theme: bulk delete, bulk category change and bulk relationship writes." Bulk *category* is the one Phase 6 made
  unavoidable: entity types are per-workspace now, so adding a type to a workspace that already holds three hundred entities
  (`client/src/components/EntityTypeSettings.vue`) leaves every one of them on the type they were created with, and the only
  way to move them is to open each detail panel and change its category one at a time. The ticks, the count, the Clear and
  the bar they sit in already exist (`client/src/composables/useSelection.js`, `client/src/components/EntitySidebar.vue:130-172`);
  the one write they can send is a tag write.
  Build: `POST /entities/bulk-category { entityIds, category }` modelled line for line on `POST /tags/bulk`
  (`server/src/routes/tags.js:221-330`) — `requireActor`, the same `MAX_BULK_IDS` cap, the same 400s for a non-array, an empty
  array, an over-cap array and a member that is not an entity id, and the same de-duplication so an id sent twice is one
  entity and one changelog row. The target category is checked with `isRegisteredCategory`
  (`server/src/lib/entityTypeRegistry.js:71`), so a bulk write cannot do what a single write refuses; rows already on that
  category come back as `unchanged` rather than being rewritten; and `logEach` (`tags.js:122`) writes the per-entity ChangeLog
  rows and SSE frames, so a bulk re-type is rollback-able one entity at a time exactly as a bulk tag is. The answer is
  `{ category, updated, unchanged, notFound }` — the shape the selection bar already renders. Client: a category picker in the
  bar beside the tag fields, over the registry `useEntityTypes` already holds, with the refusal handling the tag form has (a
  403 keeps both the ticks and what was chosen).
  Files: `server/src/routes/entities.js`, `server/src/lib/entityTypeRegistry.js` (read only), a new
  `server/tests/http/bulkCategory.test.js` with the bulk group in `server/tests/http/tags.test.js` as its template,
  `client/src/api/entities.js`, `client/src/composables/useSelection.js`, `client/src/components/EntitySidebar.vue`,
  `client/src/components/EntitySidebar.test.js`, `docs/api.md`, `docs/wishlist.md`.
  Verify: `cd server && yarn test` with cases for an unregistered category refused 400, an id belonging to another workspace
  reported `notFound` and not written (the tenancy property `tags.test.js` pins for the tag write), a viewer refused 403, one
  ChangeLog row per changed entity and none for an unchanged one, and the id cap. `cd client && yarn test --run` with the
  picker sending one write for the ticked set and a refusal keeping the selection. `cd client && yarn build`.
  Out of scope: bulk delete and bulk relationship writes, the wishlist's other two halves — delete especially, which needs its
  own confirmation and Recently-deleted story; selecting from the graph or the activity feed; and any "select everything
  matching this filter", since the selection is of ticked rows on purpose (`useSelection.js`).
- [x] **(KOL-195) Two list routes take the caller's query-string value raw, which is the one rule their own files state** (routine 2026-12-26, 8fc50bd)
  `searchTerm`, `boundedInteger` and `idCursor` (`server/src/lib/searchFilter.js`) exist because Express's extended query
  parser hands `?x[$ne]=y` to a route as an object and `?x=a&x=b` as an array, and "a non-string must be no filter rather
  than a filter the caller wrote" is stated over every filter the entity list builds (`server/src/routes/entities.js:165-175`).
  Two list routes skip it. `server/src/routes/openQuestions.js:88` is `if (req.query.status) filter.status = req.query.status;`
  — two lines above the comment that explains the rule for `?limit=`, in a file that imports `boundedInteger, idCursor` from
  `searchFilter.js` and not `searchTerm`. So `?status[$regex]=^o` filters a workspace's questions by a regex the caller
  compiled on the server, `?status[$exists]=false` answers rows the status pills can never ask for, and
  `?status=open&status=resolved` arrives as an array, which Mongo reads as an exact-array match against a string field and
  answers zero rows with nothing saying why. `server/src/routes/relationshipTypes.js:176-177` is `req.query.q.toLowerCase()`:
  a non-string has no `.toLowerCase`, so `?q[a]=b` throws a TypeError that `errorHandler` maps to `500 INTERNAL`, where the
  sibling registry's identical route does `String(req.query.q)` (`server/src/routes/entityTypes.js:367`) and answers 200.
  That is KOL-170's defect — a non-string where three places call it a 400 — in the GET that item never covered.
  Build: move `enumFilter` out of `server/src/routes/changelog.js:183`, where it already is, exported, and doing exactly this
  job for `?actorType=`/`?changeType=`, into `lib/searchFilter.js` beside `searchTerm`, and have changelog import it. Filter
  open questions with `enumFilter(req.query.status, OpenQuestion.schema.path('status').enumValues)` — read off the model the
  way `ACTOR_TYPES` is (`changelog.js:166`), so a status the enum gains later needs no second edit — with an unusable value
  meaning *no filter*, the unfiltered list, which is the call `enumFilter`'s own doc block records for a list's facets. Give
  `?q=` on both registries one shape, `searchTerm` (trimmed, capped, non-string → null → no narrowing), so the relationship
  vocabulary answers the whole list instead of a 500.
  Files: `server/src/lib/searchFilter.js`, `server/src/routes/changelog.js`, `server/src/routes/openQuestions.js`,
  `server/src/routes/relationshipTypes.js`, `server/tests/unit/searchFilter.test.js`,
  `server/tests/http/openQuestionList.test.js`, `server/tests/http/relationshipTypes.test.js`, `docs/api.md`.
  Verify: `cd server && yarn test` with cases for `?status[$ne]=resolved`, `?status[$regex]=.`, `?status=open&status=resolved`
  and `?status=nonsense` each answering the unfiltered list rather than a filter the caller wrote; `?status=resolved` still
  narrowing; `?q[a]=b` and `?q=a&q=b` on `/relationship-types` answering 200 with the whole vocabulary; `?q=owns` still
  ranking. `cd client && yarn test --run`; `cd client && yarn build`.
  Out of scope: `?q=` on `/entity-types`, which already goes through `String` and whose fuzzy ranking is its own question;
  turning any of these into a 400 — every one of them is "no filter", which is the call `enumFilter` already records; and the
  text index on block data the wishlist wants, which is an Atlas index change.
- [x] **(KOL-019) Lift the ChangeLog 30-day TTL for versioned workspaces** (routine 2026-12-26, fc32882)
  `server/src/models/ChangeLog.js` indexes `createdAt` with `expireAfterSeconds` = 30 days; the Decision Log says history cannot
  expire once versioning is the product. Needs a data decision (per-workspace flag, partial TTL index, or archive collection) — an
  Atlas index change is not something a migration script alone should decide.
- [x] **(KOL-018) Post-trial self-hosted fallback** (routine 2026-12-26, 45a9285)
  An exhausted allowance blocks `steadfast` runs too (`checkBudget`, `server/src/lib/usageMeter.js`). Deferred by Daniel — options:
  a separate self-hosted allowance, a slower free lane, or stay blocked. Decision first; then a small metered change with a
  `usageMeter` test.
- [x] **(KOL-125) A local model is configured by a URL, not an API key: Ollama as a first-class provider** (routine 2026-12-26, 7f2165e)
  CLAUDE.md requires the model layer to work with local models, and `docs/roadmap.md:108` carries it as a Phase 8 line.
  The registry is already shaped for it — one OpenAI-compatible client per provider with its own `baseURL`
  (`server/src/lib/aiProviders.js:17-83`) — but `isConfigured` is `Boolean(process.env[p.envKey])` (:87), so a provider
  is usable only when it has an **API key**, and Ollama has none. The nearest thing today is `steadfast`, which is
  Daniel's own box: a hardcoded tailnet `baseURL`, a `STEADFAST_AI_API_KEY` its gateway requires, and a curated list of
  the models that box has pulled (:72-82). Someone self-hosting this product beside `ollama serve` cannot use its AI at
  all without inventing a dummy key, and ChatPanel tells them "No AI providers configured. Add API keys to the server
  .env file." (`client/src/components/ChatPanel.vue:93`) — advice that is wrong for the one provider needing no key.
  Build: an `ollama` entry whose base URL comes from `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`), with
  `envKey: null` read as *configured when its base URL is set*, and the placeholder key the Ollama OpenAI-compatible
  endpoint ignores. Its model list is **discovered**, not curated: `GET {baseURL}/models` at listing time, cached
  briefly, falling back to an empty list the picker shows as "no models pulled" rather than an error — a hardcoded list
  is wrong for a server whose models are whatever its owner pulled. Metering: add `ollama` to `SELF_HOSTED_PROVIDERS`
  (`server/src/config/pricing.js:65`) so it is charged the self-hosted rate and not zero, which is the decision
  `SELF_HOSTED_PRICE` already records; a deployment where local inference genuinely costs nothing is a pricing decision
  (see KOL-018), not a provider one. The empty-state copy becomes key-or-URL.
  Files: `server/src/lib/aiProviders.js`, `server/src/config/pricing.js`, `server/src/routes/chat.js:561`
  (`GET /chat/providers`), `server/.env.example`, `client/src/components/ChatPanel.vue`,
  `server/tests/unit/pricing.test.js`, a new case group over provider listing, `docs/architecture.md:201` (the provider
  tiers), the Decision Log.
  Verify: `cd server && yarn test` with cases for: `isConfigured('ollama')` true on a base URL alone and false with
  neither; a key-based provider with no key still unconfigured (the new rule must not widen the others); the listing
  including `ollama` when its URL is set; a failed discovery leaving the provider listed with no models instead of
  throwing; and `costMicros` charging it the self-hosted rate. `cd client && yarn test --run`;
  `cd client && yarn build`.
  Out of scope: shipping, packaging or pulling models for Ollama; a per-workspace default provider (it is per request
  today); the Responses-API/MCP relay path (Ollama advertises no `responsesApi`); and any change to what `steadfast` is.
- [x] **(KOL-194) Backlog audit: file new candidates under Proposed** (routine 2026-12-26, 25731be)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-193) A write to a nested group never reaches the entities of a sibling subgroup** (routine 2026-12-23, a5fd940)
  `entityIdsFor` in `server/src/lib/relationshipEvents.js` states the contract in its own doc block (`:131-139`):
  "every entity whose panel this group's row appears in" — the group's entity members, the entities of every group
  nested under it, **and** the entities of every group it is nested in. The upward walk does not deliver the third
  clause. It finds each ancestor correctly (`:216-240`) but takes only that ancestor's *own* entity members from the
  row it read (`memberIds(row, 'Entity')`, `:236`); it never descends into the ancestor's **other** subgroups. So for
  a parent P holding two labelled subgroups G and S, with entity *e* a member of G: `resolveGroupLabels` pulls P in as
  a parent candidate for *e* and `processGroup` expands S inline, members and all, which is what
  `RelationshipsSection.vue:133` renders on *e*'s panel. A write to S fans out to S's own members plus P's direct
  entity members — *e* is in neither — so *e*'s panel keeps rendering S's old member list with nothing on screen to
  say it is stale. The grader on KOL-161 found it; the client needs no change, because `groupTouchesPanel`
  (`client/src/components/WikiLayout.vue:2097`) already accepts any frame whose `entityIds` holds the open entity.
  Build: descend from every ancestor the upward walk finds, reusing the downward walk already in the function and the
  `visited` set it already keeps, so the reached set is the entities of the whole connected component — which is what
  the contract claims and what `resolveGroupLabels` traverses. `MAX_SUBGROUP_DEPTH` still bounds both directions and
  still logs when it stops short; `visited` still makes a cycle or a diamond terminate with each group read once.
  Files: `server/src/lib/relationshipEvents.js`, `server/tests/http/relationshipEvents.test.js`, and the contract
  sentence in `docs/api.md` if it restates the three clauses. No client file changes.
  Verify: `cd server && yarn test` with cases for: P ⊃ {G, S} with *e* in G — a write to S lists *e* in `entityIds`;
  a cousin two levels over reached through a three-level nest; a diamond (two parents holding the same subgroup)
  listing each entity once; a cycle terminating; the depth cap still stopping and still logging that `entityIds` is
  short; the existing down-only and up-only cases unchanged; and the frame staying workspace-scoped — a same-shaped
  nest in another workspace contributing nothing. `cd client && yarn test --run` and `cd client && yarn build`
  unchanged — no client file is touched.
  Out of scope: what the client does with the frame; the value of `MAX_SUBGROUP_DEPTH`; `resolveGroupLabels` and
  `processGroup` themselves; a `ChangeLog` trail for relationship writes (still deliberately absent, KOL-116); and the
  MCP relationship tools, which write the collection directly rather than through the route.
- [x] **(KOL-192) Tagging several entities at once** (routine 2026-12-23, 84e9352)
  `docs/wishlist.md`: "Bulk tag operations — workspace-wide tag rename, merge and delete, shipped 2026-10-06 (KOL-053);
  **tagging several entities at once in one action is still open**", and KOL-053's own out-of-scope line says the same.
  Both shipped routes are tag-first — `PUT /tags/:tag` renames a tag everywhere it already is, `DELETE /tags/:tag`
  removes it everywhere — so neither can *add* a tag to a chosen set, and `GET /tags` is the only other thing the
  router answers. The client has no selection at all: `EntitySidebar.vue` passes `:selected="item._id === selectedId"`
  and nothing else, so tagging twenty entities means opening twenty editors and typing the same word twenty times —
  the exact "no way to fix it short of opening every entity" that KOL-053 was filed against, for the other half of the
  problem.
  Build, server first. `POST /tags/bulk` on the existing router (`requireActor`, so a viewer is 403 and the MCP bearer
  is admitted like every other write) taking `{ entityIds, add, remove }`: `entityIds` capped and refused over the cap
  with a 400 that names the cap, `add`/`remove` arrays of trimmed non-empty strings with the same normalization
  `PUT /tags/:tag` uses, and an overlap between them a 400 rather than a coin toss. Every query filters on
  `req.workspaceId`, so an id from another tenant matches nothing and comes back in the response's `notFound` rather
  than touching anything. Per entity: `$addToSet`/`$pull`, one `ChangeLog` row *only* when the tags actually changed,
  and the `entity:updated` frame the single-entity write already sends — an entity that already had every tag is
  reported `unchanged` and writes nothing, so the action is idempotent and a re-press is free. Then the client: a
  selection mode in the sidebar (a checkbox per card, a count and Clear in a bar above the list, selection surviving a
  filter change but not a workspace switch) and an add/remove form over the tag vocabulary `GET /tags` already serves,
  all behind `canWrite`. The sidebar list is virtualized (`VirtualList.vue`), so selection state lives in the
  composable and not in the row component.
  Files: `server/src/routes/tags.js`, `server/tests/http/tags.test.js`, `client/src/api/tags.js`,
  `client/src/components/EntitySidebar.vue`, `client/src/components/WikiLayout.vue`, `client/src/composables/useEntities.js`
  (or a small `useSelection.js` beside it), the matching client tests, the `## Tags` section of `docs/api.md`, and a
  Decision Log line in `kol_emet_spec.md`.
  Verify: `cd server && yarn test` with cases for: adding a tag to three entities writing three `ChangeLog` rows and
  three frames; an entity that already carries it reported `unchanged` with no row and no frame; `remove` dropping the
  tag from only the named ids; an id from another workspace landing in `notFound` and that entity untouched; a viewer
  403; over the cap 400; a tag in both `add` and `remove` 400; and a non-array body 400 rather than a 500.
  `cd client && yarn test --run` with cases for: selecting and clearing rows and the count; the form disabled with
  nothing selected; a successful write repainting the selected cards from what came back; a refused write keeping the
  selection and saying so; and a viewer seeing no checkboxes. `cd client && yarn build`.
  Out of scope: bulk delete, bulk category change and bulk relationship writes; select-all-across-pages (the list is
  paged — a selection is of rows the reader can see); tag colours; and rollback of a bulk write as one unit, since
  each entity gets its own `ChangeLog` row and its own rollback exactly as a single edit does.
- [x] **(KOL-191) "Delete it permanently" is armed and dead while the workspace read is in flight or has failed** (routine 2026-12-23, 3489a0a)
  `isOwner` (`client/src/components/WikiLayout.vue:1091`) is deliberately permissive — `!isRole(role) || role ===
  'owner'` — so the three owner groups in Settings render before `loadWorkspace` has answered and after it has failed,
  and the server refuses either way. KOL-162 chose that, and patched the delete group's copy for the null case
  (`Deleting {{ workspace?.name ?? 'this workspace' }}`, `:269`). The handler did not follow:
  `confirmWorkspaceDelete` (`:1396`) opens `if (workspaceDeleting.value || !workspace.value) return;`, so in exactly
  that window the second press — the one past the arming confirmation, on the one destructive control in Settings —
  sends no request, starts no spinner, writes no `workspaceError` and leaves the button sitting there saying "Delete
  it permanently". Nothing on screen distinguishes that from a delete that worked, and the next thing the reader does
  is press it again. The rename form two groups up does not have this: `saveWorkspaceName` (`:1217`) reads
  `workspace.value?.name` optionally and sends.
  Build: make the unresolved read visible instead of silent. While `workspace` is null the group's arm button is
  disabled with a `settings-note` saying the workspace is still loading (and, after a failed read, offering the retry
  the group already has a path for), and `confirmWorkspaceDelete` reached with no workspace sets `workspaceError`
  naming the unresolved read rather than returning. Both are one-line changes; the point of the item is that the
  silent return is the bug, so the test is what pins it.
  Files: `client/src/components/WikiLayout.vue`, `client/src/components/WikiLayout.test.js`.
  Verify: `cd client && yarn test --run` with cases for: `getWorkspace` still pending — Settings renders the delete
  group, the arm button is disabled and the note says why; `getWorkspace` rejected — the same, and the error is
  readable; the control working unchanged once the read lands as `owner`; `confirmWorkspaceDelete` called with no
  workspace setting a visible error and issuing no `DELETE`; and the existing owner-delete cases staying green.
  `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: `isOwner`'s permissive rule, which KOL-162 chose on purpose; the server's owner gate and the
  `LAST_WORKSPACE` 409 (KOL-133); the rename form and the invite form, which both send; and any change to the two-press
  arming flow itself.
- [x] **(KOL-190) The list/detail split is a fixed width, and nothing can move it** (routine 2026-12-22, 4faba5c)
  `docs/wishlist.md` carries it under Frontend — UX: "Resize handle on the list/panel split boundary". Nothing in the
  client resizes anything — `grep -rn resize client/src` finds only `resize: vertical` on textareas and the graph's
  window handler — so the sidebar list and the sliding detail panel split at whatever the stylesheet says, on every
  screen. A long title is truncated in a narrow list while a wide panel renders one column of text, and the reader has
  no way to trade one for the other.
  Build: a separator between the list and the panel, carrying `role="separator"`, `aria-orientation="vertical"` and
  `aria-valuenow`/`aria-valuemin`/`aria-valuemax` in percent, with an accessible name that says what it moves. It is
  focusable and the arrow keys move it one step per press with focus kept, `Home`/`End` jump to the bounds — the rule
  KOL-187 set for the block handle: a control that only a pointer can reach is not shipped. The width is a CSS custom
  property on the layout root, clamped to a minimum on both sides so neither pane can be dragged away, and persisted
  per browser in `localStorage` (a window dimension is a property of the screen in front of the reader, not of the
  account — the same reason the log levels live there). A stored value that is absent, unparseable or out of range
  falls back to today's default rather than rendering a broken layout. The separator is not rendered at all in the
  mobile single-column mode, where there is no split to move.
  Files: `client/src/components/WikiLayout.vue` (the split, its CSS and the stored width — a small composable under
  `client/src/composables/` if it does not fit), `client/src/components/WikiLayout.test.js`.
  Verify: `cd client && yarn test --run` with cases for: a pointer drag changing the width and clamping at both ends;
  an arrow press moving it one step with focus still on the separator; `Home`/`End` reaching each bound; the stored
  width restored on mount; a corrupt or out-of-range stored value falling back to the default and writing nothing; the
  separator absent in mobile portrait; and the move logged at `light` naming the key or the pointer as its source.
  `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: resizing the chat panel, the generator overlay or the graph; a per-account stored width (it would need
  a user-preferences surface the product does not have — see the shortcuts half of KOL-072); the mobile layout itself;
  and the right-edge minimized-panel taskbar.
- [x] **(KOL-189) The entity-type pair on a relationship type is decoration: nothing sets it and nothing reads it** (routine 2026-12-22, 6c12539)
  `RelationshipType` has carried `sourceCategory` and `targetCategory` since the registry shipped, and
  `server/src/routes/relationshipTypes.js` accepts both on POST and PUT and validates them against the workspace's
  entity-type registry (`runValidators`, so a category no type holds is refused). The client does neither half.
  `RelationshipTypeSettings.vue:52-53` *renders* the pair — `{{ t.sourceCategory ?? 'any' }} → {{ t.targetCategory ??
  'any' }}` — and its own doc block says so: "Out of scope, and deliberately: editing `sourceCategory`/`targetCategory`"
  (`:164`). So the only values any workspace has are the ones its template seeded, and nobody can change them or set
  them on a type they added. The reading half is missing too: `RelationshipsSection.vue` fetches the whole vocabulary
  (`:436`), filters it by `scope` alone and hands `LabelSuggestInput` a flat list of names, so linking a *Service* to a
  *Team* offers `Wife` and `Marriage` with the same weight as `owned-by`. The KOL-159 Decision Log entry names this
  exactly: "narrowing suggestions by the pair's `sourceCategory`/`targetCategory` (the fields exist and the row shows
  them; the filter is its own item)".
  Build, both halves. **Setting them:** two selects per row in `RelationshipTypeSettings.vue`, over the entity-type
  registry the settings screen already loads, each offering "any" (`null`) beside the workspace's type names, saved
  through the `updateRelationshipType` patch that already carries both fields, with the same refused-write handling the
  rename has (`messageFor`, the typed value kept on a refusal — KOL-156) and the same `relationship-type:updated` frame
  (KOL-184) repainting other tabs. A type whose pair names a category the workspace has since renamed still renders;
  the select shows the stored value as a disabled option rather than silently re-pointing it. **Reading them:** rank,
  never hide. `RelationshipsSection` knows the entity whose panel it is and, in the member rows, the entity being
  linked, so it can mark the types whose pair matches that ordered pair (a `null` on either side matches anything) and
  offer them first — a new optional `preferred` prop on `LabelSuggestInput`, applied *before* its existing
  prefix-then-substring ordering so a typed prefix still wins inside each band. Hiding a mismatched word would stop a
  legitimate link the vocabulary has no row for, which is the opposite of what a suggestion list is for.
  Files: `client/src/components/RelationshipTypeSettings.vue`, `client/src/components/LabelSuggestInput.vue`,
  `client/src/components/RelationshipsSection.vue`, their three test files, and the KOL-159 Decision Log entry in
  `kol_emet_spec.md` (the "its own item" clause becomes a reference to this one). No server file changes.
  Verify: `cd client && yarn test --run` with cases for: a select showing the stored category and "any"; saving a pair
  sending exactly `{ sourceCategory, targetCategory }`; clearing one to "any" sending `null` and not `''`; a refused
  save keeping the chosen value on screen with the server's sentence; a stored category the registry no longer holds
  still rendering; a `Service → Team` field offering `owned-by` above `Wife`; a type with `null` on one side counting
  as a match; a typed prefix still ranking inside the preferred band; and a section whose entity types failed to load
  falling back to today's flat ordering rather than offering nothing. `cd client && yarn build`;
  `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: refusing a *save* whose label contradicts the pair (the vocabulary is advice, not a constraint — that
  is a product decision); a rename cascading onto stored labels; inverse names and directionality; the generator's
  prompt, which reads this collection already; and the MCP relationship tools.
- [x] **(KOL-188) Backlog audit: file new candidates under Proposed** (routine 2026-12-20, 691efc4)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-187) Reordering a block needs a mouse: the drag handle is an unfocusable span** (routine 2026-12-19, 189373e)
  KOL-178 put reordering in the detail panel over `vuedraggable`, and `docs/wishlist.md` records what it left: "**keyboard
  reordering is still open** — the accessibility half". The handle is a bare `<span class="drag-handle">⠿</span>`
  (`client/src/components/BlockList.vue:52-56`, and the same markup in
  `client/src/components/EntityEditor.vue:82`) — no `tabindex`, no role, no accessible name, and no key handler
  anywhere in either file. Reordering an entity's content is therefore pointer-only on both surfaces that offer it, so
  a keyboard or screen-reader user can write a block, edit it, delete it and never move it; the glyph is also
  unreachable and unnamed, so nothing announces that the row can be moved at all.
  Build: make the handle a real `<button type="button">` with an accessible name that says which block it moves and
  where it is ("Move *quote* block, 2 of 5"), and bind the move to the arrow keys while it holds focus — one slot per
  press, focus staying on the handle across the move so a run of presses walks a block through the list. The write is
  the one that already exists: build the new sequence and hand it to `applyReorder` (`BlockList.vue:410`) through the
  `draggableBlocks` setter (`:338`), so the whole-`blocks` payload, the `canReorder` gate (`:356`), the in-flight lock,
  the refetch-landed-under-the-drag check and KOL-156's put-it-back-on-a-refusal all hold unchanged and a keyboard move
  is indistinguishable from a drag to the server. A move announces itself in an `aria-live` region, and the existing
  `inlineEditLog` line names the key as its source the way it names the drag. The key goes in the
  `useKeyboardShortcuts` map only if it is global; a handle-local binding is not a global shortcut and does not belong
  in the `?` cheatsheet.
  Files: `client/src/components/BlockList.vue`, `client/src/components/EntityEditor.vue`,
  `client/src/components/BlockList.test.js`, `client/src/components/EntityEditor.test.js`.
  Verify: `cd client && yarn test --run` with cases for: the handle being focusable and carrying a name that says the
  block and its position; an arrow press moving the block one slot and writing the same whole-`blocks` payload a drag
  writes; focus still on the handle after the move; a press at either end of the list writing nothing; a press while an
  inline editor holds the edit lock, while a write is in flight, and for a viewer all writing nothing; a refused
  keyboard move putting the order back and showing the same notice a refused drag does; and the folded timeline still
  keeping its events' relative order. `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is
  touched.
  Out of scope: dragging with a pointer, which works; moving a block between entities; the fold itself (KOL-177); a
  user-configurable binding (still open from KOL-072); and any change to the server's `normalizeBlockOrder`.
- [x] **(KOL-186) A question is editable and deletable where it is read in context, and from nowhere else** (routine 2026-12-17, 2880372)
  `docs/wishlist.md` carries it: "Editing a question's text in the panel is still open — it is editable where it is
  read in context — as are deleting one from the panel". The entity header has both verbs: the pencil
  (`client/src/components/EntityHeader.vue:127`) opens the row's text inline and `PUT`s it (`:600-607`), and the ✕
  asks first and then deletes (`:102`, `:141`, `:661`). `OpenQuestionPanel.vue` — the one screen that lists a whole
  workspace's questions (KOL-152), the one the `q` key opens, and the only place a question attached to nothing is
  reachable at all — imports `getOpenQuestionPage`, `createOpenQuestion`, `setOpenQuestionStatus` and
  `setOpenQuestionEntries` (`:180-186`) and neither of the other two, although `renameOpenQuestion`
  (`client/src/api/openQuestions.js:95`) and `deleteOpenQuestion` (`:117`) are already written and the routes already
  answer (`server/src/routes/openQuestions.js:187` for the text, `:246` for the delete). So a typo in a question asked
  from the panel is fixed by hunting down an entity it is attached to, and a question asked by mistake can be resolved
  but never removed from the screen that asked it.
  Build: the pencil and the confirmed ✕ the header already has, on the panel's rows, under the same `canWrite` gate as
  the status badge and the relink form, and mutually exclusive with an open relink picker. The row is replaced with
  **what came back**, not what was typed, which is this panel's rule for both of its existing writes; a refused edit
  keeps the typed text in the open editor (KOL-156); a delete drops the row and clears it from `syncInserts`; and both
  emit `written` so the entity behind the overlay repaints, with the `question:updated`/`question:deleted` frames
  (KOL-116) carrying them to every other tab through the `applyFrame` already there.
  Files: `client/src/components/OpenQuestionPanel.vue`, `client/src/components/OpenQuestionPanel.test.js`; no server
  file changes.
  Verify: `cd client && yarn test --run` with cases for: a saved edit showing the server's text and not the typed one;
  a refused edit keeping the typed text in the open editor; an edit to the same text writing nothing; the ✕ asking
  before it deletes and deleting nothing when the confirmation is dismissed; a deleted row leaving the list; both
  writes logging their source at `light`; and a viewer (`canWrite: false`) seeing neither control. `cd client && yarn
  build`; `cd server && yarn test` unchanged.
  Out of scope: any sort other than newest-first and any filter beyond the status pills (both still open in
  `docs/wishlist.md`); editing which entities a question is about, which is the relink form (KOL-173); the entity
  header, which needs no change; and the missing `written` on `toggleStatus` (KOL-182).
- [x] **(KOL-185) `GET /conversations` answers with every chat the user has ever saved: no cap, no cursor** (routine 2026-12-17, 7cdd16c)
  `server/src/routes/conversations.js:111-130` is `find(filter).sort({ updatedAt: -1 }).select(…).lean()` with no
  `.limit()` of any kind, and `client/src/api/conversations.js:15` asks for it whole (`ChatPanel.vue:232`). It is the
  last list route in the product with neither a cap nor a cursor: `/entities` pages (KOL-067), `/open-questions`
  (KOL-092), `/relationship-groups`, `/drafts` (KOL-172) and the activity feed (`routes/changelog.js:306`) all take
  `?limit=`/`?after=` through `lib/searchFilter.js`, and `GET /entities/:id/history` at least caps
  (`changelog.js:205`). A saved chat is created by every conversation the assistant holds and nothing ages one out,
  so this grows for the life of an account — and KOL-067's own out-of-scope line already says the wrong thing about
  it ("pagination for `/conversations`, `/drafts` and `GET /entities/:id/history`, **which already cap at 50**"):
  two of those three do, and this one caps at nothing.
  Build: the cursor the other routes have, with the one wrinkle this list carries — it is newest-*updated* first, and
  `idCursor` (`lib/searchFilter.js:175`) is keyed on `_id` alone, so the cursor is the compound `(updatedAt, _id)`
  pair rather than a bare id. Keep the `updatedAt: -1` sort: a chat that was just continued or renamed belongs at the
  top, which is the whole point of it. No `?limit=` keeps answering the bare array it answers today, `?limit=` opts
  into `{ items, nextAfter }`, an unusable cursor is 400 with nothing read — the contract `/drafts` and
  `/open-questions` already publish — and `ChatPanel.vue` walks it the way `DraftList.vue` does: append, paint after
  the first page, and a page that fails keeps what arrived and says so. While in that route, drop the dead
  `messageCount: undefined` at `:128`: `JSON.stringify` removes the key, so the comment above it promises a count no
  client has ever received and nothing reads.
  Files: `server/src/routes/conversations.js`, `client/src/api/conversations.js`,
  `client/src/components/ChatPanel.vue`, `server/tests/http/conversations.test.js`,
  `client/src/components/ChatPanel.test.js`, `docs/api.md`.
  Verify: `cd server && yarn test` with cases for: no `?limit=` answering the bare array unchanged; `?limit=2`
  answering the envelope with the two most recently updated chats and a cursor that walks the rest exactly once;
  two chats sharing an `updatedAt` each appearing once across the walk (the reason the cursor is compound);
  `?limit=0`, `?limit=abc`, `?limit=-1` and `?limit[$gt]=1` all meaning no limit and `?limit=9999` clamped; a
  malformed `?after=` refused 400; and another user's or another workspace's chats never appearing on any page
  (`lib/personalScope.js` unchanged). `cd client && yarn test --run` with a two-page load ending with every chat
  listed and a failed second page keeping the first. `cd client && yarn build`.
  Out of scope: a total count; filtering the list by provider or model; moving a chat between workspaces or sharing
  one (KOL-091 settled both as out); capping or paging `GET /tags`, `/entity-types` and `/relationship-types`; and
  any change to how a conversation's messages are loaded by id.
- [x] **(KOL-184) Relationship-type writes reach no other tab, and no open panel in the tab that made them** (routine 2026-12-16, 5f8b5f7)
  `server/src/routes/relationshipTypes.js` never imports `broadcast`: its create (`:134`), rename (`:188`) and delete
  (`:265`) are the last registry writes in the product that go out silently. The same argument `useEvents.js:304-312`
  records for entity types applies word for word — "a tab that heard neither would offer a category picker missing an
  option and render a pill for a type that is gone, since the registry loads once on mount" — and
  `RelationshipsSection.vue` loads the label vocabulary exactly once, in `onMounted` (`:417-423`), into a ref that
  feeds every label field in the section (`:427-437`). Worse than the cross-tab case: `RelationshipTypeSettings.vue`
  is mounted with no `@changed` at all (`WikiLayout.vue:563`), so a label added or renamed in Settings is not offered
  by the detail panel sitting behind that overlay in the *same* tab either, and a deleted one is still suggested —
  which is the `owns`/`Owns` drift this vocabulary was built to prevent (KOL-159, KOL-165), arriving through the one
  screen built to manage it.
  Build: three frames mirroring `routes/entityTypes.js:303-350` — `relationship-type:created`, `:updated`,
  `:deleted`, workspace-scoped, each carrying the whole row (and the old name on a rename, because that is what a tab
  has on screen) and excluding the writing client; register them in `client/src/composables/useEvents.js` beside the
  `entity-type:*` three; have `RelationshipsSection.vue` patch its own list from each frame rather than refetch; and
  give `RelationshipTypeSettings.vue` a `changed` emit the layout hands to the open section, so the writing tab is
  current too. `RELATIONSHIP_TYPE_LOG_LEVEL` already names both halves, so each frame logs its source at `light`.
  Files: `server/src/routes/relationshipTypes.js`, `client/src/composables/useEvents.js`,
  `client/src/components/RelationshipsSection.vue`, `client/src/components/RelationshipTypeSettings.vue`,
  `client/src/components/WikiLayout.vue`, `server/tests/http/relationshipTypes.test.js`,
  `client/src/composables/useEvents.test.js`, `client/src/components/RelationshipsSection.test.js`, `docs/api.md`.
  Verify: `cd server && yarn test` with cases for: each of the three verbs broadcasting once, scoped to its workspace,
  with the writing client excluded; a rename carrying both names; and a refused write (the 400s, the exact-name 409)
  broadcasting nothing. `cd client && yarn test --run` with cases for: a frame adding, renaming and removing a label
  in an open section's suggestions without a request; a Settings write reaching the open section in the same tab; and
  a typed label that matches nothing still saving verbatim. `cd client && yarn build`.
  Out of scope: a unique index behind the exact-name checks (the model's index is deliberately non-unique — see the
  KOL-165 Decision Log entry); paging or capping `GET /relationship-types`; the `?q=` fuzzy filter; and changing which
  labels a group or a member may hold.
- [x] **(KOL-183) A tag renamed or removed in Settings leaves the sidebar filtering on a tag that is gone** (routine 2026-12-16, ff0f218)
  KOL-167 built `repairCategoryFilter` (`client/src/components/WikiLayout.vue:830`) for exactly this failure one axis
  over: a category filter standing on a type that was just renamed or removed matches nothing, so the sidebar shows 0
  entities under a filter the user cannot act on. Tags have the same two writes and no repair. `TagSettings.vue`
  renames a tag workspace-wide (`:163`, which *merges* when the new name already exists — `server/src/routes/tags.js:155-157`
  adds then pulls) and removes one (`:175`), and both emit a bare `changed` (`:166`, `:182`) that the layout answers
  with `loadEntities('Settings → Tags changed')` and nothing else (`WikiLayout.vue:573`). `activeTag` is untouched, and
  it is an exact-name match over each row's `tags` (`client/src/composables/useFilters.js:158`), so after renaming
  `zephyr` → `zephyr-line` while standing on `#zephyr` the refetched list filters to empty. The pill is still rendered
  (`client/src/components/EntitySidebar.vue:76`), which makes this milder than KOL-167's invisible filter and no less
  wrong: the sidebar says `#zephyr ✕` over an empty workspace, and the tag it names no longer exists on anything.
  Build: `TagSettings.vue` emits `{ from, to }` — `to` the new name for a rename or a merge, `null` for a removal —
  and the layout gets `repairTagFilter(from, to, source)` beside `repairCategoryFilter`, written to the same rule: do
  nothing unless the filter is standing on `from`, then follow a rename to `to` and clear to no tag on a removal,
  logging which it did and what told it. The existing refetch stays; it is the filter, not the list, that is stale.
  Files: `client/src/components/TagSettings.vue`, `client/src/components/WikiLayout.vue`,
  `client/src/components/TagSettings.test.js`, `client/src/components/WikiLayout.test.js`.
  Verify: `cd client && yarn test --run` with cases for: a rename while filtering on the old name moving the filter to
  the new one; a rename of a tag the filter is *not* on changing nothing; a removal clearing the filter; a merge
  behaving as the rename it is; the repair logging its source at `light`; and the entity refetch still happening in
  all four. `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: a `tag:*` SSE frame so another tab's filter is repaired too (the server broadcasts only the per-entity
  `entity:updated` its rename writes, and a new frame is a payload decision of its own); bulk tagging; tag colours; and
  any change to `GET /tags` or to how pills are rendered.
- [x] **(KOL-182) Resolving a question from the questions panel never reaches the entity behind it** (routine 2026-12-16, 6a8875b)
  The server leaves the writing client out of its own `question:*` frames (`excludeClientId`), so every write made
  from `OpenQuestionPanel.vue` has to tell this tab's detail panel itself — which is what `written` is for, and what
  `WikiLayout.vue:1970` (`onQuestionWritten`) does with it: refetch the open entity when the write touched it, the
  same refetch a frame would have caused in any other tab (`:2129`). Two of the panel's three writes emit it — the
  add (`client/src/components/OpenQuestionPanel.vue:554`) and the relink (`:612`) — and `toggleStatus` (`:630`) does
  not. So resolving or reopening a question from the panel, the write that panel exists for, leaves the detail panel
  under the overlay rendering the question as it was: the open-count badge (`client/src/components/EntityHeader.vue:30-33`)
  still counts it, and its own status badge (`:43-49`) still says `open`. Every *other* tab is repainted correctly by
  the frame, which is the tell — the one tab that is wrong is the one that made the change, and the panel it was made
  in is showing the new status two layers up.
  Build: emit `written` from `toggleStatus` the way the add and the relink do, carrying the row the server answered
  with and the ids it is linked to. `questionTouchesPanel` (`WikiLayout.vue:1923`) needs nothing new — a status change
  moves no links, and it falls back to the open-question list the panel is already holding — so this is the emit and
  the log line that names it, nothing else.
  Files: `client/src/components/OpenQuestionPanel.vue`,
  `client/src/components/OpenQuestionPanel.test.js`, `client/src/components/WikiLayout.test.js`; no server file.
  Verify: `cd client && yarn test --run` with cases for: a resolve emitting `written` with the server's row; a reopen
  doing the same; a refused toggle emitting nothing (nothing landed, so nothing to repaint); the layout refetching the
  open entity on that emit only when the question is one of its own, and not otherwise; and the row still leaving the
  list when the pill down no longer matches it. `cd client && yarn build`; `cd server && yarn test` unchanged.
  Out of scope: the status pills' own query, the frame payloads (KOL-116 settled them), the toast rule — this tab made
  the write and says so in the panel — and the two verbs the panel still lacks (KOL-186).
- [x] **(KOL-180) Clearing the detail panel leaves `detailLoading` stuck true, and has no caller but a test** (routine 2026-12-14, 4870123)
  Found by the grader of KOL-175 (low, `client/src/composables/useEntities.js:192`). `selectEntity(null)` bumps
  `selectToken`, clears `selectedEntity` and `detailError`, and returns (`:191-198`) — without clearing
  `detailLoading`. An in-flight select then finds `token !== selectToken` in its `finally` (`:226`) and skips
  the clear it used to do unconditionally, so the panel's spinner stays armed until some later select settles.
  It is latent only because nothing in the app passes a falsy id: `closePanel` guards the last-panel case
  (`client/src/components/WikiLayout.vue:1744-1748`) and every other caller passes an id, so the documented
  contract "a falsy id clears the panel" (`:189`) has exactly one caller in the tree,
  `useEntities.test.js:308` — and `selectedEntity` therefore keeps a closed panel's entity indefinitely. The
  branch is also the only outcome of this function that writes nothing to the log, while every other one names
  its `source` at `light` or `normal`; `selectEntity(null)`'s `source` defaults to `'unknown'`.
  Build: clear `detailLoading` in that branch — a cleared panel has nothing loading — log the clear at `light`
  naming its source the way the failure path does, and give the branch the caller it documents: `closePanel`
  calls it when no panel is left, so closing the last panel drops the entity instead of leaving it in the
  composable for the next open to race against.
  Files: `client/src/composables/useEntities.js`, `client/src/components/WikiLayout.vue`,
  `client/src/composables/useEntities.test.js`, `client/src/components/WikiLayout.test.js`.
  Verify: `cd client && yarn test --run` with cases for: a select in flight, then `selectEntity(null)`, leaving
  `detailLoading` false once the in-flight select settles and the panel cleared; the clear logging its source
  at `light` (`localStorage.ENTITY_LOAD_LOG_LEVEL = 'light'` plus a `console.log` spy, as the existing cases
  do); closing the last panel clearing `selectedEntity`; closing a panel that has one underneath still
  selecting that one, with KOL-175's `detailError` handling unchanged; and a stale select still discarded.
  `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: `detailError`'s per-panel lifetime, settled by KOL-175; `sidebarLoading` and the page walk in
  `loadEntities`; the editor panel's own id; and any change to what the detail panel renders while loading.
- [x] **(KOL-181) Backlog audit: file new candidates under Proposed** [not-before: 2026-12-14] (routine 2026-12-14, b7cbd9d)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-179) The activity feed's unopenable-rows line counts the whole feed and blames the page just fetched** (routine 2026-12-11, 1d41ce8)
  Found by the grader of KOL-175 (low, `client/src/components/ActivityFeed.vue:226`). `logGone` filters
  `entries.value` (`:224-233`) — the cumulative list `loadMore` appends to (`:267`) — so the line it writes
  after a second page reports every suppressed row in the feed while naming that page as the source ("source:
  Load older changes, after X"), which contradicts its own docstring: "The rows the page just landed left
  unopenable". A second page that brings no unopenable row of its own still logs the first page's count against
  it, and the id list grows every page. That is misleading in exactly the diagnostic the line exists for — a
  row that looks like every other row and does nothing when pressed (KOL-175), where the question a reader
  brings to the log is *which* rows this page left dead.
  Build: `logGone` takes the page it is reporting on and filters those rows against the cumulative
  `goneEntityIds` — cumulative is right for the *decision*, since the newest row per entity may have arrived
  on an earlier page, and wrong for the *count*. The first-page call passes the first page, so its line is
  unchanged. A page with no suppressed rows stays silent, as today.
  Files: `client/src/components/ActivityFeed.vue`, `client/src/components/ActivityFeed.test.js`.
  Verify: `cd client && yarn test --run` with cases, driven the way the two existing log cases are
  (`localStorage.ACTIVITY_LOG_LEVEL = 'light'` plus a `console.log` spy, `:228`, `:299`), for: a first page
  with two suppressed rows logging 2; a second page with none logging nothing; a second page with one logging 1
  and naming only that entity; a second page whose rows are suppressed by a delete that arrived on the first
  page still counted (the cumulative decision); and the rendered rows and their `isGone` state unchanged.
  `cd client && yarn build`.
  Out of scope: live-updating the feed on `entity:*` frames (KOL-163's own out-of-scope); the 30-day horizon
  (KOL-019); `logRows`, which is already per-page; and any change to `goneEntityIds` itself.
- [x] **(KOL-178) Reordering a block means leaving the detail panel for the whole-entity editor** (routine 2026-12-11, d1eb6e0)
  `docs/wishlist.md` keeps it open — "Drag-to-reorder blocks in EntryDetail (currently only in EntryEditor)" —
  and KOL-166 and KOL-168 both listed it out of scope, so it has been deferred three times without being
  checked. It is still true: `EntityEditor.vue:72-153` wraps its block list in `vuedraggable`, and `BlockList`,
  the detail panel's list, has no draggable, no handle and no move control of any kind. Since KOL-156 and
  KOL-166 that panel edits a block in place, adds one and deletes one; the only way to change the order of two
  blocks is to leave the panel, open the whole-entity editor, drag, and save the entity. The write is already
  there and needs no server change: `EntityDetail` turns every block event into a whole-`blocks`
  `props.onSaved(entity._id, { blocks })` (`:298-313`), and `PUT /entities/:id` renumbers what it is given
  (`normalizeBlockOrder`, `server/src/routes/entities.js:55-59`).
  Build: a reorder in `BlockList` over `vuedraggable` — already a dependency, and the same affordance the
  editor uses, so the two surfaces behave alike — handed up as one more whole-`blocks` write through the
  function-prop shape `onSaveBlock` already uses (`BlockList.vue:130-137`), so the panel keeps its single chain
  to `WikiLayout.onEntityUpdated` (`client/src/lib/inlineEdit.js:26`). Three rules the existing code dictates:
  `normalizeBlockOrder` **sorts by `order`** before renumbering, so the new sequence must be written as distinct
  `order` values and not left to array position; dragging is off while an inline editor holds the lock and off
  when `canEdit` is false, for the same reason the ✕ and "+ Add block" are (`:26`, `:76`); and a refused write
  puts the order on screen back to the server's, since KOL-156's rule is that the screen shows what landed.
  Timeline events folded into the collapsed `TimelineView` are not individually draggable — the fold is one row
  in the list — and keep their relative order.
  Files: `client/src/components/BlockList.vue`, `client/src/components/EntityDetail.vue`,
  `client/src/components/BlockList.test.js`, `client/src/components/EntityDetail.test.js`,
  `docs/wishlist.md`.
  Verify: `cd client && yarn test --run` with cases for: a reorder sending the whole `blocks` array with
  renumbered `order` in the new sequence and painting it; a refused write (403 for a viewer, 400) restoring the
  previous order with the reason beside it; no drag affordance for a viewer or for a deleted entity's snapshot;
  no drag while an inline editor holds the lock; the collapsed timeline keeping its events' relative order; and
  the per-block save, add and delete paths unchanged. `cd client && yarn build`; `cd server && yarn test`
  unchanged — no server file is touched.
  Out of scope: reordering relationships or open questions; moving a block between entities; a visible `order`
  number in the detail panel; keyboard reordering, which is the accessibility half and wants the shortcut map
  (KOL-072); and `EntityEditor`'s own draggable, which stays as it is.
- [x] **(KOL-177) The timeline fold strands the block edit lock, and every pencil on the entity dies with it** (routine 2026-12-09, 9db1639)
  Found by the grader of KOL-166 (low, `client/src/components/BlockList.vue:247`). The watcher that releases a
  lock whose block has left the list guards on `sorted` — every block of the entity (`:247-251`) — while the
  list that actually renders the lock's listeners is `nonTimelineBlocks` (`:22`, `:216-220`). When a second
  `timeline_event` arrives, `timelineEvents.length >= 2` moves every timeline event out of the main list into
  the collapsed `TimelineView` (`:3-19`). So: an entity with exactly one timeline event, its inline editor open
  (arming the lock, KOL-166), and a live-sync refetch of the open entity picking up another actor's new timeline
  event — the holder unmounts, so it can emit nothing, while `sorted.some(b => b._id === held)` still finds it
  and the watcher returns early. Every pencil is dead, there is no per-block ✕ and no "+ Add block", with no way
  out but navigating away: the exact stuck-lock symptom the watcher exists to prevent. The fold has a second
  half of the same bug: the `TimelineEventBlock`s it renders in its expanded sub-mode take `blockEditable` but
  **no** `edit-start` / `edit-end` bindings (`:12-18`), so an editor opened in there arms nothing and a text
  block elsewhere can hold a second draft of the same entity — which is KOL-166's bug surviving in the one
  place KOL-166 left out of scope as "a separate switch over the same list".
  Build: the watcher guards the list that holds the listeners, not every block, so a holder swallowed by the
  fold is released — with its own sentence in the existing light-tier release line (`:190`), naming the fold
  rather than reusing "no longer in this list", because the two causes want different answers from a reader.
  Then bind `edit-start` / `edit-end` on the fold's expanded editors the way the four in the main list are
  bound, so the timeline sub-mode arms the same one-at-a-time rule instead of being the hole in it.
  Files: `client/src/components/BlockList.vue`, `client/src/components/BlockList.test.js`.
  Verify: `cd client && yarn test --run` with cases for: one timeline event holding the lock and a second
  arriving in `blocks` — the lock released, every pencil, the ✕ and "+ Add block" back, and the light line
  naming the fold; a text block holding the lock while a second timeline event arrives — the lock untouched; a
  block removed from the list, and the panel moving to another entity, both still released as today; an editor
  opened inside the expanded timeline locking the rest of the list; and that lock released on cancel and on a
  landed save. `cd client && yarn build`.
  Out of scope: whether the fold should collapse at two events at all, and `TimelineView`'s own layout; the
  drag-to-reorder question, which is its own item; and any change to what a save sends.
- [x] **(KOL-176) A text block's markdown reaches `v-html` unsanitized: one note runs script in every reader's browser** (routine 2026-12-09, 3a3931e)
  `TextBlock.vue:12` renders stored content with `v-html="renderedMarkdown"`, and `renderedMarkdown` is
  `marked.parse(processWikiLinks(...))` with nothing between the two and the DOM (`:81-84`). There is no
  sanitizer anywhere in the client — `grep -rn 'sanitiz\|DOMPurify' client/src` finds nothing, and
  `client/package.json:17` carries `marked ^18`, which has had no `sanitize` option since v5 — so raw HTML in a
  block passes straight through: `marked.parse("<img src=x onerror=alert(1)>")` returns it verbatim, verified in
  this tree. Three writers put text that is not the reader's own into a text block. A **collaborating editor**:
  invites shipped with KOL-124, so a workspace holds an owner, editors and viewers, and auth is a session cookie
  — a block written by an editor executes with the owner's session when the owner reads the entity. The
  **generator**: `draftNormalizer.js:326` turns the model's `body` into `{ type: 'text', data: { markdown } }`
  from a document the user pasted or uploaded, so a hostile source file reaches the same `v-html`. And
  `POST /import`, which takes a graph file whole. The chat panel is the second surface: `ChatPanel.vue:105` and
  `:113` hand `renderMarkdown` (`:160`) straight to `v-html` for both the settled and the streaming message, so
  model output — which echoes workspace content — renders as HTML too. `processWikiLinks` (`TextBlock.vue:73-79`)
  adds a second hole of its own: it interpolates the raw `[[…]]` title into `class` and `data-wiki-title`, and
  `[^\]]+` admits a double quote, so `[[a" onmouseover="…]]` closes the attribute and opens its own.
  Build: one shared `client/src/lib/markdown.js` exporting the render both surfaces call — parse, then sanitize
  against an allowlist — with `dompurify` as the dependency rather than a hand-rolled pass over `innerHTML`.
  Keep what the wiki renders today: headings, lists, tables, fenced code, links, emphasis, blockquotes, `img`,
  and the `class` / `data-wiki-id` / `data-wiki-title` attributes `handleClick` reads (`:86-92`). Drop `script`,
  `style`, `iframe`, `object`, `embed`, `form`, every `on*` handler and `javascript:` / `data:` URLs. Build the
  wiki-link span with escaped attribute values instead of interpolation. Storage is untouched — markdown is
  kept verbatim and sanitized at render, so there is no migration and nothing a user wrote is lost. A render
  that dropped nodes logs at `light` on the existing `INLINE_EDIT_LOG_LEVEL` naming the block and what was
  stripped: content silently vanishing from a note is the one failure a sanitizer introduces.
  Files: new `client/src/lib/markdown.js`, `client/src/components/blocks/TextBlock.vue`,
  `client/src/components/ChatPanel.vue`, `client/package.json`, `client/yarn.lock`, new
  `client/src/lib/markdown.test.js`, `client/src/components/blocks/TextBlock.test.js`, the Decision Log.
  Verify: `cd client && yarn test --run` with cases for: a `<script>` block and an `onerror` attribute gone from
  a rendered text block while the prose around them survives; a `javascript:` link rendered inert; headings,
  lists, tables, fenced code and an `img` still rendered; a wiki link still carrying `data-wiki-id` and still
  opening its entity through `followLink`; a `[[title]]` holding a quote and an angle bracket rendered as text
  and not as markup; ChatPanel's assistant message sanitized on both the streaming and the settled path; and the
  light-tier line naming a stripped node. `cd client && yarn build`.
  Out of scope: rejecting HTML on write — storage keeps the source, and a write-time filter would both mangle
  legitimate markdown and leave every existing row unprotected; a Content-Security-Policy header, which lives in
  the Netlify dashboard and not in this repo; the gallery block's URL validation, already parsed on write
  (KOL-142); and `oauth.js` / `bridge.js`'s server-rendered pages, which escape already.
- [x] **(KOL-173) A question can only be born inside an entity: the workspace panel reads every question and creates none** (routine 2026-12-09, ec39f19)
  `docs/wishlist.md` keeps it open in as many words — "**Creating a question from it is still open** — every
  question is attached to an entity, so that needs an entity picker" — and `OpenQuestionPanel.vue:146-151`
  records the same decision from the other side: "Not a writer of anything but `status`. Creating a question
  needs an entity picker." The route has been ready the whole time: `POST /open-questions` takes
  `{ question, entry_ids }` and drops ids outside the workspace rather than storing them
  (`server/src/routes/openQuestions.js:145`), and `PUT` syncs the back-links on both sides when `entry_ids`
  changes (`:182-216`). `client/src/api/openQuestions.js` wraps both — `createOpenQuestion` (`:83`) and
  `setOpenQuestionEntries` (`:113`) — and the second has **no caller anywhere under `client/src`**. So a
  question's entity links are write-once, fixed by whichever entity happened to be open when it was asked:
  "the graph does not know X" can only be recorded from inside one entity, a question that belongs to two
  entities can be linked to one, and a question the generator attached to the wrong entity can never be moved.
  Build: the entity picker both gaps need, and the two writes behind it — an add form on
  `OpenQuestionPanel.vue` taking the text plus one or more entities, and a way to change the links of a
  question already asked, in the panel and in `EntityHeader.vue`'s row beside the pencil that already
  rewrites its text (`:412-427`). Reuse the suggestion pattern of `LabelSuggestInput.vue` over the entity
  list the layout already holds and passes the panel for naming a frame's `entry_ids`, so the common case
  costs no request. Both writes are `canWrite`-gated (the route refuses a viewer with
  `403 NOT_WORKSPACE_EDITOR`), both show the server's refusal where it happened, and both apply the row the
  server answered with rather than the one typed — ids outside the workspace are dropped silently by design,
  so the response is the only honest account of what was linked.
  Files: `client/src/components/OpenQuestionPanel.vue`, `client/src/components/EntityHeader.vue`,
  `client/src/components/WikiLayout.vue`, `client/src/components/OpenQuestionPanel.test.js`,
  `client/src/components/EntityHeader.test.js`, `docs/wishlist.md`.
  Verify: `cd client && yarn test --run` with cases for: an add posting the trimmed text with the chosen
  entity ids and inserting the row the server answered with, not the one typed; an add with no entity chosen
  refused in the form before any request; relinking a question replacing its entities and repainting the open
  question count on both entities; a refused write (403, 400) leaving the form open with the server's
  sentence beside it; the three `question:*` frames still applied with no refetch; and no add or relink
  control for a viewer. `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is
  touched.
  Out of scope: a sort other than newest-first, and editing a question's *text* in the panel — both still
  open in `docs/wishlist.md`, and the text is already editable where it is read in context
  (`EntityHeader.vue:412`); deleting a question from the panel; and any change to the route, which already
  does all three writes.
- [x] **(KOL-172) The drafts list stops at 50 with no cursor, and a truncated list looks complete** (routine 2026-12-09, dd6bb62)
  KOL-160's own out-of-scope note: "paging (the route caps at 50 and says so)". `GET /drafts` sorts
  newest-first and `.limit(50)` (`server/src/routes/drafts.js:102-113`), `listDrafts` sends no query string
  at all (`client/src/api/drafts.js:24`), and `DraftList.vue` renders whatever arrives (`:95`). A workspace
  that has generated 51 times cannot reach its oldest draft: not to review it, not to finish a half-reviewed
  one, not to discard it — and nothing on screen says a row is missing, which is the property `/entities`
  and `/open-questions` both carry cursors for and the property KOL-092 put a warning strip on the graph
  for. The rows do not age out on their own either: `DELETE` is a soft discard (`:872-876`) precisely
  because "the row is the training corpus".
  Build: the cursor convention already in the tree, not a new one — `?limit=` through `boundedInteger` and a
  bare-id `?after=` through `idCursor` (`server/src/lib/searchFilter.js:135`, `:175`), as
  `GET /open-questions` has used since KOL-092 (`server/src/routes/openQuestions.js:85-100`) — and a walk in
  `DraftList.vue` on the `OpenQuestionPanel`/`useEntities` terms: append, paint after the *first* page, and a
  page that fails keeps what arrived and says so, because a walk that stops halfway leaves a list
  indistinguishable from a complete one. `expireStuckGenerations` (`:83`) stays on the first page: it is a
  per-workspace sweep, not a per-page one.
  Files: `server/src/routes/drafts.js`, `client/src/api/drafts.js`,
  `client/src/components/generator/DraftList.vue`, `server/tests/http/drafts.test.js`,
  `client/src/components/generator/DraftList.test.js`, `docs/api.md` (the `/drafts` row),
  `docs/generator-v1-plan.md` ("Remaining work").
  Verify: `cd server && yarn test` with cases for: a page honouring `?limit=`; `?after=<id>` continuing
  strictly after that row in the same newest-first order; a malformed `after` answering 400 rather than a
  CastError 500 (`:45`); `?limit[$gt]=1` and a repeated `?limit=` falling back rather than reaching
  `.limit()`; `discarded` still excluded on every page; another workspace's drafts never appearing on any
  page; and `expireStuckGenerations` running on the first page and not on a continued one. `cd client &&
  yarn test --run` with cases for: a second page appended in order; the list painted after the first page; a
  failed second page keeping the first and saying so; and a discard removing one row from a walked list.
  `cd client && yarn build`.
  Out of scope: a total count (the sidebar walks without one); filtering the list by status or producer;
  resuming a generation whose stream is gone, which KOL-160 settled; and any change to a draft row's fields.
- [x] **(KOL-171) A refused rename says the name is taken, not which row holds it — though the 409 carries it** (routine 2026-12-09, eea10a0)
  Found by the grader of KOL-165 (low, `client/src/api/relationshipTypes.js:84`). All four of the two
  registries' 409s answer with the row that holds the name as `existing`
  (`server/src/routes/relationshipTypes.js:141`, `:219`; `server/src/routes/entityTypes.js:356`, `:411`),
  `req()` puts the parsed body on the error it throws (`client/src/api/relationshipTypes.js:16-27`), and two
  doc blocks promise the screen shows it: the 409 "carries that row as `existing` — which is what
  `RelationshipTypeSettings.vue` shows beside the row it refused to rename" (`:83-86`), and the `req`
  comment, "the settings screen shows those words beside the row that was refused" (`:18-22`). Both
  screens' `messageFor` render `err.message` and nothing else for a 409
  (`client/src/components/RelationshipTypeSettings.vue:260-264`, `EntityTypeSettings.vue:255-258`), and the
  string `existing` appears **nowhere under `client/src`**. So a refused rename says "Relationship type
  already exists" and stops — and the relationship clash is deliberately *across scopes*, so the row holding
  the name is often in the half of the list the user is not looking at. They are told the name is taken and
  left to find the taker.
  Build: the 409 message names the row — and, for a relationship type, its scope — from `err.body.existing`.
  The server already sends both, so this is a sentence, not a request. The same for each screen's create
  form, which gets the same body and drops it the same way. Where `existing` is absent (an older server, a
  body that failed to parse), fall back to today's message rather than rendering `undefined`.
  Files: `client/src/components/RelationshipTypeSettings.vue`, `client/src/components/EntityTypeSettings.vue`,
  `client/src/components/RelationshipTypeSettings.test.js`,
  `client/src/components/EntityTypeSettings.test.js`, `client/src/api/relationshipTypes.js` and
  `client/src/api/entityTypes.js` (the doc blocks, once they are true).
  Verify: `cd client && yarn test --run` with cases, on both screens, for: a refused rename naming the
  clashing row (and the scope, for relationship types) with the form still open on what was typed (KOL-156);
  a refused create doing the same; a 409 whose body has no `existing` falling back to the server's sentence;
  and the 400, 403, 404 and 413 messages unchanged. `cd client && yarn build`.
  Out of scope: scrolling to or highlighting the clashing row; the near-duplicate create `warning`, which
  already names what it resembles; and any server change — all four refusals already carry the row.
- [x] **(KOL-170) `POST /relationship-types` answers 500 for a non-string name, which three places call a 400** (routine 2026-12-08, 5c9e1a9)
  Found by the grader of KOL-165 (low, `server/src/routes/relationshipTypes.js:41`). `POST` guards the name
  with `if (!name?.trim())` (`:125`), so `{ name: 42 }` throws `name.trim is not a function` and
  `errorHandler` maps it to `500 INTERNAL` — a server fault reported for a caller's mistake, which is the one
  shape KOL-075 built the single error envelope to stop. KOL-165 fixed `PUT`
  (`typeof name !== 'string' || !name.trim()`, `:187-193`) and then documented a parity it had not created,
  in three places: the route's own header says a non-string name is "the same `400 Name is required` `POST`
  gives" (`:41-45`); `docs/api.md:348` says `PUT` applies the "same refusals as `POST`: a blank or non-string
  `name` is `400 Name is required`"; and `docs/api.md:347` says of `POST` only that "a blank `name` is 400".
  `routes/entityTypes.js` has carried the typed check on both verbs all along (`:348`, `:404`), so this is
  the last route of the pair without it.
  Build: `POST`'s name guard becomes `PUT`'s, with the same message, the same `light` refusal log line naming
  the body value, and nothing written. Then keep the shape swept: no required string field in
  `server/src/routes` is guarded with `?.trim()` instead of a `typeof` check — this is the only one left
  today (`grep -n '?\.trim()' server/src/routes/*.js`), and the grep belongs in the item so it stays that way.
  Files: `server/src/routes/relationshipTypes.js`, `server/tests/http/relationshipTypes.test.js`,
  `docs/api.md` (the `POST /relationship-types` row).
  Verify: `cd server && yarn test` with cases for: `POST { name: 42 }` → 400 `Name is required` with nothing
  written; `{ name: null }`, `{ name: {} }` and a missing `name` → the same; a blank and a whitespace-only
  name → the same, unchanged; and a valid create unchanged. `cd server && node --check src/index.js`.
  Out of scope: a shared body-validation layer for the API (routes validate per field today, and one schema
  library is its own decision); `scope`, `sourceCategory` and `targetCategory`, already checked before the
  write; and the missing unique index behind the 409, which KOL-165's Decision Log entry defers on purpose.
- [x] **(KOL-174) Backlog audit: file new candidates under Proposed** [not-before: 2026-12-07] (routine 2026-12-07, 050ba1a)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-169) The rename cascade reverts a concurrent category edit and signs the ChangeLog for it** (routine 2026-12-05, 456885c)
  Found by the grader of KOL-151 (low, `server/src/routes/entityTypes.js:188`). KOL-151 scoped the cascade's
  entity write to the ids read before the rename — `Entity.updateMany({ _id: { $in: ids }, workspaceId }, { $set: { category: to } })`
  (`:186-189`) — so the batch is the one the 200-entity bound was checked against and the ChangeLog paired
  against. Dropping the old `category: from` predicate also dropped the re-check. A `PUT /entities/:id` that
  moves entity X off `from` onto some third type, landing between `movedBy`'s read (`:153`) and this write,
  is **silently reverted**: X is forced to `to`, and `logEach` (`:215-230`) then reads X's current state and
  writes a `ChangeLog` row pairing `before: from` with `after: to` — so the user's edit is gone *and* the
  trail says the cascade found X on `from`, which it did not. The route's sibling window — an entity created
  with the old name in the same gap — is counted, logged as `stranded` (`:470-472`) and documented as
  accepted in both the route header and the Decision Log. This one is neither logged nor documented.
  Build: put `category: from` back on the `updateMany` filter *alongside* the id scope, so the write stays
  the bounded batch but skips any row that moved on its own; then have `logEach` write a row only for the
  entities whose current `category` is actually `to`, since a row the write skipped has no cascade entry to
  make. Count the skipped rows and log them at `light` the way `stranded` is, naming the cause (an entity
  edited between the cascade's read and its write), so the two windows have the same shape and the same
  account of themselves.
  Files: `server/src/routes/entityTypes.js`, `server/tests/http/entityTypes.test.js`, `docs/api.md` (the
  `PUT /entity-types/:id` row), the Decision Log.
  Verify: `cd server && yarn test` with cases for: a rename whose read saw entity X on `from` while X is
  moved to a third type before the write — X keeps the third type, the response's `relabelled.entities` does
  not count it, and **no** ChangeLog row is written for X; a plain rename still moving and logging every
  entity; the `relabelled` counts, the 413 bound and the `stranded` path unchanged. `cd server && node
  --check src/index.js`.
  Out of scope: a transaction or a write lock around the cascade — the bound plus the report is the design,
  per KOL-151's Decision Log entry; the `stranded` window itself; and the two relationship-type passes
  (`:190-191`), which already filter on `from`.
- [x] **(KOL-168) A cleared order box silently writes `order: 0` and moves the row to the top of every list** (routine 2026-12-04, 85f5b9e)
  Found by the grader of KOL-158 (low, `client/src/components/EntityTypeSettings.vue:282`). `patchFor` reads
  `const order = Number(draft.value.order)` and sends it whenever `Number.isFinite(order)` (`:282-283`).
  Vue's `v-model` on `<input type="number">` (`:50`) yields `''` for a cleared box — `looseToNumber` hands
  back the raw string when it is not numeric — and `Number('')` is `0`, which passes the `Number.isFinite`
  guard that was plainly meant to drop non-numeric input. So clearing the order box (an easy slip on a
  72px-wide field) and pressing Save sends `{ order: 0 }`, moving that type to the top of every pill list,
  filter and picker in the workspace, with nothing on screen having said `0`. It is also the hardest kind of
  write to attribute afterwards: the ChangeLog records the type's new order, not that the user typed nothing.
  Build: an empty box means "no change to `order`", not zero — test the raw draft value for emptiness before
  coercing, so a deliberate `0` still saves and `''` never does. The check belongs in `patchFor` beside the
  `name` and `icon` trims it already does, because the next numeric field a settings row grows will have the
  same slip in it.
  Files: `client/src/components/EntityTypeSettings.vue`, `client/src/components/EntityTypeSettings.test.js`.
  Verify: `cd client && yarn test --run` with cases for: a cleared order box sending no `order` — and, when
  it is the only field touched, no request at all, since `patchFor` returning `null` is already the "nothing
  to save" path (`:294`); `0` typed deliberately sending `order: 0`; a non-numeric string sending no `order`;
  and an unchanged order never appearing in the patch. `cd client && yarn build`.
  Out of scope: drag-to-reorder (the number is the affordance, per KOL-158's own out-of-scope); a
  server-side default for a missing `order`; and the same input on another settings screen — there is none.
- [x] **(KOL-167) An entity type deleted from Settings leaves the writing tab filtering on a pill that is gone** (routine 2026-12-02, d17a985)
  Found by the grader of KOL-158 (low, `client/src/components/EntityTypeSettings.vue:322`). The
  `entity-type:deleted` frame handler repairs the category filter — `if (entityType?.name && activeCat.value === entityType.name) setCat('All')`
  (`client/src/components/WikiLayout.vue:2097`) — and the tab that performed the write is excluded from its
  own frame, which is the whole reason a writing tab applies the row it was answered with. `remove()`
  patches the shared registry and emits nothing (`EntityTypeSettings.vue:322-335`); only a rename emits
  `changed` (`:312`), and `onEntityTypesChanged` is its one listener (`WikiLayout.vue:536`, `:786-789`). So:
  filter on a type that has no entities (every registered type gets a pill, `EntitySidebar.vue:69`,
  whatever its count — and a type with entities cannot be deleted, the route answers 409), open Settings →
  Entity types, remove it. `activeCat` keeps the dead name: the sidebar renders no pill for it, `All` is not
  highlighted either because `activeCat` is non-empty (`EntitySidebar.vue:72`), and the list shows 0
  entities with no visible filter — the exact state the frame handler exists to prevent, left unrepaired in
  the one tab guaranteed to be looking at it.
  Build: `remove()` emits the `changed` contract the rename already uses, carrying the deleted name and no
  replacement, and `onEntityTypesChanged` moves `activeCat` to `All` when the filter stood on it. One
  repair, written once, for both the writing tab and the frame.
  Files: `client/src/components/EntityTypeSettings.vue`, `client/src/components/WikiLayout.vue`,
  `client/src/components/EntityTypeSettings.test.js`, `client/src/components/WikiLayout.test.js`.
  Verify: `cd client && yarn test --run` with cases for: a delete from Settings while filtering on that type
  leaving the filter on `All`; a delete of a type that is not the active filter leaving the filter alone; a
  **refused** delete (409 in use, 409 last type) leaving both the row and the filter; and the rename repair
  unchanged. Plus the coverage gap the same review names: `onEntityTypeCreated` and `onEntityTypeDeleted`
  have no case anywhere in `WikiLayout.test.js`, unlike `onEntityTypeUpdated`'s three (`:1619-1651`) — add
  one each, driving the layout's handler rather than the composable. `cd client && yarn build`.
  Out of scope: the empty-state copy when a filter matches nothing (a filter standing on a live type with no
  entities is a true empty list, not this bug); reassigning entities on delete (the 409 stands); and the
  same question for a deleted tag, which `TagSettings.vue` answers for itself.
- [x] **(KOL-166) The one-at-a-time block rule has never engaged: no block editor emits `edit-start`** (routine 2026-12-02, ff1bce8)
  KOL-156's own Decision Log entry files this as "its own item". `BlockList.vue` binds
  `@edit-start="editingBlockId = block._id"` and `@edit-end="editingBlockId = null"` on `TextBlock`
  (`client/src/components/BlockList.vue:37-38`), and `TextBlock.vue` has **no `defineEmits` at all** — it
  keeps `isEditing` to itself (`client/src/components/blocks/TextBlock.vue:54`, `:81`, `:103`), as do
  `AttributeBlock` (`:49`, `:51`), `QuoteBlock` (`:52`, `:54`) and `TimelineEventBlock` (`:76`, `:78`),
  none of which is bound to the listeners either. So `editingBlockId` is `null` for the whole life of the
  component — the only other write to it is the `null` on a landed save (`BlockList.vue:166`) — and four
  gates that read it have never once engaged:
    - `blockEditable` (`:145-146`), whose own comment calls it "the one-at-a-time rule that keeps every
      *other* block read-only while one is open": every block's pencil stays live while another block is
      open, so two editors can hold two drafts of the same entity and the second save overwrites the first;
    - the per-block delete ✕ (`:26`, `v-if="!editingBlockId && canEdit"`), which stays on screen, so the
      block being edited can be deleted from under its own open textarea;
    - "+ Add block" (`:68`), which stays on screen and writes the entity mid-edit;
    - `.block-wrap.other-editing { opacity: 0.4; pointer-events: none }` (`:23`, `:208`), which never
      applies — which is why none of the above is visible.
  Build: emit the two events from each of the four block components that have an inline mode — on
  `startEdit`, and on both exits (`cancel`, and a save that landed) — and bind them on all four in
  `BlockList.vue`, not only on `TextBlock`. `GalleryBlock` has no inline editor (`GalleryBlock.vue:68`
  takes `canEdit` and renders rows) and takes no binding. The lock must follow KOL-156's rule: a refused
  save keeps the editor open, so it keeps the lock. Log each arm and release at `light` on the existing
  `INLINE_EDIT_LOG_LEVEL` (`client/src/lib/inlineEdit.js:53`), naming which block took the lock and what
  released it — a lock that sticks (every pencil dead, no ✕, no add) looks exactly like a read-only entity.
  Files: `client/src/components/blocks/TextBlock.vue`, `AttributeBlock.vue`, `QuoteBlock.vue`,
  `TimelineEventBlock.vue`, `client/src/components/BlockList.vue`, `client/src/lib/inlineEdit.js`,
  `client/src/components/BlockList.test.js`, `client/src/components/blocks/TextBlock.test.js`.
  Verify: `cd client && yarn test --run` with cases for: opening one block's editor removing every other
  block's pencil, the ✕ and "+ Add block"; Cancel restoring all three; a save that landed restoring them; a
  **refused** save keeping the editor open and the other blocks locked; and each of the four editors arming
  the rule (one case per component, so a fifth block type cannot be added without one). `cd client && yarn
  build`.
  Out of scope: the timeline's own `isEditingTimeline` sub-mode (`BlockList.vue:6-19`), a separate switch
  over the same list; drag-to-reorder blocks in the detail panel (still open in `docs/wishlist.md`); and
  any change to what a save sends.
- [x] **(KOL-175) A row's entity button is suppressed only for changeType === 'deleted' rows, but a created/updated…** (routine 2026-12-01, ac42aa4)
  Found by the grader of KOL-163 (medium, client/src/components/ActivityFeed.vue:20). A row's
  entity button is suppressed only for `changeType === 'deleted'` rows, but a `created`/`updated`
  row for an entity that was deleted *later* in the same 30-day trail is still clickable — and
  `openEntry` (WikiLayout.vue:1614) pushes a panel with the row's stale title and then calls
  `selectEntity(id)` without awaiting or catching it. `getEntity` rejects on the 404, so the
  rejection is unhandled, `selectedEntity` keeps its previous value, and the user gets a panel
  titled e.g. "Signal Box" showing another entity's content (or an empty detail panel) with no
  error. The suite's own fixtures contain exactly this case: Signal Box has a `created` row and a
  `deleted` row, and the `created` row renders as a button. No test covers it — the client test
  only asserts that the `deleted` row offers nothing to open.
- [x] **(KOL-164) Backlog audit: file new candidates under Proposed** (routine 2026-11-30, eb1ec24)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-163) A workspace with collaborators has no way to see what they changed** (routine 2026-11-30, b7cf91c)
  Invites shipped (KOL-124), so a workspace holds an owner, editors and viewers — and the only history any of them
  can read is one entity at a time (`GET /entities/:id/history`, `server/src/routes/changelog.js:99`) plus the
  restorable-deletions list (`GET /deleted`, `:131`). Every entity write already records who made it and how:
  `ChangeLog` carries `actorId`, `actorType` ∈ `user` | `mcp` | `generator`, `actorLabel`, the fields and blocks
  that changed, and an `origin` naming the draft, item and producer a generated write came from
  (`server/src/models/ChangeLog.js:11-27`). None of it is readable across a workspace, so "what happened here
  since Tuesday" means opening entities one at a time and guessing which ones — and a graph an agent maintains,
  which is the product's whole positioning, has no page that shows what the agent did.
  Build: `GET /activity` on the changelog router, which is mounted at `/` so a new **GET** needs nothing beyond
  the mount's `requireAuth` + `resolveWorkspace` (the router's header records why a *write* added there has to
  repeat `requireWriteRole`): workspace-scoped, newest first, projected without `snapshot` — a snapshot is a whole
  entity and a page of 50 would carry 50 of them, which is why `GET /deleted` already projects — paged on the
  `_id` cursor `idCursor` reads for the two paged routes (`server/src/lib/searchFilter.js`, KOL-092), with
  `boundedInteger` on `?limit=` and `?actorType=` / `?changeType=` typed at the edge the same way, so a value
  nobody wrote is no filter rather than a filter the caller wrote. The client half goes beside Recently deleted:
  rows naming the actor, what changed, the entity and when; a row opening that entity; a generated row saying
  which producer and draft it came from; and the 30-day horizon stated in the panel rather than discovered, since
  the TTL is still 30 days and lifting it is its own decision (KOL-019).
  Files: `server/src/routes/changelog.js`, new `client/src/api/activity.js`, new
  `client/src/components/ActivityFeed.vue`, `client/src/components/WikiLayout.vue`, new
  `server/tests/http/activity.test.js`, new `client/src/components/ActivityFeed.test.js`, `docs/api.md`,
  `docs/data-model.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: a page newest-first with no `snapshot` on any row; a second
  page continuing on the cursor with no row repeated or dropped across the boundary; another workspace's entries
  absent for a user who is a member of both; `?actorType=generator` returning only generated writes and
  `?changeType=deleted` only deletions; an array or object `?limit=` / `?after=` read as no filter; and a viewer
  able to read it, because it is a read. `cd client && yarn test --run` with cases for the rows and their actor
  labels, a generated row naming its producer and draft, a row opening its entity, the empty state, and a page
  boundary that repeats nothing. `cd client && yarn build`.
  Out of scope: a compound index on `{ workspaceId, _id }` — the `_id` cursor is what bounds a page, and an index
  on the deployed cluster is not this item's to change; relationship-group and open-question writes, which have no
  `ChangeLog` row at all (KOL-149's and KOL-104's out-of-scope record why); lifting the 30-day TTL (KOL-019);
  live-updating the feed on `entity:*` frames; and rollback from the feed, which already exists per entity.
- [x] **(KOL-162) The role gate stops at the entity panel: the generator, Tags, Recently deleted and Import still show every control** (routine 2026-11-30, 0d271cd)
  KOL-150 derived `canWrite` from this session's workspace role and gated the entity panel with it, leaving the
  settings panels out of scope because "each has its own role story and its own refusals". These are those
  stories, and every one of them is a control a viewer or a non-owner is shown and then refused. The sidebar's
  `Draft` button (`client/src/components/EntitySidebar.vue:36`) sits two lines below the `+ New` KOL-150 gated
  (`:12`) and is ungated, while `/drafts` is mounted behind `requireWriteRole` (`server/src/app.js:206`) — so a
  viewer opens the generator, pastes a document, and is refused 403 at the end of it. `TagSettings`
  (`client/src/components/WikiLayout.vue:506-509`) takes no role at all and offers rename, merge and delete, all
  behind `requireWriteRole` (`app.js:176`). `RecentlyDeleted`'s restore
  (`client/src/components/RecentlyDeleted.vue:46`, `:54`) posts to the rollback route, which carries
  `requireWriteRole` on the route itself (`server/src/routes/changelog.js:197`). And Import
  (`WikiLayout.vue:483-500`) is owner-only on the server (`requireWorkspaceRole('owner')`,
  `server/src/routes/import.js:102`) while the control is shown to every member — its own note already says "Only
  the workspace owner can import", which is a sentence that belongs where a hidden control was.
  Build: pass `canWrite` to the generator entry point, `TagSettings` and `RecentlyDeleted`, and gate Import on the
  owner test the Workspace and Collaborators groups already make (`workspace?.role === 'owner'`,
  `WikiLayout.vue:157`, `:239`, `:293`), hoisted into one `isOwner` computed beside `canWrite` (`:820`) rather
  than a fifth inline comparison. An unknown role stays permissive, exactly as `canWrite` already decides and for
  the same reason. Export stays open to every role: it is a read. Each hidden group keeps a one-line reason in its
  place, the way the Workspace group already says "Only an owner can rename this workspace. Your role here is
  {{ role }}" (`:173`) — a control that silently vanishes is a product that looks broken.
  Files: `client/src/components/EntitySidebar.vue`, `client/src/components/WikiLayout.vue`,
  `client/src/components/TagSettings.vue`, `client/src/components/RecentlyDeleted.vue`,
  `client/src/components/EntitySidebar.test.js`, `client/src/components/WikiLayout.test.js`,
  `client/src/components/TagSettings.test.js`, `client/src/components/RecentlyDeleted.test.js`, `docs/api.md` (the
  client half of the role column).
  Verify: `cd client && yarn test --run` with cases for: a viewer rendering no `Draft` button, no tag
  rename/merge/delete, no restore and no Import row; an editor rendering the first three and not Import; an owner
  rendering all four; the explanatory line present wherever a group is hidden; every control still rendered while
  the role is unknown; and KOL-150's existing cases unchanged. `cd client && yarn build`; `cd server && yarn test`
  unchanged — no server file is touched.
  Out of scope: the server's codes and copy; Export, a read every role may do; the groups that are already
  owner-gated; `POST /chat`, left ungated on purpose by KOL-113; and client-side validation of anything the server
  refuses for a reason other than a role.
- [x] **(KOL-161) A write to a subgroup leaves the parent group's panels stale: entityIds flattens downward only** (routine 2026-11-30, fb8438f)
  The third finding of the KOL-149 review (`ops/routine/reviews/KOL-149.graded.json`), unfixed.
  `flattenEntityIds` walks a group's subgroups downward and stops (`server/src/lib/relationshipEvents.js:149-176`);
  its contract is "every entity reachable through `group`", but the entities a write changes a *panel* for are not
  only the ones below it. `resolveGroupLabels` traverses upward (`server/src/lib/relationshipResolver.js:186-188`,
  `:201-224`): an entity that is a direct member of a parent group P is shown P's labeled subgroup S expanded
  inline, members and all (`processGroup`'s `expandedSubGroups`, `:150-170`). Add, relabel or remove a member of S
  and the frame's `entityIds` names S's members and never that entity; `groupTouchesPanel`
  (`client/src/components/WikiLayout.vue:1786-1792`) then matches the frame's group id against the top-level
  `_id`s in `shown.relationships`, which hold P and not S — so the open panel goes on rendering S's old member list
  under P, with nothing on screen to say it is stale. That is precisely the case the frame exists for.
  Build: walk upward as well as down — the groups holding this group as a member, transitively, each contributing
  its own entity members — on the three rules the downward walk already states and for the same reasons:
  workspace-scoped, so a parent outside the workspace contributes nothing; one query per level, so a group with no
  parents costs no query; cycle-guarded by the visited set, because the model permits A → B → A; and bounded by
  `MAX_SUBGROUP_DEPTH` (`:86`), with the existing light-tier line saying when a walk stopped short and `entityIds`
  is therefore incomplete. The alternative — teaching the client to match `expandedSubGroups` ids too — is worse:
  the frame's documented contract is the entities whose panels the write changes, and three listeners would each
  have to re-derive it.
  Files: `server/src/lib/relationshipEvents.js`, `server/tests/http/relationshipEvents.test.js`, `docs/api.md`
  (the `entityIds` description in the frame list).
  Verify: `cd server && yarn test` with cases for: a member added to S naming P's own entity members in
  `entityIds`; two levels up (P nested in a grandparent) reaching the grandparent's members; a cycle P → S → P
  terminating with each entity named once; a parent in another workspace contributing nothing; a group with no
  parents producing exactly today's set, so the downward behaviour is unchanged; and the depth cap logging a short
  `entityIds` instead of looping. Then `cd server && node --check src/index.js`. `cd client && yarn test --run`
  and `cd client && yarn build` unchanged — no client file is touched.
  Out of scope: that review's other two findings, both closed by KOL-157; a `ChangeLog` trail for relationship
  writes; `Last-Event-ID` resumption; and any change to the three frame names.
- [x] **(KOL-160) The generator promises a draft list and a way back into a draft; neither exists** (routine 2026-11-30, 5796df4)
  The generating screen tells the user "Closing this panel won't cancel it — the draft will be waiting in your
  list" (`client/src/components/generator/GeneratorOverlay.vue:32-34`), and the applied screen tells them "{n}
  failed. Reopen the draft to see why." (`:55`). There is no list and no way to reopen. `GET /drafts` is finished —
  newest first, `discarded` filtered out, items and raw text projected away because "the list view only needs
  counts", and a lazy sweep that marks an abandoned `generating` row failed before it answers
  (`server/src/routes/drafts.js:102-118`, `expireStuckGenerations` at `:83`) — and `DELETE /drafts/:id` is a
  deliberate soft discard, "the row is the training corpus" (`:869-884`). `client/src/api/drafts.js` wraps both
  (`listDrafts` `:24`, `discardDraft` `:27`) and **nothing calls either**: the drafts API's only callers are
  `useDraftReview.js`, which loads one draft by the id the stream just produced, and the overlay itself. A review
  interrupted by a closed tab, a reload, or a generation that outlives its connection — the case the copy
  describes — is unreachable; a half-reviewed draft can never be finished; and nothing can discard one.
  Build: a drafts list as the generator overlay's own first stage (`stage` already switches
  `input | generating | review | applied | failed`, `GeneratorOverlay.vue:83`), rendering what `GET /drafts`
  returns — created date, source filename or producer, status, and the item counts the route is projected for —
  with a row opening the existing `DraftReview` by id, a discard per row behind a confirm, and `generating` and
  `failed` rows shown as what they are rather than as reviewable. The allowance line stays where it is. Tiered
  client logging (`DRAFT_LOG_LEVEL`, default light) naming which draft was opened or discarded and from which row,
  because this is the one surface whose entire content is a session that has already ended.
  Files: new `client/src/components/generator/DraftList.vue`,
  `client/src/components/generator/GeneratorOverlay.vue`, `client/src/composables/useDraftReview.js` (opening by
  an id the list supplies rather than one a stream just produced), new
  `client/src/components/generator/DraftList.test.js`, `client/src/components/WikiLayout.test.js`, `docs/api.md`
  (the `/drafts` list contract), `docs/generator-v1-plan.md` ("Remaining work"), the Decision Log.
  Verify: `cd client && yarn test --run` with cases for: rows newest-first from `listDrafts` with their counts and
  status; a row opening `DraftReview` with that draft's id; a discard removing that row and no other; a refused
  discard leaving the row with the reason beside it; a `generating` row offering no review; the empty state for a
  workspace that has never generated; and no discard control where `canWrite` is false. `cd client && yarn build`;
  `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: paging the list (the route caps at 50 and documents it); resuming a generation whose stream is
  gone, since the sweep marking it failed is the honest answer; `GET /drafts/:id/export`, which is the
  training-data path and not a user one; and any change to what `GET /drafts` returns.
- [x] **(KOL-165) PUT /relationship-types/:id has no exact-name check, so the new Settings screen's Rename can sile…** (routine 2026-11-28, c5d4ec9)
  Found by the grader of KOL-159 (medium, server/src/routes/relationshipTypes.js:162). PUT
  /relationship-types/:id has no exact-name check, so the new Settings screen's Rename can
  silently create two types with the same name in one workspace — exactly the `owns`/`Owns` drift
  the vocabulary exists to prevent. POST refuses it with 409 and `routes/entityTypes.js` does the
  same clash check on its PUT (entityTypes.js:411), but this route only builds `update` and calls
  findOneAndUpdate. The diff's own docs now claim the opposite (`docs/api.md`: PUT applies the
  "same checks as POST"), `client/src/api/relationshipTypes.js` and `RelationshipTypeSettings.vue`
  document a cross-scope 409 as "the only thing that explains a refused rename", and
  `RelationshipTypeSettings.test.js` pins the refused-rename UI against a stubbed 409 the server
  can never send — so the one UI path that would surface the duplicate is dead code. Failure:
  rename "Owns" to "owned by" when a member-scoped "owned by" already exists → 200, the suggestion
  list now offers the same word twice from two rows, and the next rename of either is
  indistinguishable.
- [x] **(KOL-159) The relationship vocabulary is seeded, read by the generator, and offered to nobody** (routine 2026-11-27, 48ce907)
  `server/src/lib/workspaceSeeder.js:99-100` says of the relationship types it inserts into every new workspace:
  "These matter most: without them the relationship picker is empty and the core feature of the product looks
  broken on first use." There is no picker. `/relationship-types` has all four verbs with a `?q=` fuzzy filter and
  a near-duplicate warning (`server/src/routes/relationshipTypes.js:8`, `:32`, `:62`, `:85`) and **no client
  caller at all**: there is no `client/src/api/relationshipTypes.js`, and the string `relationship-types` does not
  appear anywhere under `client/src`. Every label is typed free-hand into one of six inputs that offer an example
  placeholder and nothing else — the group label on an existing group (`RelationshipsSection.vue:14`) and on a new
  one (`:295`), the two ends of a new relationship (`:285`, `:289`), a member added to a group (`:231`), and a
  subgroup link (`:191`), all in `client/src/components/RelationshipsSection.vue`. So the Software Architecture template's
  *depends-on*, *owned-by* and *calls* sit in the database where nobody can read them, and a graph accumulates
  `owns`, `Owns` and `owned by` as three unrelated labels. The model is built for the picker that is missing:
  `scope` ∈ `group` | `member` exists because "a relationship carries labels in two places, and they are different
  vocabularies" (`server/src/models/RelationshipType.js:9-23`), and the generator already splits the two to name
  its edges (`server/src/lib/generator.js:184-186`) — the vocabulary shapes generated output while the user who
  owns it cannot see it.
  Build: `client/src/api/relationshipTypes.js` with the four verbs, and the vocabulary offered where a label is
  typed — a suggestion list on each of the six inputs, filtered by `scope` so a group label is never offered a
  member role, reusing the tag-suggestion pattern already in `client/src/components/EntityEditor.vue:286`
  (keyboard-navigable, dismissible, and a typed label that matches nothing still saves verbatim). Plus a settings
  group to add, rename and delete a type, as `TagSettings.vue` is for tags, gated on `canWrite`. Two server gaps
  the screen exposes: `POST` destructures only `{ name, sourceCategory, targetCategory }` (`:33`) and `PUT` the
  same three (`:65-68`), so **no client can create or change a `group`-scoped type** — accept `scope` on both,
  validated against the enum, with a 400 and no write for anything else.
  Files: new `client/src/api/relationshipTypes.js`, new `client/src/components/RelationshipTypeSettings.vue`,
  `client/src/components/RelationshipsSection.vue`, `client/src/components/WikiLayout.vue`,
  `server/src/routes/relationshipTypes.js`, new `client/src/components/RelationshipTypeSettings.test.js`, new
  `client/src/components/RelationshipsSection.test.js`, new `server/tests/http/relationshipTypes.test.js`,
  `docs/api.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: `POST` accepting `scope: 'group'` and storing it; a scope
  outside the enum refused 400 with nothing written; `PUT` moving a type's scope; the existing exact-name 409 and
  the `warning` unchanged; and another workspace's type still 404 on `PUT` and `DELETE`. `cd client && yarn test
  --run` with cases for: a group-label input offering only `group`-scoped names and a member input only
  `member`-scoped ones; a label that matches nothing submitted as typed; the settings rows adding, renaming and
  deleting; a refused write leaving the row and saying why; and no write control for a viewer. `cd client && yarn
  build`.
  Out of scope: narrowing suggestions by the pair's `sourceCategory`/`targetCategory` (the fields exist and the
  filter is its own item); a rename cascading onto the labels already stored on groups and members, which needs
  the audit vocabulary relationship writes do not have (KOL-149's own out-of-scope records why); inverse-name
  pairs and directionality; and the generator's prompt, which already reads this collection.
- [x] **(KOL-158) Entity types have four verbs, a rename cascade, and no screen** (routine 2026-11-27, b523f65)
  Phase 6's headline — user-defined entity types per workspace, the change `docs/roadmap.md` calls the one that
  "unblocks every vertical" — is finished on the server and unreachable in a browser. `/entity-types` lists with a
  `?q=` fuzzy filter (`server/src/routes/entityTypes.js:263`), creates with an exact-name 409 and a near-duplicate
  `warning` that still creates (`:284`), updates name, icon, colour and order with KOL-151's per-entity `ChangeLog`
  cascade behind it (`:325`), and deletes with a 409 while anything names the type plus a second 409 that keeps a
  workspace's last type (`:425`). `client/src/api/entityTypes.js` exports exactly one function — `getEntityTypes`
  (`:21`) — and `useEntityTypes` reads it once per mount (`client/src/components/WikiLayout.vue:1507`). So a
  workspace's vocabulary is whatever its template seeded, and a user who wants a vertical of their own, which is
  the entire reason the hardcoded enum was dropped, can neither add a type, rename one, recolour a pill, reorder
  them, nor remove one nothing uses. The only client that can change a type today is an MCP connector.
  Build: the three missing verbs in `client/src/api/entityTypes.js`, and an `EntityTypeSettings.vue` beside
  `TagSettings.vue` in the settings panel — rows of name, icon, colour swatch and order, an add form, inline
  rename, delete — with every refusal shown where it happened rather than swallowed (KOL-150's rule): the in-use
  409 names the entities still holding the type, the last-type 409 says why, and the create `warning` reads as a
  warning beside a row that *was* created. Gated on `canWrite` (`WikiLayout.vue:820`). Plus the two frames the
  screen needs and the routes do not send: create and delete broadcast nothing, where a rename emits
  `entity-type:updated` (`broadcastTypeRenamed`, `server/src/routes/entityTypes.js:239`, called only from `:407`),
  so a type added or removed in another tab leaves exactly the stale-pill failure KOL-151 closed for renames. Add
  `entity-type:created` and `entity-type:deleted` on the same terms — workspace-scoped, writer excluded — and the
  handlers beside `applyEntityTypeUpdate` (`client/src/composables/useEntityTypes.js:83`).
  Files: `client/src/api/entityTypes.js`, new `client/src/components/EntityTypeSettings.vue`,
  `client/src/components/WikiLayout.vue`, `client/src/composables/useEntityTypes.js`,
  `client/src/composables/useEvents.js`, `server/src/routes/entityTypes.js`, new
  `client/src/components/EntityTypeSettings.test.js`, `client/src/composables/useEntityTypes.test.js`,
  `client/src/composables/useEvents.test.js`, `server/tests/http/entityTypes.test.js`, `docs/api.md` (the
  `/entity-types` table and the `/events` frame list), the Decision Log.
  Verify: `cd server && yarn test` with cases for: a create emitting one `entity-type:created` and a delete one
  `entity-type:deleted`, both workspace-scoped and excluding the writing client; no frame at all from a refused
  write (409 duplicate name, 409 in use, 409 last type); and the rename frame unchanged. `cd client && yarn test
  --run` with cases for: the list in `order` then name; an add posting the trimmed name and appending the row; a
  rename refused 409 leaving the old name on screen with the server's sentence beside it; a delete refused while
  in use naming the count; the near-duplicate `warning` rendered as a warning, not an error; the two frames adding
  and removing a row with no refetch; and no write control for a viewer. `cd client && yarn build`.
  Out of scope: a field schema per type (the roadmap keeps it as "an optional light field-schema later");
  reassigning entities when a type is deleted (the 409 stands); drag-to-reorder, since the `order` number is
  editable; icon artwork; and the `?q=` filter, which a registry this size does not need.
- [x] **(KOL-155) Backlog audit: file new candidates under Proposed** (routine 2026-11-25, d665234)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-157) The in-place reload does not actually preserve zoom/pan/layout, and leaves d3-zoom inconsistent.** (routine 2026-11-25, b8b1fe8)
  Found by the grader of KOL-149 (medium, client/src/components/GraphView.vue:195). The in-place
  reload does not actually preserve zoom/pan/layout, and leaves d3-zoom inconsistent. `initGraph`
  runs `svg.selectAll('*').remove()` and rebuilds a fresh `<g>` with no transform, while d3-zoom's
  `defaultTransform` (`this.__zoom || identity`, d3-zoom/src/zoom.js:30,74) keeps the previous
  gesture state on the same `<svg>` element across the new `svg.call(zoom)`. So after any
  `group:*` frame the drawing snaps back to identity, yet the zoom behaviour still believes the
  old transform, and the viewer's next wheel/drag jumps by the stale delta. Node positions are
  also re-copied from `nodeData` without x/y, so the force layout restarts from scratch. The
  component docs (GraphView.vue:422-428, 521-528), WikiLayout.vue:1736, docs/architecture.md and
  the Decision Log all state that the reload keeps "the zoom, the pan and the force layout the
  viewer is reading" — only the non-remount part of that is true.
- [x] **(KOL-156) Inline block and header editors close and discard the user's typed input on a refused write.** (routine 2026-11-25, 29e4181)
  Found by the grader of KOL-150 (medium, client/src/components/blocks/TextBlock.vue:78). Inline
  block and header editors close and discard the user's typed input on a refused write. `await
  emit('save', …)` awaits `undefined` (Vue's `emit` returns no handler result), so
  `isEditing.value = false` runs before `onEntityUpdated`'s `await editEntity(...)` settles — same
  pattern at `client/src/components/EntityHeader.vue:498`. After this change a refused block or
  header save (403 NOT_WORKSPACE_EDITOR when the role answered `viewer` after first paint, a 400
  from `blockDataError` on a gallery URL, a 409) raises the new toast, but the
  markdown/title/summary the user typed is already gone and the block reverts to the stored
  content. Pre-existing, and the item's "leaves the editor open with the user's input intact"
  holds only for the new-entity panel; the new tests cover only that panel, so nothing pins the
  block/header case.
- [x] **(KOL-154) A role change that changes nothing answers 200 with a role read before the write** (routine 2026-11-25, 2d0dc5d)
  KOL-134 and KOL-141 moved the last-owner floor into the write filter precisely so no membership answer comes
  from a read-derived branch. One branch is left: `PATCH /workspace/members/:userId` short-circuits on
  `member.role === role` and returns `res.json({ userId, role })` without writing anything
  (`server/src/routes/workspace.js:376-379`), where `member` comes from this request's own `membersOf()` read
  (`:367`). Two owners, one browser demoting a member to `editor` while another promotes the same member to
  `owner`: the promoting request reads `owner`, takes the shortcut, writes nothing, and answers
  `200 {role: 'owner'}` — the client is told the promotion succeeded and the member is an editor. No invariant is
  breached, since nothing is written, but on a product where the answer is what the UI shows, a 200 that reports a
  state the database does not hold is a lie with a stale read behind it, and it is the exact shape KOL-141 set out
  to remove.
  Build: make the no-op path a write like any other — one `updateOne` whose filter names the workspace, the member
  and the role it must still have, with the floor filter applied as KOL-141 left it, answering from what the write
  matched rather than from the read. A filter that matches nothing means the member's role moved under the
  request: answer the role as it now stands (a re-read, which is the only honest answer) rather than echoing the
  request. Keep the response shape and the 400/404 refusals exactly as they are, so no client changes, and keep
  the light-tier line that says a request changed nothing — with the source of the role it reports.
  Files: `server/src/routes/workspace.js`, `server/tests/http/invites.test.js` or
  `server/tests/lib/ownerFloor.test.js` (whichever file owns the member-role cases), `docs/api.md` (the
  `PATCH /workspace/members/:userId` contract for the unchanged-role case), the Decision Log.
  Verify: `cd server && yarn test` with cases for: a PATCH to the role a member already has answering 200 with that
  role and writing nothing extra; a PATCH racing a concurrent change — the role swapped between the read and the
  write, driven by stubbing or by writing directly in the test — answering the role the database actually holds
  rather than the one asked for; the owner floor still refusing the demotion of a last owner, including through
  this path; and the 400 `INVALID_ROLE` and both 404s unchanged. Then `node --check src/index.js`.
  `cd client && yarn test --run` and `cd client && yarn build` unchanged — no client file is touched.
  Out of scope: `DELETE /workspace/members/:userId`, whose read-derived branch KOL-134 already addressed;
  optimistic concurrency (an `If-Match`/version token on a membership) as a general mechanism; and any change to
  the role vocabulary or the floor itself.
- [x] **(KOL-153) `source` is the one field in an MCP refusal record that is still as long as the caller likes** (routine 2026-11-25, f60a506)
  KOL-146 capped every caller-chosen field in `mcpLogRecord` and its module header now promises a refusal line is
  "these plus a few hundred characters of this module's own, however large the request was"
  (`server/src/lib/mcpFailure.js:54-61`). It is not: `source` is passed through verbatim (`:239`) while `rpc`,
  `tool` and `requestId` are clipped against `MCP_RECORD_LIMITS` (`:143-150`), and `source` is built from caller
  text at two call sites. `routes/mcp.js:760` interpolates `req.body.method` into it — the same value `rpc` clips
  to 64 — on the `session_missing` path, so a ~100 kB `method` writes a ~100 kB log line; and the bridge's
  `toolFailure` (`routes/bridge.js:228-234`) puts free-string tool arguments in it (`:271`, `:274`, `:443`, `:526`,
  all `z.string()` with no `max`). On a deployed box both paths sit behind a bearer, so the unauthenticated hole
  KOL-146 targeted is genuinely closed; in the dev/open gate configuration (`MCP_TOKEN` unset, non-production,
  which is the configuration the gate's own Decision Log entry blesses) `session_missing` is reachable with no
  credential and the record is unbounded again. Latent beside it: `...extra` spreads *after* `rpc`, `tool` and
  `requestId` (`:240`), so a future call site that passes one of those keys in `extra` silently replaces the capped
  value with an uncapped one — no live bug today, since every caller passes literals and counts.
  Build: a `source` limit in `MCP_RECORD_LIMITS` (generous — `source` is a sentence, not an identifier — and clipped
  with the same `…(+N)` marker, so an operator can tell a value this module shortened from one that arrived short),
  and `...extra` spread *before* the capped fields so a key collision cannot uncap one. The cap belongs in
  `mcpLogRecord` where the record is built, not at the call sites, which is the rule the module header already
  states.
  Files: `server/src/lib/mcpFailure.js`, `server/tests/unit/mcpFailure.test.js`.
  Verify: `cd server && yarn test` with cases for: a 100 kB `source` producing a record bounded by the limit and
  carrying the `…(+N)` marker with the right count; a short `source` passing through byte-identical; `extra`
  carrying `rpc`/`tool`/`requestId` no longer overriding the capped field; and the existing caps unchanged.
  Then `node --check src/index.js`. `cd client && yarn build` and `cd client && yarn test --run` unchanged — no
  client file is touched.
  Out of scope: `z.string().max()` on the bridge's tool arguments (the arguments are the bridge's contract, and
  capping the record is what bounds the log); the JSON-RPC error body, which still echoes the caller's `id`
  verbatim on purpose; and any change to which requests are refused.
- [x] **(KOL-152) The workspace's open questions have a paged API and no screen** (routine 2026-11-25, f2023a6)
  `GET /open-questions` answers the whole workspace's questions newest-first, with `?status=open|resolved` and a
  bare-id cursor (`server/src/routes/openQuestions.js:85`, KOL-092), and `client/src/api/openQuestions.js` wraps it
  as `getOpenQuestionPage` (`:64`) with `QUESTION_PAGE_SIZE` — and **nothing in the client calls it**: grep
  `getOpenQuestionPage` across `client/src` and the only hit is its own definition. Questions are reachable one
  entity at a time, through the list inside `EntityHeader.vue`, which renders the `open_questions` that arrive
  populated on `GET /entities/:id`. So the product's answer to "what is still unanswered in here" is to open every
  entity in turn, and the Decision Log's note from KOL-104 — "the workspace-wide view and its paging stay
  unclaimed" (`kol_emet_spec.md`) — has been true since the route was paged. On a graph an agent maintains, the
  list of what the graph does not know yet is a first-class view, not a per-entity footnote.
  Build a workspace-wide question panel, opened from the sidebar and from a binding registered in the existing
  `useKeyboardShortcuts` map so the `?` cheatsheet picks it up for free: rows of question text, status and the
  entities each is attached to, paged with `getOpenQuestionPage` exactly as the sidebar pages entities, filtered by
  status on the server rather than in the browser, each row opening its entity through the existing `openEntry`.
  Resolve and reopen in place with `setOpenQuestionStatus`, which already exists, gated by the write role, and live
  through the `question:*` frames KOL-116 already broadcasts, so a question answered in another tab moves here
  without a refetch. A workspace with no questions reads as an empty state, not an empty list.
  Files: new `client/src/components/OpenQuestionPanel.vue`, `client/src/components/WikiLayout.vue`,
  `client/src/components/EntitySidebar.vue`, new `client/src/components/OpenQuestionPanel.test.js`,
  `client/src/components/WikiLayout.test.js`, `docs/api.md`, `docs/wishlist.md`, the Decision Log (the KOL-104
  entry's unclaimed half).
  Verify: `cd client && yarn test --run` with cases for: a first page rendered from `getOpenQuestionPage` and a
  second appended at the end of the list with no row repeated or dropped across the boundary; the status filter
  re-querying the server rather than filtering the page already in the browser; a `question:updated` frame moving a
  row with no refetch and a `question:deleted` removing it; a row click opening that entity's panel; the empty
  state; and no resolve control for a viewer. `cd client && yarn build`; `cd server && yarn test` unchanged — the
  route is already covered by `tests/http/openQuestionList.test.js`.
  Out of scope: the `Open Questions` *entity category* and any reconciliation between the two; creating a question
  from this panel (every question is attached to at least one entity, so it needs an entity picker); editing
  question text here; a question's own history; and any sort other than the newest-first the route answers.
- [x] **(KOL-151) A renamed entity type rewrites every entity in the workspace, with no audit row and no frame** (routine 2026-11-25, 8a342cf)
  `relabel()` (`server/src/routes/entityTypes.js:96-106`) answers a rename with three unbounded `updateMany`s —
  `Entity.category`, then `RelationshipType.sourceCategory` and `targetCategory` — and writes nothing else. No
  `ChangeLog` entry, so the largest single write the product can make to a workspace's entities leaves no trail
  and nothing to roll back, and `GET /entities/:id/history` shows each rewritten entity as untouched. No broadcast
  either, so the new name never reaches another client: `useEntityTypes` loads once ("WikiLayout loads it when it
  mounts; nothing else fetches", `client/src/composables/useEntityTypes.js:9`), so the other tab goes on rendering
  the old pill and filtering on a category name no entity has any more — the pill matches nothing and the sidebar
  silently empties. The browser sends `X-SSE-Client-Id` on the write (`client/src/api/entityTypes.js:8`) and
  nothing reads it. KOL-053 settled the shape for the same problem on the same documents: the tag
  rename/merge/delete cascade writes one `ChangeLog` entry and one `entity:updated` per entity through `logEach`
  (`server/src/routes/tags.js:97-116`), awaited so the response is sent only once the trail exists, and bounds the
  batch at `MAX_AFFECTED = 200` with a 413 past it (`:53`, `:75-81`).
  Build the same three parts for a type rename: a bounded cascade (413 naming the count and the limit, so an
  unbounded `updateMany` can never be the answer), one `ChangeLog` row per moved entity through the existing
  `logUpdate`, and the frames that follow from it — the per-entity `entity:updated` the logger already emits, plus
  one `entity-type:updated` frame so a listening tab can refresh its pills, filters and pickers without refetching
  the workspace. Relationship-type ends keep moving as they do today (they have no history of their own), and the
  rename stays ordered rather than transactional, as the route's header already records.
  Files: `server/src/routes/entityTypes.js`, `client/src/composables/useEntityTypes.js`,
  `client/src/composables/useEvents.js`, `client/src/components/WikiLayout.vue`,
  `server/tests/http/entityTypes.test.js`, `client/src/composables/useEvents.test.js`, `docs/api.md` (the
  `/entity-types` rename contract and the `/events` frame list), `docs/data-model.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: a rename writing one `ChangeLog` entry per moved entity, each
  pairing the old category with the new; the entry readable through `GET /entities/:id/history` with a snapshot
  that rolls the category back; a rename over the cap refused 413 with the type and every entity unchanged; one
  `entity:updated` frame per entity plus one `entity-type:updated`, all workspace-scoped and excluding the writer;
  a rename that moves no entity still renaming the type and emitting the type frame alone; and a case-only rename
  (which the route already treats as a rename) cascading like any other. `cd client && yarn test --run` with a
  case for a tab refreshing its types on the frame. `cd client && yarn build`.
  Out of scope: a `changeType` of its own for the cascade (it is an `updated` per entity, which is what rollback
  already understands); history for the `EntityType` and `RelationshipType` documents themselves; colour and icon
  edits, which move no entity; deleting an in-use type, still refused 409; and the same stale-name failure when an
  old draft item is applied, which the Decision Log deliberately leaves alone.
- [x] **(KOL-150) A viewer sees every write control, and a refused write disappears without a word** (routine 2026-11-23, 998c602)
  Two halves of one failure, both reachable in the shipped product since collaborator invites (KOL-124) made a
  non-owner member possible.
  First, nothing in the client reads the role it already holds. `requireWriteRole`
  (`server/src/middleware/workspace.js:320`) refuses every unsafe method from a `viewer` with
  `403 NOT_WORKSPACE_EDITOR`, and its own comment calls that "the same refusal the client already branches on" —
  the client does not. `canWrite` is a prop defaulting to `true` (`client/src/components/EntityDetail.vue:153`,
  `EntityHeader.vue:226`) and the only caller that ever passes it is the read-only snapshot panel
  (`WikiLayout.vue:58`); `workspace.role` is read for exactly two owner-only controls (`:135`, `:217`). So a viewer
  is shown Edit, Delete, `+ New` (`EntitySidebar.vue:8`), the block editor, the open-question form and every
  relationship control, and discovers what they may do by clicking.
  Second, when a write is refused the refusal is swallowed. `onEntitySaved`, `onEntityUpdated` and
  `onEntityDeleted` (`WikiLayout.vue:1414`, `:1420`, `:1424`) `await` the API with no `catch`, while
  `api/entities.js:15-27` deliberately throws an error carrying the status and the parsed body — so a 403, a 400
  from `blockDataError` (a gallery row whose URL has no scheme is the reproducible one), a 409 or a 413 becomes an
  unhandled promise rejection: `EntityEditor`'s `finally` clears `isSaving` (`:461`), the panel stays open, and
  nothing on screen says the save did not happen. The surface for saying it already exists — `useToasts` is what
  `composables/useFilters.js:214` uses to report a failed search while keeping the rows it has.
  Build: derive `canWrite` once in `WikiLayout` from `workspace.role` (hierarchical, so an editor and an owner
  pass; `viewer` false; unknown-while-loading stays permissive, because a blank panel on a slow `GET /workspace`
  is a worse failure than a 403) and pass it to the components that already take the prop plus the sidebar's `+ New`
  and `RelationshipsSection`; and give the three write handlers a `catch` that raises one toast naming what the
  server said, leaves the editor open with the user's input intact, and logs at light tier with the status and
  which write was refused.
  Files: `client/src/components/WikiLayout.vue`, `client/src/components/EntitySidebar.vue`,
  `client/src/components/RelationshipsSection.vue`, `client/src/components/WikiLayout.test.js`,
  `client/src/components/EntityDetail.test.js`, `client/src/components/EntityHeader.test.js`,
  `client/src/components/EntitySidebar.test.js`, `docs/api.md` (the client half of `NOT_WORKSPACE_EDITOR`), the
  Decision Log.
  Verify: `cd client && yarn test --run` with cases for: a `viewer` workspace rendering no Edit, Delete or `+ New`
  control while an `editor` and an `owner` render all three; the controls present while the role is still unknown
  rather than a dead panel; a 403 on save raising a toast that names the refusal and leaving the editor open with
  its fields; a 400 whose body carries `error` showing that message rather than "400 Bad Request"; a failed delete
  leaving the panel open instead of closing it; and a successful save still closing the panel and opening the new
  entity. `cd client && yarn build`; `cd server && yarn test` unchanged — no server file is touched.
  Out of scope: role-gating the settings panels (tags, entity types, import, export — each has its own role story
  and its own refusals); the server's codes and copy; a retry affordance on the toast; and client-side URL
  validation that would stop the gallery 400 before it is sent, which is a different item.
- [x] **(KOL-149) Relationship-group writes reach no other tab: `/relationship-groups` broadcasts nothing** (routine 2026-11-23, c58a8a1)
  KOL-116 found this exact hole in `/open-questions` and closed it; the sibling collection still has it.
  `server/src/routes/relationshipGroups.js` has nine write routes — create (`:204`), relabel (`:242`), add members
  (`:260`), reorder (`:305`), relabel a member (`:336`), remove a member (`:359`), add and remove a subgroup
  (`:393`, `:426`) and delete a group (`:469`) — and the file imports neither `broadcaster` nor `changeLogger`, so
  nothing it writes reaches another client. The browser has sent `X-SSE-Client-Id` on every one of those requests
  since KOL-104 (`client/src/api/relationshipGroups.js:8`), and the header is inert because no frame ever carries
  an exclusion. What the other viewer sees: `RelationshipsSection.vue` refetches only the tab that wrote
  (`emit('refresh')`, `:442`–`:707`) and `GraphView.vue` builds its nodes and edges once on mount (`:401-403`), so
  a group created, relabelled, reordered or deleted elsewhere leaves every other tab drawing edges that no longer
  exist — the one view whose entire content is relationships is the one view that never updates.
  Build `server/src/lib/relationshipEvents.js` as the changeLogger's equivalent for groups, modelled on
  `lib/questionEvents.js`, which is the same shape minus the audit row. Three frames mirroring the entity
  vocabulary — `group:created`, `group:updated`, `group:deleted` — each carrying the group as a panel renders it
  (`_id`, `label`, populated `members`) plus `entityIds`: **always plain string ids**, the flattened set of entity
  members reachable through the group including nested subgroups, which is what lets a listening tab decide
  whether the entity it is showing is affected without a refetch. One `group:updated` for every write that changes
  a group's own row (membership, order, label, subgroups), so there is one vocabulary and not nine. Every emit is
  workspace-scoped through `broadcast` (which delivers to nobody rather than everybody when a caller forgets) and
  excludes the writing client. Tiered logging, `RELATIONSHIP_SSE_LOG_LEVEL` default light, saying for every frame
  which write asked for it and which client was excluded — a frame that is never sent and a frame sent to nobody
  are indistinguishable from the other tab, which just goes on showing a stale edge.
  Client: the three `onFrame` handlers beside the `question:*` ones (`client/src/composables/useEvents.js:254-259`),
  `WikiLayout` refetching the open entity when a frame names it, and `GraphView` reloading without remounting.
  Files: new `server/src/lib/relationshipEvents.js`, `server/src/routes/relationshipGroups.js`,
  `client/src/composables/useEvents.js`, `client/src/components/WikiLayout.vue`,
  `client/src/components/GraphView.vue`, new `server/tests/http/relationshipEvents.test.js`,
  `client/src/composables/useEvents.test.js`, `client/src/components/GraphView.test.js`, `docs/api.md` (the
  `/events` frame list), `docs/architecture.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: each of the nine writes emitting exactly one frame of the right
  name; `entityIds` flattening a subgroup's members and never carrying a populated document; a frame delivered to
  a second client in the same workspace and to nobody in another one; the writer excluded by the
  `X-SSE-Client-Id` it echoed; and a group delete still naming the entities it held, so a listener knows what to
  refresh. `cd client && yarn test --run` with cases for the three handlers and for a graph reload on a frame.
  `cd client && yarn build`.
  Out of scope: a `ChangeLog` trail and rollback for relationship writes — that needs a `changeType` vocabulary
  the model does not have and is its own item, exactly as `questionEvents.js` records for questions;
  `Last-Event-ID` resumption; relationship-*type* writes; and any change to what `GET /relationship-groups`
  returns.
- [x] **(KOL-147) Backlog audit: file new candidates under Proposed** (routine 2026-11-21, c662efc)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-133) Delete a workspace: the one tenancy verb the product has never had** (needs KOL-132) (routine 2026-11-20, 113bbbe)
  `docs/roadmap.md:111` names it among what is still open after invites — "deleting a workspace, seat billing and
  per-plan limits" — and it is the only one of the three that needs neither a credential nor a price.
  `workspacesRouter` has `GET /workspaces` (`server/src/routes/workspace.js:436`), `POST /workspaces/:id/select`
  (:474) and `POST /workspaces` (:579), and no delete — so a workspace made by a mis-click, the wrong template or an
  abandoned import is permanent: it counts against `WORKSPACE_MAX_PER_OWNER` forever and nothing can remove what is
  inside it short of deleting the whole account.
  Build: `DELETE /workspaces/:id`, owner-only and hard, reusing the deletion machinery rather than copying it.
  `WORKSPACE_SCOPED_MODELS` (`server/src/lib/accountDeleter.js:86`) is already every collection carrying a
  `workspaceId` and is already asserted complete by `accountDeleter.test.js`, so the sweep is that list plus the
  `Workspace` row: lift `deleteScopedContent` (`accountDeleter.js:128`) to an exported helper both callers share and
  leave `deleteAccount`'s two-pass shape alone. Three refusals, each with its own code, in the style of `LAST_OWNER`:
  a member who is not an owner **of that workspace** (the role comes from the named workspace's own `members` array,
  not from `resolveWorkspace`, since the id is a parameter here); a well-formed id the caller is not a member of →
  404 and never 403, the rule `POST /:id/select` already follows (:466-470) so the API cannot be used to learn that
  another tenant's workspace exists; and the caller's last one → 409 `LAST_WORKSPACE`, because `resolveWorkspace`
  answers 403 "No workspace for this user" to an account with no membership
  (`server/src/middleware/workspace.js:238-240`) and deleting the last one would lock its owner out of the product.
  Two things only the deletion can do: close the SSE streams watching that workspace — `broadcaster.js` has
  `closeStreamsForSession` and `closeStreamsForUser` (:196,236) and nothing keyed by workspace, while every client row
  already stores one (:136) — and leave `session.workspaceId` untouched, because `resolveWorkspace` documents the
  fallback for exactly this case ("revoked, or the workspace deleted", `middleware/workspace.js:203-209`) and
  `POST /:id/select` is its one writer.
  One decision to make and record: `docs/generator-v1-plan.md` says hard deletion of a `Draft` "belongs only to an
  account-deletion path", and the Decision Log settled that account deletion hard-deletes them. This is a third path
  over the same rows. Read it as the same promise — an owner removing their own data — and write that sentence into
  the Decision Log rather than leaving the two documents to disagree.
  Files: `server/src/routes/workspace.js`, `server/src/lib/accountDeleter.js`, `server/src/lib/broadcaster.js`,
  `client/src/api/workspace.js`, `client/src/components/WikiLayout.vue`, a new
  `server/tests/http/workspaceDelete.test.js`, `server/tests/lib/accountDeleter.test.js`,
  `client/src/components/WikiLayout.test.js`, `docs/api.md`, `docs/data-model.md`, `docs/roadmap.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: an owner deleting a second workspace takes its entities, drafts,
  changelog rows and pending invites with it and leaves the first untouched; an editor is refused and the workspace
  survives; a well-formed id in another tenant is 404 and writes nothing; the caller's only workspace is 409
  `LAST_WORKSPACE`; a collaborator's membership goes with the workspace while their own workspaces stay; an open
  `/events` stream on the deleted workspace is closed with a named reason; and a session whose selection was the
  deleted workspace resolves the fallback on its next request instead of 403. `cd client && yarn test --run`;
  `cd client && yarn build`.
  Out of scope: soft delete or an undo window (the `ChangeLog` TTL cannot carry one — KOL-019), transferring a
  workspace to another owner, a member leaving one of their own accord, seat billing and per-plan limits, and any
  change to `DELETE /auth/account`. It waits on KOL-132 because delete-then-create resets a workspace's AI
  allowance, and until the grant question is settled `WORKSPACE_MAX_PER_OWNER` is the only thing bounding how many
  grants one account can mint — a delete route turns that ceiling into a loop.
- [x] **(KOL-132) Every created workspace gets a fresh full AI allowance: Workspace.create sets no aiBudget, so the…** (routine 2026-11-20, c357800)
  Found by the grader of KOL-123 (medium, server/src/lib/workspaceSeeder.js:214). Every created
  workspace gets a fresh full AI allowance: `Workspace.create` sets no `aiBudget`, so the schema
  default `grantedMicros = AI_TRIAL_GRANT_MICROS` ($3.50) applies and `usageMeter.js` meters per
  workspaceId. Before this change only `POST /auth/register` (IP-capped by KOL-050/081) could mint
  a grant; now any logged-in user can mint up to `WORKSPACE_MAX_PER_OWNER` (10) of them with cheap
  `template: null` creates — ~10x the intended paid-provider spend per account. The cap's
  rationale in the route and the Decision Log weighs only the DB cost of a seed, and neither the
  route nor `createWorkspace()` zeroes or shares the grant.
- [x] **(KOL-139) A go.mod's Service title is the last path segment with no handling of Go's semantic import versio…** (routine 2026-11-19, 2e6cca3)
  Found by the grader of KOL-126 (medium, server/src/lib/producers/packageManifest.js:223). A
  go.mod's Service title is the last path segment with no handling of Go's semantic import
  versioning: `module github.com/acme/ledger-feed/v2` (the normal spelling for any Go module at
  major version ≥ 2, and the very form the fixture's own dependencies use — `pgx/v5`,
  `go-redis/v9`) is titled "v2". Worse, titles are the dedup key: importing two different v2+ Go
  modules into one workspace makes the second an `exact-normalized-title` update of the first,
  merging two unrelated services into one entity. Only the module itself is affected —
  dependencies keep their full path as the title — and the unit/HTTP fixtures use a v1 path, so no
  test covers it.
- [x] **(KOL-140) Dropping an entity update discards that item's own evidence span, so the client's source-coverage…** (routine 2026-11-19, b1ab0c0)
  Found by the grader of KOL-127 (medium, server/src/lib/draftTarget.js:150). Dropping an entity
  update discards that item's own evidence span, so the client's source-coverage pane
  (client/src/lib/sourceCoverage.js) reports the dropped item's quoted passage as text the
  generator never read. pruneAgainstTargets re-points dependents (relationship members, entry_ids,
  dependsOn) but nothing preserves the dropped item's own located quote; on the item's central
  workflow — re-generating over the same notes, where every matched entity is dropped — the pane
  will claim large parts of the notes were unused, which is exactly the false claim the module's
  own comment says the drop must not produce and the behaviour the item's verify list required ('a
  dropped item does not blank the source span it was located in').
- [x] **(KOL-141) The floor filter is still applied conditionally on a stale read: demotingAnOwner/removingAnOwner…** (routine 2026-11-18, e3c71a4)
  Found by the grader of KOL-134 (medium, server/src/routes/workspace.js:344). The floor filter is
  still applied conditionally on a stale read: `demotingAnOwner`/`removingAnOwner` (lines 344,
  411) come from the request's own `membersOf()` read, so when a member read as `editor` is
  concurrently promoted to `owner` while the other owner is concurrently demoted, the in-flight
  PATCH (or DELETE) runs with no `anotherOwnerThan` in its filter, matches, and lands — leaving
  the workspace with zero owners, the exact permanent state the item exists to prevent. Applying
  the filter whenever the target role is not `owner` (and unconditionally on removal) closes it;
  the write-level invariant is only as strong as the read-derived branch in front of it.
- [x] **(KOL-148) data: withEditableData(type, { ...BLOCK_DEFAULTS[type] }) shallow-copies BLOCK_DEFAULTS.gallery,…** (routine 2026-11-18, 6d0714d)
  Found by the grader of KOL-142 (medium, client/src/components/EntityEditor.vue:397). `data:
  withEditableData(type, { ...BLOCK_DEFAULTS[type] })` shallow-copies `BLOCK_DEFAULTS.gallery`, so
  every gallery block created in one editor instance shares the *same* `images` array object (the
  spread copies the reference, and `withEditableData` leaves it alone because `Array.isArray` is
  already true). Add two gallery blocks to one entity, click "+ Add image" in the second and type
  a URL: the row appears in the first gallery too, and the save writes identical images into both
  blocks. The hydration path at line 260 has the same aliasing — `{ ...b.data }` keeps
  `props.initial.blocks[i].data.images`, so editing rows mutates the caller's object (the draft
  item in the draft-review screen) even if the user cancels. Both tests pass only because each
  exercises a single gallery block.
- [x] **(KOL-146) An unauthenticated caller chooses what the deployed log says, 100KB at a time** (routine 2026-11-18, 2cb93eb)
  Found by the grader of KOL-047. `mcpLogRecord` (`server/src/lib/mcpFailure.js:152-171`) writes three
  caller-controlled values into every refusal record with no cap: `requestId` is `body.id` verbatim through
  `rpcView` (`:136-147`), and `caller.ua` / `caller.client` are the `user-agent` header and
  `params.clientInfo.name`/`version` (`callerView`, `:121-130`). `shortSession` truncates the session id (`:114`)
  and nothing truncates these. The record goes out at the `light` tier — the tier a deployment actually runs — and on
  `/mcp` the bearer gate refuses *with* it (`server/src/routes/mcp.js:83-95`), before any credential has been
  accepted; `/bridge/mcp` has the same shape. The app parses bodies with `express.json()` at its default ~100KB
  (`server/src/app.js:80`), so an unauthenticated `POST /mcp` carrying `{"id": "<~100KB of chosen text>"}` writes
  that text into the log on every request, where the old 401 path printed one fixed line. `body.id` need not be a
  string either: an object or an array is stringified into the record whole, so the module header's "one line,
  parseable" promise is the caller's to break.
  Build: cap all three where the record is built, not at its call sites. `requestId` keeps a string or a number up to
  a short ceiling and becomes a type name otherwise — a JSON-RPC id is an id, and one too long to be an id has
  earned no more of the log than that; `ua` and `client` truncate to their own ceilings. Every truncation is marked
  in the record (an explicit marker, the way `shortSession` already appends one) so an operator can tell a value
  that was cut from one the caller sent short. `mcpFailure.js` has no test of its own today; this adds its first.
  Files: `server/src/lib/mcpFailure.js`, a new `server/tests/unit/mcpFailure.test.js`,
  `server/tests/http/mcp.test.js` and `server/tests/http/bridge.test.js` for one end-to-end each,
  `docs/architecture.md` (the refusal-record paragraph).
  Verify: `cd server && yarn test` with cases for: a 100,000-character `id` producing a record under a stated size
  with its marker; a short id unchanged; an object and an array `id` recorded as a type name; a long `user-agent`
  and a long `clientInfo.name` truncated; the record still parsing as one JSON line in every case; the JSON-RPC
  *response* body unchanged, since the cap is on the record and not on what the client is answered; and an
  unauthenticated `POST /mcp` with a long id still answering 401 with the record capped.
  `cd server && node --check src/index.js`.
  Out of scope: a rate limit on refused MCP requests, the `verbose` tier's payload logging (opt-in, and the payload
  is the point of it), log shipping or retention, and the tier the bridge's session-mismatch record is emitted at —
  a separate finding of the same grader.
- [x] **(KOL-145) A build backend vanishes with no reason, and a nested TOML is a 500 where a 400 is promised** (routine 2026-11-17, e49e0b1)
  Two findings of the KOL-126 grader in the newest producer, both reproduced by calling `parseManifest` — one on the
  suite's own fixture, one on a crafted file.
  First, PEP 621 build requirements are dropped in silence. `readPyproject`
  (`server/src/lib/producers/packageManifest.js:849-930`) reads `project.dependencies`, Poetry's table, Poetry's
  groups and `project.optional-dependencies`, and never looks at `[build-system].requires` — while the exactly
  analogous Cargo `[build-dependencies]` is reported and counted (`:1014-1021`). The producer's own rule is that
  what it does not propose is dropped *with a reason*, "so a reviewer who expected to see `jest` can find out where
  it went". Run against `server/tests/fixtures/manifest-pyproject.toml`, which declares `requires = ["hatchling"]`,
  the result carries two drop reasons — the `dev` and `docs` extras — and no mention of `hatchling` anywhere, and
  `dropped` does not count it.
  Second, the hand-written TOML reader recurses once per nested array or inline table with no depth bound
  (`readValue`, `:664-695`), so a file `detectFamily` accepts as TOML — `[package]`, a `name`, then `x = ` followed
  by 20,000 `[` — overflows the stack. The resulting `RangeError` is not a `ManifestParseError`, so
  `fileProducerRoute`'s catch falls through to `next(err)` (`server/src/routes/drafts.js:461-465`) and an
  authenticated caller gets a 500 where the route promises a 400 naming the line, for a file well inside
  `MAX_MANIFEST_CHARS` (60,000). The stack unwinds, so this is a wrong answer rather than a dead process — which is
  also why no test noticed.
  Build: read `[build-system].requires` as a drop with a reason in the same voice as the Cargo one (a build backend
  is not part of what the module runs), counted in `dropped`. Bound the reader's nesting with a named constant and a
  `fail()` at the offending offset, so an over-nested file gets the 400-with-a-line the route documents; the depth a
  real manifest needs is a handful, so a low ceiling costs nothing.
  Files: `server/src/lib/producers/packageManifest.js`, `server/tests/unit/packageManifest.test.js`,
  `server/tests/http/manifestDraft.test.js`, `docs/api.md` (the `/drafts/manifest` drop rules).
  Verify: `cd server && yarn test` with cases for: the committed pyproject fixture naming `hatchling` in a drop
  reason and counting it, its other reasons unchanged; a pyproject with no `[build-system]` adding no reason; a
  Poetry project's own `[build-system]` (every Poetry project has one) reported the same way; nesting past the
  ceiling raising `ManifestParseError` with a line, and `POST /drafts/manifest` answering 400 for that file rather
  than 500; a legitimately nested value — an inline table inside an array, as a Cargo dependency is written — still
  parsing; and the other three families' fixture output unchanged. `cd server && node --check src/index.js`.
  Out of scope: PEP 735 `[dependency-groups]` and `[tool.uv]`, proposing a build backend as an entity rather than as
  a drop reason, replacing the hand-written TOML reader or taking a dependency on one, and `MAX_MANIFEST_CHARS`.
- [x] **(KOL-144) A namespace-qualified title and a hyphenated name share one dedup key, so a real object is dropped** (routine 2026-11-17, 1f9183f)
  The third residual of KOL-118, found by its grader and reproduced against the current tree. `titleFor`
  (`server/src/lib/producers/kubernetes.js:326-328`) qualifies a name appearing in two namespaces as
  `name.namespace`, and `normalizeTitle` (`server/src/lib/similarity.js:79-86`) strips every non-word character
  before anything is compared — so `cache.prod` and `cache-prod` both normalize to `cacheprod`. Two consequences,
  both observed by running the producer. Within one file, a stream holding `cache` in `prod`, `cache` in `team-b` and
  an unrelated workload named `cache-prod` proposes `cache.prod` and `cache.team-b` and drops the third with the
  reason `duplicate entity "cache-prod" within the same file`: a real object in the stream discarded as a copy of a
  title the producer itself invented. And against the workspace, the same stream with an existing entity titled
  `cache-prod` on the roster proposes `cache.prod` as an `op: 'update'` of it, `matchedBy:
  'exact-normalized-title'` — an update aimed at an unrelated entity, the one dedup outcome a reviewer is least
  likely to question, because the item reads as a routine re-import.
  Build: qualify with a form no Kubernetes name can collide with. A `metadata.name` is an RFC 1123 label — lower-case
  letters, digits and `-` — so it can never contain a space, and `cache (prod)` normalizes to `cache prod`, which no
  legal name can reach, while `cache.prod`, `cache_prod` and `cache-prod` all collapse together. Change `titleFor`
  alone: `normalizeTitle` is the dedup key for every producer and for the generator, and widening it to keep
  separators would move the matching of every workspace, which this item does not touch. The titles of unresolved
  external hosts stay verbatim — `cache.prod` as an External Dependency title is the user's own text, not a qualifier
  this producer added — and the `Namespace` attribute block stays as it is.
  Files: `server/src/lib/producers/kubernetes.js`, `server/tests/unit/kubernetes.test.js` (existing cases assert the
  `cache.prod` / `cache.team-b` titles and the edge endpoints built from them),
  `server/tests/http/kubernetesDraft.test.js` if it names one, `docs/api.md` (the `/drafts/kubernetes` title rule).
  Verify: `cd server && yarn test` with cases for: the three-workload stream above proposing three entities and
  dropping none; the qualified title not matching a roster `cache-prod`, so the import proposes a create; a
  single-namespace file still titling its objects bare; the `Namespace` attribute still naming the namespace; an
  unresolved `redis://cache.prod:6379` still titling its External Dependency `cache.prod`; and edges naming their
  endpoints by the new title. `cd server && node --check src/index.js`.
  Out of scope: `normalizeTitle` itself and the dedup contract it defines, the title format of the other four
  producers, re-titling anything already imported, and the `PRODUCER_VERSION` question — decide it in the PR.
- [x] **(KOL-143) Two namespaces, one ConfigMap: env resolution still crosses a boundary Kubernetes never would** (routine 2026-11-17, c27028f)
  Two residuals of KOL-118 ("in a cluster a name is not unique"), both found by its grader and both reproduced
  against the current tree by calling `parseKubernetes` directly.
  First, `configMaps` is keyed by bare `metadata.name` (`server/src/lib/producers/kubernetes.js:343,371`) while every
  other identity in that file is a `(name, namespace)` pair — so two same-named ConfigMaps in one stream overwrite
  each other and the last document silently wins. A stream with `app-env` in `prod`
  (`CACHE_URL: redis://prod-cache:6379`), the same name in `staging` (`redis://staging-cache:6379`) and a Deployment
  `api` in `prod` whose `envFrom.configMapRef` names `app-env` proposes `Calls: api → staging-cache`: an edge built
  out of env that is not in that pod, from a ConfigMap `api` cannot read (`envEntries`, `:756-759`). A `configMapRef`
  carries no namespace field in Kubernetes precisely because it always means the pod's own namespace, so the lookup
  has exactly one correct answer and this one takes the other.
  Second, `readIn`'s `perNamespace.size === 1` fallback (`:847`) resolves a BARE host across a namespace boundary:
  `api` in `prod` with `redis://cache:6379` gets `Calls: api → cache` when the only `cache` is in `infra`, which
  `cache.prod.svc.cluster.local` would never reach. The justifying comment ("so a file whose manifests are vague
  about namespaces still resolves the way it always did") does not describe what it does — a single-namespace file is
  already answered by the preceding `perNamespace.has(readerNamespace)` branch (`:844`), so the fallback fires only
  when reader and target are in different namespaces — and it contradicts the ≥2-candidate case beside it, which
  refuses and reports its candidates.
  Build: key `configMaps` by name *and* namespace, and look one up with the reading workload's namespace, dropping an
  `envFrom` whose ConfigMap is not in that namespace with a reason naming both. For the host, the lenient
  one-candidate read stays on the cluster-suffix path alone — `postgres.prod.svc.cluster.local` says in-cluster and
  may name a namespace no document in the file declares, which is the case that comment was written for — while a
  bare host resolves only within the reader's own namespace. Both skips are drop reasons, not silence.
  Files: `server/src/lib/producers/kubernetes.js`, `server/tests/unit/kubernetes.test.js`,
  `server/tests/fixtures/kubernetes.yaml` only if a case needs it, `docs/api.md` (the `/drafts/kubernetes` contract).
  Verify: `cd server && yarn test` with cases for: the two `app-env` ConfigMaps above giving `api` the `prod` values
  and no edge to `staging-cache`; a workload whose `envFrom` names a ConfigMap that exists only in another namespace
  getting a drop reason and no edge; a bare `redis://cache:6379` read from `prod` with the only `cache` in `infra`
  proposing no edge; the same host still resolving when `cache` is in `prod`; `redis://cache.infra.svc.cluster.local`
  read from `prod` still resolving to the `infra` one; and the committed fixture's output unchanged.
  `cd server && node --check src/index.js`.
  Out of scope: `envFrom.secretRef` (a Secret names no host, and the redactor owns it), cross-namespace Services,
  `NetworkPolicy`, and a `PRODUCER_VERSION` bump — say in the PR whether a resolution fix is one.
- [x] **(KOL-142) The one block type anything can write and nothing can show: a gallery holds image URLs** (routine 2026-11-16, eed2d43)
  `gallery` has been in `BLOCK_TYPES` (`server/src/models/Entity.js:6`) since the block migration, and every write
  path takes it: `validateBlocks` checks the type, a numeric `order` and that `data` is an object, and nothing about
  its shape (`server/src/routes/entities.js:40-48`, mirrored in `server/src/lib/draftApplier.js:50-60` and
  `server/src/lib/graphImporter.js:330`), `GET /export` round-trips it, and the MCP tools declare
  `data: z.record(z.unknown())` (`server/src/routes/mcp.js:100-105`) — so the Claude.ai connector can write one too.
  The editor offers "Gallery" in its block menu and seeds `{ images: [] }`
  (`client/src/components/EntityEditor.vue:166,173`). What a reader gets is the whole of `GalleryBlock.vue`: a dashed
  box reading "Image hosting coming soon." A gallery block can therefore be created, generated, exported and
  re-imported today and never be seen by anyone — the one place in the product where a write is accepted and has no
  reader at all. It is the open half of roadmap Phase 5 and of the `docs/wishlist.md` gallery line.
  Build the half that needs no storage credential and no bill: a gallery holds images the user already has somewhere.
  `data.images` becomes `[{ url, caption }]` — `url` required, `http:`/`https:` only (parsed with `new URL`, never
  matched with a regex), length-capped; `caption` optional and capped; the array capped per block. Validate it in a
  `blockDataError(block)` exported beside `BLOCK_TYPES` in `models/Entity.js` and called from the three validators
  that already exist, rather than merging them: Generator v1's refusal to extract shared write helpers out of the
  write path stands, and this adds a leaf to it instead. `GalleryBlock.vue` renders the images with their captions,
  `loading="lazy"`, a caption-derived `alt`, and `referrerpolicy="no-referrer"` — a wiki must not tell a third-party
  host which workspace is reading it. An image that fails to load says so and names its host instead of leaving a
  broken glyph, because a URL someone pasted can die. The editor's gallery case becomes add/remove rows of URL +
  caption, and an empty gallery reads as an empty block instead of a promise.
  Files: `server/src/models/Entity.js`, `server/src/routes/entities.js`, `server/src/lib/draftApplier.js`,
  `server/src/lib/graphImporter.js`, `client/src/components/blocks/GalleryBlock.vue`,
  `client/src/components/EntityEditor.vue`, a new `server/tests/http/galleryBlock.test.js`, a new
  `client/src/components/blocks/GalleryBlock.test.js`, `client/src/components/EntityEditor.test.js`,
  `docs/data-model.md` (the block shapes), `docs/wishlist.md`, `docs/roadmap.md` (the Phase 5 line), the Decision Log.
  Verify: `cd server && yarn test` with cases for: a gallery of two `{url, caption}` images accepted by
  `POST /entities` and read back unchanged; a `javascript:` and a `data:` url refused with a message naming the
  block; a non-array `images` refused; a legacy `{ images: [] }` block still accepted on update, so no existing
  entity becomes unsaveable; the same refusals applying to `POST /import` and to a generated item the applier writes,
  so no path is a side door; and an entity exported and re-imported keeping its images.
  `cd client && yarn test --run` with cases for: images rendered with their captions and `referrerpolicy`; a failed
  load showing the per-image message; an empty gallery showing the empty state and not "coming soon"; and the editor
  adding and removing a row. `cd client && yarn build`.
  Out of scope: uploads and hosting of any kind (that is the half needing a storage credential), image proxying or
  caching, drag-to-reorder inside a gallery, a lightbox, and any CSP change — name the `img-src` consequence in the
  PR rather than shipping a header.
- [x] **(KOL-137) A refused Accept reports itself in another group, and a test claims a guard it never exercises** (routine 2026-11-15, df0250d)
  Two client findings from the graders of KOL-124 and KOL-123, in the same component and its test file.
  `acceptMyInvite` and `declineMyInvite` write their refusal into `collabError`
  (`client/src/components/WikiLayout.vue:1073,1087`), which is rendered in exactly one place: inside the Collaborators
  group (:297). The buttons that produce it are in "Invitations for you" (:218-226), the group above, which has no
  error line of its own — and both handlers reload in `finally` (:1076,1090), so a failed Accept (a 404 because the
  workspace was deleted meanwhile) prints its message in a different group further down the panel while the row it
  was about vanishes, since the group is `v-if="myInvites.length"`. Every other group in that panel says its refusal
  next to the control that caused it, which is the stated contract.
  `WikiLayout.test.js:644-651`, titled "sends nothing without a name, and nothing twice", submits once: it asserts the
  blank-name refusal and the disabled button and never submits twice, so the `workspaceCreating` re-entry guard
  (`WikiLayout.vue:871,874`) is unasserted under a title that claims it (grader of KOL-123, low).
  Build: an `inviteError` ref beside `collabError`, rendered inside the invitations group, written by the two
  handlers that live there and cleared on success — and the group kept mounted while it has a message to show, so a
  reload that empties `myInvites` cannot take the explanation with it. Then give the test the second submit it
  claims: fire submit twice without awaiting the first and assert `createWorkspace` was called once.
  Files: `client/src/components/WikiLayout.vue`, `client/src/components/WikiLayout.test.js`.
  Verify: `cd client && yarn test --run` with cases for: a rejected `acceptInvite` rendering its message inside the
  invitations group and not in the Collaborators group; the same for `declineInvite`; the message surviving a reload
  that returns no invites; a successful accept clearing it and leaving no empty group behind; and the double submit
  calling `createWorkspace` exactly once. `cd client && yarn build`.
  Out of scope: the server's refusal codes and `collaboratorMessage`'s copy, the toast a successful accept raises,
  and any rework of the settings panel's layout.
- [x] **(KOL-138) Backlog audit: file new candidates under Proposed** [not-before: 2026-11-11] (routine 2026-11-14, 4dc2029)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-136) Two table-level SQL declarations the schema producer reads as something they are not** (routine 2026-11-07, c158d1e)
  Both found by the graders of the sql-schema items, and both reproduced against the current tree by running
  `parseSqlSchema` directly.
  First, an index whose unquoted name is a type word invents a column (`server/src/lib/producers/sqlSchema.js:366-373`,
  grader of KOL-130). `CONSTRAINT_SHAPES` (:384-397) routes `FULLTEXT`, `SPATIAL`, `KEY` and `INDEX` through
  `looksLikeIndex`, which refuses a name `isTypeWord` matches — the only thing telling `KEY idx_user (user_id)` from a
  column called `key VARCHAR(50)`. For `CREATE TABLE t (body text, FULLTEXT KEY text (body));` the index name *is* a
  type word, the shape returns false, the fallback to the table-constraint reading never runs, and `readColumn`
  proposes the attribute `FULLTEXT` = `KEY text (body)` on the Data Store — a column the table does not have. Narrow
  in practice (mysqldump backtick-quotes index names, and a quoted ident bypasses `isTypeWord`) but hand-written DDL
  hits it, and before the type-word guard the declaration was merely skipped rather than misread.
  Second, a trailing ALTER marks a key on a table in another schema (:733, grader of KOL-131). Pass 2 resolves the
  ALTER's *own* table with `resolveTable`, whose second reading — "a reference with a schema the file does not
  declare, falling back to the one table of that name there is" (:698-706) — was written for a foreign key's
  *referenced* name, where SQL is that lenient. It is not lenient about the target of an ALTER. So
  `CREATE TABLE public.users (id integer NOT NULL, email text);` plus
  `ALTER TABLE ONLY archive.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);` marks `public.users.id` as
  `PRIMARY KEY` — a key the file never declares on that table, and the opposite of what the pass-2 comment
  (:728-731) and `docs/api.md` both promise, that a constraint naming an undeclared table is passed over in silence.
  The existing test covers only the case where both namesakes exist.
  Build: for the first, fall through to the table-constraint reading instead of returning false when the keyword is
  `FULLTEXT` or `SPATIAL` — both are reserved index keywords in every dialect read here and can never be a column
  name, unlike bare `KEY` and `INDEX`, which is what the guard was written for. For the second, resolve an ALTER's own
  table exactly: `schema.name` when the file declares it, a bare name when it is unique in the file, nothing
  otherwise — the lenient fallback stays on the referenced side of a foreign key, where it belongs.
  Files: `server/src/lib/producers/sqlSchema.js`, `server/tests/unit/sqlSchema.test.js`,
  `server/tests/fixtures/schema.sql` only if a case needs it, `docs/api.md`.
  Verify: `cd server && yarn test` with cases for: `FULLTEXT KEY text (body)` and `SPATIAL KEY geom (geom)` producing
  no attribute for the index and leaving the real columns intact; a column genuinely named `key` or `index` still
  read as a column (the regression the type-word guard exists to prevent); an ALTER naming `archive.users` where only
  `public.users` is declared marking nothing; the same ALTER unqualified still resolving to the one `users` there is;
  a foreign key's referenced name keeping the lenient fallback; and the committed fixture's output unchanged.
  `cd server && node --check src/index.js`.
  Out of scope: new dialects, index entities of their own, `CREATE INDEX` statements outside a table body, and a
  `PRODUCER_VERSION` bump — decide whether a parse fix that moves output is one and say which in the PR, rather than
  bumping it silently.
- [x] **(KOL-135) The only path that creates an invite is the one path ownerGuard cannot see** (routine 2026-11-07, 688b190)
  Found by the grader of KOL-124 (low, `server/src/routes/workspace.js:241`).
  `ownerGuard` hooks `post('save')` and `post('insertMany')` and nothing else
  (`server/src/lib/ownerGuard.js:107-117`), on a documented argument that covers every other write: "An update to an
  existing document cannot bring back one that was deleted" (:35-38). But `POST /workspace/invites` creates with
  `findOneAndUpdate({ upsert: true })` (`routes/workspace.js:242-247`) — deliberately, so a re-invite is one row and
  not two — and an upsert is precisely the update that can bring one back. So the write-then-check promise that
  `models/WorkspaceInvite.js:70-73` and `docs/data-model.md` both make for `WorkspaceInvite` holds for no production
  write at all, and the race test passes anyway because it drives `create` and `insertMany`
  (`server/tests/lib/accountDeleter.test.js:368,388-390`), the two shapes no route uses. An invite upserted between
  `deleteAccount`'s content pass and its final sweep therefore survives, pointing at a deleted workspace, and
  `GET /invites` shows it to the invitee with a null workspace name until an accept 404s and drops it.
  Build: give the plugin the hook rather than the route a workaround — it is a schema plugin exactly because "it only
  works if the check runs on every insert, whichever code path does it" (`ownerGuard.js:31-33`). In
  `post('findOneAndUpdate')` the query is `this`, so `this.getOptions().upsert` says whether an insert was possible;
  the route passes `new: false`, so the hook cannot read the row from the result and must resolve it itself
  (`this.model.findOne(this.getFilter())`) before handing it to the existing `discardIfOwnerGone` unchanged. A
  non-upsert `findOneAndUpdate` must stay unchecked, or every update in the codebase grows an owner lookup. Then make
  the late-write race test drive each model's real write shape, so a guard the production path bypasses fails.
  Files: `server/src/lib/ownerGuard.js`, `server/src/models/WorkspaceInvite.js` (the comment that claims the guard),
  `server/tests/lib/accountDeleter.test.js`, a new `server/tests/unit/ownerGuard.test.js` (there is none today),
  `docs/data-model.md`.
  Verify: `cd server && yarn test` with cases for: an invite upserted after its workspace is deleted deleting itself
  and rejecting with `OwnerGoneError`; a re-invite in a live workspace still answering 200 with one row; a plain
  non-upsert `findOneAndUpdate` on an existing row running no owner lookup; a doc with a null `workspaceId` still
  passing unchecked; and every existing `create`/`insertMany` case unchanged. `cd server && node --check src/index.js`.
  Out of scope: `updateMany` and `bulkWrite` upserts — no route uses one, so say so in the comment instead of
  guarding a path that does not exist; the two-pass ordering in `accountDeleter` itself; and invite expiry, which
  `models/WorkspaceInvite.js` argues against on purpose.
- [x] **(KOL-134) Two owners, two demotions, zero owners: the last-owner floor is read-then-write** (routine 2026-11-07, 7dbbca7)
  Found by the grader of KOL-124 (low, `server/src/routes/workspace.js:348`).
  `PATCH /workspace/members/:userId` reads the members array with `membersOf()` (:330), counts owners with
  `ownersOf()` (:349), and then writes with a separate `Workspace.updateOne` (:359). With two owners, two concurrent
  demotions each read two owners, each pass `ownersOf(workspace).length <= 1`, and both writes land — leaving a
  workspace with no owner at all. `DELETE /workspace/members/:userId` has the same three steps (:378,389,397). The
  resulting state is permanent: a role change and an invite are both `requireWorkspaceRole('owner')`, so nothing in
  the product can create an owner in a workspace that has none, and that workspace can never again be renamed,
  invited into or managed. The floor's own comment (:347-348) says why it exists; it just is not where the write is.
  Build: make the invariant part of the write instead of a check in front of it. The `updateOne` filter re-asserts
  what the read asserted — that this workspace still holds an owner who is not this member — with `$expr` over a
  `$filter`/`$size` of `members`, so a `matchedCount` of 0 **is** the 409 `LAST_OWNER` and the second of two racing
  demotions is the one refused. Same filter for the removal path. `ownerIdAfter` (:205) may keep reading the
  pre-write array, since the write can no longer be the one that empties the role, but a run that leaves `ownerId`
  pointing at a demoted owner must be asserted against rather than assumed away.
  Files: `server/src/routes/workspace.js`, `server/tests/http/workspace.test.js` (or `invites.test.js`, wherever the
  existing `LAST_OWNER` cases live), `docs/api.md` if the refusal's wording moves.
  Verify: `cd server && yarn test` — a test that performs both reads before either write, then runs the two guarded
  updates in order, and asserts the first matched one document, the second matched none, and the workspace still has
  exactly one owner. No sleeps and no real concurrency: both reads happening before both writes *is* the race, and
  that is expressible directly. Plus the existing single-owner refusals, the ordinary two-owner demotion, and the
  same pair of cases for removal. `cd server && node --check src/index.js`.
  Out of scope: a transaction or a replica-set session — `MongoMemoryServer.create()` runs standalone in these tests
  (`server/tests/helpers/db.js:58`), so a fix that needs one cannot be verified here; the owner count on
  `POST /auth/register` and `POST /workspaces`, which each write their single owner in one insert; and any change to
  what `LAST_OWNER` means to a client.
- [x] **(KOL-128) An account deletion cannot reach a connector's stream, and three places say it can** (routine 2026-11-07, 780fc1a)
  `closeStreamsForUser` returns 0 for a null id and matches on `client.userId`
  (`server/src/lib/broadcaster.js:237,244`), while `GET /events` records `userId` and `sessionId` from the same
  `bySession` flag — both or neither (`server/src/routes/events.js:22-27`). A `BEARER_TOKEN` stream therefore carries
  `userId: null` and is never matched at all. Three places say otherwise: the docstring at `broadcaster.js:226-228` ("A
  client with no session id — the `BEARER_TOKEN` path — is never the spared one: `null` matching `null` would silently
  keep a connector's stream open on an account deletion"), the Decision Log's KOL-112 entry, which repeats the
  sentence, and the test `a stream with no session id is closed, spared session or not`
  (`server/tests/unit/broadcaster.test.js:744-757`), which connects `{ userId: 'u1', sessionId: null }` — a combination
  no production path can create — and presents it as covering the connector path. Found by the grader of KOL-112 (low,
  `server/tests/unit/broadcaster.test.js:745`).
  The guard itself is right and stays: `null` must never read as "this is the session that asked". What is wrong is the
  claim, and behind it a small real gap — nothing ends a connector's stream when the account whose workspace it watches
  is deleted. Being workspace-scoped it receives nothing afterwards, but it holds a socket and one of that tenant's
  capped stream slots (KOL-062) until the client hangs up.
  Build, in this order: give the test a fixture the code can actually see (a session-authenticated stream that is not
  the spared one) and a rationale that matches it; correct the docstring and the Decision Log sentence to say what is
  true — a bearer stream is not matched by the user-keyed closer at all; then either record a resolved `userId` on a
  bearer stream in `routes/events.js` so the existing closer reaches it (the comment there explains why `sessionId` must
  stay null, since the keep-alive sweep would drop the stream as "session gone"; `userId` carries no such problem), or
  say in the same docstring that nothing closes it and why that is acceptable. The first is a few lines and leaves the
  three corrected sentences describing a path that exists, so prefer it and record the choice.
  Files: `server/src/lib/broadcaster.js`, `server/src/routes/events.js`, `server/tests/unit/broadcaster.test.js`,
  `server/tests/http/sessionRevocation.test.js`, `kol_emet_spec.md` (the KOL-112 entry).
  Verify: `cd server && yarn test` — the corrected sparing case runs red against a `closeStreamsForUser` that reads
  `null` as the spared session, and a new case pins what happens to a bearer-authenticated stream on an account
  deletion. `cd server && node --check src/index.js`.
  Out of scope: closing a bearer stream on `POST /auth/sessions/revoke-all` (that route is about sessions, and a
  connector holds none), the session-store limit the Decision Log already records, and any change to the
  `session-ended` contract.
- [x] **(KOL-127) A generated update stacks a block the entity already has, and an item proposing nothing is still a decision** (routine 2026-11-06, f114b51)
  The applier appends and never overwrites (`server/src/lib/draftApplier.js:9,144-147`), so a proposed block the target
  already carries becomes a second copy of it. The file-producer path defends against exactly that: after the parse,
  `POST /drafts/*` loads `blocks` for the matched targets alone and runs `pruneKnownBlocks`
  (`server/src/routes/drafts.js:374-379`, `lib/producers/dockerCompose.js:66-94`). **The braindump path has no such
  pass.** `lib/generator.js:177` builds its roster as `.select('_id title updatedAt')`, `normalizeDraft` turns the
  model's body into one text block and marks the item `op: 'update'` on an exact normalized-title match
  (`lib/draftNormalizer.js:324-339`), and nothing compares it with what the entity holds — so generating twice over the
  same notes, or over a superset of them (add a paragraph, re-generate — the workflow the overlay invites), appends a
  byte-identical text block to every entity it matched.
  The second half is true of both paths and is what makes the first worth fixing properly: after pruning an item can be
  left proposing **nothing** — no blocks, no tag the entity lacks, and a summary the applier will not write over
  (`draftApplier.js:122-124,147`) — and it is still queued as a decision, unflagged, so `POST /drafts/:id/decide-clean`
  accepts it (`routes/drafts.js:662`) and `applyEntityUpdate` writes a `ChangeLog` row whose `changes` diff is empty
  (`lib/changeLogger.js:68-81`). The review queue and the `Draft` corpus — which the Decision Log calls the training
  corpus, not a work queue — fill with examples where accept and reject mean the same thing.
  Build: one shared place for the create / update / nothing-left decision, used by the normalizer and the four
  producers, which repeat it five times today (`draftNormalizer.js:289,329-339`, `dockerCompose.js:243,416-423`,
  `openApi.js:484,515-522`, `kubernetes.js:602,634-641`, `sqlSchema.js:678,719-726`). Give the braindump path the same
  enriched-target pass the route already has, move `withoutKnownBlocks` out of `producers/dockerCompose.js` (where its
  three siblings import it from) into `lib/`, and **drop** an update item left proposing nothing, counted in
  `diagnostics.dropReasons` as already in the graph and unchanged. Dropping rather than flagging: a flag makes
  `decide-clean` skip it, which leaves the reviewer the same list to read.
  Files: `server/src/lib/generator.js`, `server/src/lib/draftNormalizer.js`, `server/src/lib/producers/*.js`,
  `server/src/routes/drafts.js`, the draft normalizer and four producer test files,
  `server/tests/lib/draftApplier.test.js`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: a braindump item whose text block the target already holds proposes
  no blocks; an update left with nothing is absent from `items` and named in `dropReasons`; an update still carrying one
  new tag or one new block survives; a dropped item does not blank the source span it was located in
  (`client/src/lib/sourceCoverage.js` derives coverage from the items, so the located quote has to survive the drop);
  and the four producers' existing fixtures unchanged. `cd client && yarn test --run`.
  Out of scope: overwriting or diffing a human's prose (the append-only rule stands), an update op for open questions
  (named as still open in KOL-016), re-generating a draft in place, and drift detection against a connected source.
- [x] **(KOL-126) Fifth vertical-ingestion producer: a package manifest becomes a reviewable Draft** (routine 2026-11-04, 8dcdfd8)
  `docs/roadmap.md:84-93` lists five vertical-ingestion producers and names the repo one as the last unbuilt one after
  docker-compose (KOL-033), OpenAPI (KOL-051), Kubernetes (KOL-089) and SQL schema (KOL-121);
  `server/src/lib/producers/` holds exactly those four. "Point it at your repo" needs a Git credential, which an
  unattended item may not take, so the narrow reading is the part of a repo a person can hand over as a file: its
  **dependency manifest**.
  Build: `server/src/lib/producers/packageManifest.js` and `POST /drafts/manifest`, plugged into `fileProducerRoute`
  (`server/src/routes/drafts.js:330`) exactly as the other four are (:452-517), so the redaction seam, the source hash,
  the re-import block pruning, the entity-type check, the draft row and the log tiers are inherited rather than copied.
  It reads one manifest, choosing the format from the file's own content the way the OpenAPI producer chooses its
  dialect: `package.json`, `pyproject.toml`, `go.mod` or `Cargo.toml`. Output in the Software Architecture template's
  vocabulary (`server/src/config/templates.js:48-52`): one **Service** for the module itself (name, version and runtime
  as attribute blocks, the manifest's own description as a text block), one **External Dependency** per direct runtime
  dependency with its version constraint as an attribute, and a `Depends on` group per edge. Direct dependencies only —
  a lockfile's transitive closure is hundreds of entities and would spend `MAX_ITEMS` (60,
  `lib/draftNormalizer.js:21`) on noise — and dev or test dependencies are dropped with a drop reason rather than
  silently.
  Files: new `server/src/lib/producers/packageManifest.js`, `server/src/routes/drafts.js`,
  `server/src/models/Draft.js:117` (the `source.producer` enum), `client/src/components/generator/BraindumpInput.vue`
  (the upload control's accepted kinds), `client/src/api/drafts.js`, a new
  `server/tests/unit/packageManifest.test.js`, the drafts HTTP tests, `docs/roadmap.md`, `docs/api.md`, the Decision Log.
  Verify: `cd server && yarn test` with fixture cases per format: the module becomes one Service; direct dependencies
  become External Dependencies with `Depends on` groups; dev dependencies are dropped with a reason; a manifest that
  parses but names no dependencies is a one-item draft rather than a refusal; an unreadable file is 400 with a line
  number; a re-import of an unchanged manifest proposes no new blocks; and the item cap holds on a manifest with 500
  dependencies. `cd client && yarn test --run`; `cd client && yarn build`.
  Out of scope: anything that reads a Git remote or a checkout (credential), lockfiles and transitive trees, monorepo
  workspace globs, parsing source for call graphs, and license or vulnerability data.
- [x] **(KOL-129) Backlog audit: file new candidates under Proposed** [not-before: 2026-11-02] (routine 2026-11-04, 3a184c2)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-131) readAlterTableForeignKeys mines a trailing ALTER only for FOREIGN KEY, but a real pg_dump --schem…** (routine 2026-11-01, c1bcb83)
  Found by the grader of KOL-121 (medium, server/src/lib/producers/sqlSchema.js:459).
  `readAlterTableForeignKeys` mines a trailing ALTER only for `FOREIGN KEY`, but a real `pg_dump
  --schema-only` emits PRIMARY KEY and UNIQUE the same way (`ALTER TABLE ONLY x ADD CONSTRAINT
  x_pkey PRIMARY KEY (id);`) and never inline — so against the headline input no column ever
  carries a `PRIMARY KEY` or `UNIQUE` marker, contradicting docs/api.md ("valued with its type
  plus `PRIMARY KEY`, `NOT NULL` and `UNIQUE` as declared"). The gap is hidden by the fixture:
  `server/tests/fixtures/schema.sql` is headed "Taken with: pg_dump --schema-only" yet writes its
  keys as inline `CONSTRAINT … PRIMARY KEY (id)` / `UNIQUE (email)`, a form pg_dump does not
  produce, so no test covers the shape the producer is sold on.
- [x] **(KOL-130) A column whose unquoted name is in TABLE_CONSTRAINTS is silently discarded.** (routine 2026-11-01, da11145)
  Found by the grader of KOL-121 (medium, server/src/lib/producers/sqlSchema.js:269). A column
  whose unquoted name is in TABLE_CONSTRAINTS is silently discarded. `looksLikeTableConstraint`
  (:341) returns true for any bare word in that set, and `readTableConstraint` then returns null
  for PERIOD/EXCLUDE/FULLTEXT/SPATIAL, so the `if (!constraint) continue` at :571 drops the
  definition with no drop reason. `CREATE TABLE budgets (id int PRIMARY KEY, period date NOT NULL,
  amount numeric);` proposes a Data Store with only `id` and `amount` — `period` vanishes and the
  reviewer is never told. `KEY`/`INDEX` got a TYPE_WORDS guard for exactly this collision; these
  keywords (none of them reserved in Postgres) did not.
- [x] **(KOL-124) Invite a collaborator: the role system is enforced, but nothing can create a non-owner member** (routine 2026-10-31, 2f79338)
  `Workspace.members` has carried a `role` of `owner | editor | viewer` since KOL-071
  (`server/src/models/Workspace.js:14`), `requireWorkspaceRole`/`requireWriteRole` gate every content write on it
  (`server/src/middleware/workspace.js:245,290`, KOL-103), and Settings already tells a caller "Only an owner can rename
  this workspace. Your role here is …" (`client/src/components/WikiLayout.vue:151`). Nothing can produce such a member:
  registration writes the single owner (`server/src/routes/auth.js:220`) and no route adds, re-roles or removes a
  membership, so `editor` and `viewer` are unreachable on a real deployment and the write floor is exercised only by
  tests. "Invite collaborators to a workspace" is the Phase 8 line in `docs/roadmap.md:106` and in `docs/wishlist.md`.
  The narrow reading, which is the decision this item makes: an invite names an **email address**, and delivers nothing.
  `POST /workspace/invites { email, role }` (owner only) stores a pending invite; the invitee sees it on `GET /invites`,
  matched case-insensitively against their own account email — the identifier registration already keeps unique — and
  `POST /invites/:id/accept` writes the membership while `/decline` drops it. No mail is sent (an outbound mail
  credential is out of scope) and no invite link or token is minted. An invite to an address with no account simply
  waits, and nothing tells the inviter whether that address is registered, which is also the privacy answer.
  Build: a `WorkspaceInvite` model (workspaceId, lowercased email, role, invitedBy, createdAt), the three routes above,
  `PATCH /workspace/members/:userId { role }` and `DELETE /workspace/members/:userId` for an owner, and the two guards
  the data model implies: a workspace always keeps at least one owner (the last one cannot be demoted or removed — the
  mirror of KOL-025's "an account keeps one way in"), and an invite to someone already a member is a 409.
  `lib/accountDeleter.js:154` refuses to delete an account holding a workspace it does not solely own; that refusal
  becomes reachable for the first time here, so it needs a test that proves it still fires.
  Files: new `server/src/models/WorkspaceInvite.js`, `server/src/routes/workspace.js`, `server/src/app.js` (the
  `/invites` mount is not workspace-scoped, like `/workspaces`), `server/src/lib/accountDeleter.js` (invites are
  workspace-scoped data to sweep), `client/src/api/workspace.js`, `client/src/components/WikiLayout.vue`, `docs/api.md`,
  `docs/data-model.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: an owner may invite and an editor or viewer may not; an invitee who
  accepts can then do exactly what their role allows, driven through a real content route rather than read off the
  membership row; one user cannot accept another's invite; the last owner cannot be demoted or removed; a removed member
  loses access on their next request; and account deletion sweeps invites and still refuses a shared workspace.
  `cd client && yarn test --run`; `cd client && yarn build`.
  Out of scope: email delivery and invite links, seat billing, per-entity or per-category permissions, transferring
  ownership outright, and per-user MCP identity (KOL-014) — a shared workspace makes that sharper but does not change it.
- [x] **(KOL-123) A user can create a second workspace, seeded from a template or left empty** (routine 2026-10-31, bac6083)
  `POST /auth/register` (`server/src/routes/auth.js:218`) is the only thing in the product that has ever created a
  `Workspace`, so every account has exactly one for life. Everything around that hole is already built: `GET /workspaces`
  lists the memberships and `POST /workspaces/:id/select` makes one the session's (`server/src/routes/workspace.js:135,158`),
  the switcher in Settings renders only `v-if="workspaces.length > 1"` and its own comment says that is "every account
  until invites land" (`client/src/components/WikiLayout.vue:153-156`), and `seedWorkspace(workspaceId, templateKey)`
  plus the public `GET /templates` are what registration itself calls. A second workspace is also the only thing that
  makes `POST /import` usable: it refuses a non-empty workspace with 409 `WORKSPACE_NOT_EMPTY`
  (`server/src/routes/import.js:61`), and the one workspace an account has was seeded at signup.
  Build: `POST /workspaces` on `workspacesRouter` — `{ name, template }`, `requireAuth` and deliberately no
  `resolveWorkspace` (the caller is not acting in the new workspace yet), owner membership for the creator, `template`
  resolved through `resolveTemplateKey` (`server/src/lib/workspaceSeeder.js:39`) and an unknown one refused as
  registration refuses it (KOL-031), plus `template: null` meaning **seed nothing**, so an import has somewhere to land.
  Name validated by the rule `PATCH /workspace` already uses (`WORKSPACE_NAME_MAX`, 1–80). A cap on how many workspaces
  one account may own, because this is an authenticated create loop on an open-registration product — the signup
  ceiling (KOL-050, KOL-081) is the precedent, and a refusal with its own error code is cheaper than a quota to
  administer. It does NOT select the new workspace: the client calls the existing select route afterwards, so one path
  stays the only writer of that session field. Client: a "New workspace" form in the Settings → Workspace group beside
  the switcher, and the switcher stops hiding itself at a single membership.
  Files: `server/src/routes/workspace.js`, `server/src/routes/auth.js` (extract the create-and-seed pair both callers
  now need), `client/src/api/workspace.js`, `client/src/components/WikiLayout.vue`, a new
  `server/tests/http/workspaceCreate.test.js`, `client/src/components/WikiLayout.test.js`, `docs/api.md`,
  `docs/data-model.md`, the Decision Log.
  Verify: `cd server && yarn test` with cases for: a create seeds the named template and the creator is its owner;
  `template: null` leaves it empty and `POST /import` then accepts it; an unknown template is 400; the cap refuses the
  n+1-th; another user's workspaces stay invisible to `GET /workspaces`; and the new workspace is not the session's
  until selected. `cd client && yarn test --run`; `cd client && yarn build`; `cd server && node --check src/index.js`.
  Out of scope: deleting a workspace (its own item — it would reuse the cascade in `lib/accountDeleter.js` and needs a
  confirmation flow), billing or per-plan limits, invites and membership management (KOL-124), and moving content
  between workspaces.
- [x] **(KOL-122) Backlog audit: file new candidates under Proposed** (routine 2026-10-26, 6453b76)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-121) Fourth vertical-ingestion producer: a SQL schema becomes a reviewable Draft** (routine 2026-10-26, 71ef0b4)
  `docs/roadmap.md` Phase 7 names repo, k8s and DB-schema as the remaining producers; k8s shipped (KOL-089), and of the
  two left the DB-schema one needs no credential — a `.sql` dump is a file the customer already has, and "point it at
  your schema and watch it map your data model" is the promise the compose (KOL-033) and OpenAPI (KOL-051) producers
  already made for their formats. The seam exists: `fileProducerRoute` (`server/src/routes/drafts.js:323`, used at
  :447, :464, :483) takes `{route, producer, producerVersion, parse, ParseError, maxChars, defaultTitle, needs, log}`
  and does tenancy, the character cap, credential redaction, the source fingerprint, the entity-type check and the
  tiered logging once, and `requireWriteRole` is on the mount (`server/src/app.js:199`), so a fourth producer is a
  parser plus a registration.
  Build: `server/src/lib/producers/sqlSchema.js` reading `CREATE TABLE` statements — ANSI plus the Postgres and MySQL
  spellings a real dump contains — into a Data Store entity per table with its columns as `attribute` blocks, and a
  relationship per `REFERENCES`/`FOREIGN KEY` using the relationship type the Software Architecture template already
  names. A statement it cannot read is a drop reason surfaced in the UI, not a refusal of the file, exactly as in the
  other three; a file with no readable `CREATE TABLE` at all is the refusal. Register `POST /drafts/sql` through
  `fileProducerRoute`, and teach `client/src/lib/importFile.js` the `.sql` extension — its three current producers are
  detected by YAML/JSON keys (:86-88), so this is the first one recognised by extension alone.
  Files: new `server/src/lib/producers/sqlSchema.js`, `server/src/routes/drafts.js`, `client/src/lib/importFile.js`,
  `client/src/components/generator/BraindumpInput.vue`, new `server/tests/unit/sqlSchema.test.js`, new
  `server/tests/http/sqlDraft.test.js`, `docs/api.md`.
  Verify: `cd server && yarn test` — unit cases per statement shape (quoted identifiers, inline vs. table-level foreign
  keys, a composite key, an unreadable statement becoming a drop reason) plus an http case that a posted dump becomes a
  draft scoped to the caller's workspace, mirroring `server/tests/http/kubernetesDraft.test.js`;
  `cd server && node --check src/index.js`; `cd client && yarn test --run && yarn build`.
  Out of scope: the repo producer (its own item); reading a live database or an ORM's migrations, which needs a
  credential or a toolchain; indexes, views, triggers and grants; and any model call — this producer is deterministic
  like the other three.
- [x] **(KOL-120) The signup disclosure does not disclose what the settled policy says it must** (routine 2026-10-26, ca06e62)
  Open question 2 of `docs/generator-v1-plan.md`, settled by Daniel 2026-09-05: signup **discloses** that reviewed
  generations may be used to improve the product, with **no opt-out on the free tier**. What the page actually says
  (`client/src/views/LoginView.vue:96-98`) is one sentence about account deletion — "You can delete your account and
  all of its data at any time from Settings." (KOL-021) — and `client/src/views/LoginView.test.js:73-84` pins exactly
  that sentence, so nothing is drifting unnoticed. Meanwhile `Draft` keeps the whole decision record
  (`input`/`proposed`/`accepted`, permanent by design, no TTL) and `server/src/lib/draftExporter.js` exports it as
  training data. The plan's "Remaining work" names this as the one unbuilt half of a decision already taken; for a
  public product with open registration, every account created before it lands agreed to nothing.
  Build: add the agreed disclosure beside the existing sentence in the same `.login-disclosure` block, worded as the
  settled policy restated plainly, and extend the test to pin both sentences (and to keep asserting the block is absent
  in login mode).
  Files: `client/src/views/LoginView.vue`, `client/src/views/LoginView.test.js`, `docs/generator-v1-plan.md` (tick the
  "Signup disclosure copy" line).
  Verify: `cd client && yarn test --run` and `cd client && yarn build`.
  Out of scope: a terms-of-service or privacy page; an opt-out control, or a paid tier that has one — both are pricing
  decisions nobody has made; and any change to what is stored or exported, which is already settled and built.
- [x] **(KOL-119) Second stale-doc sweep: three more lines that say "not built" about shipped work** (routine 2026-10-26, 10cbc68)
  KOL-079 fixed three of these on 2026-10-15 for exactly this reason — a doc that describes shipped work as open is the
  input that makes the next backlog audit file a duplicate — and three more have gone stale since. (1)
  `docs/generator-v1-plan.md` lists the **source-coverage pane** under "Remaining work" and its open question 5 still
  reads "Agreed in scope; **not built**": it shipped 2026-10-23 as KOL-017
  (`client/src/components/generator/SourceCoverage.vue`, `client/src/lib/sourceCoverage.js`, and its test). (2)
  `docs/roadmap.md` Phase 7 says "repo, k8s and DB-schema are **next**": the Kubernetes producer shipped 2026-10-21 as
  KOL-089 (`server/src/lib/producers/kubernetes.js`, `POST /drafts/kubernetes`), leaving repo and DB-schema. (3)
  `docs/wishlist.md` lists "Bulk import endpoint" as open under Data & API: `POST /import` shipped 2026-10-15 as
  KOL-077 (`server/src/routes/import.js`, `server/src/lib/graphImporter.js`).
  Build: mark each shipped line the way these three files already mark their others — a ✅ with the item id and the
  date — and leave the line in place; nothing is deleted, because the goal is an accurate list rather than a shorter
  one. Where a line is only half shipped (Phase 7's producers), say which half is left.
  Files: `docs/generator-v1-plan.md`, `docs/roadmap.md`, `docs/wishlist.md`.
  Verify: `git diff --name-only` names exactly those three files; `cd server && yarn test` and
  `cd client && yarn test --run && yarn build` still green — this is documentation only, so movement in either suite
  means the diff touched more than it should.
  Out of scope: any code change at all (a line that turns out to describe something genuinely unbuilt is left alone and
  becomes its own queue item); deciding whether Phase 5 or Phase 7 is the current one, which both claim today — a
  sequencing call for Daniel; and rewriting either plan's prose.
- [x] **(KOL-118) A two-label env host in a Kubernetes import resolves across namespaces** (routine 2026-10-26, a2d6dab)
  `resolveHost` (`server/src/lib/producers/kubernetes.js:710`) accepts a `name.namespace` host whenever the second label
  is any namespace the file names (:720), but `hostToEntity` is keyed by bare workload name only (:404-405) and
  `workloads` never records which namespace a workload is in. In a multi-namespace stream — `kubectl get all -A -o yaml`,
  the input the producer's own header invites (:15) — `cache.prod` therefore resolves to a workload named `cache` that
  may live in `team-b`, proposing a `Calls` edge to the wrong object instead of an External Dependency;
  two same-named workloads in two namespaces also collide in the map, where the last document silently wins. Found by
  the grader of KOL-111 (low, `server/src/lib/producers/kubernetes.js:720`).
  Build: record each workload's namespace (`default` when it declares none, matching the `namespaces` seed at :248),
  key `hostToEntity` by `name.namespace` as well as by bare `name`, and resolve a two-label host only against the
  workload in that namespace. A bare host that is ambiguous across namespaces resolves to nothing and takes the path
  the file already has for an unreadable reference — a `drop()` reason or an External Dependency, whichever the
  existing convention makes true — rather than guessing one of them.
  Files: `server/src/lib/producers/kubernetes.js`, `server/tests/unit/kubernetes.test.js`, and the
  `POST /drafts/kubernetes` row in `docs/api.md` if the edge classification changes.
  Verify: `cd server && yarn test` with unit cases for: `cache.prod` alongside a `cache` in `team-b` (no Calls edge to
  it), two same-named workloads in two namespaces (both proposed, neither shadowed), a `name.namespace` host that does
  match (still a Calls edge), and the existing `api.stripe.com` case still a Depends-on.
  `cd server && node --check src/index.js`.
  Out of scope: reading `NetworkPolicy` or `Ingress` for cross-namespace intent, modelling namespaces as entities of
  their own (a template decision, not a producer one), and the compose and OpenAPI producers' host resolution.
- [x] **(KOL-117) A concurrent entity update wipes what you were typing in the open-questions section** (routine 2026-10-26, 33d8f67)
  `client/src/components/EntityHeader.vue:260` watches `props.entity?.open_questions` and on every fire clears
  `newQuestion`, `editingId`/`editText`, `confirmingId`, `pendingId` and `addPending`. `WikiLayout.vue:1012` replaces
  `selectedEntity` wholesale on every `entity:updated` frame, and `PUT /entities/:id` populates `open_questions`
  (`server/src/routes/entities.js:310`), so any edit to the same entity by another browser, the chat relay or an MCP
  client re-seeds the section underneath the user: text typed into "Add a question" is discarded, an open inline editor
  closes mid-sentence, and `pendingId`/`addPending` are cleared while that row's own `PUT`/`POST` is still in flight —
  the controls re-enable, a second conflicting write becomes possible, and the first write's late response then appends
  or replaces a row in the freshly re-seeded list. Found by the grader of KOL-104 (low,
  `client/src/components/EntityHeader.vue:218`).
  Build: re-seed the rows from the server as it does now, but keep the state that belongs to the user rather than to the
  server — the add field's text, and the open editor's id and text, dropped only when that row is absent from the
  incoming list — and leave `pendingId`/`addPending` to the write that set them, which already clears them in its own
  `finally` (`commitEdit`, same file). `confirmingId` keeps being cleared: a delete confirmation should not survive the
  row changing underneath it. The component's light tier logs the source of every write already; add one line naming
  what a re-seed kept and what it dropped, since a re-seed that silently keeps state is exactly what a surprised reader
  asks about.
  Files: `client/src/components/EntityHeader.vue`, new `client/src/components/EntityHeader.test.js` — the component has
  no test today, so this is also the first one for the open-questions UI that KOL-104 and KOL-115 built.
  Verify: `cd client && yarn test --run` with cases for: a re-seed during typing keeps the add text; a re-seed whose
  list no longer holds the row being edited closes that editor; a re-seed during an in-flight write leaves that row
  disabled; and the existing seed-on-open behaviour unchanged. `cd client && yarn build`.
  Out of scope: conflict resolution between two edits of the same question (last write wins, as everywhere else in this
  client), the live-sync frames the section still does not receive, and any change to WikiLayout's wholesale
  `selectedEntity` replacement — the panel's other sections depend on it.
- [x] **(KOL-116) Open-question writes reach no other tab: `/open-questions` broadcasts nothing** (routine 2026-10-26, 859c779)
  `server/src/routes/openQuestions.js` imports no broadcaster and calls `broadcast()` nowhere, so the three write
  handlers (POST `/` :132, PUT `/:id` :160, DELETE `/:id` :215) are invisible to every other open client. The entity
  routes get their frames for free from `logCreate`/`logUpdate`/`logDelete` (`server/src/lib/changeLogger.js:59,83,105`)
  and this collection has no ChangeLog at all, so there is nothing to inherit. The browser already assumes otherwise:
  `client/src/api/openQuestions.js:23` sends `X-SSE-Client-Id` on every unsafe method "so the live-sync stream can tell
  this tab's own writes from another's", and that header is inert — a second tab viewing the same entity keeps
  rendering a question that was deleted, renamed or resolved minutes ago. Found by the grader of KOL-104 (low,
  `client/src/api/openQuestions.js:23`). KOL-102 fixed the bulk-write half of live sync and named this one out of scope.
  Build: three frames mirroring the entity vocabulary — `question:created`, `question:updated`, `question:deleted` —
  emitted through `broadcast(name, payload, { workspaceId: req.workspaceId, excludeClientId })`
  (`server/src/lib/broadcaster.js:349`) with `excludeClientId` read as the entity routes read it
  (`req.headers['x-sse-client-id'] ?? null`, `server/src/routes/entities.js:283`). Each payload carries the question row
  and its `entry_ids`, so a listener can tell whether the entity it is showing is affected without a refetch. Emit the
  same frames from the MCP tool, which writes `OpenQuestion.create` directly rather than through this route
  (`server/src/routes/mcp.js:283`, workspace from `mcpWriteWorkspaceId()`, no client to exclude) — a question an agent
  raised appearing in the open tab is the whole point of the feature. Handle them in
  `client/src/composables/useEvents.js` next to `onFrame('entity:updated', …)` (:231) and wire them in
  `client/src/components/WikiLayout.vue` so the open-questions section follows.
  Files: `server/src/routes/openQuestions.js`, `server/src/routes/mcp.js`, `client/src/composables/useEvents.js`,
  `client/src/components/WikiLayout.vue`, `server/tests/http/openQuestions.test.js`,
  `client/src/composables/useEvents.test.js`, `docs/api.md` (the `/open-questions` and `/events` rows).
  Verify: `cd server && yarn test` with a case per write asserting one frame delivered to a second client in the same
  workspace, none to a client in another, and none to the writer's own client id; `cd client && yarn test --run` with a
  `useEvents.test.js` case per frame; `cd server && node --check src/index.js`; `cd client && yarn build`.
  Out of scope: giving open questions a ChangeLog trail or rollback (its own item, and the reason KOL-115 added a
  confirmation rather than an undo); relationship-group writes, which broadcast nothing either and need their own event
  vocabulary; `Last-Event-ID` replay for a client that was disconnected; and any change to the question list's order.
- [x] **(KOL-109) Backlog audit: file new candidates under Proposed** (routine 2026-10-24, 8f86084)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-016) Emit `open_question` items from the generator** (needs KOL-009) (routine 2026-10-24, d63964d)
  The applier and `validateItemPayload` already handle kind `open_question`; `server/src/lib/generatorPrompts.js` and `normalizeDraft`
  (`server/src/lib/draftNormalizer.js`) do not emit it (`docs/generator-v1-plan.md`, Remaining work). Add the prompt section plus a
  raw open-question schema in the normalizer with a fixture-based unit test. Tagged because final verification is a paid run of
  `server/scripts/try-generate.js` against Daniel's allowance.
- [x] **(KOL-047) Bridge error handling, logging and reconnect** (routine 2026-10-24, 11f5fde)
  Filed after the chat side broke: `bridge_poll` returned repeated bare HTTP 400 "missing or invalid
  session ID" while `bridge_send` still worked, then send started failing the same way — the reply
  channel lost valid session context with no retry, no fallback and no visible logging. Three parts.
  (1) Structured server-side logging of every failed bridge request in `server/src/routes/bridge.js`
  and `mcp.js`: one JSON record with tool name, caller, status, and why the session id was rejected —
  never issued, expired, unknown to this process, stateless-server mismatch. (2) Graceful error
  responses instead of bare 400s: a JSON-RPC error body with a machine-readable code and a sentence
  the client can show, so the chat side can tell re-handshake-and-retry from your-token-is-wrong.
  (3) Retry/reconnect on the channel in `orchestrator/lib/bridge.js`, and log each reconnect to
  `bridge.jsonl` so a silent channel is visible afterwards. Note: the box-side client already got
  part of (3) in steadfast-ai commit 4beeedb, and kol-emet e232b8d made `/bridge/mcp` stateless and
  `/mcp` answer unknown sessions with 404 + JSON-RPC -32001; the remaining work is the structured
  logging and the error-body shape across both endpoints.
- [x] **(KOL-115) The ✕ button calls removeQuestion() and issues DELETE /open-questions/:id on a single click with…** (routine 2026-10-23, c4a7155)
  Found by the grader of KOL-104 (medium, client/src/components/EntityHeader.vue:76). The ✕ button
  calls removeQuestion() and issues DELETE /open-questions/:id on a single click with no
  confirmation, and this collection has no ChangeLog trail or rollback (stated in the docs/api.md
  rows added by this same diff), so a mis-click permanently destroys a question; every other
  destructive action in this client confirms first (EntityDetail.vue:284 'Delete "x"? This cannot
  be undone.', RelationshipsSection.vue:449, PasskeySettings inline confirm).
- [x] **(KOL-114) The relay still reads as the connector, not the caller: on the Responses-API path the model's sea…** (routine 2026-10-23, b463033)
  Found by the grader of KOL-113 (medium, server/src/routes/chat.js:203). The relay still reads as
  the connector, not the caller: on the Responses-API path the model's search_entities/get_entity
  run through mcpWorkspaceId(), which resolves Settings.mcpUserId's workspace, so any chat user on
  that path gets answers out of the MCP user's graph rather than their own — a cross-tenant read
  in a multi-tenant deployment. The change closes the write half and documents this in the
  Decision Log as out of scope, but docs/api.md's new POST /chat note says only "tools are
  read-only on both paths" and never warns that the reads are not the caller's workspace.
- [x] **(KOL-017) Source-coverage pane in the draft review UI** (routine 2026-10-23, 1e673ed)
  "Here is the text I did not use": evidence offsets are already stored on draft items; render the uncovered spans of the source
  alongside `client/src/components/generator/DraftReview.vue`. Agreed in scope; needs UI judgement.
  Verify: a Vitest test that a fixture draft with one evidence span marks the remainder as uncovered.
- [x] **(KOL-113) The write floor is bypassable through POST /chat, which this change deliberately leaves ungated o…** (routine 2026-10-22, 0270e6d)
  Found by the grader of KOL-103 (high, server/src/routes/chat.js:208). The write floor is
  bypassable through `POST /chat`, which this change deliberately leaves ungated on the stated
  premise that "asking the assistant a question reads the graph and writes nothing to it"
  (app.js:176-180, docs/api.md, Decision Log). On the Responses-API path (any provider with
  `responsesApi: true` plus `MCP_SERVER_URL` set, app.js-adjacent chat.js:528) the route hands the
  model this deployment's own MCP server via `mcpToolDef()` with `require_approval: 'never'` and
  no `allowed_tools` restriction, authenticated with `MCP_BEARER_TOKEN`. The ten write tools
  therefore run with the role of `Settings.mcpUserId` (normally an owner/editor), not the
  caller's, so a viewer can say "create/rename/delete this entity" in chat and the write lands —
  the same hole the item identified for the direct connector, left open for chat's relay to it,
  and untested by the new MCP group.
- [x] **(KOL-112) Treating session-ended as a permanent stop breaks "Sign out everywhere else": POST /auth/revoke-o…** (routine 2026-10-22, 2e77a7a)
  Found by the grader of KOL-102 (high, client/src/composables/useEvents.js:95). Treating
  `session-ended` as a permanent stop breaks "Sign out everywhere else": `POST
  /auth/revoke-other-sessions` calls `closeStreamsForUser(userId)`, which closes the caller's OWN
  stream with `{ error: 'session-ended' }` (server/src/routes/auth.js:1216, whose comment
  explicitly relies on "the caller's client reconnects within seconds and is accepted, because its
  session was re-stamped above"). The still-signed-in tab now sets `stopped = true`, never
  reconnects, and toasts "you were signed out in another window" — live sync is dead for the rest
  of that tab's life and the message is false.
- [x] **(KOL-111) The host-resolution fallback applies .split('.')[0] unconditionally, not only after a cluster-DNS…** (routine 2026-10-22, fb59979)
  Found by the grader of KOL-089 (medium, server/src/lib/producers/kubernetes.js:483). The
  host-resolution fallback applies `.split('.')[0]` unconditionally, not only after a cluster-DNS
  suffix was stripped, so any external FQDN whose first label happens to match an in-file workload
  or Service name is turned into an internal `Calls` edge instead of an External Dependency — e.g.
  a stream with a Deployment named `api` and `value: https://api.stripe.com/v1` proposes `Calls
  web → api` and never proposes `api.stripe.com` at all.
- [x] **(KOL-110) secretDataPairs only inspects a document's own root for kind: Secret, so a Secret wrapped in a ki…** (routine 2026-10-22, 71dd84d)
  Found by the grader of KOL-089 (high, server/src/lib/producers/redactSecrets.js:343).
  `secretDataPairs` only inspects a document's own root for `kind: Secret`, so a Secret wrapped in
  a `kind: List` document — exactly what `kubectl get secrets -o yaml` emits, a shape the
  producer's own docs advertise as supported input — gets no by-position redaction; its
  `stringData`/`data` values whose keys are not credential words (`POSTGRES_USER: appuser`,
  `legacy.conf: <base64>`) are stored verbatim in `Draft.source.text`, which has no TTL and is
  carried out verbatim by the exporter.
- [x] **(KOL-108) Rule 5's mark is copied by Object.assign, which the comment says it cannot be** (routine 2026-10-21, c29c37b)
  `RAISED_HERE` is a module-private Symbol set by plain assignment in `httpError()`
  (`server/src/middleware/errorHandler.js:163`), and the comment above it (`:132`) states the guarantee the mark exists
  for: nothing can carry it by accident — "not a property copied across by `Object.assign`". `Object.assign` and object
  spread both copy own *enumerable* symbol-keyed properties, so `Object.assign(new Error(msg), marked)` and
  `{ ...marked }` do carry it, and whatever it lands on then publishes its own `status` and `code` as though this
  codebase had chosen them, which is the exact leak rule 5 exists to prevent. Nothing spreads a caught error today, so
  nothing leaks now: the live protection is `JSON.stringify` dropping symbol keys, and that half of the comment is
  true. What is wrong is the invariant a future `Object.assign(new Error('wrapped'), err)` would be written against,
  and the test that claims to prove it (`server/tests/http/errorShape.test.js:730`) builds a fresh unmarked literal
  rather than copying a marked error, so it cannot fail on this. Found by the grader of KOL-101 and never filed. Build:
  make the claim true rather than softening it — set the mark with
  `Object.defineProperty(err, RAISED_HERE, { value: true })`, which is non-enumerable and so copied by neither
  `Object.assign` nor spread, while `classify` reads it exactly as it does now. Then make the test prove the sentence it
  states, by copying a *marked* error both ways. Files: `server/src/middleware/errorHandler.js`,
  `server/tests/http/errorShape.test.js`, and the KOL-101 Decision Log line if it repeats the overstated wording.
  Verify: new cases in `errorShape.test.js` — `classify(Object.assign(new Error("a dependency's own sentence"),
  httpError(503, 'X')))` is unmapped, and so is `classify({ ...httpError(503, 'X') })`;
  `classify(httpError(503, 'X', { fields: ['a'] }))` is still 503 `X` with its `fields`, so the fix cannot have broken
  the rule it protects; the provider-failure table is still unmapped; and the handler's 500-with-ref path is unchanged.
  Falsification: restore the plain assignment and the two new cases fail. `cd server && yarn test` green; nothing else
  changes. Out of scope: `publicMessage` in `server/src/lib/failureNote.js`, which makes the same kind of authorship
  claim with a plain property and deserves the same treatment on its own evidence; any change to rule 5's status and
  code conditions; and the error codes themselves.
- [x] **(KOL-107) An import whose entityTypes holds a non-object is a 500: the docs are built before the checks run** (routine 2026-10-21, ec33339)
  `importGraph` builds `entityTypeDocs` at `server/src/lib/graphImporter.js:472-493` and calls `planIds` at `:507`, so
  the row-shape checks `planIds` performs for `entityTypes` (`:357-365` — `isPlainObject`, then a non-empty `name`) run
  after the loop that has already read `row.name`. A hand-edited document whose `entityTypes` holds `null`, a number, or
  a bare name instead of a row throws a raw `TypeError` at `:475`; `server/src/routes/import.js` hands it to
  `next(err)`, and the caller gets `500 INTERNAL` with a ref instead of the `400 MALFORMED_DOCUMENT` naming the field
  that every other malformed row answers with. Nothing is written, so this is about the response and not the data — but
  the module's promise is both that a refused document wrote nothing *and* that the caller is told which field, and
  KOL-097 added those very checks for this class of input. `relationshipTypeDocs` is built at `:518`, after `planIds`,
  so it is not affected. Found by the grader of KOL-097 and never filed. Build: validate before anything reads a row —
  either call `planIds` ahead of the `entityTypeDocs` loop, or, if the canonical-name map `planIds` takes has to be
  built first, run the `entityTypes` shape checks at the top of that build. The ordering is the whole fix: no new
  refusal code, no new message shape, no change to what a well-formed document imports. Files:
  `server/src/lib/graphImporter.js`, `server/tests/unit/graphImporter.test.js`, `server/tests/http/import.test.js`.
  Verify: a unit case per shape — `entityTypes: [null]`, `[42]`, `["Worlds"]` and `[{}]` each refuse with
  `MALFORMED_DOCUMENT` and a `fields` path naming `entityTypes[0]` or `entityTypes[0].name`, with
  `EntityType.countDocuments` unchanged after each; the same through `POST /import`, which answers 400 and carries no
  `ref`; and the existing round-trip, nested-subgroup and per-collection-cap cases pass unchanged. `cd server && yarn
  test` green; the client is untouched. Out of scope: the other collections, whose rows are already checked before they
  are read; a JSON Schema for the whole export document, which is a different way to do all of this; and merging into a
  non-empty workspace, which KOL-077 deliberately left out.
- [x] **(KOL-106) The error-shape sweeps skip src/lib/producers, the one directory that publishes a caught message** (routine 2026-10-21, ce09da7)
  `server/tests/http/errorShape.test.js` is the guard that no router, middleware or lib hands a caught error's text to a
  caller, and both of its file walks are non-recursive: `writingFiles()` (`:610`) and `sourceFiles()` (`:625`) read
  `src/routes`, `src/middleware` and `src/lib` with a plain `readdirSync` and skip anything that is not a top-level
  `.js`. `src/lib/producers/` is therefore unswept — and it is exactly the code the sweep carves an exception out for,
  since the ParseError gate in the second test exists because a producer's own parse message is the one message a route
  may publish. So `producers/dockerCompose.js` or `producers/openApi.js` could return or store a caught
  `YAMLParseError` or a driver message and both sweeps would stay green; the `names.length >= 30` floor at `:695` cannot
  notice a missing subdirectory either. `parserSourceFiles()` in the same file (`:459`) already walks recursively, so
  this is one loop out of step with its neighbour, and KOL-089 would add a third file to the unswept directory. Found by
  the grader of KOL-100 and never filed. Build: both helpers walk recursively the way `parserSourceFiles()` does, with
  `OUT_OF_SCOPE` and `STORED_EXEMPT` matched on the path relative to `src/` rather than on a bare filename, so an
  exemption cannot silently cover a same-named file in a subdirectory. Then name the producers in the assertion beside
  the existing `draftApplier.js` and `failureNote.js` ones: a floor on a count is what let this through, so the new
  assertion names files instead of counting them. Files: `server/tests/http/errorShape.test.js`, plus whatever the
  newly-swept directory turns out to violate — if a producer does publish or store a caught message, fixing that is part
  of this item rather than a follow-up. Verify: `cd server && yarn test` green with the sweep's own file list including
  `src/lib/producers/dockerCompose.js` and `src/lib/producers/openApi.js`; falsification, as the suite's own header
  style asks — a `res.json({ error: err.message })` added to a producer fails the sweep, and is then reverted; and
  `composeDraft.test.js` and `openApiDraft.test.js` still pass, so the ParseError wording those suites pin is still
  allowed. Out of scope: widening the sweep to `src/config` or `src/models`; the statement-splitting heuristic the sweep
  matches with; the `STORED_EXEMPT` entries, which stay listed and exempt; and the `/chat` carve-out.
- [x] **(KOL-105) The assistant tells every workspace it is a world-building wiki** (routine 2026-10-21, bff791a)
  `buildSystemPrompt` opens with "You are an AI assistant integrated into Kol Emet, a world-building wiki"
  (`server/src/routes/chat.js:54`) and the rest of that prompt talks about lore and invented content. Phase 6 shipped
  user-defined entity types and two templates, so a workspace seeded from Software Architecture
  (`server/src/config/templates.js:209`) holds Services, Data Stores, APIs and Teams — and its assistant is still told
  the subject is a wiki of worlds and warned not to invent lore. KOL-028 fixed the half of this that is data: the tool
  schema's category enum is built per request from `getCategories(req.workspaceId)` (`chat.js:388`). The prose was left,
  and the workspace's own name is not in the prompt either, though `PATCH /workspace` exists to set it. Build: derive
  the domain sentence from the request — the workspace's name and its entity-type names, from the same
  `getCategories(req.workspaceId)` call hoisted above the prompt build at `chat.js:351` and reused by the tool schema,
  so it stays one query. Where a workspace records which template seeded it, the prompt may use that template's own
  `description` (`templates.js:58,209`), which means persisting the key: `POST /auth/register` already receives it
  (`server/src/routes/auth.js:137`) and hands it to `seedWorkspace` (`:233`), and it is thrown away afterwards — store
  it as a nullable `Workspace.template` with no backfill, so a workspace from before this carries null and falls back to
  its type names. The instructions that are true of every domain stay exactly as they are — search before answering,
  never invent, cite names — and only the ones about fiction go. Files: `server/src/routes/chat.js`,
  `server/src/models/Workspace.js`, `server/src/lib/workspaceSeeder.js`, `server/src/routes/auth.js` (the one line that
  passes the key through), and a Decision Log line on the prompt being per-workspace. Verify:
  `server/tests/http/chat.test.js` already points the `steadfast` provider at a fake OpenAI-compatible server that
  records every request body, which is the only place the prompt is observable — add cases there: a workspace seeded as
  Software Architecture gets a system prompt naming its own types and no longer containing "world-building"; a
  worldbuilding workspace still reads as one; a renamed workspace appears under its new name; a workspace with no types
  at all falls back without leaving an empty list in the sentence; and one tenant's prompt never carries another's type
  names. `cd server && yarn test` green; the client is untouched. Out of scope:
  `server/src/lib/generatorPrompts.js`, whose wording is equally worldbuilding-shaped ("an author's rough notes") but
  whose only honest verification is a paid generation run; re-seeding or inferring a template for existing workspaces;
  the `save_memory` and MCP tool descriptions; and a per-workspace prompt a user can edit, which is a product decision
  nobody has made.
- [x] **(KOL-104) Open questions are readable and nothing else: no client can add, answer or resolve one** (routine 2026-10-21, d70e7cc)
  The `OpenQuestion` collection has full CRUD behind `/open-questions` (`server/src/routes/openQuestions.js`), a
  `?status=` filter, back-links maintained on both sides, two MCP tools (`add_open_question`, `list_open_questions`),
  and its own section in `docs/data-model.md`. The client reads them and nothing more:
  `client/src/components/EntityHeader.vue:21` renders `entity.open_questions` as static text, there is no
  `client/src/api/openQuestions.js` at all, and nothing under `client/src` fetches the route — the questions arrive
  already populated on `GET /entities`. So on a public product the "what don't I know yet" half of the data model can
  only be written by a user who has connected an AI client, and a question an agent raised can never be marked answered
  from the UI. The routes have no HTTP test either — there is no `server/tests/http/openQuestions.test.js` — so the
  contract the client would be built against is unpinned. Build: `client/src/api/openQuestions.js` wrapping the four
  routes with the `X-SSE-Client-Id` header the other API modules send (`client/src/api/entities.js:1`); in the entity
  detail panel, beside the list that is already there, an "Add a question" field, inline editing of the text, a
  resolve/reopen toggle that writes `status` and nothing else, and a delete — each rendering what came back rather than
  what was typed; and the badge counting open questions only, so a resolved one stops counting. Tiered
  `localStorage.OPEN_QUESTION_LOG_LEVEL = off | light | normal | verbose` (default light): light names every write with
  the question id, the field that changed and what asked for it, because a status write and a text write are otherwise
  indistinguishable after the fact. Files: `client/src/api/openQuestions.js` (new),
  `client/src/components/EntityHeader.vue`, `client/src/components/EntityDetail.vue`, cases in
  `client/src/components/EntityDetail.test.js` (which already carries open-question fixtures), a new
  `server/tests/http/openQuestions.test.js`, and the `/open-questions` rows in `docs/api.md` where they are thinner than
  the routes. Verify: Vitest with `fetch` stubbed — adding a question posts once with the open entity's id in
  `entry_ids` and renders the response; resolving sends `status: 'resolved'` and no other field; a failed write leaves
  the list as it was and says so rather than showing a question the server refused; the badge counts open only; a delete
  that answers 204 removes exactly one row. Server-side, the new suite covers the four routes end to end: a question
  created against an entity appears on `GET /entities/:id`, `?status=open` excludes a resolved one, another workspace's
  entity id is dropped from `entry_ids` rather than stored, a foreign question id is 404, and a delete removes the
  back-link from the entity. `cd client && yarn test --run && yarn build` and `cd server && yarn test` green. Out of
  scope: a workspace-wide open-question view and its paging, which KOL-092 leaves unclaimed and this item does not
  need; the generator emitting `open_question` items, which is KOL-016; Claude flagging a question as possibly answered
  (`docs/wishlist.md`); attaching one question to several entities from the UI, which the route supports and the panel
  has no shape for; and `requireActor` plus a ChangeLog trail on these writes, which this collection has never had.
- [x] **(KOL-092) Two list routes still answer with the whole workspace** (routine 2026-10-21, 5169b77)
  KOL-061 stopped `GET /entities` shipping every block and KOL-067 gave it keyset pages, but `GET /relationship-groups`
  still returns every group in the workspace with its full `members` array
  (`server/src/routes/relationshipGroups.js:78`) and `GET /open-questions` returns every question with `entry_ids`
  populated (`server/src/routes/openQuestions.js:18`) — one query, no limit, and for the second a populate per row. At
  the size this product is built for those are the two slowest responses in the API, and the graph view asks for the
  whole group list the moment it opens. The caps elsewhere are the pattern to follow: `changelog.js:99` takes 50,
  `drafts.js:90` takes 50, and `/entities` pages. Build: the same keyset contract `/entities` answers with
  (`server/src/routes/entities.js:98-132`) on both routes — `?limit=` clamped to the route's own minimum and maximum,
  `?after=` carrying the previous page's last `_id`, and `{ items, nextAfter }` — ordered by `_id`, so no new database
  index is needed, and keeping the bare-array answer for a request that sends no `limit` exactly as `/entities` kept it,
  so no existing caller breaks. Then the one client caller there is pages until `nextAfter` is null and concatenates:
  `getAllGroups` (`client/src/api/relationshipGroups.js:20`), whose only call site is the graph's loader
  (`client/src/components/GraphView.vue:341`), carrying the partial-failure surface KOL-083 added for the sidebar
  (`loadEntities`, `client/src/composables/useEntities.js:79-130`, is the pattern to copy) — a page that fails leaves a
  visible "stopped partway" state rather than a silently short list. `GET /open-questions` has **no client caller to
  change**: nothing under `client/src` fetches it — open questions reach the client already populated on entities by
  `GET /entities` — and the MCP `list_open_questions` tool queries `OpenQuestion` directly rather than through the route
  (`server/src/routes/mcp.js:260`), so that route is capped for the public API's sake and its only in-repo callers are
  its own tests. Files: `server/src/routes/relationshipGroups.js`, `server/src/routes/openQuestions.js`,
  `client/src/api/relationshipGroups.js`, the graph caller (`client/src/components/GraphView.vue`), `docs/api.md`, and
  the tests below; `client/src/composables/useEntities.js` is read for the paging pattern, not changed.
  Verify: new `server/tests/http/relationshipGroupList.test.js` and `server/tests/http/openQuestionList.test.js`
  mirroring `entityList.test.js` — a page is never longer than its limit; pages concatenate to the whole set with no row
  served twice and none skipped when a write lands mid-walk; an `after` naming another workspace's id yields nothing; a
  limit under the minimum or over the maximum is clamped rather than refused; and a request with no `limit` still gets
  the bare array. Client-side, a Vitest case that the graph's loader pages to the end and one that a failed second page
  surfaces the partial state. `cd server && yarn test` and `cd client && yarn test --run && yarn build` green. Out of
  scope: `GET /conversations`, which is per-user and short and whose filter KOL-091 is already changing; a MongoDB text
  index on block data, which is a change to the deployed database; the `/tags` aggregate; re-opening `/entities`' own
  contract; and building the client an open-question list view, which no item owns and which this item's cap does not
  need.
- [x] **(KOL-091) A chat belongs to a user but is answered from a workspace, and nothing ties the two together** (routine 2026-10-21, e95e078)
  `GET /conversations` lists by `userId` alone (`server/src/routes/conversations.js:26`) even though the router is
  mounted behind `resolveWorkspace`, and `POST /chat` loads a conversation by `{ _id, userId }`
  (`server/src/routes/chat.js:343`) and then answers it out of the caller's *current* `req.workspaceId`: the graph tools
  read that workspace (`chat.js:189,206`) and the spend is billed to it (`:422`). `Conversation.workspaceId` is stamped
  at creation and read by nothing — `conversations.js:47` says as much. `UserMemory` has no workspace at all
  (`server/src/models/UserMemory.js:7`), so a fact extracted from one workspace's chat is loaded into another's system
  prompt (`memoryExtractor.js:130,148`). None of this is visible today, because every user has exactly one workspace; it
  becomes visible the moment KOL-090's switcher exists, which is why it is filed alongside it rather than after the bug
  report. Build: filter the conversation list and every by-id lookup on `workspaceId` as well as `userId`, so a chat is
  reachable only from the workspace it was created in; add `workspaceId` to `UserMemory` with the `ownerGuard` the other
  scoped models carry (`{ path: 'workspaceId', owner: Workspace }`), write it in `extractAndSaveMemories`, and filter
  `loadMemories` by it. Rows written before this carry `workspaceId: null`: read a null as belonging to the caller's
  current workspace so nobody loses their history, and record that rule in the Decision Log rather than shipping a
  migration that has to guess which workspace a row meant. Files: `server/src/routes/conversations.js`,
  `server/src/routes/chat.js`, `server/src/models/UserMemory.js`, `server/src/lib/memoryExtractor.js`,
  `server/src/lib/accountDeleter.js` (`UserMemory` joins the workspace-scoped list, whose completeness its own test
  already asserts), `docs/data-model.md`, `docs/api.md`, and the Decision Log line. Verify: a new
  `server/tests/http/conversationScope.test.js` — for one user in two workspaces, a conversation created in the first is
  absent from the list in the second and answers 404 to `GET`, `PATCH`, `DELETE` and `POST /chat` there; a memory
  extracted in the first does not reach the second's prompt; a legacy row with `workspaceId: null` is still readable and
  still listed; and the account-deletion sweep still removes both models. `cd server && yarn test` green; the client
  changes only if a 404 it did not expect needs handling. Out of scope: moving a conversation between workspaces,
  sharing one with another member, per-workspace memory limits, and pagination of the conversation list, which no item
  owns yet.
- [x] **(KOL-090) Which workspace a request acts in is whatever findOne returned: list them, and choose one explicitly** (routine 2026-10-21, 6ed92bd)
  `resolveWorkspace` picks the acting workspace with `Workspace.findOne({ 'members.userId': userId })` and no sort
  (`server/src/middleware/workspace.js:97`), under a comment that says it plainly: "A user may later belong to several;
  today registration creates exactly one." For a product whose roadmap has collaborator invites next, that line is the
  gate in front of them — the moment a user is in two workspaces every request resolves to whichever document the server
  happened to return first, so one session can read workspace A and then write workspace B, and `GET /workspace` can
  report a name the content did not come from. Nothing lists a user's workspaces either, so a client cannot show the
  choice, let alone change it. Build: `GET /workspaces`, every workspace the caller is a member of in the existing
  `workspaceBody` shape (`_id`, `name`, `role`, `createdAt`), sorted by `createdAt` then `_id` so the order is total.
  Make the choice explicit session state: `POST /workspaces/:id/select` checks membership and writes
  `req.session.workspaceId`; `resolveWorkspace` prefers that id and re-checks the membership on every request, and when
  the id is stale — the membership was revoked — it falls back to the default rather than answering 403, so losing
  access to one workspace cannot lock a user out of their own. The default is deterministic: the oldest workspace the
  caller owns, else the oldest they are a member of. The MCP path keeps `resolveUserId`'s bearer identity and takes that
  same default, since a connector carries no session to hold a choice in. Files: `server/src/middleware/workspace.js`,
  `server/src/routes/workspace.js`, `server/src/app.js` (the `/workspaces` mount), `client/src/api/workspace.js`, the
  Settings area of `client/src/components/WikiLayout.vue` (a switcher, shown only when there is more than one),
  `docs/api.md`, and a Decision Log line recording that the choice is session state and the fallback is
  ownership-then-age. Verify: a new `server/tests/http/workspaceSelect.test.js` — a user seeded into two workspaces
  resolves the same one on twenty consecutive requests; selecting the second moves `GET /entities`, `GET /workspace` and
  a write together; selecting one the caller is not a member of is 404 and changes nothing; a selection whose membership
  is then removed falls back instead of refusing every request; one user's selection does not affect another's; and
  `server/tests/http/tenancy.test.js` passes unchanged, because isolation is the thing this must not weaken. Plus a
  `WikiLayout.test.js` case that the switcher is absent for a one-workspace user. `cd server && yarn test` and `cd
  client && yarn test --run && yarn build` green. Out of scope: inviting or removing members and the email delivery that
  needs — the roadmap's own next step; creating a second workspace from the UI (the tests seed the second directly, and
  this item is the prerequisite rather than the feature); per-workspace billing; and any change to what a role may do,
  so `requireWorkspaceRole` is untouched.
- [x] **(KOL-089) Third vertical-ingestion producer: Kubernetes manifests become a reviewable Draft** (routine 2026-10-21, 32b9199)
  `docs/roadmap.md` Phase 7 names "repo / OpenAPI / docker-compose / k8s / DB-schema"; KOL-033 built compose, KOL-051
  built OpenAPI and put k8s out of scope, and `server/src/models/Draft.js:114` marks the seam — "drift / repo / k8s
  become new enum values here rather than new collections". Like both existing producers this is deterministic: no model
  call, so no allowance check and no generation lock, which is the property that makes a producer safe to re-run. Build
  `server/src/lib/producers/kubernetes.js` exporting the contract `fileProducerRoute` already takes
  (`server/src/routes/drafts.js:291`) — `PRODUCER`, `PRODUCER_VERSION`, `parse`, a `ParseError` and a character cap —
  mapping into the Software Architecture vocabulary (`server/src/config/templates.js`): a `Deployment`, `StatefulSet` or
  `DaemonSet` becomes a Service, or a Data Store when its image matches the known-image list the compose producer
  already has (imported from it, not copied); a `Service` object becomes an "Exposes" group between the workload its
  selector matches and an API titled for the port; a `PersistentVolumeClaim` becomes a Data Store; an env var or
  `envFrom` whose URL host names another workload becomes "Calls", and one that names nothing in the file becomes an
  External Dependency plus "Depends on". Multi-document YAML (`---`) is the normal shape of a manifest and is the unit
  of iteration. Evidence quote and source offsets per item as both other producers do, and `redactSecrets` before the
  source text is stored — a `Secret`'s `stringData` is exactly what must not reach a corpus that has no TTL. Register
  it: `'kubernetes'` in the `source.producer` enum (`server/src/models/Draft.js:117`), one `fileProducerRoute` call for
  `POST /drafts/kubernetes`, `createKubernetesDraft` in `client/src/api/drafts.js`, and a third branch in `producerFor`
  (`client/src/lib/importFile.js:73`) keyed on `apiVersion` plus `kind`, because a manifest and a compose file are both
  `.yaml` and the extension cannot choose. Files: the new producer, `server/src/routes/drafts.js`,
  `server/src/models/Draft.js`, `client/src/api/drafts.js`, `client/src/lib/importFile.js`,
  `client/src/components/generator/BraindumpInput.vue` (the accept list and its copy), a new
  `server/tests/fixtures/kubernetes.yaml`, `docs/api.md`, and a Decision Log line for the mapping. Verify: a new
  `server/tests/unit/kubernetes.test.js` — the fixture's workloads, services and claims map as documented; a file with
  several `---` documents yields items from every one of them; a `Secret`'s values never appear in the draft's stored
  text; a document whose `kind` is unrecognised is a recorded drop reason and not a 500; and the same file parsed twice
  yields the same items, with the second run dedupping against the graph. A new
  `server/tests/http/kubernetesDraft.test.js` mirroring `openApiDraft.test.js` — 201 with a `ready` draft, no allowance
  spent, an over-size body refused, and no workspace nameable but the caller's own. `cd server && yarn test` and `cd
  client && yarn test --run && yarn build` green. Out of scope: Helm charts and kustomize overlays, which are templated
  input and their own problem; reading a live cluster or any kubeconfig; the repo and DB-schema producers; drift
  detection; and any change to either existing producer's mapping.
- [x] **(KOL-102) Live sync misses every bulk write: an apply and an import reach no other client** (routine 2026-10-21, c1946a2)
  `POST /drafts/:id/apply` broadcasts one `draft:applied` frame to every stream in the workspace except the one that
  asked (`server/src/routes/drafts.js:682`), deliberately in place of a burst of per-entity events — the applier passes
  `broadcast: false` and `server/src/lib/changeLogger.js:56` says why. Nothing listens for it: `useEvents`
  (`client/src/composables/useEvents.js`) registers `client:id`, `entity:created`, `entity:updated` and
  `entity:deleted` and nothing else, so the frame reaches only clients that drop it, while the tab that applied
  refreshes itself through `onDraftApplied` (`client/src/components/WikiLayout.vue:428`). A 30-item apply is therefore
  invisible in every other tab until a reload. `POST /import` is the same hole without the frame: it writes a whole
  graph and broadcasts nothing at all, and its own tab reloads at `WikiLayout.vue:541`. Second defect, same file: when
  the server ends a stream on purpose it writes `event: error` with `{ error: 'session-ended' }` or
  `{ error: 'too-many-streams' }` first (`server/src/lib/broadcaster.js:166,201`, `server/src/routes/events.js:39`),
  and `useEvents` cannot tell that from a dropped socket — `es.onerror` closes and re-dials every 3000 ms forever, so a
  tab whose session was revoked, or one that tripped the per-session stream cap, retries a refusal for as long as it
  stays open. Third: every frame is `console.log`ged with its whole payload, entity bodies included, in the one client
  module with no tier (compare `ENTITY_LOAD_LOG_LEVEL`, `client/src/composables/useEntities.js:5`). Build: a
  `draft:applied` and a `workspace:imported` listener that call `loadEntities(<reason>)` naming the source the way the
  existing handlers do, plus a toast through `addToast` so a user sees who changed what; the
  `broadcast('workspace:imported', …)` call in `server/src/routes/import.js` beside its per-collection counts. Then the
  reconnect: read `e.data` on the error path — a frame the server wrote is a stop and not a retry, so `session-ended`
  ends the loop and surfaces "signed out elsewhere", `too-many-streams` ends it naming the limit, and a transport
  failure still retries but with a growing, jittered, capped delay. Tiered
  `localStorage.SSE_LOG_LEVEL = off | light | normal | verbose` (default light): light names each connect, each ending
  with the source that caused it — which frame, or which transport failure — and each reconnect with its attempt number
  and delay, and carries no payload; normal adds the event name and the entity id; verbose adds the frame. Files:
  `client/src/composables/useEvents.js`, `client/src/components/WikiLayout.vue`, `server/src/routes/import.js`, a new
  `client/src/composables/useEvents.test.js`, and the `/events` section of `docs/api.md`. Verify: the new Vitest suite
  against a fake `EventSource` — a `draft:applied` frame reloads once and toasts once; a `workspace:imported` frame does
  the same; a server `error` frame carrying `session-ended` schedules no reconnect and reports the reason;
  `too-many-streams` likewise; a transport error does reconnect, and successive delays grow rather than repeating
  3000 ms; and at the default tier no log line contains payload text. Plus a `WikiLayout.test.js` case that both new
  events reload the sidebar, and a `server/tests/http/import.test.js` case that an import sends one frame to another
  client in the same workspace and none to a client in another. `cd client && yarn test --run && yarn build` and
  `cd server && yarn test` green. Out of scope: relationship-group writes, which broadcast nothing either but have no
  ChangeLog and so need an event vocabulary of their own; replacing the apply's single frame with per-entity events;
  replaying what a disconnected client missed, and `Last-Event-ID` resumption; and the `/chat` SSE stream, which is a
  different channel with its own client.
- [x] **(KOL-093) A deploy kills in-flight requests and every live stream: handle SIGTERM** (routine 2026-10-21, 15b78b2)
  `server/src/index.js` connects, listens, and installs no signal handler, so the SIGTERM a host sends at every deploy
  takes the process down mid-request: a write caught between its Mongo call and its `ChangeLog` append is cut in half,
  and every open `GET /events` stream dies at the socket with no close frame, which
  `client/src/composables/useEvents.js` can only read as a network error rather than a planned end. The broadcaster
  already has the pieces for a clean ending — `endStream` writes a reason and `closeStreamsForSession` and
  `closeStreamsForUser` use it (`server/src/lib/broadcaster.js:166,196,218`) — there is simply nothing that ends them
  all. Build `server/src/lib/shutdown.js`: one function taking the HTTP server, a stream-closer and a disconnect,
  running them in order — stop accepting connections (`server.close`), end every open stream with a reason a client can
  reconnect on, wait for in-flight requests up to `SHUTDOWN_GRACE_MS` (default 10000), disconnect Mongoose, resolve —
  and force-exit when the grace period expires, because one hung request must not hold a deploy open. Add
  `closeAllStreams(reason)` to the broadcaster beside the two closers it already has. `index.js` wires SIGTERM and
  SIGINT to it idempotently, so a second signal cannot start a second shutdown. Tiered `SHUTDOWN_LOG_LEVEL = off | light
  | normal | verbose` (default light): light names what started it — which signal — and the result of each stage,
  because a shutdown leaves nothing behind to inspect afterwards. Files: `server/src/lib/shutdown.js` (new),
  `server/src/lib/broadcaster.js`, `server/src/index.js`, a paragraph in `docs/architecture.md`, and a Decision Log line
  for the force-exit. Verify: a new `server/tests/unit/shutdown.test.js` — the stages run in order and each is awaited;
  an in-flight request that finishes inside the grace period is waited for and one that does not is abandoned at the
  deadline with the force-exit path taken; a second signal is ignored while the first shutdown is running; and a stage
  that throws does not stop the stages after it, since a failed disconnect must not be what keeps the process alive.
  Plus a broadcaster case that `closeAllStreams` writes its reason to every open stream and leaves the registry empty.
  All of it driven through injected fakes — no real listener, no real signal, nothing that could end the test runner's
  own process. `cd server && yarn test` green; the client is untouched. Out of scope: zero-downtime handover or any
  overlap between an old and a new instance, which is the platform's concern and not the app's; the host's healthcheck
  setting; draining a generation run already in flight, whose budget lock already goes stale on its own after ten
  minutes; and `process.on('uncaughtException')`.
- [x] **(KOL-088) OAuth logs the authorization code, the PKCE verifier, and every code still outstanding** (routine 2026-10-21, 71cce48)
  `server/src/routes/oauth.js` is the one router with no tiered logging, and it prints credentials unconditionally.
  `POST /oauth/token` logs its whole form body at `:133` — the one-time `code` and the `code_verifier`, which is the
  PKCE secret — and a miss at `:148` logs the submitted code plus `[...authCodes.keys()]`, every code still outstanding
  for every user, while `:156` logs the computed and the stored challenge. Each of those codes is redeemable for
  `MCP_BEARER_TOKEN`, the workspace-wide write token, by anyone who can read the log, and on a hosted deployment the log
  is the deploy console. `GET /authorize` (`:44`) and `POST /authorize` (`:99`) print their whole query and body too, so
  `redirect_uri` and `state` land there as well. Second defect, same file: `authCodes` (`:25`) is a `Map` whose
  `expiresAt` is only ever read at redemption, so a code nobody redeems is never removed and `POST /authorize` grows the
  map without bound. Build: `OAUTH_LOG_LEVEL = off | light | normal | verbose` (default light) in the shape the rest of
  the server uses (`middleware/workspace.js`, `routes/changelog.js`), with no secret at any tier. Light says the source
  of each decision — the route, the grant type, the rule that refused it, and a code's first 8 hex of SHA-256 rather
  than the code, so two lines can be tied to one exchange without either being redeemable; normal adds issue and redeem
  with that fingerprint and the outstanding count; verbose adds `redirect_uri` and `resource`, and still never a code, a
  verifier or a challenge. Plus the sweep: drop expired entries whenever one is issued, and cap the map, refusing a new
  authorization with 503 rather than growing past it. Files: `server/src/routes/oauth.js`,
  `server/tests/http/oauth.test.js` (extend), and the `/oauth` rows in `docs/api.md`. Verify: in
  `server/tests/http/oauth.test.js`, capture `console.log` across a full authorize-then-token exchange and assert the
  captured text contains neither the code, the verifier nor the challenge, while the fingerprint and the chosen rule are
  present; a second pending code is not printed by a failed exchange; an expired code is gone after the next issue,
  asserted through the refusal rather than an exported internal; and the happy path still returns the token, so logging
  cannot have changed the protocol. `cd server && yarn test` green; the client is untouched. Out of scope:
  `server/src/routes/bridge.js`, which runs its own issuer and its own token and is not edited here — oauth.js's
  existing resource branch keeps its behaviour; per-connector tokens and the shared `MCP_BEARER_TOKEN` (KOL-014's
  subject); the ten-year `expires_in`; and a `redirect_uri` allowlist or client registration, which needs a
  deployment-config decision nobody has made.
- [x] **(KOL-103) Nothing enforces a role on a content write: a viewer may edit, delete and spend** (routine 2026-10-21, 623ae5b)
  `Workspace.members[].role` is `owner | editor | viewer` (`server/src/models/Workspace.js:15`), `resolveWorkspace`
  reads it onto every request and `GET /workspace` hands it to the client "so it can hide what an editor or a viewer may
  not do" (`server/src/middleware/workspace.js:87`), and `requireWorkspaceRole` has existed since KOL-071 — gating
  exactly two routes, `PATCH /workspace` and `POST /import`. Every other write is ungated: 32 of them, across
  `/entities` (3), `/relationship-groups` (9), `/open-questions` (3), `/entity-types` (3), `/relationship-types` (3),
  `/tags` (2), the rollback in `server/src/routes/changelog.js` (1) and `/drafts` (8, one of which spends the
  workspace's AI allowance). The Decision Log records why it was left — role enforcement on the content routes has
  "nothing to enforce against while every workspace has exactly one member" — and collaborator invites are the
  roadmap's next commercial step, so this is the gate that has to exist before the first invite rather than after it.
  Build: `requireWriteRole` beside `requireWorkspaceRole` in `server/src/middleware/workspace.js` — a pass-through for
  `GET`, `HEAD` and `OPTIONS` and `requireWorkspaceRole('editor')` for every other method, the same
  unsafe-methods-only shape `originGuard` uses (`server/src/middleware/originGuard.js:148`) — mounted once per content
  router in `server/src/app.js`, so a route added to one of those routers later inherits the gate instead of having to
  remember it. The refusal stays `403 { error: 'NOT_WORKSPACE_EDITOR' }`, a code the client already branches on. `/mcp`
  is the hole that would otherwise remain: its tools scope themselves through `mcpWorkspaceId()`
  (`server/src/lib/mcpWorkspace.js:16`) and never pass through this middleware, so a viewer who authorized the
  connector would keep full write access — have `mcpWorkspace.js` return the membership role it already loads and
  refuse the write tools with a tool error naming it. `POST /import` keeps its owner gate; `GET /export` stays open to a
  viewer, because reading is what a viewer is for. Files: `server/src/middleware/workspace.js`, `server/src/app.js`,
  `server/src/lib/mcpWorkspace.js`, `server/src/routes/mcp.js`, a role column in `docs/api.md`, and a Decision Log line
  recording editor as the write floor. Verify: a new `server/tests/http/writeRole.test.js` — one workspace seeded with
  an owner, an editor and a viewer; for every write route named above the viewer is 403 `NOT_WORKSPACE_EDITOR` and the
  collection is unchanged afterwards, while the editor and the owner succeed; every `GET` answers 200 for all three; the
  route list is derived from the mounted routers rather than retyped, so a router added later without the gate fails the
  test; `POST /drafts` refuses a viewer before any allowance is read (`aiBudget.spentMicros` unmoved); the MCP write
  tools refuse a viewer while its reads answer; and `server/tests/http/tenancy.test.js` and `workspace.test.js` pass
  unchanged, because isolation is what this must not weaken. `cd server && yarn test` green; the client is untouched,
  since `GET /workspace` already carries the role. Out of scope: inviting or removing members and the routes that needs;
  any matrix finer than read-versus-write — an owner-only floor for AI spend, for instance, which is a pricing decision
  nobody has made; the `/bridge` endpoints, which carry their own token and no workspace role; and hiding buttons in the
  client, which already has the role and is its own UX item.
- [x] **(KOL-094) Backlog audit: file new candidates under Proposed** (routine 2026-10-20, d595575)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-101) Rule 2 reuses classify(), whose rule 5 ('explicit status and code') matches raw provider SDK erro…** (routine 2026-10-17, 1234105)
  Found by the grader of KOL-100 (medium, server/src/lib/failureNote.js:116). Rule 2 reuses
  `classify()`, whose rule 5 ('explicit status and code') matches raw provider SDK errors: the
  OpenAI client sets `status` (int) and `code` from the response body (`invalid_api_key`,
  `insufficient_quota`, `context_length_exceeded`), so the commonest real generation failures are
  treated as 'mapped' — stored with `errorRef: null`, the generic sentence 'Something went wrong
  on the server. (<provider code>)', and, at the default `light` tier, no log of the error at all
  (rule 2 logs the error only at `normal`/`verbose`). The item's own trade — 'the note says
  nothing, so the log has to say everything' — is broken exactly where it matters, and the
  published code is a dependency-owned string. The new suite misses this because its stand-in body
  carries `type` but no `code` (draftFailure.test.js:112), so only rule 3 is exercised.
- [x] **(KOL-095) KOL-092 names a client open-question caller that does not exist: nothing under client/src fetches…** (routine 2026-10-16, 1356ce4)
  Found by the grader of KOL-080 (medium, FEATURES.md:218). KOL-092 names a client open-question
  caller that does not exist: nothing under client/src fetches `/open-questions` (grep for
  `open-questions` and for `question` in `client/src/composables/useEntities.js` returns nothing —
  open questions reach the client populated on entities). So "the two client callers page until
  `nextAfter` is null" and the `useEntities.js` entry in the Files list send the implementer to
  code that isn't there; only the graph caller (`GraphView.vue` → `getAllGroups`) exists. This is
  exactly the grep-before-filing check the item is supposed to have done.
- [x] **(KOL-100) draft.diagnostics.error = err.message persists the raw generation error, and GET /drafts/:id (lin…** (routine 2026-10-16, e4439ab)
  Found by the grader of KOL-075 (medium, server/src/routes/drafts.js:234).
  `draft.diagnostics.error = err.message` persists the raw generation error, and `GET /drafts/:id`
  (line 730) returns the whole lean document — so the driver's/provider's verbatim text (a Mongo
  pool error from a grounding read included) still reaches a caller in a plain JSON response body,
  contradicting docs/api.md's 'the driver's own text never reaches a caller'. The source sweep
  cannot see it because the leak is a stored field, not an `err.message` in a `res.json(...)`
  statement, and SSE scoping does not cover this non-SSE route.
- [x] **(KOL-099) Rule 5 requires a string code, but body-parser's errors (entity.parse.failed, entity.too.large) c…** (routine 2026-10-16, f3c8e62)
  Found by the grader of KOL-075 (medium, server/src/middleware/errorHandler.js:171). Rule 5
  requires a string `code`, but body-parser's errors (`entity.parse.failed`, `entity.too.large`)
  carry only `status`/`statusCode`/`type` — so a malformed JSON body or an over-100kB body on any
  endpoint except `/import` now falls to rule 6 and answers 500 `INTERNAL` where Express's
  finalhandler previously honoured the 400/413. `src/routes/import.js:63` states this outright ('a
  `SyntaxError` answered as the caller's 400 instead of falling through to the error handler's
  500'), so every other router now reports a client mistake as a server fault, with a `ref` and a
  logged stack per bad request.
- [x] **(KOL-098) A revoked session keeps a real privilege: POST /authorize (and POST /bridge/authorize, bridge.js:…** (routine 2026-10-16, e7cee9b)
  Found by the grader of KOL-076 (medium, server/src/routes/oauth.js:103). A revoked session keeps
  a real privilege: `POST /authorize` (and `POST /bridge/authorize`, bridge.js:145) read
  `req.session.userId` directly with no `requireAuth`/`requireActor`, so the device that was
  signed out can still call `setMcpUser(userId)` and complete the connector grant — binding the
  MCP bearer identity to the account and regaining full read/write through `/mcp`. The middleware
  header claims the check runs on "every request a browser makes", and the docs' carve-out is
  about *revoking existing* connector tokens (KOL-014), not about a revoked session minting a new
  grant.
- [x] **(KOL-097) planIds validates only refModel/refId on group members and nothing on a group's label or a member…** (routine 2026-10-16, 2a310ea)
  Found by the grader of KOL-077 (medium, server/src/lib/graphImporter.js:288). planIds validates
  only `refModel`/`refId` on group members and nothing on a group's `label` or a member's
  `label`/`notes`, so a hand-edited document with a non-string there (e.g.
  `relationshipGroups[0].label = {}`) passes every pre-write check, the
  EntityType/RelationshipType/Entity insertMany calls all succeed, and the RelationshipGroup
  insert then throws a CastError — a 500 that leaves a partially written graph which the emptiness
  rule refuses to let the owner retry, contradicting the module's documented "nothing is written
  until everything has been checked".
- [x] **(KOL-096) The editor-403 test's "writes nothing" check asserts no entity titled 'Zephyr Line' exists, but t…** (routine 2026-10-16, 5ad04a2)
  Found by the grader of KOL-077 (medium, server/tests/http/import.test.js:262). The editor-403
  test's "writes nothing" check asserts no entity titled 'Zephyr Line' exists, but that title is
  nowhere in the document under test (alice's export holds the seeded 'Example Character'/'Example
  World' plus 'Alice Only' — 'Zephyr Line' belongs to the unit-test fixture), so the assertion
  passes unconditionally and would still pass if the 403 gate were removed and the whole graph
  written into alice's workspace.
- [x] **(KOL-079) Three stale "not built" lists that make a backlog audit re-propose shipped work** (routine 2026-10-15, c034b7d)
  This audit found three documents describing work that has already shipped, which is exactly the input that makes the
  next audit file a duplicate. (1) `docs/generator-v1-plan.md` "Remaining work" still lists **account-deletion hard
  delete** and the **signup disclosure copy** as not built: both shipped in KOL-021 — `Draft` is in the deleted-model
  list at `server/src/lib/accountDeleter.js:84`, and the disclosure is `client/src/views/LoginView.vue:85`. (2)
  `docs/roadmap.md` still heads "Phase 5 — Polish (current)" and "Phase 6 — Generalize the engine (next)", although
  Phase 6's steps all shipped (KOL-020, KOL-022, KOL-027 through KOL-031) and the `EntityType` registry now gates every
  category write. (3) `docs/wishlist.md` still lists "Tag autocomplete on entry editor", "Bulk tag operations" and
  "Entry revision history" as open; all three shipped (KOL-041, KOL-053, and the `ChangeLog` history view with
  snapshot rollback). Build: mark each shipped line the way these same files already mark others — a ✅ with the item id
  and the date — and move Phase 6 to shipped, naming what is actually next in its place (Phase 7's unbuilt halves:
  vertical ingestion beyond the compose and OpenAPI producers, and drift detection). Nothing is deleted: a line that
  now reads as history stays, because the goal is an accurate list rather than a shorter one. Files:
  `docs/generator-v1-plan.md`, `docs/roadmap.md`, `docs/wishlist.md`. Verify: `git diff --name-only` names exactly those
  three files, and `cd server && yarn test` and `cd client && yarn test --run && yarn build` are still green — this is
  documentation only, so movement in either suite means the diff touched more than it should. Out of scope:
  re-sequencing the roadmap or deciding what Phase 8 contains (Daniel's call), rewriting either plan's prose, and any
  code change at all — a line that turns out to describe something genuinely unbuilt is left alone and becomes its own
  queue item.
- [x] **(KOL-078) `GET /health`: liveness and database readiness without a session** (routine 2026-10-15, b854f69)
  Every route in `createApp` is behind `requireAuth` except `/auth/*`, `/oauth`, `/templates`, `/mcp` and the bridge, so
  there is no way to ask a deployed instance whether it is working. The repo runbook's deploy signal is Railway's own
  commit status, which says a container started — not that it can reach Mongo. The failure that leaves invisible is the
  likeliest one in production: the API answering while `mongoose.connection.readyState` is 0, which every tenant route
  turns into a stall that reads to a user as their own connection. Build: `server/src/routes/health.js` — `GET /health`
  returning `{ status, db, uptimeSeconds }`, where `status` is `ok` with 200 when `readyState` is 1 and `degraded` with
  503 otherwise, and `db` is `up` or `down`. Deliberately nothing else in the body: no version, no commit, no
  collection counts, no environment or provider names. It is the one unauthenticated route whose whole job is to be
  polled, and a status endpoint that describes the deployment is a reconnaissance endpoint. Mounted ahead of
  `requireAuth` in `createApp`; it needs no origin-guard exemption, because `originGuard` checks only unsafe methods
  (`server/src/middleware/originGuard.js:148`). Files: `server/src/routes/health.js` (new), `server/src/app.js` (one
  mount), and a `## Health` section in `docs/api.md`. Verify: a new `server/tests/http/health.test.js` — 200
  `{ status: 'ok', db: 'up' }` with no session and no cookie; `degraded` / `down` with 503 when the connection is forced
  to a non-ready state; the body carries exactly the three documented keys and no others, so adding a fourth has to be a
  deliberate change to the assertion; a cross-origin `GET` is not refused; and `HEAD /health` answers for a monitor that
  sends one. `cd server && yarn test` green; the client is untouched. Out of scope: checking the AI providers or any
  outbound dependency, Prometheus or OpenTelemetry metrics, a status page, and pointing Railway's own healthcheck
  setting at it — that is a dashboard change for Daniel, to be flagged in the PR.
- [x] **(KOL-077) `POST /import`: a canonical export round-trips back into an empty workspace** (routine 2026-10-15, cfe4e7d)
  KOL-070 shipped `GET /export` and `server/src/lib/graphExporter.js` — one deterministic JSON document stamped
  `version: 'kol-emet/workspace-export@1'` — and left the other half open: nothing reads it back. So the export is a
  file nobody can prove is complete, `docs/wishlist.md`'s "Bulk import endpoint" has no answer, and the roadmap's
  Git-native track ("a Git connector round-trips it into the customer's repo") has no round trip to connect. Build:
  `server/src/lib/graphImporter.js` — from a parsed export document plus a `workspaceId` to the documents it writes:
  refuse an unknown `version`; give every entity type, relationship type, entity, relationship group and open question a
  fresh `ObjectId` and rewrite every reference to it; keep each group's `members` array order and its `refModel`
  discriminator, because array position is what encodes order; rebuild `Entity.relationships` and
  `Entity.open_questions` from the groups and questions rather than copying the file's ids; and ignore any `workspaceId`
  the file carries, so a document hand-edited to name another tenant writes nothing there. It imports only into an
  **empty** workspace — no entities, no relationship groups, no open questions — and answers 409
  `WORKSPACE_NOT_EMPTY` otherwise. That refusal is the point: it is what lets this item ship with no merge or
  id-collision policy, which is a product decision this deliberately does not make. `POST /import` sits behind
  `requireAuth`, `resolveWorkspace` and `requireWorkspaceRole('owner')` (KOL-071's middleware, `workspace.js:138`), with
  per-collection caps so one upload cannot write an unbounded graph, and tiered
  `IMPORT_LOG_LEVEL = off | light | normal | verbose` (default light) naming the document's version, the per-collection
  counts and the reason behind every refusal. Files: `server/src/lib/graphImporter.js` and `server/src/routes/import.js`
  (both new), `server/src/app.js` (one mount beside `/export`), `client/src/api/export.js`, an "Import workspace" row
  among the Settings groups in `client/src/components/WikiLayout.vue`, an `## Import` section in `docs/api.md`, and a
  Decision Log line for the empty-workspace rule. Verify: a new `server/tests/unit/graphImporter.test.js` — a fixture
  graph exported, imported into a fresh workspace and exported again is byte-identical except for the ids; a nested
  subgroup and its member order survive; an unknown `version` is refused; a planted foreign `workspaceId` lands in the
  caller's workspace and nowhere else; and a document over the caps is refused with nothing written. A new
  `server/tests/http/import.test.js` — the owner of an empty workspace gets 201 and the entities appear under
  `GET /entities`; a workspace holding one entity is 409 and is unchanged; a member whose role is `editor` is 403;
  unauthenticated is 401; malformed JSON is 400. `cd server && yarn test` and `cd client && yarn test --run &&
  yarn build` green. Out of scope: merging into a non-empty workspace and the id-collision policy that needs, importing
  `ChangeLog` or `Draft` (KOL-019 has to settle whether history is permanent first), YAML or Markdown input, the Git
  connector itself, and streaming for very large files.
- [x] **(KOL-076) Sign out everywhere, so a session on a lost device can be ended** (routine 2026-10-15, 3a12e99)
  A session is a row in the Mongo session store keyed by its own id, and nothing in that store can be found *by user* —
  the Decision Log says so where it lists what account deletion cannot reach: "the user's *other* sessions cannot be
  found by user in the store, so they outlive the account holding a dangling id". For a public product the consequence
  is that a session left on a borrowed laptop, or one on a stolen phone, cannot be ended by its owner at all:
  `POST /auth/logout` destroys only the session that called it, and KOL-038 taught just `GET /auth/me` to notice a
  session whose user is gone. Build: `credentialsChangedAt` on `User` (set at creation alongside the existing
  `timestamps`), an `issuedAt` written into the session at every sign-in — `/login`, the WebAuthn completion and
  `/register` — and one check inside `requireAuth` and `requireActor`: a session whose `issuedAt` predates its user's
  `credentialsChangedAt` is destroyed and answered 401. `POST /auth/sessions/revoke-all` re-authenticates the way
  `DELETE /auth/account` does, bumps `credentialsChangedAt` to now, and re-stamps the calling session's `issuedAt` so
  the device that asked stays signed in. A timestamp rather than a session table on purpose: the store cannot be queried
  by user, and a second place that lists sessions is a second thing that has to stay true. Files:
  `server/src/models/User.js`, `server/src/middleware/auth.js`, `server/src/routes/auth.js`, `client/src/api/auth.js`,
  the Settings area that already holds the passkey list in `client/src/components/WikiLayout.vue`, `docs/api.md`, and a
  Decision Log line in `kol_emet_spec.md` (it supersedes the "other sessions outlive the account" gap recorded there).
  Verify: a new `server/tests/http/sessionRevocation.test.js` — two agents signed in as one user, revoke from the first,
  and the second's next `/entities` request is 401 with its session gone from the store while the first still reads
  `/entities`; a second user's session is untouched; a wrong password on the revoke is 403 and bumps nothing; an
  unauthenticated call is 401; a session issued after the bump is accepted; and the MCP bearer token, which carries no
  session, keeps working. Plus a `client/src/components/WikiLayout.test.js` case for the button and its confirmation.
  `cd server && yarn test` and `cd client && yarn test --run && yarn build` green. Out of scope: listing active sessions
  with device, IP or location (the store cannot enumerate them by user — that is precisely why this is a timestamp),
  notifying the account by email, revoking the MCP bearer or OAuth tokens (KOL-014 owns per-connector identity), and
  bumping the timestamp automatically when a passkey is removed.
- [x] **(KOL-075) One error shape for the API, instead of the database's own error text** (routine 2026-10-15, 9d332c1)
  Fifty-nine handlers across twelve routers end in `catch (err) { res.status(500).json({ error: err.message }) }` or its
  400 variant — `entities.js:244,267,287`, `changelog.js:119`, `drafts.js` (13 of them), `relationshipGroups.js` (11),
  `conversations.js`, `openQuestions.js`, `relationshipTypes.js`, `entityTypes.js`, `tags.js`, `workspace.js`,
  `export.js`, `auth.js:384,499` — plus `server/src/middleware/auth.js:51` and `workspace.js`, and `createApp` installs
  no error middleware at all. So whatever Mongoose or the driver says reaches the caller verbatim: `E11000 duplicate key
  error collection: … index: …`, `Entity validation failed: category: …`, or a pool error carrying a connection string.
  KOL-069 closed the one case it could close from outside the catch — a malformed `:id` is 400 `INVALID_ID` before the
  route runs — and that fix is the pattern this follows: the shape belongs in one place, not in fifty-nine catches.
  Build: `server/src/middleware/errorHandler.js`, a four-argument Express handler mounted last in `createApp`, mapping a
  Mongoose `ValidationError` to 400 `{ error: 'VALIDATION_FAILED', fields: [<schema paths>] }` (our own path names,
  which are safe and are what a client needs to show), duplicate key 11000 to 409 `{ error: 'DUPLICATE', fields: […] }`,
  an error carrying an explicit `status` and `code` to those, and anything else to 500 `{ error: 'INTERNAL', ref }`
  where `ref` is a short random id also written to the server log beside the real stack — so a user can quote the ref
  and nothing about the deployment leaves the box. Tiered `ERROR_LOG_LEVEL = off | light | normal | verbose` (default
  light): light logs one line per handled error with the route, the status it chose, the `ref` and *which rule* chose
  it, so the log says the source of the mapping and not just the status. Then the sweep: each leaking `catch` becomes
  `catch (err) { next(err) }`, while every 400/403/404 a route answers on purpose with a written sentence stays exactly
  as it is. Files: `server/src/middleware/errorHandler.js` (new), `server/src/app.js`, the twelve routers, the two
  middleware files, and an `## Errors` section in `docs/api.md` listing the codes. Verify: a new
  `server/tests/http/errorShape.test.js` — a write that fails schema validation is 400 `VALIDATION_FAILED` and the body
  contains neither `validation failed` nor a model name; a duplicate unique value is 409 `DUPLICATE`; a route forced to
  throw is 500 `INTERNAL` with a `ref` and no `message`; that same `ref` appears in the captured log; and a source-level
  assertion that no file under `server/src/routes/` or `server/src/middleware/` still passes `err.message` into a
  response body, so the sweep cannot quietly regress. `cd server && yarn test` green; the client is untouched. Out of
  scope: `server/src/routes/bridge.js` and `mcp.js`, which answer JSON-RPC error objects on their own protocol and are
  KOL-047's subject; request-id propagation into the client's own logs; and changing any status code a route chooses
  deliberately today.
- [x] **(KOL-080) Backlog audit: file new candidates under Proposed** (routine 2026-10-15, 8fa06f4)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-087) An operation whose tags is not a sequence crashes the parse: toJS(...) returns a string (or plain…** (routine 2026-10-14, 518e614)
  Found by the grader of KOL-051 (medium, server/src/lib/producers/openApi.js:362). An operation
  whose `tags` is not a sequence crashes the parse: `toJS(...)` returns a string (or plain object)
  for `tags: Pets` / `tags: {a: b}`, `?? []` does not replace it, and `.filter` is not a function
  — a TypeError escapes `parseOpenApi`, so `POST /drafts/openapi` answers 500 with a raw stack
  message instead of the 400/drop-reason the producer promises for a malformed document.
- [x] **(KOL-086) In findOrCreateGroup, the proposed-target path trusts p.targetGroupId without re-checking that th…** (routine 2026-10-14, 066deed)
  Found by the grader of KOL-054 (medium, server/src/lib/draftApplier.js:259). In
  findOrCreateGroup, the `proposed-target` path trusts `p.targetGroupId` without re-checking that
  the group still holds the proposal's members: a member the group does not hold is silently
  skipped (`if (!held) continue`), yet the back-reference `$addToSet` is still written for every
  member and the item is recorded `applied`. Reachable two ways — (a) a human removes a member
  from a 3+-member group between draft creation and apply (DELETE
  /relationship-groups/:id/members/:entityId leaves the group alive and pulls the back-ref), so
  the re-import neither restores the edge nor reports a problem and leaves the entity with a
  `relationships` entry for a group it is not in (inflating the list view's link count); (b) an
  API-level edit (PATCH /drafts/:id/items/:itemId with decision 'edited') may re-point `members`
  while keeping `targetGroupId`, which `relationshipPayloadSchema` accepts — the applier then
  writes nothing of the accepted edit, bumps back-refs on entities the group does not contain, and
  still returns success. The apply-time matcher path cannot hit this (it requires containment);
  only the id-targeted path lacks the check the comment on line 261 assumes ("cannot happen under
  the match rule").
- [x] **(KOL-085) The conversation-rename input binds @keydown.escape.prevent="cancelRename" with no stopPropagatio…** (routine 2026-10-14, c7e56a0)
  Found by the grader of KOL-063 (medium, client/src/components/ChatPanel.vue:29). The
  conversation-rename input binds `@keydown.escape.prevent="cancelRename"` with no
  `stopPropagation` (unlike EntityEditor's tag combobox, which stops it), so Escape while renaming
  a conversation cancels the rename and then reaches the global listener, which closes the whole
  chat panel — one press doing two things.
- [x] **(KOL-084) Escape inside GeneratorOverlay closes two layers at once: the overlay's own @keydown.esc="tryClos…** (routine 2026-10-14, 9b08c2c)
  Found by the grader of KOL-063 (high, client/src/components/WikiLayout.vue:690). Escape inside
  GeneratorOverlay closes two layers at once: the overlay's own `@keydown.esc="tryClose"`
  (GeneratorOverlay.vue:2) emits `close`, which synchronously sets `generatorOpen = false`, and
  the same event then bubbles on to the window listener, so `closeTopLayer` sees the generator
  already closed and falls through to close the chat or the detail panel underneath — the exact
  double-close the item removed GraphView's listener to prevent, and the opposite of the spec's
  claim that the double call is "a no-op".
- [x] **(KOL-083) A page failure mid-walk leaves the sidebar showing a silently truncated workspace: sidebarLoading…** (routine 2026-10-14, f6a9855)
  Found by the grader of KOL-067 (medium, client/src/composables/useEntities.js:52). A page
  failure mid-walk leaves the sidebar showing a silently truncated workspace: `sidebarLoading` is
  already false, the rejection has no catch anywhere (`onMounted(() => loadEntities())` in
  WikiLayout.vue:574, no global error/unhandledrejection handler in the client), so a 500 or
  network blip on page 3 of 5 renders a partial list that is indistinguishable from a complete one
  — before this change a failed load left the list empty, which at least looked wrong.
- [x] **(KOL-082) searchEntities sends no ?limit=, so every keystroke-word triggers an unbounded GET /entities?q= t…** (routine 2026-10-14, d7dda3c)
  Found by the grader of KOL-068 (medium, client/src/api/entities.js:85). `searchEntities` sends
  no `?limit=`, so every keystroke-word triggers an unbounded `GET /entities?q=` that serializes
  every matching row in the workspace in one response — the exact unpaged full-workspace read
  KOL-067 removed from the initial load (`LIST_LIMIT_MAX`'s own comment: "an unbounded
  JSON.stringify of one workspace's entire row set is time nobody else's request can run in"), now
  reachable from the search box: typing a single common letter matches nearly every entity, on the
  single event loop every tenant shares.
- [x] **(KOL-081) The signup gate is read before the work and recorded only after it (blocked at :148, record at :1…** (routine 2026-10-13, fb2150d)
  Found by the grader of KOL-050 (medium, server/src/routes/auth.js:148). The signup gate is read
  before the work and recorded only after it (`blocked` at :148, `record` at :166, with a
  `User.findOne`, a bcrypt cost-12 hash and two writes in between), so the per-address ceiling
  only binds sequential callers: a script that opens N connections at once has every request pass
  `blocked` while the counter is still 0 and ends up creating ~N accounts per window instead of
  `perSignupIp`, which is exactly the 'as fast as it can post' case the item set out to bound.
  Reserving the slot before the hash (increment-then-check, rolling back on a refusal) would hold
  the bound under concurrency.
- [x] **(KOL-074) Change your password, and one policy both routes share** (routine 2026-10-12, f0bdcae)
  An account registered today can never change its password. `server/src/routes/auth.js` has `/register`, `/login`,
  `/logout`, `/me`, the WebAuthn routes and `DELETE /account`, and nothing between them that replaces `passwordHash` —
  the only way out of a password you no longer trust is deleting the account and rebuilding the workspace. The same
  file's `usablePassword` (`auth.js:103`) accepts any non-empty string, so `a` is a valid password on a product with
  open registration. Build: `server/src/lib/passwordPolicy.js` exporting one `passwordProblem(value)` that returns
  `null` or a sentence, enforcing a 12-character minimum and nothing else (length, not composition rules — NIST
  800-63B), called by `/register` and by the new route so the two cannot drift apart. `POST /auth/password`
  re-authenticates exactly as `DELETE /auth/account` does: the current password, or a passkey assertion against a
  single-use challenge under its own session key, and session-only — not `requireActor`, because a connector token does
  not get to change someone's password. Then bcrypt at 12 rounds, as `/register` uses. A failed re-authentication is
  403, not 401, for the reason the Decision Log already gives for deletion: the session is still good, and a 401 reads
  to a client as "signed out". Counted by the existing `createAuthLimiter` (`server/src/lib/attemptLimiter.js`) under
  its own key, so guessing the current password here is throttled like guessing it at the sign-in form. Accounts whose
  stored password is shorter than the new minimum keep signing in: the policy gates writes and never `/login`, because
  locking out everyone who registered before it is a worse failure than a short password. Files:
  `server/src/lib/passwordPolicy.js` (new), `server/src/routes/auth.js`, `client/src/api/auth.js`, a "Password" group in
  `client/src/components/WikiLayout.vue` beside the passkey settings, `client/src/views/LoginView.vue` (state the
  minimum at registration, with `autocomplete="new-password"`), and a `## Password` note in `docs/api.md`. Verify: a new
  `server/tests/http/password.test.js` — the new password signs in and the old one does not; a wrong current password is
  403 and the hash is unchanged; a passkey assertion is accepted; an 11-character new password is 400 and changes
  nothing; registering with a short password is 400; an account whose stored password is short still signs in; the MCP
  bearer token is refused; an unauthenticated call is 401; and repeated wrong attempts hit the limiter. Plus
  `server/tests/unit/passwordPolicy.test.js` for the boundary, and a `client/src/components/WikiLayout.test.js` case
  that the form posts. `cd server && yarn test` and `cd client && yarn test --run && yarn build` green. Out of scope:
  password reset by email (it needs a mail credential and is `[needs-human]` when it is filed), breach-list or zxcvbn
  scoring, forcing a rotation on existing accounts, and ending the user's *other* sessions on a change — KOL-076 below
  owns that and wants to land after this one.
- [x] **(KOL-073) Backlog audit: file new candidates under Proposed** (routine 2026-10-12, 4503714)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-072) A `?` cheatsheet for the keyboard shortcuts** (routine 2026-10-10, bd9934f)
  KOL-063 shipped `/`, `Escape` and `n` through `client/src/composables/useKeyboardShortcuts.js` and listed "a `?`
  cheatsheet overlay" in its own out-of-scope note; `docs/wishlist.md` carries the same open item ("a `?` cheatsheet and
  user-configurable bindings are still open"). The three bindings are registered in one place
  (`client/src/components/WikiLayout.vue:435`) and nothing in the UI names any of them, so a shortcut nobody can
  discover is a shortcut nobody uses — and for a product people reach straight from a signup form, the first visit is
  exactly when it has to be discoverable. Build: a new `client/src/components/ShortcutCheatsheet.vue` overlay listing
  each binding as key + sentence, opened by `?` registered in the same binding map (so the single global listener still
  owns every key, which is the invariant `useKeyboardShortcuts` exists to hold) and closed by `Escape` or a click
  outside. `Escape` must close it *first*, ahead of Settings and the generator, so it joins `closeTopLayer`'s stated
  order rather than taking a listener of its own. The list is derived from the binding map, not retyped beside it:
  `useKeyboardShortcuts` takes `{ handler, label }` per key (or a parallel label map it validates) so a binding added
  later cannot be missing from the sheet — that derivation is the reason this belongs next to the composable instead of
  in a static template. A small `?` hint button beside the sidebar search opens the same overlay for anyone who would
  never guess the key. Files: `client/src/composables/useKeyboardShortcuts.js`,
  `client/src/components/ShortcutCheatsheet.vue` (new), `client/src/components/WikiLayout.vue`,
  `client/src/components/EntitySidebar.vue`, and the Frontend — UX list in `docs/wishlist.md`. Verify:
  `client/src/components/WikiLayout.test.js` — `?` opens the sheet and it lists every registered binding (asserted
  against the map itself, so a new binding with no label fails the test); `Escape` closes the sheet and leaves an open
  detail panel open; `?` typed into the search input types a `?` and opens nothing; the hint button opens it; and a
  press reported as `event.key === '?'` with `shiftKey` true is not declined as a modifier press.
  `cd client && yarn test && yarn build` green; no server change. Out of scope: user-configurable bindings
  (`docs/wishlist.md` keeps them), shortcuts inside the draft review UI (KOL-063's own exclusion), a per-platform
  `⌘`/`Ctrl` legend beyond plain text, and persisting a "don't show this again" preference.
- [x] **(KOL-071) A workspace has a name its owner can see and change** (routine 2026-10-10, 8043cf0)
  `POST /auth/register` hard-codes `name: 'My Workspace'` (`server/src/routes/auth.js:143`) and nothing ever reads it
  back: no route returns or changes a workspace name, and no component in `client/src` displays one. `Workspace` models
  `members` with `owner | editor | viewer` roles from the start so sharing would not need a schema reshape
  (`server/src/models/Workspace.js`), but `resolveWorkspace` (`server/src/middleware/workspace.js:30`) checks membership
  only and no route anywhere checks a role. For a product whose next commercial step is collaborator invites, a
  workspace that cannot be named, shown, or told apart from another is a gap in the shape of the product — and the role
  check is the piece every later sharing route needs. Build: `GET /workspace` returns
  `{ _id, name, role, createdAt }` for the caller's workspace, `role` read from their own `members` entry so the client
  can hide what an editor or a viewer may not do; `PATCH /workspace` sets `name`, trimmed, 1–80 characters, 400 for
  anything else, and only for an owner — 403 `{ error: 'NOT_WORKSPACE_OWNER' }` otherwise. The role check lives once, as
  `requireWorkspaceRole('owner')` in `server/src/middleware/workspace.js` beside `resolveWorkspace`, because invites,
  member removal and billing will each need exactly it. `POST /auth/register` accepts an optional `workspaceName` (same
  validation; absent keeps today's default) and `client/src/views/LoginView.vue` offers it as an optional field with
  `autocomplete="off"`, so a new user's first workspace is theirs rather than "My Workspace". A "Workspace" group in
  Settings (`client/src/components/WikiLayout.vue:112`) shows the name with an inline rename for an owner and read-only
  text for anyone else. Tiered logging `WORKSPACE_LOG_LEVEL = off | light | normal | verbose` (default light): light
  names every rename with the old name, the new one and who asked, and every refusal with the role it read — the source
  of the change, not just the new value. Files: `server/src/middleware/workspace.js`, `server/src/routes/workspace.js`
  (new), `server/src/app.js`, `server/src/routes/auth.js`, `client/src/api/auth.js`, `client/src/views/LoginView.vue`,
  `client/src/components/WikiLayout.vue`, and a `## Workspace` section in `docs/api.md`. Verify: a new
  `server/tests/http/workspace.test.js` — `GET /workspace` returns the caller's own workspace with `role: 'owner'` and
  never another user's; `PATCH` renames it; an empty, whitespace-only, non-string and 81-character name are each 400 and
  change nothing; a member whose role is `editor` gets 403 and the name is unchanged; an unauthenticated call is 401;
  registering with `workspaceName` uses it and registering without it keeps `My Workspace`. Plus a
  `client/src/views/LoginView.test.js` case that the optional field posts through, and a
  `client/src/components/WikiLayout.test.js` case that the Settings group shows the name and the rename calls the API.
  `cd server && yarn test` and `cd client && yarn test && yarn build` green. Out of scope: inviting or removing members,
  more than one workspace per user (`resolveWorkspace` still takes the first membership, and choosing between several is
  a product decision), enforcing `editor`/`viewer` on the content routes (every workspace has exactly one member today,
  so there is nothing yet to enforce against), and billing.
- [x] **(KOL-070) Canonical workspace export: `GET /export`** (routine 2026-10-10, 9f9538c)
  There is no way to get a workspace's graph out of the product. `server/src/lib/draftExporter.js` and
  `server/scripts/export-drafts-jsonl.js` export *decision records* as JSONL training data, not content; the only other
  reader of the whole graph is the client's own list route. For a product that charges for storing someone's work that
  is two gaps at once: a user who wants to leave cannot take the graph with them, and the roadmap's Git-native track
  names the missing piece exactly — "give the graph a canonical serializable form" is step one of the repo-resident
  graph, and no Git connector can round-trip a form that does not exist. Build:
  `server/src/lib/graphExporter.js` — a pure function from a `workspaceId` to one deterministic JSON document,
  `{ version, exportedAt, workspace: { name }, entityTypes, relationshipTypes, entities, relationshipGroups,
  openQuestions }`, with every collection sorted by a stable key (entities by `title` then `_id`, types by `order` then
  `name`, groups by `_id`), every `ObjectId` stringified, and nothing else in it: no user, no session, no `aiBudget`, no
  ChangeLog, no Draft. Deterministic because diffability is the point — the same graph exported twice must be
  byte-identical, which is what a Git connector needs and what the test pins. Then `GET /export`
  (`server/src/routes/export.js`, mounted behind `requireAuth` + `resolveWorkspace` in `server/src/app.js` like every
  other tenant-content route) returning it with
  `Content-Disposition: attachment; filename="<workspace>-<YYYY-MM-DD>.json"`, and an "Export workspace" row among the
  Settings groups (`client/src/components/WikiLayout.vue:112`, beside "Recently deleted"). Tiered logging
  `EXPORT_LOG_LEVEL = off | light | normal | verbose` (default light): light names the workspace, the per-collection
  counts and the byte size, and the source (this route, or a later script), because an export that silently omits a
  collection leaves a count as its only trace. Files: `server/src/lib/graphExporter.js` and
  `server/src/routes/export.js` (both new), `server/src/app.js` (one mount), `client/src/components/WikiLayout.vue`, a
  new `client/src/api/export.js`, a `## Export` section in `docs/api.md`, and a Decision Log line in `kol_emet_spec.md`
  for the canonical form. Verify: a new `server/tests/unit/graphExporter.test.js` — a fixture workspace exports every
  collection with the documented keys; two exports of the same data are byte-identical; ordering does not depend on
  insertion order; ids are strings; and no `aiBudget`, `passwordHash`, `userId`, `email` or `workspaceId` key appears
  anywhere in the output. A new `server/tests/http/export.test.js` — an authenticated caller gets their own graph and
  nothing of a second workspace's, an unauthenticated call is 401, and the filename header is set. Plus a
  `client/src/components/WikiLayout.test.js` case that the Settings row triggers the download. `cd server && yarn test`
  and `cd client && yarn test && yarn build` green. Out of scope: the import side (`POST /import`, the wishlist's bulk
  import — it needs an id-collision and merge policy and is its own item), the Git connector itself, YAML or Markdown
  output, streaming for very large workspaces, and including ChangeLog history (KOL-019 has to settle whether history
  is permanent first).
- [x] **(KOL-069) A malformed id answers 400, not a 500 carrying the database's own error text** (routine 2026-10-10, 7b97b5d)
  Every `:id` route hands `req.params.id` straight to Mongoose: `GET/PUT/DELETE /entities/:id`
  (`server/src/routes/entities.js:99,142,172`), `GET /entities/:id/history` and
  `POST /entities/:id/rollback/:logId` (`server/src/routes/changelog.js:86,177`), all ten `/relationship-groups/:id…`
  routes (`server/src/routes/relationshipGroups.js:81` onward), and the `:id` routes of `/open-questions`,
  `/conversations` and `/drafts`. A caller sending anything that is not a 24-hex id — a slug, a truncated id, a
  URL-encoded title, a stale link — gets a Mongoose `CastError` thrown inside the route's `try`, caught by
  `catch (err) { res.status(500).json({ error: err.message }) }`, and answered **500** with
  `Cast to ObjectId failed for value "…" (type string) at path "_id" for model "Entity"`. That is two defects in one: a
  client error is reported as a server fault, so in whatever monitors this deployment a mistyped URL is
  indistinguishable from a real outage; and the body is an internal error string naming the model and the driver's cast
  path, which is not a shape a public API should return. `server/src/routes/entityTypes.js:111` already guards with
  `mongoose.isValidObjectId`, so the work is making that the rule instead of one router's good habit. Build:
  `server/src/middleware/objectId.js` exporting `objectIdParam(name)`, which answers
  `400 { error: 'INVALID_ID', param }` when the named route parameter is not a valid ObjectId, registered per router
  with `router.param('id', …)` (plus `logId`, `entityId` and `subGroupId` where they appear) so a route added to that
  router later inherits the check rather than re-deriving it. 400 and not 404 on purpose: a well-formed id that belongs
  to another tenant stays 404, so the API still never confirms another workspace's row exists, but a malformed id
  cannot name anyone's row and so reveals nothing — it is simply a request the caller got wrong. Files:
  `server/src/middleware/objectId.js` (new), the five routers above, and a line in `docs/api.md` stating that any `:id`
  route answers 400 `INVALID_ID` for a malformed id. Verify: a new `server/tests/http/objectId.test.js` — `not-an-id`
  in place of the id is 400 `INVALID_ID` and never 500 on each of the entity, history, rollback, relationship-group,
  open-question, conversation and draft id routes; a well-formed id belonging to a second workspace is still 404; a
  valid id still succeeds on every router touched; and no response body anywhere in the suite contains
  `Cast to ObjectId`. `cd server && yarn test` green. Out of scope: reshaping the 34
  `res.status(500).json({ error: err.message })` handlers into a fixed body plus a server-side log (the same leak in the
  general case, and worth its own item), validating non-id parameters, and the MCP tools' id arguments, which come from
  a model that read them from this API and already answer tool errors rather than HTTP statuses.
- [x] **(KOL-068) The search box asks the server, so block text is searchable in the UI** (routine 2026-10-10, 560b600)
  `useFilters` (`client/src/composables/useFilters.js:11`) filters the already-loaded list in the browser over `title`,
  `summary` and `tags` only. The server's `?q=` (`keywordFilter`, `server/src/lib/searchFilter.js:85`) matches title,
  summary **and** every block's `data.markdown`. So the one field a wiki keeps its content in is not searchable from the
  UI at all: a word that appears only in a text block finds nothing in the sidebar while `GET /entities?q=<word>`
  returns the entity. KOL-061 flagged this as "a real gap worth filing separately" when it stopped shipping `blocks` to
  the list route — before that projection the browser at least *had* the text to search, so the projection made a
  pre-existing gap permanent. Build: the search box queries the server; the category and tag pills stay local.
  `useFilters` keeps `activeCat`/`activeTag` as in-browser filters but takes the searched set as an input rather than
  searching it — with a non-empty `searchQuery`, `WikiLayout.vue:224` feeds it `GET /entities?q=<term>` (debounced
  ~250 ms, newest response wins: an overtaken request must never replace a newer one, the guard
  `client/src/composables/useEntityTypes.js` already implements) and with an empty one it falls back to the full loaded
  list. Because a match can now be invisible, a row whose only hit was inside a block gets a "matched in text" line in
  `client/src/components/EntitySidebar.vue`, so no result appears without a reason the reader can see. Tiered logging
  `SEARCH_LOG_LEVEL = off | light | normal | verbose` (default light): light names each query, its source (a typed term,
  a cleared box, a pill change), the row count, and every stale response discarded. Files:
  `client/src/composables/useFilters.js`, `client/src/components/WikiLayout.vue`,
  `client/src/components/EntitySidebar.vue`, `client/src/api/entities.js`, and the `GET /entities` row of `docs/api.md`
  if the server grows a `matchedIn` hint. Verify: a new `client/src/composables/useFilters.test.js` — an empty box
  filters locally with no request, a typed term calls the API once after the debounce rather than once per keystroke, an
  overtaken response is discarded, a failed request keeps the previous results and raises a toast instead of emptying
  the sidebar, and a category pill still narrows a server result set. `client/src/components/EntitySidebar.test.js` — a
  row that matched only in a block carries the "matched in text" line. `server/tests/http/entitySearch.test.js` — one
  case pinning that `?q=` finds a word present only in block markdown, which is the behaviour the client now depends
  on. `cd client && yarn test && yarn build` and `cd server && yarn test` green. Out of scope: a MongoDB text index or
  `$text` ranking (an Atlas index change), fuzzy matching (`fuse.js` is a dependency in `client/package.json` and
  imported nowhere in `client/src` — removing it belongs to KOL-013), server-side tag search (`?tag=` is exact-match by
  design), and highlighting the matched span inside the block.
- [x] **(KOL-067) Pagination and a total count on `GET /entities`** (routine 2026-10-10, fbd3c73)
  `GET /entities` (`server/src/routes/entities.js:66`) returns every entity in the workspace, unbounded:
  `Entity.find(filter).sort({ title: 1 })` with no `limit`, no `skip` and no cursor, and `loadEntities`
  (`client/src/composables/useEntities.js:10`) calls it on page load and again after every create. KOL-061 took the block
  content out of that response; the row count is still the whole workspace, and it is the first request every tenant
  makes. At a few thousand entities the projected rows are still a megabyte of JSON serialized in one go on the single
  event loop this multi-tenant API shares, so one tenant opening a large workspace stalls everybody else's requests.
  KOL-049 and KOL-061 both put pagination out of scope, and KOL-061 said it "deserves its own item". Build: keyset
  pagination on the sort the route already uses. `?limit=` (an integer 1–200, read through an integer counterpart to
  `searchTerm` in `server/src/lib/searchFilter.js` so a bracketed operator or a repeated parameter is *no* limit rather
  than one the caller never wrote) and `?after=` (the `title` and `_id` of the previous page's last row — titles are not
  unique, so the filter is `{ $or: [{ title: { $gt: t } }, { title: t, _id: { $gt: id } }] }` and the sort becomes
  `{ title: 1, _id: 1 }`; keyset and not `skip`, because `skip` on a growing collection drops and repeats rows between
  pages). With `limit` present the response is an envelope `{ items, nextAfter: { title, _id } | null, total }`, `total`
  from a `countDocuments` of the same filter; without it the response stays today's bare array, so the MCP tools, the
  chat tool and any outside script keep working — the envelope is what KOL-061 called the breaking part, and making it
  opt-in is what keeps this item from being one. Client side, `getEntities` (`client/src/api/entities.js:30`) gains a
  paged variant and `loadEntities` appends page by page at `limit=200`, clearing `sidebarLoading` after the *first*
  page so the sidebar paints immediately instead of waiting for the workspace. Tiered logging
  `ENTITY_LIST_LOG_LEVEL = off | light | normal | verbose` (default light): light names each page's limit, cursor and
  row count and the query string it came from, because a page boundary that drops or repeats a row leaves no other
  trace. Files: `server/src/routes/entities.js`, `server/src/lib/searchFilter.js`, `client/src/api/entities.js`,
  `client/src/composables/useEntities.js`, the `GET /entities` row of `docs/api.md`, and a Decision Log line in
  `kol_emet_spec.md` for the envelope-only-when-asked shape. Verify: `server/tests/http/entityList.test.js` grows — no
  `limit` returns the bare array unchanged; `?limit=2` returns the envelope with the first two rows by title and a
  `total` for the whole filter; paging with `nextAfter` walks a fixture containing two entities with the *same* title
  exactly once each; `?limit=0`, `?limit=abc`, `?limit=-1` and `?limit[$gt]=1` are each no limit and `?limit=9999` is
  capped; `?q=` and `?category=` still filter and `total` counts the filtered set; a second workspace's rows never
  appear on any page. Plus a `client/src/components/WikiLayout.test.js` case where a two-page load ends with every
  entity listed. `cd server && yarn test` and `cd client && yarn test && yarn build` green. Out of scope: making the
  client's search box ask the server (KOL-068), a MongoDB text index (an Atlas index change), offset/`skip` paging, and
  pagination for `/conversations`, `/drafts` and `GET /entities/:id/history`, which already cap at 50.
- [x] **(KOL-064) Backlog audit: file new candidates under Proposed** [not-before: 2026-10-08] (routine 2026-10-08, a8d0d5c)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-063) Keyboard shortcuts: `/` to search, Escape to close the topmost layer** (routine 2026-10-07, 2bc1c8a)
  Most keys are bound inside individual inputs — `EntityEditor.vue`'s tag combobox, `ChatPanel.vue`'s composer, and
  `GeneratorOverlay.vue`'s root `@keydown.esc`, which fires only while focus is inside the overlay (so at the braindump
  stage, which autofocuses its textarea, but not once that unmounts). One global listener already exists:
  `client/src/components/GraphView.vue:323` registers `window.addEventListener('keydown', onKey)` inside `initGraph`,
  closing the graph on Escape, stashed on `containerRef.value._keyListener` at :325 and removed in `onBeforeUnmount` at
  :417-419. (An earlier draft of this item said nothing was global, on a `grep -rn window.addEventListener client/src`
  that found nothing: GraphView.vue carried a literal NUL byte, so grep took the whole file for binary and never showed
  its matches. KOL-065 wrote that byte as `\u0000` instead, and the grep is honest again.) So the gap is narrower than
  "nothing is global": the search box is reachable only with the mouse, and Escape does nothing for the detail panel, the
  chat panel or the Settings overlay, each of which has a ✕ button and nothing else
  (`client/src/components/WikiLayout.vue`) — while the graph already closes on it. The wishlist asks for exactly this, and
  it is the cheapest item on it. Build `client/src/composables/useKeyboardShortcuts.js`: one `keydown` listener added
  `onMounted` and removed `onUnmounted`, taking a map of key → named handler, with a single rule deciding whose key it is
  — a target that is an `input`, `textarea`, `select` or `[contenteditable]` keeps every key except Escape, and a key held
  with `ctrl`, `meta` or `alt` is never ours. `WikiLayout.vue` registers three: `/` focuses the sidebar search input,
  through a ref the sidebar exposes with `defineExpose` rather than a DOM query, and prevents the character being typed;
  `Escape` closes the topmost layer in one stated order — Settings (`closeSettings`), generator, graph, chat
  (`onChatClose`), then the detail panel — so repeated presses walk back out; `n` opens the new-entity editor. Exactly one
  global listener may own Escape, so GraphView's `onKey`, its `_keyListener` stash and its removal go and the layout's
  chain sets `graphOpen = false` instead; leave both in place and a single press with the graph and the chat open closes
  both layers at once, the opposite of walking back out. GraphView keeps emitting `close`, which its ✕ still does.
  `GeneratorOverlay.vue`'s `@keydown.esc` stays — it is scoped to the overlay's own subtree rather than global, and it
  closes the same layer the chain closes first, so a double call is a no-op. Each binding is a named function, not an
  inline arrow, so the whole shortcut set reads in one place and each is testable. Verify:
  `client/src/components/WikiLayout.test.js` — `/` on the document focuses the search input and types no `/`; `/` while
  the search input already has focus types a `/`; `Escape` with the graph, the chat and the panel all open closes the
  graph first, the chat on the second press and the panel on the third; `n` opens the editor; a shortcut with `ctrl`
  held does nothing; `Escape` inside a textarea still reaches the handler; and no handler fires after unmount. That test
  shallow-mounts, so GraphView is a stub and the listener deleted from it cannot regress there: pair it with
  `grep -rn "window.addEventListener" client/src`, which must name the composable and nothing else.
  `cd client && yarn test && yarn build` green; no server change. Out of scope: a `?` cheatsheet overlay,
  user-configurable bindings, shortcuts inside the draft review UI, and anything that moves focus while the chat composer
  has it.
- [x] **(KOL-062) An `/events` stream ends when its session does, and one tenant cannot open an unbounded number** (routine 2026-10-07, 8e6698c)
  `GET /events` (`server/src/routes/events.js`) authenticates once with `requireAuth` and then holds the response open
  forever; `addClient` (`server/src/lib/broadcaster.js:20`) stores only `{ res, workspaceId }`. Two consequences for a
  multi-tenant API. A stream outlives its session: after `POST /auth/logout`, or after the account is deleted, the socket
  keeps receiving `entity:created`/`entity:updated` payloads, and those carry whole entity documents — so the browser on a
  shared machine that "signed out" still has the workspace's content arriving. And there is no cap: a script holding one
  valid session can open thousands of streams, each a held socket plus a write every 30 seconds in the keep-alive loop, on
  the single process every tenant shares. Build: `addClient` also stores `userId` and `req.sessionID`, and the keep-alive
  sweep — which already walks every client every 30 seconds — drops a connection whose session is no longer in the store,
  through a resolver `createApp` passes in, so the broadcaster keeps no Mongo dependency and its existing unit test keeps
  working. `POST /auth/logout` and `DELETE /auth/account` close that session's streams at once rather than waiting for the
  sweep. A per-user cap, `EVENTS_MAX_STREAMS_PER_USER` (default 10), refuses a further connection with one SSE
  `event: error` line and a close. Tiered logging `SSE_LOG_LEVEL = off | light | normal | verbose` (default light)
  replaces the unconditional `console.log`s in `broadcaster.js`: light says *why* each connection ended — closed by the
  client, session gone, over the cap — not only that the count changed. Document the variable in `server/.env.example`
  and the behaviour in the `GET /events` row of `docs/api.md`, and add the Decision Log line. Verify:
  `server/tests/unit/broadcaster.test.js` grows cases for the cap and for the sweep dropping a session the resolver no
  longer knows; a new `server/tests/http/events.test.js` — two streams for one user both receive a broadcast, the
  eleventh is refused, a stream stops receiving once its session is destroyed, and a second workspace's stream receives
  nothing; `cd server && yarn test` green. Out of scope: moving the broadcaster off in-process state so it works across
  API instances (the same limit KOL-035 recorded for the attempt counters), replacing SSE with WebSockets, and
  reconnect/backoff in `client/src/composables/useEvents.js`.
- [x] **(KOL-061) `GET /entities` stops shipping every entity's block content** (routine 2026-10-07, 38f84c8)
  `GET /entities` (`server/src/routes/entities.js:41`) returns every entity in the workspace as a full hydrated Mongoose
  document, `blocks` and all, and the client asks for it unfiltered on load (`getEntities` in
  `client/src/api/entities.js`, `loadEntities` in `client/src/composables/useEntities.js`). Nothing on the list path uses
  `blocks`: the sidebar card, the virtual list and `useFilters` read `title`, `summary`, `category` and `tags` only, and
  both the detail panel and the editor work from `GET /entities/:id`, which does its own `.lean()` read. So the single
  request that decides how long a workspace takes to open carries the entire text of the wiki — megabytes per load, per
  tab, per reconnect for a workspace of a few hundred real entities, and it is the first request every new tenant makes.
  Build: the list route selects the fields the list needs (`title`, `category`, `summary`, `tags`, `open_questions`,
  `relationships`, `createdAt`, `updatedAt`) and reads `.lean()`, matching the single-entity route; `?include=blocks`
  returns the old shape, so a caller outside this repo is not cut off. The `?q=` filter is untouched: it matches
  `blocks.data.markdown` in the *query*, which needs no projection. Measure the win in the test rather than asserting it
  in a comment — one case compares the serialized length of the projected response against the `?include=blocks` one for
  a fixture entity with a large markdown block. Document the parameter in the `GET /entities` row of `docs/api.md`.
  Verify: a new `server/tests/http/entityList.test.js` — the default response carries no `blocks` key and keeps every
  field the client reads, `?include=blocks` carries them, `?q=` still finds an entity by a word that appears only inside a
  block, and a second workspace's entities stay absent; `client/src/components/WikiLayout.test.js` renders a list whose
  entities have no `blocks` without error; `cd server && yarn test` and `cd client && yarn test && yarn build` green.
  Out of scope: pagination and a total count on `GET /entities` (KOL-049 put it out of scope; it turns the response from
  an array into an envelope and deserves its own item), making the client's search box ask the server — a real gap worth
  filing separately, since `useFilters` searches titles, summaries and tags in the browser while the server's `?q=` reads
  block markdown, so block text is not searchable in the UI at all — and the full-text index the wishlist wants (an Atlas
  index change).
- [x] **(KOL-060) Restore a deleted entity from its snapshot** (routine 2026-10-07, 2fc69c8)
  A delete is final today. `DELETE /entities/:id` (`server/src/routes/entities.js:139`) removes the document, `logDelete`
  (`server/src/lib/changeLogger.js:92`) keeps the whole snapshot for the `ChangeLog` TTL's 30 days, and the delete
  broadcast carries it, so a toast in another open tab can open a read-only `[DELETED]` panel
  (`client/src/components/WikiLayout.vue:306`). But the rollback route reads the live entity first and answers 404 when it
  is gone (`server/src/routes/changelog.js:41`), so that snapshot can be looked at and never put back — and once the toast
  is dismissed nothing in the client can reach it, because the entity is no longer in the list and the history route is
  keyed by an id the user no longer has. For a wiki whose history view is its whole safety net, an accidental delete is
  unrecoverable while the data is still sitting in the database. Build: on a `deleted` log entry with no live entity, the
  rollback route recreates the document with its original `_id` and the snapshot's fields under `req.workspaceId` — never
  the snapshot's own `workspaceId`, which is null for snapshots predating tenancy and is the reason the current route
  strips it — writes a `logCreate` attributed to the caller, and broadcasts `entity:created`; 409 when the id is live
  again, so a restore never silently overwrites. And a way back in that outlives the toast: `GET /deleted` in
  `server/src/routes/changelog.js` lists this workspace's `changeType: 'deleted'` entries newest first with
  `entityTitle`, `createdAt`, `actorLabel` and the log id, capped at 50 and skipping ids that are live again; a "Recently
  deleted" group in Settings (`client/src/components/WikiLayout.vue`, beside the Passkeys group) lists them with a Restore
  action calling the rollback route through a new `restoreEntity` in `client/src/api/entities.js`. Document both in
  `docs/api.md`. Verify: `server/tests/http/restore.test.js` — delete an entity, restore it, and it is back at the same
  `_id` with its blocks, tags and `open_questions`, with a `created` ChangeLog entry naming the actor; a second restore is
  409; `GET /deleted` lists the entry and stops listing it once restored; another workspace's deleted entity is neither
  listed nor restorable (404); a snapshot naming a type the registry no longer has is refused the way KOL-059 decides;
  plus a client test that the Settings group lists and restores; `cd server && yarn test` and `cd client && yarn test &&
  yarn build` green. Out of scope: rebuilding the relationship groups the delete pruned (their other members are gone and
  re-deriving the edges is drift detection, not a restore — say so in the UI), a soft-delete/archive state on `Entity`
  (the wishlist's own idea, and a different product shape), lifting the 30-day TTL (KOL-019), and bulk restore.
- [x] **(KOL-059) A rollback whose snapshot names a renamed entity type answers 409, not 500** (routine 2026-10-07, 1c273f6)
  `POST /entities/:id/rollback/:logId` (`server/src/routes/changelog.js:27`) replays `log.snapshot` through
  `findOneAndUpdate` with `runValidators: true`, and `Entity.category` validates against the workspace's `EntityType`
  registry (`server/src/lib/entityTypeRegistry.js`). Renaming a type cascades to everything that used it
  (`relabel`, `server/src/routes/entityTypes.js:96`) but writes no `ChangeLog`, so every snapshot taken before the rename
  still holds the old name — the Decision Log records this as a known gap on the rename entry. The restore then throws a
  `ValidationError` that the route's catch turns into a 500 `{ error: '"Characters" is not an entity type in this
  workspace' }`: a permanent, unfixable failure reported as a server fault, with no way for the user to get that version
  back. Build, in the rollback route: before the write, check the snapshot's `category` with `isRegisteredCategory` and,
  when it is gone, answer 409 `{ error, snapshotCategory, availableCategories }` naming the stale type — and accept an
  explicit `{ category: '<a registered name>' }` in the body as the caller's decision, so the version can be restored
  under the type that replaced it. `GET /entities/:id/history` marks each entry whose snapshot category is no longer
  registered with `snapshotCategoryMissing: true`, from one registry read for the whole page rather than one per entry, so
  the client can say which versions need a choice before the user clicks. In `client/src/components/EntityDetail.vue`'s
  history list such an entry offers the workspace's types from `useEntityTypes` and sends the chosen one. Add the Decision
  Log line recording that a rename deliberately does *not* rewrite snapshots: they are the audit trail, and editing
  history to make a restore succeed is the wrong trade. Verify: `server/tests/http/rollback.test.js` — rename a type, then
  a rollback to a pre-rename snapshot is 409 naming the old category and the workspace's types and changes nothing; the
  same call with `{ category: '<new name>' }` is 200 and the entity holds the new name; a rollback needing no choice is
  unchanged; history flags exactly the affected entries and no others; a deleted type behaves as a renamed one does; plus
  a client test that the history row renders the picker; `cd server && yarn test` and `cd client && yarn test && yarn
  build` green. Out of scope: writing `ChangeLog` entries for the rename cascade itself (one per entity, and a
  `changeType` the model does not have), the same stale-name failure when applying an old draft item (`proposed` payloads
  are training records and are deliberately not rewritten), and restoring a *deleted* entity (KOL-060 — if both are
  promoted, this one first).
- [x] **(KOL-058) Refuse a cookie-authenticated write whose Origin is not this deployment's client** (routine 2026-10-06, a2c1f66)
  Nothing in `server/src` checks `Origin` or carries a CSRF token, and production deliberately issues the session cookie
  with `sameSite: 'none'` (`server/src/lib/sessionCookie.js:114`) because the client and the API sit on sibling subdomains
  — so a browser sends it on cross-site requests. CORS is not the gate it looks like: `server/src/app.js:69` mounts
  `express.urlencoded({ extended: false })` globally, and a form-encoded POST is a *simple* request, sent with no preflight;
  only the response is blocked, never the write. An attacker's page therefore reaches every cookie-authenticated POST with
  the victim's session: `POST /entities` (`server/src/routes/entities.js:89`) creates content from
  `title=&category=&summary=`, `POST /drafts` (`server/src/routes/drafts.js:104`) spends the victim's AI allowance from
  `text=`, `POST /entities/:id/rollback/:logId` (`server/src/routes/changelog.js:27`) and `POST /auth/logout`
  (`server/src/routes/auth.js:191`) need no body at all, and `POST /authorize` (`server/src/routes/oauth.js:91`) re-points
  `Settings.mcpUserId` at whoever is signed in. PUT and DELETE are preflighted and so already refused. Build
  `server/src/middleware/originGuard.js`: for every unsafe method (POST, PUT, PATCH, DELETE) arriving as a *session*
  caller, require `Origin` to equal `CLIENT_ORIGIN` or the request's own origin — the two OAuth approval pages post to
  `/authorize` and `/bridge/authorize` from pages this API served — falling back to `Referer`'s origin when `Origin` is
  absent, and refuse anything else with 403 `{ error: 'CROSS_ORIGIN_REQUEST' }`. A `Bearer` caller is exempt: MCP sends
  no cookie, so no browser can ride it. Mount it in `createApp` directly after the session middleware and ahead of every
  router, so a route added later cannot land outside it. Second layer, because the Origin check is one header:
  move `express.urlencoded` off the app and onto the *four* form-encoded routes that need it — `POST /authorize` and
  `POST /oauth/token` (`server/src/routes/oauth.js:91,125`) and the Steadfast bridge's own issuer,
  `POST /bridge/authorize` and `POST /bridge/oauth/token` (`server/src/routes/bridge.js:135,153`) — so a cross-site
  simple POST cannot form a body any other route will parse. Four and not two: the bridge runs a second
  authorization-code + PKCE flow for its own connector over the same form encoding, and with `express.json()` left
  global an unparsed form POST arrives as `req.body = {}` rather than a throw, so the two bridge endpoints answer 400
  `missing required parameters` and 400 `unsupported_grant_type` — both measured against this tree — and the bridge
  connector's code exchange dies quietly. Mount the parser inside each router next to its own routes rather than in
  `createApp`, so the bridge stays self-contained (its header, and docs/architecture.md). Log at light when
  `CLIENT_ORIGIN` is unset in production, the way `sessionCookie.js` logs a missing cookie domain — `cors()` then
  answers `Access-Control-Allow-Origin: *`, which no browser will use with credentials. Tiered logging
  `ORIGIN_GUARD_LOG_LEVEL = off | light | normal | verbose` (default light): light names every refusal with the method,
  the path, which header it read and the allowlist it compared against, because a 403 nobody can explain is this
  change's failure mode. Document the variable in `server/.env.example`, the 403 in `docs/api.md`, and add the Decision
  Log line in `kol_emet_spec.md`. Verify: `server/tests/unit/originGuard.test.js` — a matching origin, a foreign origin,
  a missing `Origin` with a matching `Referer`, neither header, a safe method, and a bearer caller;
  `server/tests/http/originGuard.test.js` — `POST /entities` with a valid session and `Origin: https://evil.test` is 403
  and creates no entity, the same POST with the configured origin is 201, a form-encoded `POST /entities` is not parsed
  into a write, and `POST /oauth/token` still accepts its form body; `server/tests/http/bridge.test.js` — the two
  existing token-issuance tests drive both bridge endpoints with `.type('form')` and stay green, which is what catches a
  parser left behind. And give the suite an origin as part of this item: no test under `server/tests/http` sends an
  `Origin` and none sets `CLIENT_ORIGIN`, so every session-cookie POST in it is a 403 the moment the guard mounts — set
  `CLIENT_ORIGIN` in each http test's env block and send a matching `Origin` (or a helper that does both) rather than
  meeting the mass failure mid-run. `cd server && yarn test` green. Out of scope: a double-submit or synchronizer CSRF
  token (the Origin check is the whole fix while every client is a browser on one known origin), `sameSite: 'lax'` (it
  would break the cross-subdomain deployment), the `cors()` wildcard behaviour itself, and rate limiting.
- [x] **(KOL-054) Re-proposing a relationship group updates it instead of stacking a second one** (routine 2026-10-06, ab01575)
  `applyRelationship` (`server/src/lib/draftApplier.js:176`) always does `RelationshipGroup.create(...)`. Nothing looks for a
  group that already holds those members under that label, so re-importing an unchanged docker-compose file — the ordinary case,
  and the one `textHash` exists to recognise — adds a second "Depends on" group for every edge it found the first time, and each
  entity's Relationships section shows the link twice. KOL-045's Decision Log entry records this as accepted and names the
  reason: "recognising an existing group is drift detection, which is out of scope". It is the smallest piece of the roadmap's
  continuous-sync work and the one that makes re-import safe. Build: match where the entities are already matched, not in the
  write — a proposed relationship whose resolvable member set (order-insensitive, by resolved entity id) and label equal an
  existing `RelationshipGroup` in the workspace becomes `op: 'update'` with `targetGroupId` and
  `matchedBy: 'same-members-and-label'`, in `server/src/lib/draftNormalizer.js` and
  `server/src/lib/producers/dockerCompose.js`; `targetGroupId` joins the relationship payload in
  `server/src/lib/draftItemSchema.js`. `applyRelationship` then updates that group in place — `$set` on the matching member's
  label and notes, never removing a member a human added — and returns its id. A member that only resolves at apply time (a
  sibling `localKey`) is matched inside `applyRelationship` against the ids it has just resolved, so the check happens once,
  wherever the ids become known. Verify: `server/tests/unit/draftNormalizer.test.js` and
  `server/tests/unit/dockerCompose.test.js` — a second parse against a workspace already holding the group yields `op: 'update'`
  carrying the group's id; `server/tests/http/composeDraft.test.js` — posting the fixture twice and applying both drafts leaves
  exactly one group per edge and each entity's `relationships` array the same length, and a group a human has added a third
  member to keeps that member; `cd server && yarn test` green. Out of scope: proposing the *removal* of a link that has
  disappeared from the source (drift detection proper), deduplicating groups created before this item, `ChangeLog` entries for
  relationship writes (the applier records none today), and open-question dedup.
- [x] **(KOL-053) Workspace-wide tag rename, merge and delete** (routine 2026-10-06, 00b46e4)
  `GET /tags` (`server/src/routes/tags.js`) is the entire tag surface: tags are editable one entity at a time in the editor's
  comma-separated field, and KOL-041 put bulk operations out of scope. A workspace holding `train`, `Train` and `trains` has no
  way to fix it short of opening every entity — the wishlist's "Bulk tag operations". Build, in `server/src/routes/tags.js`:
  `PUT /tags/:tag` with body `{ to }` renames the tag on every entity in the caller's workspace, merging when `to` is already
  present (`$addToSet` then `$pull`, so no entity ends up holding it twice) and answering `{ renamed: <count> }`, 404 when no
  entity carries the tag, 400 for a blank or non-string `to`, and a no-op 200 for a rename to itself; `DELETE /tags/:tag`
  removes it everywhere and answers `{ removed: <count> }`. Both take `requireActor` per route, the way the write routes in
  `server/src/routes/entities.js` do (the mount gives them only `requireAuth` + `resolveWorkspace`), and both write one
  `logUpdate` per changed entity (`server/src/lib/changeLogger.js`), which makes a bulk rename as reversible as a single edit and
  broadcasts `entity:updated` so open clients follow. Bound it like KOL-045 bounded the compose import: past 200 affected
  entities the route answers 413 naming the count rather than writing an unbounded batch of changelog entries. Client: a "Tags"
  group in Settings (`client/src/components/WikiLayout.vue`, beside the Passkeys group) listing the workspace's tags with their
  entity counts and a rename and remove action each, calling new `renameTag`/`removeTag` in `client/src/api/tags.js`; the counts
  come from the entities `useEntities` already holds, not a new route. Document both routes in `docs/api.md`. Verify:
  `server/tests/http/tags.test.js` — a rename moves the tag on two of three entities and leaves the third alone; a merge leaves
  exactly one copy; a delete removes it; each writes one `ChangeLog` entry per changed entity; a second workspace's
  identically-named tag is untouched; a blank `to` is 400 and 201 entities is 413; a client test that the group renders the tags
  with counts and calls the routes; `cd server && yarn test` and `cd client && yarn test && yarn build` green. Out of scope: tag
  colours or descriptions, renaming a tag from the entity editor, a tag index on `Entity` (an Atlas index change), and any
  change to the existing tag pill row.
- [x] **(KOL-052) A stable WebAuthn user handle, and telling the authenticator when a passkey is removed** (routine 2026-10-06, 6472f25)
  Two halves of one gap. (1) `POST /auth/webauthn/register/begin` (`server/src/routes/auth.js:250`) calls
  `generateRegistrationOptions` without `userID`, and @simplewebauthn 13 then generates a fresh random handle per registration
  (`generateRegistrationOptions.js:128`) which is never stored. An account with two passkeys is therefore two unrelated WebAuthn
  users: a password manager offering discoverable credentials lists the same account twice, and nothing on the server can name
  the account to an authenticator. (2) The Decision Log's KOL-025 known gap — a passkey removed in Settings stays in its
  authenticator, which keeps offering it and gets "Passkey not recognized". Build: `webauthnUserHandle` on
  `server/src/models/User.js`, 32 random bytes base64url, written at create for a new account and lazily on the first
  `register/begin` for an existing one, and passed as `userID` so every passkey on an account shares one handle.
  `GET /auth/webauthn/passkeys` returns it and the configured `rpId` alongside the list — as sibling fields, leaving
  `passkeySummary` the explicit field list it is, so no public key can leak in. In `client/src/components/PasskeySettings.vue`,
  a successful remove calls `PublicKeyCredential.signalAllAcceptedCredentials({ rpId, userId, allAcceptedCredentialIds })` with
  the ids still on the account; the passkey sign-in failure path in `client/src/api/auth.js` calls
  `signalUnknownCredential({ rpId, credentialId })` when the server answers "not recognized". Both are feature-detected — an
  absent API is a no-op, never an error the user sees — and both log at light naming the source ("Settings → Remove"), matching
  the tiers `PasskeySettings.vue` already has. `rpId` comes from the route rather than `location.hostname`, because
  `WEBAUTHN_RP_ID` is what the ceremonies used. Verify: `server/tests/http/passkeys.test.js` — the handle is created once and is
  identical across two `register/begin` calls, the list route returns it with `rpId`, and no response carries `publicKey`;
  `client/src/components/PasskeySettings.test.js` — removing a passkey calls `signalAllAcceptedCredentials` with the remaining
  ids, and a jsdom without the API still removes the passkey and shows no error; `cd server && yarn test` and
  `cd client && yarn test && yarn build` green. Out of scope: `signalCurrentUserDetails` (nothing renames an account yet);
  passkeys registered before this keep their random per-credential handles, so a signal cannot reach them — they still sign in,
  and the handle is used for new registrations only; the credential-id unique index (an Atlas change, KOL-036's known gap).
- [x] **(KOL-051) Second vertical-ingestion producer: an OpenAPI document becomes a reviewable Draft** (routine 2026-10-06, b53462d)
  The roadmap's Phase 7 vertical ingestion names "repo / OpenAPI / docker-compose / k8s / DB-schema"; KOL-033 built
  docker-compose and put the rest out of scope. `Draft.source.producer` (`server/src/models/Draft.js:111`) is the enum seam and
  its comment already names `openapi`. Build `server/src/lib/producers/openApi.js`: `parseOpenApi(text, { existingEntities })` →
  `{ items, dropReasons }` in exactly the shape `normalizeDraft` emits, reusing what the compose producer established —
  `MAX_ITEMS`, `normalizeTitle` dedup setting `op: 'update'` with `matchedBy: 'exact-normalized-title'`, `nearestTitle` near-miss
  flags, `pruneKnownBlocks`, and `redactSecrets` at the route seam (a spec can carry an example key). Accept JSON and YAML (the
  `yaml` dependency is already there), OpenAPI 3.x and swagger 2.0, refusing anything else with a 400 naming what it found.
  Mapping, deterministic and with no model call: `info.title` → one entity of category Service, with attribute blocks for the API
  version and the spec version and a text block from `info.description`; each `tags[]` entry — or the first path segment when a
  spec declares no tags — → an entity of category API with an attribute block listing its operations (`GET /pets`, …), joined to
  the service by an "Exposes" group (Provider/Endpoint); each `servers[].url` host that is not the service's own → one External
  Dependency entity plus a "Depends on" group. Only local `#/components` `$ref`s are followed, one level deep; an unresolvable
  ref is a drop reason, not a 400. Route `POST /drafts/openapi` in `server/src/routes/drafts.js` beside `/compose`: same body
  (`{ text, filename? }`), same character cap, same 201 shape with `source.producer: 'openapi'` and
  `producerVersion: 'openapi@1'`. Client: add `.json` in `client/src/lib/importFile.js` and move the producer choice from the
  extension to the content — `openapi:`/`swagger:` at the top level wins over compose's `services:`, since both arrive as
  `.yaml` — plus `createOpenApiDraft` in `client/src/api/drafts.js` and the routing in `BraindumpInput.vue`; `DraftReview.vue`
  and the applier are untouched. Document the route in `docs/api.md` and add the Decision Log line. Verify:
  `server/tests/unit/openApi.test.js` against a new `server/tests/fixtures/openapi.yaml` (two tags, three paths, two `servers`,
  one `$ref`) asserting the categories, the Exposes and Depends-on groups, and that a second parse against existing entities of
  the same titles yields updates; `server/tests/http/openApiDraft.test.js` registering with `template:
  'software-architecture'`, posting the fixture, then `decide-clean` + `apply` landing the entities; a client test that a
  `.yaml` holding `openapi: 3.1.0` goes to the new route while the compose fixture still goes to `/drafts/compose`;
  `cd server && yarn test` and `cd client && yarn test && yarn build` green. Out of scope: k8s, repo and DB-schema producers,
  drift detection, LLM enrichment of the parsed graph, modelling request/response schemas (paths and tags only), and any change
  to the review UI.
- [x] **(KOL-050) Throttle account creation on POST /auth/register** (routine 2026-10-05, c0a17bf)
  Registration is open by design (CLAUDE.md) and `POST /auth/register` (`server/src/routes/auth.js:91`) has no limit of any
  kind: every request runs a 12-round bcrypt hash, and every success creates a `User`, a `Workspace` and a full template seed —
  38 relationship types plus starter content for Worldbuilding (`server/src/lib/workspaceSeeder.js`). One unauthenticated client
  can fill the database and spend this API's CPU as fast as it can post. KOL-035 built the counters and left this out of scope
  ("CAPTCHA or signup throttling"). Build: `createAuthLimiter` (`server/src/lib/attemptLimiter.js`) grows a fourth counter kind,
  `signup`, keyed on `req.ip`, with its own limit and window — `perSignupIp`, default 10 per 60 minutes, from
  `AUTH_LIMIT_MAX_SIGNUPS_PER_IP` and `AUTH_LIMIT_SIGNUP_WINDOW_MS` through `authLimitsFromEnv` and the `authLimits` option
  `createApp` already threads. A separate window because sign-in's 15 minutes is the wrong unit for account creation. `pairs()`
  gains `signup` in check order, and a neutral `record(keys, source)` counts alongside `recordFailure`, since what is counted
  here is a success rather than a guess. The route asks `blocked` before the bcrypt hash, refuses with the shared
  `TOO_MANY_ATTEMPTS` body and a `Retry-After`, and records one signup only once a user was created, so a 400 or a 409 costs the
  caller nothing. Light logging names the route and the key kind, never an address. Document the variables in
  `server/.env.example`, the 429 in the `POST /auth/register` row of `docs/api.md`, and add the Decision Log line in
  `kol_emet_spec.md`. Verify: `server/tests/unit/attemptLimiter.test.js` — the signup counter has its own max and window, and an
  injected clock unblocks it independently of the email counter; in `server/tests/http/auth.test.js`, an app built with
  `authLimits: { perSignupIp: 2 }` registers twice, answers 429 with `Retry-After` on the third and creates no `User`, while a
  400 (no password) and a 409 (duplicate email) leave the budget untouched; `cd server && yarn test` green. Out of scope:
  CAPTCHA, email verification, counters shared across API instances (in-process, as KOL-035 recorded), and rate limits on
  `/oauth/token` and `/drafts`.
- [x] **(KOL-049) Escape the caller's search string before compiling it as a regex** (routine 2026-10-05, 3a2f161)
  `GET /entities` (`server/src/routes/entities.js:49`), the MCP `search_entities` tool (`server/src/routes/mcp.js:115`) and the
  chat assistant's copy of it (`server/src/routes/chat.js:192`) each do `new RegExp(q, 'i')` on a string the caller chose.
  `server/src/routes/bridge.js:466` already escapes its own `q` with exactly the character class the other three need — they
  never got it. Two consequences. A query holding regex punctuation is a crash rather than a search: `?q=C++ (v2)` throws a
  SyntaxError inside the route's `try` and answers 500, and a model emitting the same string gets a tool error instead of
  results. And a catastrophic pattern such as `(a+)+$` is matched against every entity's title, summary and block markdown in
  the workspace, on the single event loop this multi-tenant API shares. Express 4's default extended query parser also hands
  `?category[$ne]=Characters` into the filter as an operator object (workspace-scoped, so it selects the caller's own rows, not
  another tenant's), and turns `?q=a&q=b` into an array that stringifies to `a,b`. Build `server/src/lib/searchFilter.js`:
  `escapeRegex(s)` (one copy of the `bridge.js` class), `searchTerm(raw)` → a trimmed string, or null for anything that is not a
  non-empty string, capped at 200 characters, and `keywordFilter(term)` returning the `$or` the three callers build by hand
  today. All three use it, and `GET /entities` runs `category` and `tag` through `searchTerm` too, so a non-string is no filter
  rather than a filter the caller wrote. Verify: `server/tests/unit/searchFilter.test.js` — punctuation matches literally, `.`
  does not match everything, an object, an array and `''` all give null, a 500-character term is capped; a new
  `server/tests/http/entitySearch.test.js` — `?q=(` is 200 and lists the entity whose summary holds `(`, and
  `?category[$ne]=Characters` lists nothing; one case in `server/tests/http/mcp.test.js` where `search_entities` with
  `q: 'C++ (v2)'` returns the match; `cd server && yarn test` green. Out of scope: a MongoDB text index and `$text` search (an
  Atlas index change), searching block fields other than `data.markdown`, pagination on `GET /entities`.
- [x] **(KOL-066) KOL-058's second layer would break a working feature: it moves express.urlencoded off the app ont…** (routine 2026-10-01, 67fdb02)
  Found by the grader of KOL-055 (medium, FEATURES.md:226). KOL-058's second layer would break a
  working feature: it moves `express.urlencoded` off the app onto only oauth.js's `POST
  /authorize` and `POST /oauth/token`, but the Steadfast bridge has its own form-encoded OAuth
  endpoints (`server/src/routes/bridge.js:135` `POST ${ISSUER_PATH}/authorize` and `:153` `POST
  ${ISSUER_PATH}/oauth/token`), which would then receive no parsed body and fail on destructuring
  `req.body` — the item never mentions them, so a run that implements it as written kills the
  bridge connector's code exchange.
- [x] **(KOL-065) KOL-063's premise is false in the code it cites: client/src/components/GraphView.vue:319-325 alre…** (routine 2026-10-01, bd6efb1)
  Found by the grader of KOL-055 (medium, FEATURES.md:338). KOL-063's premise is false in the code
  it cites: `client/src/components/GraphView.vue:319-325` already registers a global
  `window.addEventListener('keydown', onKey)` that closes the graph on Escape (removed at line
  416), so both "nowhere globally: `grep -rn window.addEventListener client/src` finds nothing"
  and "Escape closes the generator overlay but not ... the graph" are untrue — and the proposed
  single ordered Escape handler (Settings → generator → graph → chat → panel) would fire alongside
  GraphView's own listener, so one Escape with the graph and chat both open closes both layers at
  once, the opposite of the "repeated presses walk back out" behaviour the item specifies.
- [x] **(KOL-055) Backlog audit: file new candidates under Proposed** [not-before: 2026-10-01] (routine 2026-10-01, fe14986)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-057) Widening INLINE_ASSIGN_RE to ([A-Za-z0-9_.-]+)(\s=\s)([^\s;&"']+) makes the leading non-secret ke…** (routine 2026-09-26, 20af6fb)
  Found by the grader of KOL-056 (high, server/src/lib/producers/redactSecrets.js:118). Widening
  INLINE_ASSIGN_RE to `([A-Za-z0-9_.-]+)(\s*=\s*)([^\s;&"']+)` makes the leading non-secret key
  swallow the whole value, so an assignment nested inside another assignment's value is never
  scanned: `- JAVA_OPTS=-Dspring.datasource.password=hunter2` and `-
  WEBHOOK_URL=https://h/x?token=abc123` (or `?api_key=...`) now match once with key
  `JAVA_OPTS`/`WEBHOOK_URL`, fail looksSecret, and are skipped — matchAll resumes past the value,
  so `password=hunter2`/`token=abc123` is stored verbatim in source.text, quoted as evidence and
  exported. The old lazy-prefix regex caught both (it could start matching mid-token), and the map
  form still catches both (`JAVA_OPTS: -Dspring...password=hunter2` redacts, because inlineSpans
  sees the value without a leading `KEY=`), so this is both a regression and the same map-vs-list
  asymmetry the change claims to have eliminated, in a narrower case the new table test does not
  exercise.
- [x] **(KOL-056) The fix closes the map-vs-list asymmetry only in one direction.** (routine 2026-09-25, a9276d9)
  Found by the grader of KOL-048 (medium, server/src/lib/producers/redactSecrets.js:107). The fix
  closes the map-vs-list asymmetry only in one direction. SECRET_WORD_BOUNDED adds
  pass|pwd|salt|auth|bearer|cert (and SECRET_WORD_GLUED adds authorization|certificate) to the key
  rule, but INLINE_ASSIGN_RE's word list is unchanged and contains none of pass, salt, auth,
  bearer, cert, certificate or authorization. So `DB_PASS: hunter2` (a key the test itself asserts
  is a credential) is redacted in map form while `- DB_PASS=hunter2` in a compose `environment`
  list matches no rule — sequence items get no key rule, INLINE_ASSIGN_RE needs one of its own
  words, no URL userinfo, no SECRET_SHAPE — and the password is stored verbatim in source.text,
  the evidence quote and the TTL-less export. Same for `- AUTH=abc123`, `- SIGNING_SALT=...`, `-
  HTTP_AUTHORIZATION=...`. The file's new comment states the invariant 'which compose syntax a
  file happens to use must not decide whether a credential leaks', and that invariant still fails,
  just with the two syntaxes swapped.
- [x] **(KOL-042) Backlog audit: file new candidates under Proposed** [not-before: 2026-09-24] (routine 2026-09-24, 373b3a7)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-048) SECRET_WORD_RE requires a non-letter (or string start) immediately before the credential word, so…** (routine 2026-09-23, 7452dd1)
  Found by the grader of KOL-046 (medium, server/src/lib/producers/redactSecrets.js:73).
  SECRET_WORD_RE requires a non-letter (or string start) immediately before the credential word,
  so a key that glues the word onto a preceding letter run is not recognised by looksSecret —
  notably PGPASSWORD, the standard libpq variable. In map form (`PGPASSWORD: hunter2`, the shape
  of the fixture's own POSTGRES_PASSWORD) no rule fires — the key rule misses, INLINE_ASSIGN_RE
  needs `=`, URL_USERINFO_RE needs `://…@`, and no SECRET_SHAPE matches a plain password — so the
  value is stored verbatim in source.text, in the evidence quote, and in the TTL-less verbatim
  export. The same variable in list form (`- PGPASSWORD=hunter2`) IS redacted, because
  INLINE_ASSIGN_RE's prefix `[A-Za-z0-9_.-]*?` has no left boundary, so whether a credential leaks
  depends only on which compose syntax the file used.
- [x] **(KOL-046) The whole compose file is stored verbatim in source.text and each credential-bearing env line is…** (routine 2026-09-21, c02515f)
  Found by the grader of KOL-033 (medium, server/src/routes/drafts.js:307). The whole compose file
  is stored verbatim in source.text and each credential-bearing env line is stored as an evidence
  quote (the fixture itself yields `DATABASE_URL: postgres://app:app@postgres:5432/app`), with no
  redaction; Draft has no TTL by design, draftExporter explicitly allowlists $.source.text and
  $.items[].input.evidence.quote as verbatim (unpseudonymized) export paths, and
  COMPOSE_LOG_LEVEL=verbose prints the quote to server logs. Unlike a braindump the client
  deliberately skips the textarea, so the user never sees or edits what is uploaded — and compose
  files routinely carry POSTGRES_PASSWORD and API tokens.
- [x] **(KOL-045) parseCompose has no counterpart to normalizeDraft's MAX_ITEMS cap, so an authenticated caller can…** (routine 2026-09-21, 8c3c994)
  Found by the grader of KOL-033 (medium, server/src/lib/producers/dockerCompose.js:325).
  parseCompose has no counterpart to normalizeDraft's MAX_ITEMS cap, so an authenticated caller
  can post a 60,000-char compose file declaring thousands of services and get an unbounded draft;
  worse, the near-miss scan is O(proposed entities x workspace roster) synchronous trigram work
  (dockerCompose.js:363-374) and drafts.js re-runs the whole parse a second time when any item
  matched, so one request can block the event loop for seconds and produce a draft no reviewer can
  work through.
- [x] **(KOL-044) A non-string email silently skips the per-email counter, so the 10-per-window guessing budget col…** (routine 2026-09-21, 9d5059c)
  Found by the grader of KOL-035 (medium, server/src/routes/auth.js:124). A non-string `email`
  silently skips the per-email counter, so the 10-per-window guessing budget collapses to the
  100-per-window IP budget. `emailKey()` (auth.js:61) returns `''` for anything that is not a
  string, and `pairs()` in createAuthLimiter (attemptLimiter.js:214) drops keys whose value is
  `''` — so `POST /auth/login` with `{"email": {...}, "password": "guess"}` passes the `!email`
  guard (an object is truthy), is never counted or blocked on the email key, and still reaches
  `User.findOne({ email })` and the bcrypt compare. Because that filter is passed to mongoose
  uncast/unsanitized, an operator object such as `{"$regex": "^victim@example.test$"}` selects a
  chosen account, giving ~100 throttle-free guesses per window per source address against that
  account instead of 10 (and 100 bcrypt hashes of CPU). The route comment's claim that the key is
  counted 'before the lookup, so an unknown address is counted and blocked exactly like a known
  one' does not hold for this input; neither the HTTP nor the unit tests cover a non-string email.
- [x] **(KOL-043) The duplicate check is one-directional across the two stored id forms, so the exact attack it exi…** (routine 2026-09-21, db26166)
  Found by the grader of KOL-036 (medium, server/src/routes/auth.js:285). The duplicate check is
  one-directional across the two stored id forms, so the exact attack it exists to stop is still
  available: `credentialIdQuery(passkey.credentialID)` matches stored values equal to the new id
  or to its legacy double-encoding, but not stored values of which the new id is itself the legacy
  encoding. A crafted authenticator can choose raw credential-id bytes equal to `utf8(victimId)`,
  which @simplewebauthn reports as `credential.id === legacyEncoding(victimId)`; the victim holds
  `victimId` in the current form, so `User.exists` finds nothing and the copy is stored. Sign-in
  for the victim then runs `User.findOne(credentialIdQuery(victimId))`, whose `$in` contains
  `legacyEncoding(victimId)` and therefore matches both rows — mongod may return the attacker's,
  `findPasskey` matches it via the legacy branch, the signature check fails, and the victim is
  locked out: exactly the denial of service KOL-036 claims to close. Including
  `browserCredentialId(passkey.credentialID)` in the query's `$in` would close it. The test suite
  only exercises the covered direction (legacy-stored victim blocks a current-form copy), so
  nothing catches this.
- [x] **(KOL-041) Tag suggestions in the entity editor from `GET /tags`** (routine 2026-09-18, 541497c)
  Wishlist "Tag autocomplete on entry editor". The workspace-scoped `GET /tags` (`server/src/routes/tags.js`) exists, but no client
  code calls it. The editor's tags field is a plain comma-separated input (`client/src/components/EntityEditor.vue:28-32`,
  `tagsInput`). Build: `client/src/api/tags.js` `getTags()`, using the same `req` shape as `client/src/api/entityTypes.js`. In
  `EntityEditor.vue`, fetch once on mount and list up to 8 workspace tags matching the token after the last comma, case-insensitive
  (prefix matches first, then substring matches), excluding tags already entered. A click, or arrow keys then Enter, replaces that
  token and appends `, `; Esc closes the list without closing the editor. Use ARIA combobox attributes (`role="combobox"`,
  `aria-expanded`, `aria-controls`, `aria-activedescendant`). The input stays a text input, and a failed fetch just means no
  suggestions. Verify: new `client/src/components/EntityEditor.test.js` mocking `/tags`: typing `ca` after `alpha, ` lists the
  matching tags but not `alpha`; choosing `castle` gives `alpha, castle, `; a failed fetch renders no list and the typed tags still
  save; `cd client && yarn test && yarn build` green. Out of scope: bulk tag rename/merge, tag colours, any server change.
- [x] **(KOL-040) Mobile: leaving Settings through the tab bar must not leave the settings overlay armed** (routine 2026-09-18, 66a2186)
  Found by the KOL-021 grader and still open. The sidebar's Settings button (`openSettings`, `client/src/components/WikiLayout.vue:256`)
  sets `settingsOpen` along with `mobileTab = 'settings'`. `setMobileTab` (:248) changes only `mobileTab`, and mobile portrait has
  no ✕, so the flag stays set. Rotating to landscape, or anything else that stops the portrait query matching, then brings back the
  full-screen Settings/Delete-account overlay the user had left. Build: `setMobileTab` clears `settingsOpen` whenever the new tab is
  not `settings`. Verify: in `client/src/components/WikiLayout.test.js`, following the test at :69, emit `settings` from
  `EntitySidebar`, click the list tab, and assert the Passkeys group is unmounted; `cd client && yarn test && yarn build` green. Out
  of scope: settings layout, adding a close button on mobile.
- [x] **(KOL-039) Dedup key: trim a title before stripping its leading article** (routine 2026-09-18, 8d371cb)
  Found by the KOL-001 grader and still open. `normalizeTitle` (`server/src/lib/similarity.js:39`) strips `the|a|an` before it trims,
  so `'  The Iron Gate'` keys as `the iron gate`. That misses the exact match against an existing "The Iron Gate", and it misses the
  fuzzy fallback too (≈0.64 < `DUPLICATE_THRESHOLD` 0.72, `server/src/lib/draftNormalizer.js:17`). A padded generated title
  becomes a duplicate entity instead of an update. Callers: `draftNormalizer.js` (:157, :180, :215, :274) and
  `server/src/lib/producers/dockerCompose.js`. No model persists a normalized key, so no migration. Build: collapse and trim
  whitespace before the article strip. Verify: flip the test at `server/tests/unit/similarity.test.js:72-79`, which pins the quirk,
  to assert `normalizeTitle('  The Iron Gate  ') === normalizeTitle('The Iron Gate')`; add `server/tests/unit/draftNormalizer.test.js`,
  where `normalizeDraft` with `existingEntities: [{ _id, title: 'The Iron Gate' }]` and a raw entity titled `'  The Iron Gate'`
  yields `op: 'update'` with `matchedBy: 'exact-normalized-title'`; `cd server && yarn test` green. Out of scope: trimming the
  `proposed` titles stored on drafts (training records), and any change to the threshold.
- [x] **(KOL-038) `GET /auth/me` answers 401 and ends the session when its user no longer exists** (routine 2026-09-17, b2e740e)
  The KOL-021 Decision Log entry's known gap: after `DELETE /auth/account`, the user's other sessions still hold the deleted id.
  Tenant routes refuse them, but `GET /auth/me` (`server/src/routes/auth.js:122`) reads only the session, answers
  `{ authenticated: true }`, and so the client (`client/src/App.vue:12-20`) shows the wiki to a deleted account. Build: `/auth/me`
  checks `User.exists({ _id: req.session.userId })`. When the user is gone, it destroys the session, clears the cookie with its own
  attributes (as :495-502 does) and answers the same 401 `{ authenticated: false }` as an anonymous caller. A lookup error answers
  500, never 200. Update the comment at :497-500 and the Known gaps sentence in the Decision Log. Verify: in
  `server/tests/http/accountDeletion.test.js`, two agents sign in as one user and the first deletes the account; the second's
  `GET /auth/me` is 401 `{ authenticated: false }` and expires `connect.sid` (`clearsSessionCookie`); the `GET /auth/me` tests in
  `auth.test.js` stay green; `cd server && yarn test` green. Out of scope: finding the user's other sessions in the store (connect-mongo
  stores them serialized, not queryable by user), changes to `requireAuth`/`requireActor`.
- [x] **(KOL-037) Session cookie domain from the environment, not hardcoded to Daniel's instance** (routine 2026-09-17, 3632951)
  `createApp` sets `cookie.domain` to `'.kol-emet.danielecker.dev'` whenever `NODE_ENV=production` (`server/src/app.js:72`). This
  is the only instance domain in `server/src`, so any other deployment of the product issues cookies its browsers reject. Also,
  `POST /auth/logout` clears the cookie with a bare `res.clearCookie('connect.sid')` (`server/src/routes/auth.js:116`), which the
  comment at :494 says misses the domain-scoped production cookie. Build `server/src/lib/sessionCookie.js`:
  `sessionCookieOptions(env)` (httpOnly; secure and `sameSite: 'none'` in production, `'lax'` otherwise; `domain` from
  `SESSION_COOKIE_DOMAIN`, host-only when unset) used by `createApp`, and `clearSessionCookie(req, res)`, which reads the
  attributes from `req.session.cookie` before destroy. Logout and `DELETE /auth/account` (:495-502) both call the helper. Document
  the variable in `server/.env.example`. needs-human: Daniel sets `SESSION_COOKIE_DOMAIN=.kol-emet.danielecker.dev` on Railway
  before this deploys; otherwise signed-in browsers end up holding two `connect.sid` cookies. Verify:
  `server/tests/unit/sessionCookie.test.js` covers production with the variable, production without it, and development; in
  `server/tests/http/auth.test.js`, logout's expiring Set-Cookie carries the same Path, HttpOnly and SameSite as the login cookie;
  `grep -rn "danielecker" server/src` prints nothing; `cd server && yarn test` green. Out of scope: cookie name, CORS and WebAuthn
  settings (already env-driven).
- [x] **(KOL-036) Refuse a passkey whose credential id is already registered to any account** (routine 2026-09-17, 2200ec3)
  The known gap in the Decision Log's KOL-024 entry: `POST /auth/webauthn/register/complete` (`server/src/routes/auth.js:150`)
  pushes the verified credential without checking whether any account already holds that id, which WebAuthn §7.1 requires.
  `login/begin` lists an account's ids to anyone who knows its email, so a crafted authenticator can register a copy on a second
  account and make the sign-in lookup (`User.findOne(credentialIdQuery(...))`, :215) ambiguous. Build: after verification, and
  before `user.passkeys.push`, run `User.exists(credentialIdQuery(passkey.credentialID))` (it matches both stored forms,
  `server/src/lib/passkeyIds.js:86`). If a match is found, answer 409 `{ error: 'This passkey is already registered' }` and save
  nothing. Use the same answer whether the holder is the caller or another account. Log at light with the source route, and put the
  `shortId` at verbose. Update the Known gaps sentence in the KOL-024 Decision Log entry. Verify: in
  `server/tests/http/passkeys.test.js` (real P-256 keys, nothing stubbed), alice registers credential X; bob registering the same X
  gets 409 and still has no passkeys; alice registering X again gets 409 and keeps exactly one; X stored in the legacy
  double-encoded form on alice also blocks bob; `cd server && yarn test` green. Out of scope: a unique index on
  `passkeys.credentialID` (an Atlas index change; the check-then-push race stays a documented gap), and `login/begin`'s listing.
- [x] **(KOL-035) Throttle failed password and passkey sign-in attempts** (routine 2026-09-17, 9d9f3b2)
  Nothing limits guessing today: `POST /auth/login` (`server/src/routes/auth.js:90`) runs a bcrypt compare for every request, and
  the Decision Log (KOL-021 entry) records that the password check is not rate-limited, including the one in `DELETE /auth/account`
  (:445). Build `server/src/lib/attemptLimiter.js`: `createAttemptLimiter({ max, windowMs, now = Date.now })` with fixed-window
  counters in a `Map`, expired entries pruned on access. Count failures only: per lowercased email (default 10 per 15 min) and per
  `req.ip` (default 100 per 15 min; `trust proxy` is already set in `server/src/app.js:52`). Check before the bcrypt compare, so a
  blocked key costs no hash. Answer 429 `{ error: 'Too many attempts. Try again later.' }` with `Retry-After`, byte-identical for
  known and unknown emails (the no-enumeration rule `auth.test.js:382` pins). A successful sign-in resets that email's counter.
  Apply to `POST /auth/login`, failures of `POST /auth/webauthn/login/complete` (keyed by IP; that body has no email), and failed
  re-authentication in `DELETE /auth/account` (keyed by user id). Build the limiter inside `createApp` from an `authLimits` option
  (defaults from env) so every test app gets fresh counters. Add tiered logging `AUTH_LIMIT_LOG_LEVEL` (off/light/normal/verbose,
  shaped like `logPasskey`): light logs each block with the key kind and the source route and never the email. Add a Decision Log
  line. Verify: `server/tests/unit/attemptLimiter.test.js` with an injected clock (blocks at max+1, the window expiry unblocks,
  reset clears); a new describe in `server/tests/http/auth.test.js` on an app built with `authLimits: { perEmail: 3 }`: three wrong
  passwords, then 429 even with the right one; an unknown email gets the identical 429 body; another email is still 401; `cd server
  && yarn test` green. Out of scope: counters shared across several API instances (in-process today), CAPTCHA or signup throttling,
  account lockout, `/oauth/token`.
- [x] **(KOL-034) Backlog audit: file new candidates under Proposed** (routine 2026-09-17, 63782a7)
  A standing upkeep item, last on purpose: it runs only when nothing above it is claimable. Candidate sources, in
  order: `docs/roadmap.md`, `docs/build-plan.md`, `docs/generator-v1-plan.md` "Remaining work", `docs/wishlist.md`,
  the Decision Log in `kol_emet_spec.md`, the outcomes under Completed Items and the review files under
  `ops/routine/reviews/`, and TODO/FIXME comments. For every candidate grep the code and `git log` and confirm it
  is NOT built before filing it; re-proposing a shipped feature is the failure this item exists to prevent. File
  3–8 items under `## Proposed` in this file's exact format (next free ids, never reuse one): a one-line title,
  then an indented body with what to build, the files involved, the verify commands, and what is out of scope.
  Every item must serve the public multi-tenant product (CLAUDE.md). Tag every filed item `[proposed]` — Daniel
  promotes one by deleting the tag, and the daily update lists them. Skip anything needing a credential, a paid
  generator run, an Atlas index change or a product decision unless the item IS that decision. Then renew this
  item: append a copy of this block at the bottom of `## Workqueue Items` with the next free id and the tag
  `[not-before: <today + 7 days as YYYY-MM-DD>]`, so it runs weekly. The PR touches only FEATURES.md. Verify:
  `node <orchestrator> lint kol-emet --worktree` exits 0 (the `<orchestrator>` path is the one this runbook names
  for `diff-policy`).
- [x] **(KOL-033) First vertical-ingestion producer: a docker-compose.yml becomes a reviewable Draft** (needs KOL-030) (routine 2026-09-17, 0bc4ff9)
  `Draft.source.producer` (`server/src/models/Draft.js`) is the seam the roadmap names for vertical ingestion and has one value,
  `braindump`. Build a deterministic producer — no LLM call, no budget check, no `reserveGeneration`. Parser
  `server/src/lib/producers/dockerCompose.js`: `parseCompose(text, { existingEntities })` → `{ items, dropReasons }` in exactly the
  item shape `normalizeDraft` emits (`server/src/lib/draftNormalizer.js`: server-assigned `localKey`/`seq`, `kind`, `op`, `proposed`
  matching `entityPayloadSchema`/`relationshipPayloadSchema` in `draftItemSchema.js`, `input.evidence.quote` = the YAML line that
  produced the item, exact-normalized-title dedup via `normalizeTitle` setting `op: 'update'`, `targetEntityId`,
  `matchedBy: 'exact-normalized-title'`). Mapping: each `services.<name>` → an entity of category Service, or Data Store when `image`
  matches a short known list (postgres, mysql, mariadb, mongo, redis, memcached, elasticsearch, rabbitmq, kafka, minio), with an
  `attribute` block each for `image` and `ports`; `depends_on` (list or map form) and `links` → a "Depends on" group with
  Dependent/Dependency roles; an env value holding a URL whose host is another service name → a "Calls" group (Caller/Callee); a URL
  whose host is not a service → one External Dependency entity per host plus a "Depends on" group. Add the `yaml` package to
  `server/package.json` (the one new dependency); parse errors are a 400 naming the line. Route `POST /drafts/compose` in
  `server/src/routes/drafts.js`, body `{ text, filename? }` (the client extracts text in the browser like `importFile.js` already
  does), returning 201 with the draft: `status: 'ready'`, `source.producer: 'docker-compose'`, `producerVersion: 'docker-compose@1'`,
  `textHash` as `POST /drafts` computes it, `grounding.categories` from `getCategories`; extend the `producer` enum. Client: `.yml`/
  `.yaml` in `client/src/lib/importFile.js`, `createComposeDraft` in `client/src/api/drafts.js`, and `BraindumpInput.vue` routes a
  compose file to it and hands the result to the existing review stage in `GeneratorOverlay.vue` — `DraftReview.vue` and the applier
  are untouched. Document the route in `docs/api.md` and add the Decision Log line. Verify: `server/tests/unit/dockerCompose.test.js`
  against a fixture `server/tests/fixtures/docker-compose.yml` (web + worker with `depends_on`, postgres and redis images, a
  `DATABASE_URL` pointing at postgres, an external `https://` URL) asserting categories, the Depends-on/Calls groups, the External
  Dependency, and that a second parse against existing entities of the same titles yields updates; `server/tests/http/composeDraft.test.js`
  registering with `template: 'software-architecture'`, posting the fixture, asserting the producer fields, then `decide-clean` +
  `apply` lands the entities with those categories; `yarn test` green. Out of scope: k8s/OpenAPI/repo producers, drift detection,
  LLM enrichment of the parsed graph, any change to the review UI.
- [x] **(KOL-031) Onboarding: choose a template on signup** (needs KOL-030) (routine 2026-09-17, 5bcc3b9)
  Registration already seeds the personal workspace from the Worldbuilding template by default, and the empty states exist
  (`EntitySidebar.vue:64-80` list, `GraphView.vue:13-15` graph, the generator's input stage), so a new user never lands blank. What
  is missing is the choice. Build: a public `GET /templates` (no auth — it is shown before an account exists; mount in
  `server/src/app.js` next to `/auth`) returning `listTemplates()`; `POST /auth/register` answers 400 for a `template` that
  `hasTemplate` rejects, creating nothing, instead of silently seeding Worldbuilding via `getTemplate`'s fallback; `register` in
  `client/src/api/auth.js:15` takes an optional `template`; in `client/src/views/LoginView.vue` register mode, a radio group "Start
  with" listing the fetched templates (name + description), defaulting to worldbuilding, above the disclosure line, with the
  credential inputs and their `autocomplete` attributes untouched. Document the route in `docs/api.md`. Verify: `server/tests/http/auth.test.js` —
  register with `template: 'software-architecture'` seeds that registry, an unknown key is 400 with no `User` or `Workspace` created,
  and `GET /templates` lists both without a session; `client/src/views/LoginView.test.js` — the picker renders the fetched templates,
  defaults to worldbuilding, and `register` is called with the chosen key; `cd server && yarn test`, `cd client && yarn test && yarn build`
  green. Out of scope: switching a workspace's template later, starter-content or empty-state changes, a public template gallery.
- [x] **(KOL-030) Phase 6 step 5: ship the Software Architecture template alongside Worldbuilding** (needs KOL-027) (routine 2026-09-17, 627b0a7)
  Templates already exist as code-defined bundles: `server/src/config/templates.js` (`TEMPLATES`, `getTemplate`) holds Worldbuilding
  (today's six types with colours, 38 relationship types, two starter entities, one group, one open question) and `seedWorkspace` in
  `server/src/lib/workspaceSeeder.js` seeds it at registration (`server/src/routes/auth.js:69`, which already accepts
  `req.body.template`). The second template was withheld only because the enum would reject its names. Build: add
  `'software-architecture'` (`name: 'Software Architecture'`) with `entityTypes` Service, Data Store, API, Team, External Dependency
  (ordered, each with a `{ bg, text }` colour pair distinct from the six worldbuilding ones), `relationshipTypes` in the same
  `scope: 'group'` / `scope: 'member'` shape as Worldbuilding — group labels Depends on, Owned by, Calls, Exposes with a member-role
  pair each (e.g. Dependent/Dependency, Owner/Owned, Caller/Callee, Provider/Endpoint; `sourceCategory`/`targetCategory` hints such as
  Team → Service for Owner) — and a small starter set mirroring Worldbuilding's shape (one Service, one Data Store, one Depends-on
  group, one open question). Export `listTemplates()` returning `[{ key, name, description }]` and `hasTemplate(key)`; rewrite the
  header comment that says only the worldbuilding template is real. Verify: extend the `seeding` describe in
  `server/tests/http/entityTypes.test.js` — registering with `template: 'software-architecture'` yields exactly the five types in
  order with colours and relationship types including the four group labels, while a default registration still yields the six;
  `yarn test` green. Out of scope: a template picker on signup and a public listing route (KOL-031), changing an existing
  workspace's template, an admin UI for templates.
- [x] **(KOL-029) Phase 6 step 4: client pills, filters, pickers and colours read from /entity-types** (needs KOL-027) (routine 2026-09-17, def7dab)
  Every client category list is hardcoded: `client/src/config/categories.js` (`CATEGORIES`, `CAT_COLORS`) feeds the pill row in
  `client/src/components/EntitySidebar.vue:41,90`, the pickers in `EntityEditor.vue:17-19,123` and `EntityHeader.vue:37-38,65,75`, and
  the colours in `SidebarCard.vue:17,27` and `generator/DraftItemCard.vue:71,85`. Build: `client/src/api/entityTypes.js`
  (`getEntityTypes()` → `GET /entity-types`, same `req` shape as `client/src/api/entities.js`) and a `useEntityTypes` composable in
  `client/src/composables/` that fetches once when `WikiLayout.vue` mounts and exposes the ordered names plus a `styleFor(name)`
  returning `{ bg, color }` from the registry's `{ bg, text }` pair, with today's `{ bg: '#333', color: '#aaa' }` fallback for a name
  the registry lacks; move the five consumers onto it and delete `config/categories.js`. `client/src/components/EntityCard.vue`
  carries its own copies (:91,105) but nothing imports it — delete it rather than migrate it. `config/defaultBlocks.js` stays keyed
  by name (unknown names already get no defaults). No visual change for the six seeded types, whose colours the registry carries.
  Verify: `cd client && yarn test && yarn build` green, with a new `client/src/components/EntitySidebar.test.js` (pattern:
  `WikiLayout.test.js`) that mocks `/entity-types` and asserts the pills render the fetched names in order and a name absent from the
  registry still renders with the fallback colour; `grep -rn "config/categories" client/src` prints nothing. Out of scope: creating
  or editing types from the UI, icons (render none until a type has one), the MCP layer (KOL-028).
- [x] **(KOL-028) Phase 6 step 3: MCP and chat read entity types from the registry** (needs KOL-027) (routine 2026-09-17, dd0488c)
  `server/src/routes/mcp.js` still declares `category: z.enum(CATEGORIES)` on `search_entities` (:124), `create_entity` (:170) and
  `update_entity` (:201), and `server/src/routes/chat.js:150` hands the in-app assistant the same frozen list. Build: those three
  become `z.string()` with a `.describe()` telling the agent to call `list_entity_types` for the valid names (the schema validator
  from KOL-027 refuses anything else, so `create_entity` with an unregistered name throws its message); add a `list_entity_types`
  tool returning the workspace's types (`name`, `icon`, `color`, `order`, sorted like `GET /entity-types`) scoped by
  `mcpWorkspaceId()`; update the `create_entity`/`update_entity` descriptions; in `chat.js` build the `search_entities` tool's
  `category` enum per request from `await getCategories(req.workspaceId)` (the route has `resolveWorkspace`, `chat.js:324`) instead
  of the module constant. Docs: add the tool row to the table in `docs/architecture.md` (~line 69-81) and the MCP Tools table in
  `CLAUDE.md`; drop the `CATEGORIES` import from both routes. Verify: extend `server/tests/http/mcp.test.js` — the `tools/list`
  contract at `:582-594` goes from 13 to 14 names including `list_entity_types`; `list_entity_types` as alice returns only alice's
  types; `create_entity` with a registered custom type succeeds and with an unregistered one errors without writing; `yarn test`
  green. Out of scope: the per-user MCP identity (KOL-014), the client (KOL-029).
- [x] **(KOL-027) Phase 6 step 2: drop the Entity category enum; the EntityType registry alone gates category names** (routine 2026-09-17, 3e6d7ab)
  KOL-020/022 already built the registry, the write-time check (`categoryValidator` in `server/src/lib/entityTypeRegistry.js`, on
  `Entity.category` and `RelationshipType.sourceCategory/targetCategory`), idempotent per-workspace seeding (`seedEntityTypes` in
  `server/src/lib/workspaceSeeder.js`, tested at `server/tests/http/entityTypes.test.js:165`) and the backfill
  `server/scripts/seed-entity-types.js`. What remains is the enum itself. Build: remove `enum: CATEGORIES` from
  `server/src/models/Entity.js:22` (the validator stays and is now the only gate; keep its clear 400 message); in
  `isRegisteredCategory`, a workspace with no types is checked against `CATEGORIES` explicitly instead of returning true, so an
  unseeded or pre-registry workspace keeps today's behaviour; in `server/src/routes/entityTypes.js` drop `canonicalCategory` and
  `notACategory` (any non-blank name is creatable), and make a rename cascade — rename the type, then `updateMany` the workspace's
  `Entity.category` and `RelationshipType.sourceCategory/targetCategory` from the old name to the new — while delete keeps its
  in-use 409 and the last-type 409; `getCategories(workspaceId)` in `server/src/config/categories.js` becomes an async registry
  lookup (names sorted by `order`, falling back to `CATEGORIES` when the workspace has none) and its callers follow:
  `server/src/lib/generator.js:162` and `entityPayloadSchema`/`validateItemPayload` in `server/src/lib/draftItemSchema.js:30`
  (callers `server/src/routes/drafts.js:270` and `server/tests/unit/draftItemSchema.test.js`); `CATEGORIES` stays exported as the
  seed list. Update the tests the enum backed: `server/tests/models/entity.test.js` (an unknown category is still rejected in a
  seeded workspace and in an unseeded one), `entityTypes.test.js:212` (a custom name such as "Vehicles" is now 201 and an entity can
  use it) and `:345` (a rename of an in-use type is 200 and cascades to the entities and relationship types that named it). Update
  `docs/api.md` rows for `POST/PUT /entity-types`, the comment blocks in `EntityType.js`, `entityTypeRegistry.js`, `categories.js`
  and `config/templates.js` that say the enum stands, and add the step-2 line to the Decision Log in `kol_emet_spec.md`. Verify:
  `cd server && yarn test` green, including a rejected unknown category and the existing idempotent-seed test. Out of scope: the MCP
  and chat category lists (KOL-028), the client (KOL-029), any second template (KOL-030).
- [x] **(KOL-032) Scope the two unscoped populate() calls so a planted foreign id never resolves** (routine 2026-09-17, 05679a6)
  The known gap in `docs/data-model.md` ("Known gap", ~line 405): `Entity.open_questions` is populated unscoped in
  `server/src/routes/entities.js:52,63,121`, `server/src/routes/changelog.js:51` (rollback) and `server/src/routes/mcp.js:140,154,216`
  (`search_entities`, `get_entity`, `update_entity`); `OpenQuestion.entry_ids` in `server/src/routes/openQuestions.js:14,25,94` and
  `mcp.js:257` (`list_open_questions`). A caller who writes another tenant's id into either array reads back its title or question
  text. Build: every one of those populates takes `match: { workspaceId: <the request's or the MCP user's workspace> }` and the
  routes drop the `null` entries populate leaves for unmatched ids; `stripTenancy` in `entities.js:31` also strips `open_questions`
  and `relationships` from POST/PUT bodies, since both are server-maintained back-references written only by the open-question,
  relationship-group, applier and seeder code (rollback restores a snapshot and is untouched); `POST/PUT /open-questions` keeps only
  the `entry_ids` that exist in the caller's workspace. Then turn the two `{ todo }` tests at `server/tests/http/tenancy.test.js:402,415`
  into real tests (drop the option, keep the assertions) and add one MCP case in `server/tests/http/mcp.test.js` (`get_entity` on an
  entity carrying a foreign question id returns no foreign text). Update the "Known gap" paragraph in `docs/data-model.md` and the
  roadmap Phase 8 bullet (`docs/roadmap.md:88-91`) to say it is closed. Verify: `cd server && yarn test` green with zero `todo` tests
  left in `tenancy.test.js`. Out of scope: the per-user MCP identity (KOL-014), any change to what `resolveWorkspace` does.
- [x] **(KOL-026) The race is only fixed for UserMemory and Conversation.** (routine 2026-09-16, 8478f74)
  Found by the grader of KOL-023 (medium, server/src/lib/accountDeleter.js:36). The race is only
  fixed for UserMemory and Conversation. Workspace-scoped models (entities, relationship groups,
  open questions and the rest) have no owner guard. A request that looked up its workspace before
  deletion can still insert after the final content sweep, and that row stays forever because a
  re-run finds no workspaces left. The item's defect stays open for all workspace content; the
  diff says so and defers it.
- [x] **(KOL-025) Passkeys on phones: add, list and remove passkeys from Settings** (needs KOL-024) (routine 2026-09-13, b1ae9c6)
  The only way to add a passkey today is the one-time prompt right after signup (`LoginView.vue`,
  `step === 'passkey-prompt'`; `registerPasskey()` has no other caller). A passkey lives on the
  device or password manager that made it, so an account created on a desktop can never get one
  on a phone — cross-device QR sign-in needs the desktop at hand. Build: a "Passkeys" group in
  Settings → Account (`WikiLayout.vue` `.mobile-settings-panel`, a tab on mobile portrait) listing
  the user's passkeys — a label from `deviceType`/`backedUp` ("Synced passkey" / "This device only"),
  added date, last used — with "Add a passkey on this device" and remove. Server:
  `GET /auth/webauthn/passkeys` (`requireAuth`; never returns `publicKey`) and
  `DELETE /auth/webauthn/passkeys/:credentialID` (`requireAuth`, own passkeys only; refuse removing
  the last sign-in method on an account with no password); record `lastUsedAt` on sign-in. Keep
  passwordless "Sign in with passkey" without an email (discoverable credentials, already
  supported). Verify: HTTP tests for list and remove (ownership; `publicKey` never in a response),
  a client test that the Settings group renders and calls the routes. PR `needs-human:` on an
  Android phone and an iPhone, add a passkey from Settings and sign in with it.
- [x] **(KOL-024) Passkey sign-in: credential IDs are stored double-encoded, so no passkey is ever recognized** (routine 2026-09-13, 6bfc564)
  `@simplewebauthn/server` 13 returns `registrationInfo.credential.id` as a base64url string, and
  `POST /auth/webauthn/register/complete` stores `Buffer.from(credential.id).toString('base64url')`,
  which encodes that string a second time. Every lookup compares against the browser's raw id —
  `login/complete` (`passkeys.credentialID === req.body.id`), `login/begin`'s `allowCredentials`, and
  the account-deletion confirmation (`/auth/account/passkey-challenge`, `DELETE /auth/account`) — so
  a registered passkey is answered 401 "Passkey not recognized" on any device. Build: store
  `credential.id` as-is; one helper that matches a stored value against a browser id in both the
  correct and the legacy double-encoded form, used by all three paths; on a successful sign-in
  against a legacy value, rewrite it to the correct form (a lazy migration — no production script);
  send corrected ids in `allowCredentials`; pass `credential.id` to `verifyAuthenticationResponse` as
  the base64url string its type expects, not a Buffer. Also store `createdAt`, `deviceType` and
  `backedUp` from `registrationInfo`, which KOL-025 lists. Verify: unit tests for the helper and the
  lazy rewrite (a legacy value matches once and is rewritten; a correct one matches untouched), and
  the register → login lookup covered with the library's verify functions stubbed or the lookup
  extracted into a tested function; `yarn test` green. PR `needs-human:` sign in with a passkey on a
  real device after the deploy.
- [x] **(KOL-023) The second sweep only shrinks the concurrent-write window; it does not close it.** (routine 2026-09-12, 9e9216a)
  Found by the grader of KOL-015 (medium, server/src/lib/accountDeleter.js:146). The second sweep
  only shrinks the concurrent-write window; it does not close it. Any write that lands after it is
  orphaned for good, because a re-run finds no workspaces left to sweep. The clearest case is chat
  memory extraction, which runs in the background: it makes a slow LLM call and then does
  UserMemory.insertMany({ userId }) (memoryExtractor.js:132). UserMemory is deleted once, after
  the sweep, and never re-checked, so if a chat exchange finishes just before deletion, facts
  about the user can be written after it. That leaves personal data belonging to a hard-deleted
  account.
- [x] **(KOL-022) The 'in use' guard doesn't deliver the promise in the docs and decision log that the registry and…** (routine 2026-09-12, 0641a0f; recorded after the run exited early)
  Found by the grader of KOL-020 (medium, server/src/routes/entityTypes.js:156). The 'in use'
  guard doesn't deliver the promise in the docs and decision log that the registry and data cannot
  drift apart. It only fires when a type is renamed or deleted, and /entities still checks
  category only against the hardcoded enum. So you can delete or rename an unused default type
  (the test itself deletes alice's Timeline with a 204), then create an entity with that category,
  and it succeeds with no registry entry behind it. The reverse also happens: created or renamed
  types that aren't enum values can't be used by any entity. The check also ignores
  RelationshipType.sourceCategory/targetCategory, which store category names too.
- [x] **(KOL-020) Phase 6 step 1: `EntityType` registry model + `/entity-types` routes** (needs KOL-004) (routine 2026-09-10, 9233813)
  Mirror `RelationshipType` (`server/src/models/RelationshipType.js`, `server/src/routes/relationshipTypes.js`) per
  `docs/build-plan.md` Part A; seed the six current categories per workspace; keep the `Entity.category` enum for now
  (`getCategories` in `server/src/config/categories.js` is the seam). Tests: CRUD scoped per workspace, mirroring KOL-004.
  Off the worldbuilding-launch critical path — Daniel should confirm timing before it enters the queue.
- [x] **(KOL-021) Account deletion: the route, the confirmation, and the signup disclosure** (routine 2026-09-10, d5909a3)
  KOL-015 landed the tested cascade (`server/src/lib/accountDeleter.js`) with no caller. Build:
  `DELETE /auth/account` behind `requireActor`, requiring the current password in the body (or a
  fresh passkey assertion) and refusing with 409 when the user is a non-owner member of another
  workspace (the cascade already reports this); on success run the cascade, destroy the caller's
  session (`req.session.destroy`) and clear the cookie, return 204. Client: a "Delete account"
  action at the bottom of settings with a confirmation that requires typing the account email,
  then a signed-out landing. Signup: one line under the form — "You can delete your account and
  all of its data at any time from Settings." Verify: an HTTP test deleting a registered user shows
  every collection empty for that tenant and untouched for a second tenant, the old session cookie
  answers 401 afterwards, and a non-owner member elsewhere gets 409 with nothing deleted.
- [x] **(KOL-015) Account-deletion cascade as a tested library function** (needs KOL-004) (routine 2026-09-10, a5298f7)
  Daniel decided 2026-09-05 that account deletion hard-deletes, drafts included. Build `deleteAccount(userId)` in
  `server/src/lib/accountDeleter.js`: remove the `User`, every `Workspace` they solely own, and every document in those workspaces
  across all models carrying `workspaceId` (grep `server/src/models/`); refuse and report if the user is a non-owner member elsewhere.
  No route yet — `DELETE /auth/account`, its confirmation UI, and the signup disclosure copy are a follow-up tagged `[needs-human]`.
  Verify: `server/tests/lib/accountDeleter.test.js` shows every collection empty for the deleted tenant, untouched for a second tenant.
- [x] **(KOL-011) Sync docs and comments that still say tenancy is "stored, not enforced"** (routine 2026-09-10, 008c194)
  Enforcement shipped (mounts in `server/src/index.js`, `resolveWorkspace`). Fix `CLAUDE.md:74`, `docs/data-model.md:38`,
  `docs/roadmap.md:88` (Phase 8 bullet → done), `docs/wishlist.md:21`, the "Not yet mounted" paragraph in
  `server/src/middleware/workspace.js`, and `docs/architecture.md:90-91` (providers now include OpenRouter and `steadfast` — see
  `server/src/lib/aiProviders.js`). Add `resolveWorkspace` to every guarded row of the `docs/api.md` mount table. No behaviour change.
  Verify — must print nothing: `grep -rn -i "not yet enforced\|not yet filtered\|stored today, not filtered\|Not yet mounted\|known future addition" CLAUDE.md docs server/src`
- [x] **(KOL-010) Add Vitest to the client and test the login form's credential-manager attributes** (routine 2026-09-10, 909e68e)
  Add `vitest`, `@vue/test-utils`, `jsdom` devDependencies and `"test": "vitest run"` to `client/package.json`; a
  `test: { environment: 'jsdom' }` block in `client/vite.config.js`. First test `client/src/views/LoginView.test.js`: the email
  input has `autocomplete="email"`; the password input has `current-password` in login mode and `new-password` in register mode;
  the form has `autocomplete="on"` — the CLAUDE.md password-manager rule made executable. Verify: `cd client && yarn test` green
  and `yarn build` still succeeds. Out of scope: passkey flows, any visual change.
- [x] **(KOL-009) Unit tests for draft validation and the export tripwire** (needs KOL-001) (routine 2026-09-10, 5c2efe5)
  `server/tests/unit/draftItemSchema.test.js`: `validateItemPayload` accepts a minimal entity / relationship / open_question; rejects
  unknown keys (`.strict()`), a relationship with < 2 members, and a member carrying both `localKey` and `refId`; unknown kind →
  `{ ok: false }`. `server/tests/unit/draftExporter.test.js`: `makePseudonymizer` throws without a secret and is deterministic with
  one; `assertScrubbed` throws naming the path when a 24-hex id survives; `toJsonl` on a hand-built draft yields one line whose
  `schema === EXPORT_SCHEMA` with no ObjectId anywhere. Pure — no DB. Verify: `yarn test` green. Out of scope: `normalizeDraft` (KOL-016).
- [x] **(KOL-008) Unit tests for the SSE broadcaster and the pricing table** (needs KOL-001) (routine 2026-09-09, 822f840)
  `server/tests/unit/broadcaster.test.js` with fake `res` objects: `broadcast` without `workspaceId` writes to nobody; delivers only
  to clients in the matching workspace; honours `excludeClientId`; a throwing `res.write` evicts that client. Call `.unref()` on the
  keep-alive `setInterval` in `server/src/lib/broadcaster.js` so the test process can exit (no production effect — the HTTP server
  keeps the loop alive). `server/tests/unit/pricing.test.js`: `costMicros` rounds up (1 token ≥ 1 micro), unknown model → `FALLBACK_PRICE`,
  provider `steadfast` → `SELF_HOSTED_PRICE`, `isEstimatedPrice` false for self-hosted, `formatMicros(3_500_000) === '$3.5000'`. Verify: `yarn test` green. Out of scope: `usageMeter` DB paths.
- [x] **(KOL-007) Fail closed on /mcp when MCP_BEARER_TOKEN is unset in production** (needs KOL-006) (routine 2026-09-09, 5cd2160)
  The auth middleware in `server/src/routes/mcp.js` skips the check entirely when the token is unset ("dev mode"). Keep that when
  `NODE_ENV !== 'production'`; in production answer 503 `{ error: 'MCP not configured' }` and log once at startup. `requireAuth`
  (`server/src/middleware/auth.js`) needs no change — an unset `BEARER_TOKEN` can never match — add a test proving exactly that.
  Verify: new cases in `mcp.test.js` (prod+unset → 503, dev+unset → 200) pass; `yarn test` green. Out of scope: token rotation.
- [x] **(KOL-006) MCP endpoint tests: auth gate, tool list, workspace scoping** (needs KOL-004) (routine 2026-09-09, b06b8ff)
  `server/tests/http/mcp.test.js`: listen on port 0 with `createApp` and drive `/mcp` using the SDK's `Client` +
  `StreamableHTTPClientTransport` (`@modelcontextprotocol/sdk` is already a dependency). With `MCP_BEARER_TOKEN` set: missing/wrong
  token → 401; correct token → `tools/list` returns the 13 names in `docs/architecture.md`; after `setMcpUser(A)`
  (`server/src/lib/mcpUserStore.js`) `search_entities` returns only A's entities and `get_entity` on B's id throws.
  Verify: `yarn test` green. Out of scope: the identity model itself (KOL-014).
- [x] **(KOL-005) Auth route tests: registration, login, logout, session** (needs KOL-003) (routine 2026-09-09, 071fd0b)
  `server/tests/http/auth.test.js`: duplicate email → 409; email stored lowercased (`server/src/models/User.js`); wrong password and
  unknown email return byte-identical 401 bodies (no account enumeration); `GET /auth/me` is 401, 200 after login, 401 after
  `POST /auth/logout`; registration creates exactly one `Workspace` whose `members[0].role === 'owner'` and at least one seeded
  `RelationshipType`. Verify: `yarn test` green. Out of scope: WebAuthn ceremonies (need a browser authenticator); any auth change.
- [x] **(KOL-004) Tenancy isolation integration test across two registered users** (needs KOL-003) (routine 2026-09-08, 2b85c43)
  `server/tests/http/tenancy.test.js` with `createApp` + memory DB + two supertest agents: register A and B through the real
  `POST /auth/register` (real `seedWorkspace`); A creates an entity; B `GET /entities/:id` → 404 (not 403, per
  `server/src/routes/entities.js`), B's `GET /entities` never lists it, B's `PUT`/`DELETE` → 404; a `POST /entities` from B carrying
  A's `workspaceId` lands in B's workspace (`stripTenancy`). Same shape for one `/relationship-groups` and one `/open-questions` route.
  Verify: `yarn test` green, and the suite FAILS with `resolveWorkspace` removed from a mount in `server/src/app.js` (try locally, restore). Out of scope: MCP tenancy (KOL-006).
- [x] **(KOL-003) Add an in-memory MongoDB harness and the first model tests** (needs KOL-002) (routine 2026-09-08, c36de46)
  Add `mongodb-memory-server` devDependency and `server/tests/helpers/db.js` exporting `connect()`/`clear()`/`disconnect()` (one
  `MongoMemoryServer` per test file, collections dropped between tests). If the mongod binary download fails in the routine's
  sandbox, record this item as Blocked — never substitute a live URI. `server/tests/models/entity.test.js`: `Entity` rejects an
  unknown `category` and an unknown block `type` (`BLOCK_TYPES`, `server/src/models/Entity.js`); `Workspace.aiBudget.grantedMicros`
  defaults to `AI_TRIAL_GRANT_MICROS`. Verify: `cd server && yarn test` green. Out of scope: route tests.
- [x] **(KOL-002) Extract an app factory and add the first HTTP tests (OAuth PKCE)** (needs KOL-001) (routine 2026-09-08, db59a43)
  Move everything in `server/src/index.js` except `mongoose.connect` + `app.listen` into `server/src/app.js` exporting
  `createApp({ sessionStore })` (default = the existing `MongoStore`; tests pass `new session.MemoryStore()` so no DB is touched);
  `index.js` becomes a bootstrap importing it — mount order and middleware unchanged. Add `supertest` as a devDependency;
  `server/tests/http/oauth.test.js`: discovery doc lists `S256`; `POST /oauth/token` with a wrong verifier → 400 `pkce mismatch`; a
  consumed code reused → 400; `GET /entities` with no session/token → 401. Verify: `yarn test` green; `yarn start` still boots. Out of scope: DB tests.
- [x] **(KOL-001) Add the server test runner and the first unit test (trigram similarity)** (routine 2026-09-08, c4d607e)
  Add `"test": "node --test \"tests/**/*.test.js\""` to `server/package.json` — Node's built-in `node:test` + `node:assert/strict`,
  no new dependency (Node 22+ for the glob; the dev box runs 24). Create `server/tests/unit/similarity.test.js` covering
  `similarity`, `normalizeTitle`, `findSimilar` from `server/src/lib/similarity.js`: identical strings → 1, empty vs non-empty → 0,
  "The Iron Gate" and "iron gate" normalize to one key, `findSimilar` drops exact case-insensitive matches.
  Verify: `cd server && yarn test` exits 0 with 6+ passing tests. Out of scope: DB, HTTP, or client tests.
