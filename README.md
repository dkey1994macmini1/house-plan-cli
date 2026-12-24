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

`render --format html` writes one self-contained baukit-styled HTML document (default `--style presentation`; `--level` selects one storey, omitting it tabs all storeys). It embeds interactive SVG hit-targets (`data-kind`, `data-id`, `data-name`, `data-level-id`, open-plan `data-room-ids`), pan/zoom controls, Select-Element/Select-Area tools, an anchored Popover with room selector chips, and a collapsible Notes drawer. `--width`, `--all-levels` and `--visualize-out` are rejected with `--format html`; the source plan and the sidecar are protected from overwrite. Existing `svg` and `png` renders stay byte-identical.

Comments persist in a machine-readable sidecar (`<plan>.comments.json`, override with `--comments FILE`); cropped presentation PNGs and proposal previews live in `<sidecarBase>-assets/`. Targets bind to stable `Named.id` values (`lastSeenName` + `planRevision`), so renames resolve live and deleted/replaced entities are reported as `orphaned: true` while the thread is preserved. `comments list` resolves threads (bounded with `--limit N` and projected with `--fields LIST`), `comments context --thread ID` renders a deterministic 1200 px cropped PNG around the target area plus its current intersecting entities and messages.

```bash
# agent reply, preview-before-apply proposal, then gated application
node dist/bin.js comments reply --plan my-house.json --thread THREAD --message "Proposal follows"
node dist/bin.js comments propose --plan my-house.json --thread THREAD --input ops.json --expected-revision 1 --message "Move the sofa"
node dist/bin.js comments approve --plan my-house.json --thread THREAD
node dist/bin.js comments apply-proposal --plan my-house.json --thread THREAD --expected-revision 1
node dist/bin.js comments resolve --plan my-house.json --thread THREAD
node dist/bin.js comments list --plan my-house.json --limit 5 --fields id,status,target
```

`comments propose` dry-runs the full `apply` + `validate` pipeline without touching `plan.houseplan.json`, renders presentation after-change preview PNGs into the assets directory, and records a `pending` proposal (`waiting_approval`). Only `comments approve` enables `comments apply-proposal`, which requires `--expected-revision` matching both the plan and the proposal's `baseRevision`. Approval also rejects a proposal whose `baseRevision` no longer matches the current plan revision (exit `5` / HTTP `409`). Duplicate `approve`/`reject` are idempotent; invalid transitions exit `2`.

Delivery options: `comments webhook set --plan P --url URL [--allow-remote]` registers a loopback-restricted `http(s)` receiver (`show`/`clear` manage it); every mutation commits the sidecar first and then POSTs the event envelope (3 s timeout, one retry on network/5xx) without failing the command. `comments watch --plan P --since K [--timeout-ms N] [--once] [--types LIST]` polls the sidecar cursor and exits `0` immediately with new events or on timeout (`timedOut: true`; `truncated: true` when `--since` predates the 500-event window). `comments serve` binds strictly to `127.0.0.1`, rejects non-loopback `Host`/cross-origin `Origin` with `403`, serves the live viewer and `/api/assets/<file>.png`, auto-saves browser threads/replies/approvals to the sidecar, and never mutates the plan. Without `serve`, open the rendered `.html` via `file://`; notes work in-memory with a Copy/Download JSON export that `comments import --plan P --input FILE` merges idempotently. An offline browser approval is preserved only when it matches the existing proposal's reviewed operations, baseRevision, message and previews; altered imported proposals reset to `pending` so they need explicit `comments approve`.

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
