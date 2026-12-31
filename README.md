# HousePlan CLI

A deterministic, local-first 2D house-plan engine, validator, and interactive viewer built for AI agents and humans.

Your plan JSON file is the single source of truth. `house-plan` executes explicit layout operations in centimetres (with an integer millimetre kernel underneath) and never auto-generates, snaps, or silently rewrites authored geometry.

## What it does

- **Deterministic 2D modeling and validation.** Define storeys, walls, rooms, doors, windows, stairs, voids, furniture, site elements, annotations, and dimensions in JSON. Validation catches wall-thickness collisions, blocked stair/door approaches, invalid openings, and unreachable rooms before you render or share.
- **Technical and presentation renders.** Export technical SVG, presentation SVG, or offline PNG (via `@resvg/resvg-js` with bundled DejaVu Sans fonts, no browser or system font dependencies required).
- **Self-contained interactive HTML viewer.** Open plans in desktop or mobile browsers with pan/zoom, storey tabs, a read-only **2D / 3D** toggle for a roofless single-storey Studio Ghibli-style 3D diorama (orbit, pan, zoom, reset, animated `↻` 90° orbit, default camera-following Cutaway with 22 cm stubs, Section 120cm and Full wall modes, soft sunlit/twilight palette with ink edges and shadows, room area labels, authored furniture and stair previews), a **first-person walk mode** (person icon button or Pegman-style drag-and-drop onto the floor with a floating person ghost and live 3D floor drop-target ring/pegman marker, 168 cm eye-level camera with full-height walls, draggable 2D mini-map with person pin and FOV cone, drag-look, WASD/arrows, floor-click glide, per-floor repositioning and smooth exit back to the prior orbit view and wall mode), a **doors and windows toggle** (door/window icon button in the 3D controls that closes or opens all hinged, sliding and overhead doors plus openable window sashes with a smooth eased 320 ms transition in both orbit and first-person walk modes, persisting across storey switches), item/area/plan notes, and freehand area markup. Doors support `single`, `double`, `sliding` and `overhead` variants plus optional `glazed: true` for glazed sashes, terrace sliders and overhead-door window lites. The 3D runtime is bundled locally, so offline HTML works with zero network requests.
- **Human and agent review loop.** Serve a local loopback viewer (`comments serve`) connected to an agent watcher (`comments watch`). Review notes, dry-run change proposals with before/after preview PNGs (`comments propose`), and gate plan mutations behind explicit approval (`comments approve`, `comments apply-proposal`).
- **Multi-project registry and version history.** Manage multiple house plans from one server (`projects`) and save immutable snapshots with safe forward-revision revert (`versions`).
- **Agent-friendly CLI contract.** Machine-readable JSON on stdout, structured error envelopes on stderr, optimistic locking via `--expected-revision`, `--dry-run` support, and self-describing `commands` and `schema` endpoints.

> Note: `house-plan` is a geometric drafting and review tool. It does not certify building-code compliance, structural engineering, daylighting, or legal usable-area calculations.

## Installation (macOS)

Requires **Node.js 22+** (`brew install node`).

### One-line install

```bash
curl -fsSL https://raw.githubusercontent.com/dkey1994macmini1/house-plan-cli/main/scripts/install-macos.sh | bash
```

This clones the repository into `~/.local/share/house-plan-cli`, builds it, and links the `house-plan` command into `/opt/homebrew/bin` (Apple Silicon), `/usr/local/bin` (Intel), or `~/.local/bin`.

### Install from a local clone

```bash
git clone https://github.com/dkey1994macmini1/house-plan-cli.git
cd house-plan-cli
./scripts/install-macos.sh
```

You can also run `pnpm run install:macos`, or specify a custom target directory with `./scripts/install-macos.sh --bin-dir "$HOME/.local/bin"`.

Verify the installation:

```bash
house-plan --help
```

To uninstall:

```bash
./scripts/install-macos.sh --uninstall
```

## Quick start

Initialize a plan, apply the bundled 9 m x 11 m reference ground floor, validate it, and render outputs:

```bash
house-plan init --out my-house.json
house-plan apply --plan my-house.json --input examples/reference-ground-floor-ops.json --expected-revision 0
house-plan validate --plan my-house.json
house-plan survey --plan my-house.json
```

Render technical SVG, presentation PNG, or an interactive HTML viewer:

```bash
house-plan render --plan my-house.json --level ground --out my-house.svg
house-plan render --plan my-house.json --level ground --style presentation --format png --width 2400 --out my-house.png
house-plan render --plan my-house.json --format html --out my-house.html
```

`survey` returns a compact summary of rooms, areas, doors, passages, windows, and objects. Rectangular rooms include clear wall-face bounds (`netBoundsCm`), each object’s rotated footprint (`footprintCm`), and signed gaps to the four room edges (`gapsToRoomCm`). Zero means flush and negative means the footprint extends beyond that edge. Use `report` for the full resolved geometry.

The HTML viewer’s `2D | 3D` toggle renders the active storey as a read-only, roofless 3D Ghibli-style diorama derived from the resolved plan: solid walls, true door/window cutouts, hinged/sliding/overhead door leaves (framed glazing when `glazed: true`), window glazing and floor surfaces with stair voids cut out. Furniture silhouettes render strictly from each object's `kind` and `height` (any missing or unrecognized `kind` becomes a clean block of that height; legacy plans without `height` default to 75 cm while recognized `kind`s still use their silhouettes). The default Cutaway wall mode lowers camera-facing exterior walls to 22 cm; `Section 120cm` and `Full` show other heights, and `↻` orbits 90°. The person icon (`Walk`) button enters a first-person walkthrough at 168 cm eye height on the active floor: click it for the largest open room centre, or drag it (mouse or touch) onto the 3D floor — a floating person ghost tracks the pointer and turns valid/invalid while a lifted 3D ground ring with a miniature standing pegman marker shows the exact drop spot on interior floor only. Releasing on a valid interior floor spot drops the person there; releasing outside the house floor, over a stair void, outside the canvas, or pressing `Esc`/cancelling the gesture cancels cleanly without entering walk mode. Walking forces Full walls and restores the prior wall mode on exit; the compact mini-map shows rooms, walls, doors and a draggable person pin with directional FOV cone, while the viewport supports drag-to-look (360° yaw, ±75° pitch), click-to-glide on the floor, `WASD`/arrow walking, floor switching, and `Esc` or Exit walk to glide back to the prior orbit view. The door/window icon button in the 3D controls closes or opens all doors and openable windows together with a smooth eased transition, works in both orbit and first-person walk modes, and keeps the chosen state when switching storeys. 3D mode is view-only (no editing, note popovers or area drawing in 3D); roofs, BIM and 3D editing remain out of scope. See `docs/specs/2026-12-29-roofless-3d-plan-viewer.md`.

## Core workflows

### Edit and transform plans

All public dimensions use centimetres in 0.1 cm steps. Mutations are transactional and require `--expected-revision` matching the current plan revision.

```bash
house-plan apply --plan my-house.json --input changes.json --expected-revision 1 --dry-run
house-plan apply --plan my-house.json --input changes.json --expected-revision 1
house-plan transform --plan my-house.json --expected-revision 2 --mode rotate-90 --dry-run
```

Supported operation types include `level`, `wall`, `room`, `opening`, `object`, `site`, `stair`, `void`, `annotation`, and `dimension` (`*.upsert` and `*.remove`). Run `house-plan schema` for the full JSON Schema.

Plans may carry optional vertical dimensions on the same 0.1 cm grid (`schemaVersion` stays `1`): `level.upsert` `wallHeightCm` (preview default `270` cm), `wall.upsert` `entity.heightCm` (overrides level height; forbidden on `virtual` walls), `opening.upsert` `entity.heightCm` (preview defaults: door `210` cm, window `120` cm), window `opening.upsert` `entity.sillHeightCm` (preview default `90` cm; forbidden on doors), and `object.upsert` `entity.height` (optional on saved objects and legacy plans, inherited from a `preset` or set directly). Existing plans without these fields validate and apply unchanged. Explicit authored opening tops (`sillHeightCm + heightCm`) must stay within the host wall’s effective height (`wall.heightCm ?? level.wallHeightCm ?? 270`); invalid explicit values are rejected without mutating the plan (`invalid_input`, exit `2`) with `LEVEL_INVALID_WALL_HEIGHT`, `WALL_INVALID_HEIGHT` or `OPENING_INVALID_VERTICAL_GEOMETRY`.

Doors also support `variant: "overhead"` (upward-opening/sectional, e.g. garage) alongside `single`, `double` and `sliding`. Hinged doors require `hinge` and `swing`; `sliding` and `overhead` forbid them (`OPENING_INVALID_HINGE_SWING`). Optional `glazed: true` on a door selects framed glazing in 3D (glazed sliding terrace doors, framed glass hinged leaves, or overhead top-row window lites); omitted means solid. Setting `glazed` on a window is rejected (`OPENING_INVALID_GLAZED`).

### Use furniture presets

Browse architectural symbols and IKEA METOD, PAX, and MALM baselines by preset ID. Add custom presets with their own dimensions or inherit from a built-in or custom parent.

```bash
house-plan furniture list --search kitchen --limit 5 --fields id,width,depth,height
house-plan furniture show --id bed.140x200
house-plan furniture add --id guest-bed --extends bed.140x200 --label "Guest bed" --catalog furniture.json
house-plan apply --plan my-house.json --input changes.json --expected-revision 1 --catalog furniture.json --dry-run
house-plan furniture remove --id guest-bed --catalog furniture.json
```

Put the preset ID in `object.upsert.entity.preset`. Supply the object's name, centre and rotation. `rotation` accepts any finite angle in `[0, 360)` on the `0.1°` grid without silent normalization (negative, out-of-range, non-finite or finer values fail schema validation with exit `2`): it is counter-clockwise around `center`, with `0` back facing north (`+Y`), `90` west (`-X`), `180` south (`-Y`) and `270` east (`+X`); arbitrary angles such as `45` or `22.5` are valid. Each explicit `width`, `depth`, `height`, `kind`, `label` or `clearance` replaces its inherited value. Clearance is a single value with `front`, `left`, `right` and `back` distances. Saved objects contain the resolved fields (including optional `height`), so the resulting plan is portable across machines and catalog changes. Built-in presets carry audited IKEA-based `height` (cm) and a consistent `kind` that drives 3D silhouettes together with `height`.

```json
[
  {
    "kind": "object.upsert",
    "level": "ground",
    "entity": {
      "name": "guest-bed",
      "preset": "guest-bed",
      "center": { "x": 250, "y": 300 },
      "rotation": 0,
      "depth": 215
    }
  }
]
```

The optional custom file defaults to `~/.local/share/house-plan/furniture.json` and has the shape `{"schemaVersion":1,"presets":[...]}`. A missing file starts with the built-in catalog. Custom definitions use `id`, optional `extends`, and the same defaultable fields as the operation (`kind`, `label`, `width`, `depth`, `height`, `clearance`, `ergonomics`). Without a parent, `furniture add` requires `--label` plus positive grid-aligned `--width`, `--depth` and `--height`; with `--extends` omitted fields (including `--label`) inherit from the parent unless overridden. Existing standalone custom definitions from older catalogs must be edited to add a positive, 0.1 cm grid-aligned `height` in `furniture.json`; the catalog error hint points to that edit. Catalog changes are atomic. Built-in IDs are reserved, and deleting a custom preset requires removing any definitions that extend it first.

### Render all storeys

```bash
house-plan render --plan my-house.json --all-levels --out-dir previews --style presentation --format png
```

Renders refuse to overwrite the source plan or existing output files unless you pass `--overwrite`.

### Interactive review and agent comments

Start a local viewer (bound to `127.0.0.1` only) and connect a watcher so an AI agent receives new notes and approval events as JSON lines:

```bash
house-plan comments serve --plan my-house.json --port 0
house-plan comments watch --plan my-house.json --since 0 --register-port <VIEWER_PORT>
```

For turn-based agents, take a snapshot with `comments list --fields id,status` to find non-resolved threads and the starting `data.eventSeq`. Save that number in a cursor file and start the registered watcher with `--since` set to the same number. Redirect its stdout to a fresh JSONL log, then run one foreground waiter per cursor file:

```bash
house-plan comments wait-log --log watch.jsonl --cursor-file cursor --author agent
```

The waiter advances the file past agent-only batches. For returned batches, handle the events and reconcile truncated history with `comments list --fields id,status`. Write `data.maxCursor` to the cursor file after handling the batches, then wait again. Filter by exact status with `comments list --status open`, `--status waiting_approval`, or `--status resolved`. The filter runs before `--limit`.

Registered watchers retry transient loopback failures and resume from their in-memory cursor. If the watcher exits after retries, restart it from the saved cursor.

Click or tap an image attachment or proposal preview in Comments to open it in a lightbox. Use the close button, press Esc, or click outside the image to return to the thread.

From the agent side, inspect threads, propose a previewed change, and apply it after approval:

```bash
house-plan comments list --plan my-house.json --limit 10
house-plan comments context --plan my-house.json --thread <THREAD_ID>
house-plan comments reply --plan my-house.json --thread <THREAD_ID> --message "Preview follows" --attach preview.png
house-plan comments propose --plan my-house.json --thread <THREAD_ID> --input ops.json --expected-revision 1 --message "Move the sofa"
house-plan comments approve --plan my-house.json --thread <THREAD_ID>
house-plan comments apply-proposal --plan my-house.json --thread <THREAD_ID> --expected-revision 1
house-plan comments resolve --plan my-house.json --thread <THREAD_ID> --author agent
```

Use `comments context --no-render` to inspect any thread without writing a crop. `comments reply --attach` accepts one PNG per reply to an area thread, up to 16 MiB and 8192 pixels per side. The viewer shows it in the thread. Pass `--author agent` for agent-issued `resolve` and `reopen` so the waiter can skip those events.

Without a running server, `render --format html` works offline over `file://` and exports notes as JSON that you can merge back with `house-plan comments import`.

### Multiple projects and version history

Register several plans in a registry (defaults to `~/.local/share/house-plan/registry.json`) and serve them with a built-in project switcher:

```bash
house-plan projects add --slug dom --name "Dom" --plan my-house.json --agent-label Claude
house-plan projects list
house-plan comments serve --registry ~/.local/share/house-plan/registry.json --port 0
```

Save immutable snapshots and revert safely as a new forward revision (blocked while pending or approved proposals exist):

```bash
house-plan versions save --plan my-house.json --label "Before kitchen changes"
house-plan versions list --plan my-house.json
house-plan versions revert --plan my-house.json --version <VERSION_ID> --expected-revision 3
```

## CLI discovery and exit codes

- `house-plan --help` prints human-readable help for any command or subcommand.
- `house-plan commands` outputs every supported command, operation, and exit code as JSON.
- `house-plan schema` outputs the JSON Schema for plan operations.

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Internal or I/O error |
| `2` | Invalid input or plan validation errors |
| `5` | Revision conflict or unknown project, level, thread, proposal, version, or asset |

## Development

```bash
pnpm install
pnpm build
pnpm check
```

`pnpm check` runs Biome lint/format checks, strict TypeScript typechecking, and the Vitest suite.

## License

MIT. See [LICENSE](LICENSE).

Bundled DejaVu Sans fonts in `assets/fonts/` are distributed under their own permissive licence (see [assets/fonts/LICENSE](assets/fonts/LICENSE)). Offline PNG rasterization uses `@resvg/resvg-js` (MPL-2.0).
