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
rendering, editable 3D furniture, structural BIM stair engineering or code-compliant stair design,
physically accurate materials/lighting simulation, or building-code, legal or structural claims.
Stylized furniture, stylized wooden stepped stair silhouettes, and a sunlit/twilight Ghibli diorama
palette are visual preview cues only.

## Optional vertical geometry contract

`schemaVersion` remains `1`. The new fields are optional and additive, use centimetres on the
0.1 cm grid, and keep existing plans that omit them decoding, validating and applying unchanged.

| Owner | Field | Rules | Preview default |
| --- | --- | --- | --- |
| `Level` | `wallHeightCm` | finite 0.1 cm grid, `> 0` | `270` cm |
| `Wall` | `heightCm` | finite 0.1 cm grid, `> 0`; overrides the level height; forbidden on `kind: "virtual"` | level height, else `270` cm |
| `Opening` | `heightCm` | finite 0.1 cm grid, `> 0` | door `210` cm, window `120` cm |
| `Opening` | `sillHeightCm` | finite 0.1 cm grid, `>= 0`; windows only, forbidden on `type: "door"` | window `90` cm, door `0` cm |
| `Opening` | `glazed` | optional boolean; doors only, forbidden on `type: "window"` (windows are inherently glazed) | `false` (solid) |

- Door variants are `single`, `double`, `sliding` and `overhead` (upward-opening/sectional,
  e.g. garage). Hinged doors (`single`, `double`) require `hinge` and `swing`; non-hinged doors
  (`sliding`, `overhead`) forbid both.
- Accepted by `level.upsert`, `wall.upsert` and `opening.upsert`, persisted exactly on
  `PersistedLevel` / `PersistedWall` / `PersistedOpening`, and exposed through
  `house-plan schema` (`ApplyOperationListSchema`). Existing plans that omit `glazed` and use
  the older variants decode, validate and apply unchanged.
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
    values;
  - `OPENING_INVALID_HINGE_SWING` — a non-hinged door (`sliding`, `overhead`) or window carrying
    `hinge` or `swing`;
  - `OPENING_INVALID_GLAZED` — a `window` carrying an explicit `glazed` flag (also rejected at
    the schema-decode boundary).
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
- Studio Ghibli-style roofless diorama visualization: warm sunlit light palette and twilight dark
  palette with soft shadows, ink caps/edges, solid walls with thickness and height, true
  rectangular door and window cutouts, recognizable door leaves (hinged, double, sliding, overhead),
  window glazing, floor finishes with stair voids cut out, furniture and stylized wooden stepped
  stair silhouettes, and floor room-name/net-area labels, drawn from resolved plan geometry rather
  than re-parsing SVG or DOM.
- Door 3D rendering honors the explicit variant and glazing contract:
  - `door / overhead` — full-width, full-height segmental panel with subtle horizontal panel
    grooves; `glazed: true` replaces the top panel with a row of three glazed window lites framed
    in timber;
  - `door / sliding` + `glazed: true` — two slightly offset slim timber-framed sashes spanning
    floor to opening height (`y = 0` to `heightCm`) with inset translucent sky-mint glass panes
    (floor-to-ceiling terrace sliders), not opaque slabs;
  - `door / single` and `door / double` + `glazed: true` — hinged leaves rendered as a wooden
    perimeter frame with an inset translucent glass pane;
  - `door / *` with `glazed: false` or omitted — solid door leaves, backwards-compatible.
  2D SVG renders `overhead` as a crisp sectional symbol (panel line, panel joints and a dashed
  track cue) distinct from hinged swing arcs and sliding leaves.
- Camera controls: angled initial view, 360° orbit, clamped vertical tilt from overhead to a safe
  low angle, pan, zoom, reset and an animated `↻` 90° quarter-turn orbit button.
- Three wall modes with smooth animated transitions:
  - `Cutaway` (default) — camera-facing exterior wall segments whose true outward normal faces the
    camera lower to a `22 cm` stub (including concave/re-entrant perimeters), while far exterior
    walls and all interior walls remain full height;
  - `Section 120cm` — all walls lowered to `120 cm`;
  - `Full` — authored wall heights.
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
/ README / operating-skill documentation. Door variant/glazing tests cover `door / overhead`
(accepted without hinge/swing, rejected with them), `door` `glazed: true/false` round-trips,
rejection of `glazed` on windows at schema and validation boundaries, the 2D overhead sectional
symbol, and 3D derivation/rendering cues for solid vs glazed overhead, sliding and hinged doors.
Browser acceptance covers the 2D/3D toggle, camera controls and `↻` 90° orbit, Cutaway default
(22 cm), Section 120cm and Full wall modes, corner-orbit cutaway, door/window placement accuracy
against the 2D view, light/dark sync, and offline HTML operation on the reference ground floor.
