---
name: house-plan-cli-dk
description: Use when creating, editing, validating, transforming, rendering, or reviewing 2D house plans (`*.houseplan.json`), furniture presets, interactive HTML viewers (including read-only roofless 3D preview), comments, project registries, or plan versions via the `house-plan` CLI. Prefer `house-plan` over hand-editing plan JSON, ad-hoc coordinate/mirroring scripts, or custom SVG/PNG renderers.
---

<objective>
Delegate 2D house-plan geometry, validation, rendering, comments, projects, and versions to the `house-plan` CLI using its built-in version-matched playbook.
</objective>

<quick_start>
Applies when working with `*.houseplan.json` files, a `house-plan` project registry (default `~/.local/share/house-plan/registry.json`), or house-plan comments/renders. If the target plan file or project slug is unclear, ask the user once.

Always prefer `house-plan` from `PATH` (keeps harness command allowlists matching). Run the CLI's built-in manual first and follow it:

```sh
house-plan --skill
```

Only fall back to `node dist/bin.js` when `house-plan` is not on `PATH` (building with `pnpm build` only if `dist/bin.js` is missing or stale inside the `house-plan-cli` checkout).
</quick_start>

<routing>
When reproducing or correcting a floor plan from a photo, screenshot or scan, follow [the tracing workflow](workflows/trace-reference-plan.md) before authoring and compare the final revision's render with the source before delivery.
</routing>

<vertical_geometry_and_3d_preview>
The plan JSON optionally carries 0.1 cm grid vertical dimensions (`schemaVersion` stays `1`): `level.wallHeightCm` (preview default 270 cm), `wall.heightCm` (overrides level height; forbidden on `virtual` walls), `opening.heightCm` (preview defaults door 210 cm, window 120 cm), window `opening.sillHeightCm` (preview default 90 cm; forbidden on doors), and `object.height` (optional on saved objects, inherited from a furniture `preset` or set directly on `object.upsert`). Omit these fields to keep backwards-compatible preview defaults; never clamp or repair authored values by hand. An authored opening top (`sillHeightCm + heightCm`) must not exceed the host wall's effective height (`wall.heightCm ?? level.wallHeightCm ?? 270`). Non-grid or out-of-range numbers fail schema decode, and `validate`/`apply` emit `LEVEL_INVALID_WALL_HEIGHT`, `WALL_INVALID_HEIGHT` or `OPENING_INVALID_VERTICAL_GEOMETRY` deterministically without mutating the plan. Furniture presets carry audited IKEA-based `height` and a consistent `kind`; `furniture add` requires `--label`, `--width`, `--depth` and `--height` for a standalone preset, while `--extends` inherits any omitted field (existing standalone custom catalog definitions need a positive grid-aligned `height` added in `furniture.json`).

Door variants are `single`, `double`, `sliding` and `overhead` (upward/sectional garage doors). Hinged doors require `hinge` and `swing`; `sliding` and `overhead` forbid them. Optional `glazed: true` on a door turns its 3D leaves into framed glazing (sliding = glazed terrace sashes, single/double = framed glass leaf, overhead = top-row window lites); omitted or `false` is solid. Windows reject `glazed` (`OPENING_INVALID_GLAZED`) because they are inherently glazed; forbidden hinge/swing is reported as `OPENING_INVALID_HINGE_SWING`.

The interactive HTML viewer (offline `render --format html` and `comments serve`) offers a read-only 2D | 3D toggle for a roofless single-storey 3D Studio Ghibli-style diorama of the selected level tab: orbit/pan/zoom/reset camera, an animated `↻` 90° orbit button, and three wall modes. Cutaway is the default and lowers camera-facing exterior walls to 22 cm. Section 120cm lowers all walls to 120 cm, and Full shows authored wall heights. Floors show room names and net areas, and preview masses use stair silhouettes plus furniture silhouettes driven strictly by object `kind` and `height` (missing or unrecognized `kind` renders as a clean block of that height; legacy objects without `height` default to 75 cm while recognized `kind`s still use their silhouettes) in a soft sunlit/twilight palette with ink edges and shadows. The diorama follows the light/dark theme. The person icon (`Walk`) button in the 3D controls enters a first-person walkthrough at 168 cm eye height: click it to start at the largest room centre or drag it (mouse or touch) onto the 3D floor to place the person at a specific point. During a drag a floating person ghost tracks the pointer with valid/invalid state, while a lifted 3D ground ring and miniature standing pegman marker mark the exact interior floor drop target; releasing on valid interior floor drops the person there, while releasing outside the house floor, over a stair void, outside the canvas, or pressing `Esc`/cancelling cancels without entering walk mode. Walking forces Full walls, shows a draggable 2D mini-map (rooms, walls, doors, person pin and FOV cone), supports drag-look (360° yaw, ±75° pitch), floor-click glide, WASD/arrow walking, and `Esc`/Exit walk returns smoothly to the prior orbit view while restoring the previous wall mode. The door/window icon button in the 3D controls bar closes or opens all doors and windows together with a smooth eased transition (hinged leaves swing flush into their frames, sliding and overhead doors close sealed, openable window sashes close flush; fixed glazing stays in place), works in both orbit and first-person walk modes, and preserves the chosen state across level switches. Switching levels while walking updates the person's floor, elevation and mini-map. 3D mode is view-only (no editing, note popovers or area drawing); the Comments drawer remains readable. Three.js is bundled locally, so the offline HTML makes zero network requests. Scope is defined by `docs/specs/2026-12-29-roofless-3d-plan-viewer.md`; roofs, BIM and 3D editing remain out of scope.
</vertical_geometry_and_3d_preview>

<live_comment_handler>
Harness-specific orchestration for attaching as a live comment handler (follow `house-plan --skill` for CLI flags, proposal hygiene, and safety rules):

1. **Discover the target before asking**:
   - Project mode: run `house-plan projects show --slug <slug>`. Use `data.project.paths.planPath`, `data.registryPath`, and `data.project.watcher.registerPort` from the result. Pass `--registry FILE` for a known custom registry. Inspect the running `comments serve` process if you need to discover a custom registry or a missing port.
   - Single-plan mode: inspect the running `house-plan comments serve` process for `--plan`, `--comments`, and `--port`. Ask the owner only if discovery fails.
   - If the sandbox denies access to project files (often under `~/.local/share/house-plan/`) or the watcher's loopback connection, request the harness's permission for the affected command. Keep the log and cursor file in writable session scratch space.

2. **Turn-based watcher wakeup loop**:
   - Run `house-plan comments list --project <slug> --fields id,status` for the initial snapshot. Handle non-resolved threads, including `waiting_approval`, and write the snapshot's `data.eventSeq` to `CURSOR_FILE`. Fetch target details with `comments context --thread ID` when needed.
   - Run `house-plan comments watch --project <slug> --since <CURSOR> --register-port <PORT>` as a background daemon with stdout redirected to a fresh JSONL `WATCH_LOG` per launch. Use the saved cursor if restarting a watcher.
   - Run `house-plan comments wait-log --log "$WATCH_LOG" --cursor-file "$CURSOR_FILE" --author <AGENT_LABEL>` as a **foreground / non-daemon** task. Its exit wakes the next turn. Run one waiter per cursor file and use its JSON result as the event feed.
   - Handle `data.batches` and reconcile any `truncated: true` batch using `comments list --fields id,status`. Then write `data.maxCursor` to `CURSOR_FILE` and start the next wait. The waiter advances the saved cursor automatically for batches that only contain the agent's events.
   - The watcher retries transient loopback failures. If it exits, inspect stderr and restart it from the saved cursor.

3. **Coordinator + per-thread worker (context hygiene)**:
   - When your runtime supports subagents and multiple threads are active, keep the main session as a thin **coordinator**: it owns the watcher loop, delegates each `threadId` to a fresh worker subagent, and **serializes `comments apply-proposal`** so revision bumps do not race and invalidated pending proposals get refreshed.
   - Use `comments reply --attach FILE.png` to show a PNG in an area thread. Pass `--author <AGENT_LABEL>` on `comments resolve` and `comments reopen` so the waiter can skip its own status changes.
   - Each **thread worker** handles one `threadId` in a clean context (`comments context --no-render` → inspect any existing `annotatedPngPath` → render context if needed → prepare `ops.json` → `comments propose` / `comments reply` → return a brief status summary). Use a lighter/faster model for coordination or simple replies, and a stronger model for multi-wall geometry edits.
</live_comment_handler>
