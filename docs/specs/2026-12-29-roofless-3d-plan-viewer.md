# Spec — Roofless 3D Plan Viewer and Optional Vertical Geometry (2026-12-29)

Status: approved specification decision for feature `3d-plan-view`.

## Decision

This specification decision supersedes the MVP specification's blanket 3D exclusion
(`3D views, elevations, sections, roofs, structural model, materials or lighting` in
`docs/specs/2026-09-28-house-plan-cli-mvp.md`) **strictly** for:

- a read-only, roofless 3D preview of a single storey inside the existing self-contained HTML
  viewer, and
- optional vertical height metadata on levels, walls and openings.

Everything else excluded by the MVP specification remains out of scope. This decision does not
introduce roofs, gable/hip profiles, ceiling slabs, structural framing, BIM/IFC/DXF export, 3D
editing, note or area creation on the 3D canvas, side-by-side 2D/3D layout, multi-storey stacked 3D
rendering, 3D furniture masses, step-level stair flights, materials/lighting simulation, or
building-code, legal or structural claims.

## Optional vertical geometry contract

`schemaVersion` remains `1`. The new fields are optional and additive, use centimetres on the
0.1 cm grid, and keep existing plans that omit them decoding, validating and applying unchanged.

| Owner | Field | Rules | Preview default |
| --- | --- | --- | --- |
| `Level` | `wallHeightCm` | finite 0.1 cm grid, `> 0` | `270` cm |
| `Wall` | `heightCm` | finite 0.1 cm grid, `> 0`; overrides the level height; forbidden on `kind: "virtual"` | level height, else `270` cm |
| `Opening` | `heightCm` | finite 0.1 cm grid, `> 0` | door `210` cm, window `120` cm |
| `Opening` | `sillHeightCm` | finite 0.1 cm grid, `>= 0`; windows only, forbidden on `type: "door"` | window `90` cm, door `0` cm |

- Accepted by `level.upsert`, `wall.upsert` and `opening.upsert`, persisted exactly on
  `PersistedLevel` / `PersistedWall` / `PersistedOpening`, and exposed through
  `house-plan schema` (`ApplyOperationListSchema`).
- Schema-decode boundaries (`decodeApplyOperations`, `decodeHousePlan`, operation and persisted
  schemas) reject non-finite, non-grid and out-of-range values (heights `<= 0`, negative
  `sillHeightCm`) as `invalid_input` with exit code `2` and no plan mutation.
- `validate()` and `apply()` emit deterministic error diagnostics (sorted by code then message):
  - `LEVEL_INVALID_WALL_HEIGHT` — invalid explicit `level.wallHeightCm` on a programmatically
    constructed plan;
  - `WALL_INVALID_HEIGHT` — explicit `heightCm` on a `virtual` wall, or a programmatically invalid
    `wall.heightCm`;
  - `OPENING_INVALID_VERTICAL_GEOMETRY` — `sillHeightCm` on a door, an explicitly authored opening
    whose top (`sill + height`) exceeds its host wall's effective height
    (`wall.heightCm ?? level.wallHeightCm ?? 270`), or programmatically invalid opening numeric
    values.
- Authored values are never silently clamped or repaired. Omitted preview defaults are clamped
  only when an explicitly shorter host wall cannot fit them.
- `WallSegment` is the single source of truth: `effectiveHeightCm(levelWallHeightCm?)` resolves the
  effective wall height, and `resolveOpeningVerticalBounds(opening, levelWallHeightCm?)` resolves
  preview opening vertical bounds while distinguishing authored values from clamped preview
  defaults. Validation and downstream 3D scene derivation reuse these methods.

## Viewer behavior in scope

- A read-only `2D | 3D` toggle in the existing self-contained HTML viewer shared by offline
  `house-plan render --format html` and local `house-plan comments serve`. The existing level tabs
  select the single storey displayed in 3D.
- Three.js is bundled locally with zero CDN or network requests, preserving offline `file://`
  operation and the single-file self-contained HTML contract. The 2D view remains the default
  initial mode.
- Roofless dollhouse visualization: solid walls with thickness and height, true rectangular door and
  window cutouts, recognizable door leaves (hinged, double, sliding) and window glazing, floor
  surfaces with stair voids cut out, drawn from resolved plan geometry rather than re-parsing SVG
  or DOM.
- Camera controls: angled initial view, 360° orbit, clamped vertical tilt from overhead to a safe
  low angle, pan, zoom and reset.
- Camera-following exterior-wall cutaway toggle: exterior wall segments whose true outward normal
  faces the camera cut down to a `35 cm` stub (including concave/re-entrant perimeters), while far
  exterior walls and all interior walls remain full height.
- Light/dark theme sync for scene background, floor, wall, door and window materials, and a
  graceful inline status message when WebGL is unavailable.
- In 3D mode the canvas is view-only: camera gestures do not trigger 2D element note popovers or
  area-drawing selection; the Comments drawer remains toggleable and readable.

## Rollout and rollback

Purely additive on `schemaVersion: 1`. Existing plans without vertical fields render unchanged in
the default 2D view; preview defaults apply only to the 3D scene. Reverting the feature removes
the 3D viewer and optional fields without data loss to authored 2D geometry, and older builds
ignore the additive fields on decode.

## Verification

Behavior tests cover the schema round-trip, schema exposure, deterministic diagnostics, preview
resolution/clamping on `WallSegment`, CLI rejection without mutation, and the `house-plan --skill`
/ README / operating-skill documentation. Browser acceptance covers the 2D/3D toggle, camera
controls, corner-orbit cutaway, door/window placement accuracy against the 2D view, and offline
HTML operation on the reference ground floor.
