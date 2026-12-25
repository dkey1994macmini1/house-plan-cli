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

`render --format html` writes one self-contained baukit-styled HTML document (default `--style presentation`; `--level` selects one storey, omitting it tabs all storeys). It embeds interactive SVG hit-targets (`data-kind`, `data-id`, `data-name`, `data-level-id`, open-plan `data-room-ids`), a note composer with room selector chips, and a collapsible Notes drawer. Primary-click an item to start an item note, or primary-drag to draw the bounds of an area note. Press Escape to cancel. Secondary-drag pans the plan and scrolling zooms. Choose **New note** in the Notes drawer to start a plan-wide thread from any level. `--width`, `--all-levels` and `--visualize-out` are rejected with `--format html`; the source plan and the sidecar are protected from overwrite. Interactive presentation views show the north arrow and N, and both scale labels use the room-name font size.

On a phone viewport (`@media (max-width: 767px), (max-height: 500px)`) the same document switches to a touch layout while desktop viewports (`1440x900`, `1024x768`) keep the existing floating inspector, pointer-anchored popover and mouse gestures unchanged. Touch gestures are one-finger tap = item note, one-finger drag = area note, two-finger drag = pan and pinch = zoom; a second finger landing during an area drag cancels the rectangle and starts pan/pinch, and the page/browser never scrolls or zooms the canvas. A compact dismissible gesture hint explains tap, drag and two fingers and returns on reload (in-memory only, no storage access). In portrait the Notes inspector is a frosted bottom sheet with a drag handle and half (~55%) / full (~90%) detents that starts hidden until opened from the dock and dismisses by handle swipe or close; in mobile landscape it becomes a right-side full-height frosted side sheet (`min(360px, 55vw)`). On mobile the native note popover becomes a bottom-anchored scrollable sheet (max-height ~70vh) with room chips, and the composer uses >=16 px text, `enterkeyhint="send"`, `visualViewport` handling to stay above the soft keyboard, and >=44 px targets with active/focus feedback. The document declares `viewport-fit=cover` and uses `env(safe-area-inset-*)` padding on fixed controls and sheets. Offline `file://` mobile export, Copy/Download JSON and `comments import` work the same as on desktop; the security and escaping boundaries below are unchanged.

HTML, SVG and PNG share the dashed exterior contour of overlapping or edge-connected eaves on each storey. A `driveway` canopy extends the contour where its footprint overlaps an eave or shares an edge with one, and the shared dashed outline replaces the canopy's solid exterior border so the dashes stay visibly continuous around it. The contour around an attached canopy is offset outward from its authored footprint by the authored eaves-to-wall overhang (the smallest positive margin by which an eaves footprint encloses the wall extents); when no such overhang is determinable, the contour stays on the authored canopy footprint. The canopy fill and internal ridge lines remain at the authored footprint. Disconnected and corner-touching eaves keep separate contours. The dashed contour follows the outside perimeter and skips enclosed interior gaps. Contour merging supports simple orthogonal footprints. Other eaves keep their authored outlines, which may still overlap, and other canopy footprints contribute their existing symbol. In HTML each site remains selectable by its original geometry.

Comments persist in a machine-readable sidecar (`<plan>.comments.json`, override with `--comments FILE`); cropped presentation PNGs and proposal previews live in `<sidecarBase>-assets/`. Item and area notes use stable `Named.id` values (`lastSeenName` + `planRevision`), so renames resolve live and deleted/replaced entities are reported as `orphaned: true` while the thread is preserved. `comments list` resolves threads (bounded with `--limit N` and projected with `--fields LIST`), `comments context --thread ID` renders a deterministic 1200 px cropped PNG around the target area plus its current intersecting entities and messages. Plan-wide threads use `target: { "kind": "plan" }` in the sidecar, imports, and API. They appear on every level. Read them with `comments list`. `comments context` requires a spatial target and exits 2 for a plan-wide thread. Existing item and area sidecars load as before.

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

Delivery options: `comments webhook set --plan P --url URL [--allow-remote]` registers a loopback-restricted `http(s)` receiver (`show`/`clear` manage it); every mutation commits the sidecar first and then POSTs the event envelope (3 s timeout, one retry on network/5xx) without failing the command. `comments watch --plan P --since K [--timeout-ms N] [--once] [--types LIST]` polls the sidecar cursor and exits `0` immediately with new events or on timeout (`timedOut: true`; `truncated: true` when `--since` predates the 500-event window). `comments serve` binds strictly to `127.0.0.1`, rejects non-loopback `Host`/cross-origin `Origin` with `403`, serves the live viewer and `/api/assets/<file>.png`, stores browser note actions in the sidecar, and never mutates the plan. Without `serve`, open the rendered `.html` via `file://`; notes work in-memory with a Copy/Download JSON export that `comments import --plan P --input FILE` merges idempotently. An offline browser approval is preserved only when it matches the existing proposal's reviewed operations, baseRevision, message and previews; altered imported proposals reset to `pending` so they need explicit `comments approve`.

### Connect a watcher

Start the viewer and use its reported port. Use the same `--plan` and optional `--comments` paths in both commands.

```bash
node dist/bin.js comments serve --plan PLAN_FILE --port 0
node dist/bin.js comments watch --plan PLAN_FILE --since 0 --register-port VIEWER_PORT
```

Registered watch polls the sidecar and sends a heartbeat on the same loopback connection about every two seconds. Presence clears when the connection closes or six seconds after the last accepted heartbeat. The watcher emits each nonempty event batch or truncation notification as one `comments.watch` JSON line. Process each batch and save its `data.cursor` for restart. If `data.truncated` is true, reconcile with `comments list`. Keep the stream running and consumed while an agent reads, replies or prepares proposals. Registered watch runs until stopped or a connection or sidecar error occurs. Use `--once` and `--timeout-ms` in the ordinary pull mode.

The served Notes panel reports watcher presence independently of thread content. Each note card keeps even padding and leads with the target title, message text and one relative time, demoting author times to hover/accessibility titles while agent replies keep an accent rule. Resolved cards show a green check with **Done**, and **Resolve**/**Reopen** stays an enabled secondary action. The reply composer uses a paper-plane icon labelled **Send reply** with a distinct disabled state. New item, area and plan notes and replies require a live watcher. A stale submission returns HTTP 503 with `code: "watcher_unavailable"` and leaves the draft available for retry. Reads, Resolve and Reopen work throughout. **Copy prompt** supplies model-agnostic CLI instructions with placeholders for operator-provided values. Offline HTML reports no live watcher and supports local drafting and JSON export for later import. Webhook delivery runs from the CLI or served viewer after a sidecar commit. Exported HTML contains no receiver URL.

Security boundaries: embedded JSON escapes `<`, `>`, `&`, U+2028 and U+2029; viewer text renders through `textContent` only (no `innerHTML`); asset routes allow only `^[a-zA-Z0-9._-]+\.png$` inside the confined assets directory; HTML output refuses to overwrite the plan or sidecar.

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
