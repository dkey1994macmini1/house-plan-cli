# HousePlan CLI

Deterministic, local-first 2D house-plan CLI for LLMs and humans. The plan JSON is editable source of truth; SVG is a shareable render.

## Quick start

```bash
pnpm install
pnpm build
node dist/bin.js init --out my-house.json
node dist/bin.js apply --plan my-house.json --input examples/reference-ground-floor-ops.json --expected-revision 0
node dist/bin.js validate --plan my-house.json
node dist/bin.js survey --plan my-house.json
node dist/bin.js render --plan my-house.json --level ground --out my-house.svg
```

`survey` is the compact reading: rooms, unique face area, doors, passages, windows, and objects. `report` prints the full resolved geometry. Send `my-house.svg` as the floor-plan image. Open it in any modern browser first if you want to inspect it.

## Presentation images and offline PNG

```bash
node dist/bin.js render --plan my-house.json --level ground --style presentation --out my-house-presentation.svg
node dist/bin.js render --plan my-house.json --level ground --style presentation --format png --width 2400 --out my-house.png
node dist/bin.js render --plan my-house.json --all-levels --out-dir previews --style presentation --format png
```

Default rendering remains technical SVG. PNG is a rasterization of the same SVG, not a second geometry engine. Format is selected explicitly; `--width` is PNG-only (default2400, range1–8192), with derived height and total-pixel memory guards. Success envelopes include the format and PNG pixel dimensions; all-level exports write a manifest. The source plan is unchanged.

Render output safety: an export refuses to write over the source plan (or any of its symlink/hardlink aliases) and refuses to replace an existing output file or republish a non-empty out-dir unless `--overwrite` is passed. All-level filenames are slugified from level names and can never escape `--out-dir`; the manifest maps filenames back to the real level names.

Presentation labels count each shared face once, mark model/wall-axis areas rather than legal usable area, and move oversized furniture descriptions into an O-number key. Check the exported image visually before sharing. This does not certify building-code compliance, daylight or real furniture ergonomics.

Rasterization uses @resvg/resvg-js2.6.2 (MPL-2.0) offline. Bundled DejaVu Sans regular/bold font files and their redistribution licence live in `assets/fonts/`; no macOS-specific fonts or Python runtime are needed. Cabinet-front sketches remain separate illustrations, not floor-plan features inferred from prose.

## Interactive HTML plan viewer and agent comments

```bash
node dist/bin.js render --plan my-house.json --format html --out my-house.html
node dist/bin.js render --plan my-house.json --format html --level ground --out ground.html
node dist/bin.js comments serve --plan my-house.json --port 0
```

`render --format html` writes one self-contained baukit-styled HTML document (default `--style presentation`; `--level` selects one storey, omitting it tabs all storeys). It embeds interactive SVG hit-targets (`data-kind`, `data-id`, `data-name`, `data-level-id`, open-plan `data-room-ids`), a note composer with room selector chips, and a collapsible Notes drawer. Primary-click an item to start an item note, or primary-drag to draw the bounds of an area note. When an area note popover opens, its `Area note (WxH cm)` title is replaced by a live, vector-crisp cloned SVG preview of the exact selected `boundsCm` fitted to the composer width (aspect ratio preserved and height-capped on landscape so the textarea and buttons stay reachable) with a compact `WxH cm` badge and the hint `Draw on the preview to mark changes` until the first stroke. Draw marker strokes directly on the preview with mouse or touch using Pointer Events (`touch-action: none`, `setPointerCapture`) rendered by vendored MIT `perfect-freehand` v1.2.2 inlined into the document; a per-stroke **Undo** button (`>= 44x44 px` touch target, disabled at 0 strokes) removes only the last stroke, and the composer works in light/dark themes on desktop, mobile portrait and mobile landscape without scroll/pan hijacking or horizontal overflow. Non-area (item and plan-wide) popovers are unchanged. Press Escape to cancel. Secondary-drag pans the plan and scrolling zooms. Choose **New note** in the Notes drawer to start a plan-wide thread from any level. The Notes drawer has exactly two tabs, **Active** (default: `open` and `waiting_approval` threads) and **History** (`resolved` threads); creating a note switches from History to Active and selects it, resolving moves a thread to History and reopening moves it back to Active. An open thread whose last message is from the owner shows a subtle in-thread `Agent is thinking…` status indicator until the agent replies (waiting_approval keeps its Approve/Reject proposal card). `--width`, `--all-levels` and `--visualize-out` are rejected with `--format html`; the source plan and the sidecar are protected from overwrite. Interactive presentation views show the north arrow and N inset from the top-right corner (96 cm from the content-paper right edge and 150 cm below the header band top), and both scale labels use the room-name font size.

On a phone viewport (`@media (max-width: 767px), (max-height: 500px)`) the same document switches to a touch layout while desktop viewports (`1440x900`, `1024x768`) keep the existing floating inspector, pointer-anchored popover and mouse gestures unchanged. Touch gestures are one-finger tap = item note, one-finger drag = area note, two-finger drag = pan and pinch = zoom; a second finger landing during an area drag cancels the rectangle and starts pan/pinch, and the page/browser never scrolls or zooms the canvas. A compact dismissible gesture hint explains tap, drag and two fingers and returns on reload (in-memory only, no storage access). In portrait the Notes inspector is a frosted bottom sheet with a drag handle and half (~55%) / full (~90%) detents that starts hidden until opened from the dock and dismisses by handle swipe or close; in mobile landscape it becomes a right-side full-height frosted side sheet (`min(360px, 55vw)`). On mobile the native note popover becomes a bottom-anchored scrollable sheet (max-height ~70vh) with room chips, and the composer uses >=16 px text, `enterkeyhint="send"`, `visualViewport` handling to stay above the soft keyboard, and >=44 px targets with active/focus feedback. The document declares `viewport-fit=cover` and uses `env(safe-area-inset-*)` padding on fixed controls and sheets. Both light and dark themes work on mobile at `390x844` portrait and `844x390` landscape: the plan stays readable, the Notes sheet, composer and proposal **Approve**/**Reject** controls remain reachable, and the bottom/side sheet, safe-area padding and >=44 px targets apply with no horizontal scroll. Offline `file://` mobile drafting works the same as on desktop (notes stay in-memory, with no browser JSON export menu); area previews, touch drawing and per-stroke Undo work identically on `file://`, and the security and escaping boundaries below are unchanged.

The interactive HTML document ships a compact sun/moon **theme toggle** in the floating bottom dock to the right of `#notes-toggle` (`#theme-toggle`, inline SVG icons, `aria-pressed`, dynamic `aria-label`/`title`, `>= 44 px` touch target on coarse/mobile viewports): a moon icon shown in light mode switches to the Ink Soft dark theme, and a sun icon shown in dark mode switches back to light. By default the document follows the system colour scheme: `prefers-color-scheme: light` (or no dark match) keeps the existing light theme visually unchanged, and `@media (prefers-color-scheme: dark)` applies the Ink Soft dark theme automatically while the page live-tracks OS changes. Once the owner clicks the toggle, the explicit `light` or `dark` choice sets `data-theme` on the root element, is written to `localStorage` under `house-plan-theme` inside `try/catch` (falling back to in-memory state when storage is unavailable) and is restored on reload; an explicit light choice disables the dark rules even when the OS prefers dark. The controller lives inside the existing inline viewer script (still two `<script>` tags, no `innerHTML`, no external URLs). Dark mode covers both styles — the default `presentation` and `--style technical` — recolouring the interactive plan SVG (level backgrounds, room tints, walls, openings, furniture, labels, stairs, voids, site elements, dimensions and notes panel) and all viewer chrome: title capsule, project switcher and menu, top-left Plan Versions popover, level pills, dock, Notes chat panel (Active/History tabs, threads, owner/agent messages, `Agent is thinking…` indicator, status chips, proposal cards with **Approve**/**Reject**/**Resolve** and composer), error banner, delivery status, watcher notice, revert confirmation dialog, note popover, and mobile sheets/popover. Only interactive SVGs carry the theme role markers and dark overrides, so non-interactive `render --format svg|png` output stays byte-for-byte unchanged, and embedded proposal preview PNGs remain deterministic light-paper images inside dark preview cards.

HTML, SVG and PNG share the dashed exterior contour of overlapping or edge-connected eaves on each storey. A `driveway` canopy extends the contour where its footprint overlaps an eave or shares an edge with one, and the shared dashed outline replaces the canopy's solid exterior border so the dashes stay visibly continuous around it. The contour around an attached canopy is offset outward from its authored footprint by the authored eaves-to-wall overhang (the smallest positive margin by which an eaves footprint encloses the wall extents); when no such overhang is determinable, the contour stays on the authored canopy footprint. The canopy fill and internal ridge lines remain at the authored footprint. Disconnected and corner-touching eaves keep separate contours. The dashed contour follows the outside perimeter and skips enclosed interior gaps. Contour merging supports simple orthogonal footprints. Other eaves keep their authored outlines, which may still overlap, and other canopy footprints contribute their existing symbol. In HTML each site remains selectable by its original geometry.

Comments persist in a machine-readable sidecar (`<plan>.comments.json`, override with `--comments FILE`); cropped presentation PNGs, area note images and proposal previews live in `<sidecarBase>-assets/`. Item and area notes use stable `Named.id` values (`lastSeenName` + `planRevision`), so renames resolve live and deleted/replaced entities are reported as `orphaned: true` while the thread is preserved. `schemaVersion: 1` messages add optional `attachment?: string` (allowlisted `.png` filename) and optional `drawing?: { strokes: [{ points: [{ x, y }] }] }` (`<= 100` strokes, `<= 2,000` total points, finite cm coordinates inside `boundsCm`); legacy sidecars without these fields decode and operate identically. Submitting an area note (served `POST /api/comments` or `/api/projects/<slug>/comments`) or importing an area note with `comments import` deterministically rasterizes the exact `boundsCm` cropped plan plus `perfect-freehand` marker strokes through `@resvg/resvg-js` into `<plan>.comments-assets/note-<threadId>-<messageId>-<hash>.png` for every area note, where each message identity and rendered image gets its own deterministic filename (clean cropped area preview when there are 0 strokes; the raster width fits the 16,384 px height and pixel guards so narrow selections still produce a PNG), validates the bounded coordinates and sets `attachment` on the message. `comments import` validates and rasterizes newly imported area `drawing`s (client-supplied `attachment` values on newly imported messages are ignored so an import cannot reference another thread's PNG; new messages in merged threads are validated against the retained thread target, so media on a retained non-area target is rejected; at most 100 new area drawings per import are accepted by the domain merge; existing saved PNGs and sidecar attachments are never rewritten, and an existing different asset file is refused rather than overwritten), and messages without a `drawing` or `attachment` in an area thread render as plain text without an empty live preview. `comments list` resolves threads (bounded with `--limit N`, projected with `--fields LIST`), exposing `attachment` and absolute `attachmentPath` on messages that have attachments. `comments context --thread ID` renders a deterministic 1200 px cropped PNG around the target area plus its current intersecting entities and messages, and exposes `annotatedPngPath`/`annotatedPngFile` alongside `pngPath`/`pngFile` when the thread has a saved annotated area PNG. The viewer thread card shows the attached PNG (`<img src>`) with caption `drawing attached · <filename>` when strokes were drawn or `area preview · <filename>` for 0 strokes; offline `file://` thread cards render the live cropped SVG + `perfect-freehand` stroke paths immediately for every message carrying a `drawing` or `attachment` (no preview cap), falling back to the relative attachment image (`<img src>`) when a single-level `--level` export omits the thread's target level, or to an explicit non-empty placeholder stating the level is not shown in the offline export when no attachment exists (never an empty crop); the compact `drawing` coordinates travel in the sidecar and import payload rather than a browser JSON export menu. Plan-wide threads use `target: { "kind": "plan" }` in the sidecar, imports, and API. They appear on every level. Read them with `comments list`. `comments context` requires a spatial target and exits 2 for a plan-wide thread. Existing item and area sidecars load as before.

```bash
# agent reply, preview-before-apply proposal, then gated application
node dist/bin.js comments reply --plan my-house.json --thread THREAD --message "Proposal follows"
node dist/bin.js comments propose --plan my-house.json --thread THREAD --input ops.json --expected-revision 1 --message "Move the sofa"
node dist/bin.js comments approve --plan my-house.json --thread THREAD
node dist/bin.js comments apply-proposal --plan my-house.json --thread THREAD --expected-revision 1
node dist/bin.js comments resolve --plan my-house.json --thread THREAD
node dist/bin.js comments list --plan my-house.json --limit 5 --fields id,status,target
```

`comments propose` dry-runs the full `apply` + `validate` pipeline without touching `plan.houseplan.json`, renders presentation after-change preview PNGs into the assets directory, and records a `pending` proposal (`waiting_approval`). Proposals on a plan-wide thread render a full-level preview for each storey. Only `comments approve` enables `comments apply-proposal`, which requires `--expected-revision` matching both the plan and the proposal's `baseRevision`. Approval also rejects a proposal whose `baseRevision` no longer matches the current plan revision (exit `5` / HTTP `409`). Duplicate `approve`/`reject` are idempotent; invalid transitions exit `2`.

Delivery options: `comments webhook set --plan P --url URL [--allow-remote]` registers a loopback-restricted `http(s)` receiver (`show`/`clear` manage it); every mutation commits the sidecar first and then POSTs the event envelope (3 s timeout, one retry on network/5xx) without failing the command. `comments watch --plan P --since K [--timeout-ms N] [--once] [--types LIST]` polls the sidecar cursor and exits `0` immediately with new events or on timeout (`timedOut: true`; `truncated: true` when `--since` predates the 500-event window). `comments serve` binds strictly to `127.0.0.1`, rejects non-loopback `Host`/cross-origin `Origin` with `403`, serves the live viewer and `/api/assets/<file>.png`, stores browser note actions in the sidecar (including optional bounded area `drawing` strokes for `POST /api/comments` and `/api/projects/<slug>/comments`), and never mutates the plan. Without `serve`, open the rendered `.html` via `file://`; notes work in-memory and the viewer does not expose a Comments JSON export UI, while `comments import --plan P --input FILE` still merges comments JSON files idempotently. An offline browser approval is preserved only when it matches the existing proposal's reviewed operations, baseRevision, message and previews; altered imported proposals reset to `pending` so they need explicit `comments approve`.

### Connect a watcher

Start the viewer and use its reported port. Use the same `--plan` and optional `--comments` paths in both commands, or use `--project SLUG [--registry FILE]` in both commands when the plan is registered in a project registry.

```bash
node dist/bin.js comments serve --plan PLAN_FILE --port 0
node dist/bin.js comments watch --plan PLAN_FILE --since 0 --register-port VIEWER_PORT
node dist/bin.js comments serve --project dom --registry registry.json --port 0
node dist/bin.js comments watch --project dom --registry registry.json --since 0 --register-port VIEWER_PORT
node dist/bin.js comments serve --registry registry.json --port 0
node dist/bin.js comments watch --project dom --registry registry.json --since 0 --register-port VIEWER_PORT
```

Registered watch polls the sidecar and sends a heartbeat on the same loopback connection about every two seconds. Presence clears when the connection closes or six seconds after the last accepted heartbeat. The watcher emits each nonempty event batch or truncation notification as one `comments.watch` JSON line. Process each batch and save its `data.cursor` for restart. If `data.truncated` is true, reconcile with `comments list`. Keep the stream running and consumed while an agent reads, replies or prepares proposals. Registered watch runs until stopped or a connection or sidecar error occurs. Use `--once` and `--timeout-ms` in the ordinary pull mode.

The served viewer tracks the live plan revision from every poll and mutation response and sends that current revision with **Approve**, so a page left open while the plan advances still approves instead of failing with a stale-revision conflict. **Approve**/**Reject** controls disable while a decision request is in flight. Owner decisions commit to the sidecar even when no watcher is connected and show an explicit delivery state — `saved — waiting for agent watcher`, then `agent watcher received event #N` once the registered watcher reports the delivered cursor; duplicate idempotent decisions show the existing state without adding an event. Request failures (revision conflict, connection error, invalid transition, watcher availability for notes/replies) and version save/revert failures appear in a dismissible inline error banner on desktop and mobile instead of a silent no-op or only a header badge.

The served Notes panel reports watcher presence independently of thread content. Each note card keeps even padding and leads with the target title, message text and one relative time, demoting author times to hover/accessibility titles while agent replies keep an accent rule. Resolved cards show a green check with **Done**, and **Resolve**/**Reopen** stays an enabled secondary action. The reply composer uses a paper-plane icon labelled **Send reply** with a distinct disabled state. New item, area and plan notes and replies require a live watcher. A stale submission returns HTTP 503 with `code: "watcher_unavailable"` and leaves the draft available for retry. Reads, Resolve and Reopen work throughout. **Copy prompt** supplies model-agnostic CLI instructions with placeholders for operator-provided values (single-plan includes the watch command and `versions save|list|show|revert` guidance). Offline HTML reports no live watcher and supports local in-memory drafting without JSON export controls. Webhook delivery runs from the CLI or served viewer after a sidecar commit. Exported HTML contains no receiver URL.

Security boundaries: embedded JSON escapes `<`, `>`, `&`, U+2028 and U+2029; viewer text renders through `textContent` only (no `innerHTML`); area drawings accept only bounded finite numeric cm coordinates (no untrusted PNG uploads), are rasterized server-side through `@resvg/resvg-js`, and `comments import` rasterizes at most 100 newly imported drawings per run without rewriting existing assets; asset routes allow only `^[a-zA-Z0-9._-]+\.png$` inside the confined assets directory; version routes validate filename-safe version ids and confine snapshot paths under the resolved versions directory; HTML output refuses to overwrite the plan or sidecar.

### Registry-aware serve and project switcher

`comments serve --registry FILE [--port N]` serves every project in the registry from one `127.0.0.1`-only loopback process. Route layout:

- `GET /` redirects (`302`) to `/p/<activeProject>/`, or to the first registered project when no active project is selected.
- `GET /p/<slug>/` serves that project's interactive viewer.
- `GET /api/projects/<slug>/comments` returns the project state (`planRevision`, `eventSeq`, `threads`, `watcherConnected`, `watcherDeliveredSeq`); `POST /api/projects/<slug>/comments` runs the same Schema-decoded create/reply/approve/reject/resolve/reopen actions as single-plan mode.
- `GET /api/projects/<slug>/assets/<file>.png` serves only allowlisted PNG filenames from that project's confined assets directory.
- `POST /api/projects/<slug>/watcher` accepts watcher heartbeats and the delivered cursor using that project's scope hash over its plan and sidecar paths. A watcher scope or slug mismatch is rejected.
- `GET /api/projects/<slug>/versions` returns the project's newest-first version summaries; `POST /api/projects/<slug>/versions` accepts Schema-decoded `{ "action": "save", "label"?: TEXT }` (`versions.saved`) and `{ "action": "revert", "versionId": ID, "expectedRevision": N }` (`versions.reverted`) using that project runtime's resolved plan, sidecar and versions paths and its mutation queue. Save never mutates the live plan or sidecar; revert returns structured errors — `revision_conflict` (HTTP `409`) for a stale expected revision, `invalid_input` (HTTP `400`) for pending/approved proposals or tampered/corrupt snapshots, `not_found` (HTTP `404`) for an unknown version id — leaves the comments sidecar byte-for-byte unchanged and writes only the plan plus the version-store `version.reverted` audit note.
- An unknown project slug returns HTTP `404` JSON with `error.type: "not_found"`; unknown routes in registry mode return `404` JSON, and legacy single-plan routes are not mounted by the registry server. Version history is available through both these routes and the `versions` CLI commands described below.

The registry must contain at least one project; an empty registry is refused at startup with exit `2` (`invalid_input`), and a missing registry exits `5` (`not_found`). `comments serve --project SLUG [--registry FILE]` and legacy `comments serve --plan FILE [--comments FILE]` keep their single-plan routes (`/`, `/api/comments`, `/api/versions`, `/api/assets/...`, `/api/watcher`) and non-switching title; `--project` mode still shows the project name and attached-agent label in the title capsule. `/api/versions` exposes the same GET list and POST save/revert version API for the single-plan runtime.

In registry mode the floating title capsule displays the active project name and attached-agent label and becomes a project switcher listing every registered project as links to `/p/<slug>/`. Switching projects performs a full page load of the selected project, so only that project's geometry, threads, watcher status and previews are shown; drafts remain in-page only. Each project has its own plan, sidecar, assets directory, versions directory slot, watcher presence, delivered cursor and mutation queue, so comment mutations serialize per project and never read or write another project's files; stopping one project's watcher leaves other projects connected. The project-scoped Copy prompt references the project slug, attached-agent label/instructions, the generated watch command (`comments watch --project SLUG --registry REGISTRY_FILE --since CURSOR --register-port VIEWER_PORT`) and the project-scoped `versions save|list|show|revert` commands.

Registry mode preserves the loopback `Host`/same-host loopback `Origin` checks (`403` on project routes), the per-project asset filename allowlist and confined asset paths, and never embeds webhook URLs or secrets in viewer HTML. The embedded switcher list carries only each project's `slug`, `name` and attached-agent `label`; the active project's own identity/instructions are embedded for its title and Copy prompt, while other projects' agent instructions are never embedded in a project page.

### Viewer Notes tabs and Plan Versions popover

The Notes drawer now has exactly two tabs: **Active** (default; `status === "open"` and `status === "waiting_approval"`) and **History** (`status === "resolved"`), in both served and static HTML. Creating a new note switches from History to Active and selects the new thread; resolving moves a thread from Active to History and reopening moves it from History to Active. Inside an Active thread whose `status === "open"` and whose last message has `author === "owner"`, a subtle `.thinking-indicator` (`role="status"`) shows `Agent is thinking…`; it disappears when the agent replies, when the thread is `waiting_approval` (which preserves the existing Approve/Reject proposal card), or when the thread is `resolved`. The Comments JSON Export (`⋯` Copy/Download JSON) menu is removed from the viewer; CLI `comments import` is unchanged.

In served viewers (registry `/p/<slug>/` and single-plan `--plan`/`--project`) the top-left level/revision capsule (`#versions-toggle` wrapping `#level-summary`, `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls="versions-popover"`) opens the **Plan Versions** popover (`#versions-popover`) with a **Save version** label input and button plus the saved version list (label, relative time and plan revision). Clicking a version row closes the popover and opens the confirmation dialog (`#revert-dialog`) naming the target version and revision and warning that it restores the saved plan as a new forward revision and is refused while pending or approved proposals exist; confirming sends the current plan revision and reloads the project page on success so restored geometry and revision are displayed. `Escape` and outside-click dismiss the popover; opening it closes the registry project switcher and opening the switcher closes the popover. Static HTML (`render --format html` without `serve`) renders no versions trigger, popover or revert dialog. Save/revert errors appear in the inline error banner, and version labels/messages render with `textContent` only. The popover is self-contained inline HTML/CSS/JS with no CDN or new runtime dependency; single-plan mode exposes it without a project switcher, and every operation targets only the active project's routes. On mobile `390x844` and `844x390` the project switcher and Plan Versions popover fit the viewport with safe-area padding and >=44 px touch targets in both light and dark themes; the confirmation dialog uses safe-area padding; desktop `1440x900` layout and mouse gestures are unchanged.

## Projects registry and per-project configuration

`house-plan` can address several plans through one explicit JSON registry. The registry only references existing plan, sidecar and version paths; it never moves or rewrites them. The default path is `~/.local/share/house-plan/registry.json`; pass `--registry FILE` to use another file. Registry writes are atomic (unique temporary sibling plus rename).

```json
{
  "schemaVersion": 1,
  "activeProject": "dom",
  "projects": [
    {
      "slug": "dom",
      "name": "Dom",
      "planPath": "/abs/path/plan.houseplan.json",
      "commentsPath": "/abs/path/plan.houseplan.json.comments.json",
      "versionsDir": "/abs/path/plan.houseplan.json.versions",
      "agent": { "label": "Claude", "instructions": "Use metric units" },
      "watcher": {
        "registerPort": 7331,
        "cursorPath": "/abs/path/agent/cursor",
        "webhook": { "url": "http://127.0.0.1:8787/hook", "allowRemote": false }
      }
    }
  ]
}
```

`activeProject`, `commentsPath`, `versionsDir`, `agent.instructions` and all `watcher` fields are optional. `agent.label` and `name` must be non-empty; `slug` is a URL-safe lowercase identifier (`a-z`, `0-9`, hyphen) and must be unique; resolved plan paths must be unique; stored paths are always absolute (`projects add/set` resolve relative inputs). `watcher.registerPort` must be 1–65535 and `watcher.webhook` uses the same loopback-only `http(s)` rule as sidecar webhooks unless `allowRemote` is true. The projects module derives one resolved project path set per entry: `planPath`, sidecar from `commentsPath` or `<planPath>.comments.json`, assets from `<sidecarBase>-assets/`, and versions from `versionsDir` or `<planPath>.versions/`; comments commands, versions commands and the loopback server consume that resolved set instead of re-deriving paths.

```bash
node dist/bin.js projects add --slug dom --name "Dom" --plan plan.houseplan.json --agent-label Claude --agent-instructions "Use metric units" --register-port 7331 --webhook-url http://127.0.0.1:8787/hook --registry registry.json
node dist/bin.js projects list --registry registry.json --limit 5 --fields slug,name,paths
node dist/bin.js projects show --slug dom --registry registry.json
node dist/bin.js projects set --slug dom --agent-label Codex --agent-instructions "Keep threads short" --register-port 7332 --cursor-path agent/cursor --registry registry.json
node dist/bin.js projects use --slug dom --registry registry.json
node dist/bin.js projects remove --slug dom --registry registry.json
```

`projects add|list|show|set|remove|use` emit the standard JSON envelopes (`projects.added`, `projects.list`, `projects.show`, `projects.updated`, `projects.used`, `projects.removed`) with exit codes `0` success, `2` invalid input/duplicate slug/duplicate plan path/invalid webhook, `5` unknown project or missing registry, `1` internal or write failure. `list`/`show` report per-project attached-agent and watcher settings, `activeProject` and the resolved path set. `projects list` supports bounded retrieval with `--limit N` and projection with `--fields slug,name,planPath,commentsPath,versionsDir,agent,watcher,paths` (a negative limit or unknown field exits `2` `invalid_input`). `remove` deletes only the registry entry and never plan, sidecar or version files; removing the active project clears `activeProject`. `use` sets `activeProject`. Existing sidecar webhook registration keeps working and takes precedence; the registry watcher webhook acts as the fallback when the sidecar has no webhook (clearing the sidecar webhook falls back to it). The CLI stores per-project agent/watcher metadata and generated commands only; it never launches or supervises agent processes.

Comments and versions commands accept exactly one project source: `--project SLUG [--registry FILE]` or legacy `--plan FILE [--comments FILE]`. Passing both, neither, `--project` with `--comments`, or `--plan` with `--registry` exits `2` (`invalid_input`). An unknown slug or missing registry returns a structured error (exit `5` `not_found` for the missing registry/unknown slug, exit `2` `invalid_input` for malformed JSON/schema) without creating files. Legacy `--plan` commands and single-plan data are unchanged.

```bash
node dist/bin.js comments list --project dom --registry registry.json
node dist/bin.js comments reply --project dom --registry registry.json --thread THREAD --message "Proposal follows"
node dist/bin.js comments watch --project dom --registry registry.json --since 0 --register-port 7331
```

## Version history and safe revert

`versions save|list|show|revert` manage immutable project snapshots. Every command accepts exactly one project source: `--project SLUG [--registry FILE]` or `--plan FILE [--comments FILE]`, resolved through the same shared project resolver as comments commands.

- `versions save --project SLUG [--registry FILE] [--label TEXT]` / `versions save --plan FILE [--comments FILE] [--label TEXT]` writes an immutable snapshot directory under `<versionsDir>/<versionId>/` (default `<planPath>.versions/<versionId>/`) containing `plan.houseplan.json` (exact live plan bytes), `comments.json` (exact live sidecar bytes, or an empty schema v1 sidecar when the sidecar is missing) and `manifest.json`. The plan must decode as a HousePlan and validate without error diagnostics. The manifest stores `schemaVersion: 1`, `id`, optional `label`, `createdAt`, `planRevision`, `planFile`, `commentsFile` and SHA-256 `checksums` for both files. Version ids are sortable, unique and filename-safe. Saving never changes live plan or sidecar bytes or the plan revision.
- `versions list` returns `versions.list` summaries newest first and ignores only non-snapshot entries (the `reverts` directory and dot-prefixed staging entries). `versions list` supports bounded retrieval with `--limit N` and projection with `--fields id,label,createdAt,planRevision` (a negative limit or unknown field exits `2` `invalid_input`). `versions show --version ID` returns the manifest and snapshot paths. An unknown version id returns `not_found` (exit `5`); unsafe ids are rejected with `invalid_input` (exit `2`).
- `versions revert --version ID --expected-revision N` verifies the snapshot's file checksums, decodes and validates the snapshot plan, requires `--expected-revision` to match the live plan revision, asks the comments module's pending/approved proposal guard query, and restores the snapshot plan content as a new forward revision (`currentRevision + 1`) through the atomic plan write. The live comments sidecar, threads and event log stay byte-for-byte untouched: the snapshot's comments copy is never restored, and the revert writes no comment event or webhook. Revert is refused without writing when `--expected-revision` is stale (`revision_conflict`, exit `5`), the version id is unknown (`not_found`, exit `5`), the snapshot is tampered/corrupt/invalid (`invalid_input`, exit `2`), or any thread has a pending or approved proposal (`invalid_input`, exit `2`); it is allowed once proposals are rejected, superseded or applied.
- Revert records a `version.reverted` audit note in the version store at `<versionsDir>/reverts/<revertId>.json` (not in the comments sidecar) with `schemaVersion: 1`, `id`, `type: "version.reverted"`, `versionId`, `fromRevision`, `toRevision`, `createdAt` and `planSha256` (checksum of the restored plan file content). The note is returned in the `versions.reverted` envelope together with `versionId`, `fromRevision`, `toRevision`, `planRevision`, `planPath`, `versionDir` and `auditNotePath`. Because the audit note lives outside the sidecar event log, sidecar schema v1, `CommentEvent`, `eventSeq`, the watcher delivered cursor and webhook event types are unchanged, `comments watch` emits no version events, and an older binary can still read the sidecar after a revert.
- If the audit note cannot be written after the plan write, revert exits `1` (`internal`) with explicit recovery guidance naming the new plan revision and does not claim atomicity: the plan is already restored at that revision and the sidecar is unchanged; fix the versions directory and record the audit note manually or save a new version instead of repeating revert with the stale `--expected-revision`.

```bash
node dist/bin.js versions save --plan plan.houseplan.json --label "Before kitchen"
node dist/bin.js versions save --project dom --registry registry.json --label "Review baseline"
node dist/bin.js versions list --plan plan.houseplan.json --limit 5 --fields id,label,planRevision
node dist/bin.js versions show --plan plan.houseplan.json --version 20260101T000000000Z-a1b2c3d4
node dist/bin.js versions revert --plan plan.houseplan.json --version 20260101T000000000Z-a1b2c3d4 --expected-revision 3
```

All version commands emit the standard JSON envelopes (`versions.saved`, `versions.list`, `versions.show`, `versions.reverted`) with exit codes `0` success, `2` invalid input/tampered snapshot/pending or approved proposals, `5` revision conflict or unknown version, `1` internal or audit-note write failure.

The served viewer uses the same version service through `GET/POST /api/versions` (single-plan) or `GET/POST /api/projects/<slug>/versions` (registry). Each project's version operations resolve that project's plan, sidecar and versions paths and serialize through its own runtime mutation queue, so saving or reverting one project never reads or writes another project's files, and version contents are fetched on demand rather than embedded in viewer HTML. Version routes preserve the loopback `Host`/same-host loopback `Origin` checks, validate slug and filename-safe version ids, and confine snapshot and audit-note writes inside the resolved versions directory.

Rollback and security notes: registry files, `<versionsDir>/<versionId>/` snapshots and `<versionsDir>/reverts/` audit notes live outside the comments sidecar schema and event log, so code rollback or restarting an older binary leaves them readable or simply unused, and existing sidecar schema v1 data needs no migration. Rolling back code does not undo a plan revert that was already written — save/restore a version or apply an explicit plan change instead. Comments threads and the comments sidecar stay byte-for-byte unchanged across a revert, and non-interactive SVG/PNG renders are unchanged.

## Modify a plan

Create an operations JSON document and apply it with the current revision from the previous result. Supported operations are:

- `level.upsert`
- `wall.upsert`
- `room.upsert`
- `opening.upsert`
- `object.upsert`
- `stair.upsert`
- `void.upsert`

All public dimensions are centimetres in 0.1 cm steps. Use `--dry-run` before writing. Invalid operations are rejected without changing the plan. The reference operations build a 9 m × 11 m ground floor. The exterior front door opens to the porch, its door connects to the stair hall, and the hall leads to dining and bedrooms. Kitchen and bathroom connect to dining via doors through two named circulation zones. The `dining-living-stub` leaves an open passage rather than a fake door. Validation rejects furniture crossing a wall's physical thickness and named rooms without a door/open-passage route to an exterior entry (per storey); windows do not count. For rectangular open-plan zones, an interior wall's free end is extended *only for room-boundary derivation* to the nearest perpendicular authored wall; no extension is persisted or drawn. The physical gap supplies pass-through access. Room seeds must remain strictly inside a unique derived zone; this is not a general polygon/curved-wall engine. Cross-storey access through stairs is not yet inferred. The CLI rejects a stair footprint that blocks a door's rectangular approach on either side (depth equal to the door width); the reference stairs are 90 cm wide and leave side circulation in the hall. This geometric check does not certify building-code landings.

```bash
node dist/bin.js apply --plan my-house.json --input changes.json --expected-revision 1 --dry-run
node dist/bin.js apply --plan my-house.json --input changes.json --expected-revision 1
```

Run `node dist/bin.js --help` for human-readable command help; `node dist/bin.js commands` and `node dist/bin.js schema` return discoverable JSON.
