# Kol Emet — Wishlist

Unordered backlog of ideas and nice-to-haves. Not committed to, just captured.

## Frontend — UX
- ✅ Keyboard shortcuts (`/` to focus search, `Esc` to close the topmost layer, `n` for a new entity) — shipped 2026-10-07 (KOL-063)
- ✅ `?` cheatsheet overlay for the shortcuts, derived from the binding map — shipped 2026-10-10 (KOL-072); user-configurable bindings are still open
- Mobile-optimized layout
- ✅ Drag-to-reorder blocks in the entity detail panel, over the same `vuedraggable` handle the
  whole-entity editor uses, handed up as one whole-`blocks` write — shipped 2026-12-11 (KOL-178).
  The accessibility half shipped 2026-12-19 (KOL-187): the handle is a `<button>` named for the
  block and its position ("Move quote block, 2 of 5") on both surfaces, the arrow keys move it one
  slot per press with focus kept on the handle, and the move is announced in an `aria-live` region.
  A handle-local binding is deliberately **not** in the `useKeyboardShortcuts` map — that map owns
  the app's global keys and renders the `?` cheatsheet from them. **User-configurable bindings are
  still open** (KOL-072)
- Resize handle on the list/panel split boundary — ✅ shipped 2026-12-22 (KOL-190): a focusable
  `role="separator"` on the boundary, moved by a drag, by the arrow keys one step per press and by
  `Home`/`End` to each bound, with the width a percentage on the layout root clamped to 15–75% and
  kept per browser in `localStorage`. The chat panel's left edge followed 2026-12-27 (KOL-197):
  the same three gestures on the same four rules, 20–80% of the window with 30% the default
  (today's 380px at 1280), stored under `CHAT_WIDTH_PCT`. The machinery was generalized rather
  than copied — `composables/usePaneWidth.js` is parameterized by the track (an element, or the
  viewport for a `position: fixed` pane) and the edge the pane grows from, and `useSplitWidth.js`
  and `useChatWidth.js` are its two configurations, so the clamp-and-store rules exist once. The
  conversation sidebar is an inset of the panel now (`sidebar-open` adds its 180px to the stored
  width instead of replacing it with 560px), and the layout's `margin-right` on the detail panel
  reads the published width instead of a hard 380px. **Resizing the generator overlay and the
  graph is still open**, as is a per-account width (that one needs the user-preferences surface the
  shortcuts half of KOL-072 is still waiting on)
- Entry detail panel — full styling polish pass (in progress)

## Frontend — Features
- Gallery block — ✅ images by URL (validated `{ url, caption }` rows, rendered with captions,
  lazily and with no referrer) shipped 2026-11-16 (KOL-142). Editing those rows *where they are
  read* shipped 2026-12-30 (KOL-201): a pencil on the block opens the same URL + caption list the
  whole-entity editor has, inside the one-at-a-time edit lock (KOL-166) and under KOL-156's rule
  that only a write that landed closes an editor — so captioning an image no longer means a round
  trip through the editor that rewrites the entity's whole `blocks` array. The same item closed the
  half KOL-150 named and left: both surfaces check a row against the rules the server already
  states (`http:`/`https:` parsed not pattern-matched, the URL, caption and row-count caps) before
  it is sent, from one shared `client/src/lib/galleryRows.js`, and name the row that is wrong
  beside that row rather than taking a 400 that names the block. **Uploads and hosting are still
  open** — that is the half needing a storage credential and a bill — as is drag-to-reorder of rows
  *within* a gallery
- Entry linking from sidebar — clicking a [[link]] from search results
- ✅ Tag autocomplete on entry editor — shipped 2026-09-18 (KOL-041)
- ✅ Bulk tag operations — workspace-wide tag rename, merge and delete, shipped 2026-10-06 (KOL-053);
  tagging several entities at once shipped 2026-12-23 (KOL-192): `POST /tags/bulk { entityIds, add,
  remove }` and a selection mode in the sidebar (a tick per card, a count and Clear above the list,
  an add/remove form over the `GET /tags` vocabulary). Bulk category change shipped 2026-12-27
  (KOL-196): `POST /entities/bulk-category { entityIds, category }` and a type picker in the same
  selection bar, over the registry the pills are drawn from. It is the half Phase 6 made
  unavoidable — entity types are per-workspace, so a type added to a workspace already holding
  three hundred entities left every one of them on the type it was created with. The target is
  checked with `isRegisteredCategory`, so a bulk write cannot do what a single write refuses, and
  each moved entity gets its own `ChangeLog` row and so rolls back on its own. Bulk delete shipped
  2026-12-30 (KOL-202): `POST /entities/bulk-delete { entityIds }` and a Delete in the same bar that
  asks first and names the count. Each entity goes through the body `DELETE /entities/:id` already
  runs — the relationship-group prune and `logDelete` — so every one of them keeps its own
  `ChangeLog` row and comes back on its own from Settings → Recently deleted (KOL-060), which is
  what made the confirmation safe to offer. **Still open on the same theme: bulk relationship
  writes.** Selecting from the graph or the activity feed is open too; "select everything matching
  this filter" is deliberately not planned, since the selection is of ticked rows on purpose
  (`useSelection.js`)
- ✅ Workspace-wide open questions — the panel behind the sidebar's *Questions* button and the `q`
  key, shipped 2026-11-25 (KOL-152): paged from `GET /open-questions`, filtered by status on the
  server, resolve/reopen in place, live on the `question:*` frames. Asking a question from it, and
  moving one already asked to other entities, shipped 2026-12-09 (KOL-173): one entity picker
  (`EntityPickerInput.vue`, over the entity list the layout already holds) behind an add form in
  the panel and a relink beside the pencil in `EntityHeader.vue`. Rewriting a question's text and
  deleting one, from the panel's own rows, shipped 2026-12-17 (KOL-186): a question is editable and
  deletable where it is read in context, and this list is where a whole workspace's questions are
  read — the only place one attached to nothing is reachable at all. **Any sort other than
  newest-first is still open**, as is any filter beyond the status pills
- Soft delete (archive instead of hard delete)
- ✅ Entry revision history — the `ChangeLog` API shipped with Phase 3; the per-entity history list
  with snapshot rollback in the detail panel shipped 2026-10-07 (KOL-059), as did restoring a
  deleted entity (KOL-060)

## Data & API
- ✅ workspaceId enforcement in all queries (multi-tenancy) — shipped 2026-09-03; see roadmap Phase 8
- ✅ Bulk import endpoint — `POST /import` shipped 2026-10-15 (KOL-077);
  `server/src/routes/import.js` over `server/src/lib/graphImporter.js`
- Full-text search index on blocks data

## MCP / AI
- Claude-assisted entry drafting — suggest block content based on title + category
- Cross-entry relationship suggestions ("this entry mentions Zhalek — link to Zhalek Xitren?")
- Open question resolution flow — Claude flags when an open question may have been answered
- Timeline synthesis — Claude reads all timeline_event blocks and writes a narrative summary

## Productization
- Multi-tenant workspace management and billing
- ✅ Invite collaborators to a workspace — shipped 2026-10-31 (KOL-124): an invite names an email
  address and delivers nothing (no mail, no link); the invitee accepts it from their own
  Settings, and an owner re-roles or removes a member. Seat billing is still open
- Separate product name and brand under Steadfast Code
- Public template gallery (pre-seeded wiki structures)
- Local AI support via Ollama (MCP layer already model-agnostic)
- Public-facing marketing site
