<operation_contract>
`schema` is authoritative for exact required fields and types. `apply --input` reads a JSON array, not an object or newline-delimited stream. Each non-level operation has `kind`, `level` (existing level name), and `entity`. Names identify upserts within the entity collection of one storey; engine-assigned IDs are generated or retained for same-name upserts. Refer to `examples/reference-ground-floor-ops.json` for a complete accepted multi-level batch (not a general layout template).

| `kind` | Required fields beyond `kind` / `level` | Geometry note |
|---|---|---|
| `level.upsert` | `name`, `elevationCm`, `order` (no `level`/`entity`) | Define levels before their storey-local entities in the same batch. |
| `level.remove` | `name` (no `level`/`entity`) | Removes the level and its storey. |
| `wall.upsert` | `entity: {name,a:{x,y},b:{x,y},thickness?,kind:"exterior"|"interior"|"virtual"}` | Horizontal/vertical centerline; nonzero length. `virtual` divides open-plan zones without physical thickness or barrier. |
| `room.upsert` | `entity: {name,type,seed:{x,y}}` | Seed strictly inside one derived zone; bounds/area are derived, not authored. |
| `opening.upsert` | `entity: {name,wall,type:"door"|"window",variant,offset,width}` | Offset from host wall's canonical start. Hinged doors also use `hinge` and `swing`; see reference fixture for valid forms. |
| `object.upsert` | `entity: {name,label,kind?,center:{x,y},width,depth,rotation}` | Rotation 0/90/180/270. Optional `kind` (`car`, `bed_double`, `bed_single`, `sofa`, `sofa_corner`, `dining_set`, `desk`, `bathtub`, `shower`, `toilet`, `sink`, `double_sink`, `kitchen_island`) and `clearance:{front,left,right,back}`. |
| `object.upsert` with preset in `apply` | `entity: {name,preset,center:{x,y},rotation}` | Inherits width, depth, kind, label and clearance. Any of those fields may be supplied explicitly. |
| `site.upsert` | `entity: {name,variant:"terrace"|"porch"|"driveway"|"eaves"|"column"|"entry_arrow",bounds?,points?,direction?,label?}` | Exterior site/landscaping elements rendered outside the interior wall graph. |
| `stair.upsert` | `entity: {name,run,direction:"up"|"down",bounds:{x,y,width,height}}` | Pair runs across two levels with aligned bounds. |
| `void.upsert` | `entity: {name,bounds:{x,y,width,height}}` | Upper-level void contains stair footprint. |
| `annotation.upsert` | `entity: {name,text,at:{x,y}}` | Explicit text at a point. |
| `dimension.upsert` | `entity: {name,a:{x,y},b:{x,y},offset}` | Explicit dimension line. |
| `wall.remove` / `room.remove` / `opening.remove` / `object.remove` / `site.remove` / `stair.remove` / `void.remove` / `annotation.remove` / `dimension.remove` | `level`, `name` | Removes one named storey-local entity. Dependent entities are not removed automatically. Remove ops carry `name` at the OPERATION level (`{"kind":"room.remove","level":...,"name":...}`), NOT under `entity` — an entity-shaped remove fails the whole batch in schema validation. |

All coordinates and dimensions in public JSON use centimetres (0.1 cm resolution); do not submit millimetres. `bounds` is origin + width/height; objects use center + width/depth instead. Positive X right and Y up. The renderer inverts Y for SVG. Build the complete operations document to satisfy cross-entity constraints, then preview before writing; adding one room to a still-open shell can fail validation. Use explicit `*.remove` operations; do not edit saved plan JSON by hand to bypass validation.

## Hinged-door orientation

`offset` is always measured from authored wall endpoint `a`. The open leaf's side is
determined by the authored a→b direction and `swing`; reverse-authored walls reverse
the apparent result. Use `survey`/`render` after a dry run rather than guessing.

| Wall a→b | `in` opens | `out` opens |
| --- | --- | --- |
| left → right | north | south |
| right → left | south | north |
| bottom → top | west | east |
| top → bottom | east | west |

## Furniture catalog

- `furniture list [--catalog FILE] [--search TEXT] [--limit N] [--fields LIST]` lists resolved presets in ID order. Search matches ID, label and kind without regard to case. The default limit is 50. Project a comma-separated subset of `id,extends,kind,label,width,depth,clearance,source`.
- `furniture show --id ID [--catalog FILE]` shows the resolved definition. `furniture add --id ID --extends PARENT --width 190.5 [--catalog FILE]` demonstrates partial overrides. Supply width and depth directly for a standalone preset.
- The optional custom file defaults to `~/.local/share/house-plan/furniture.json` and contains `{"schemaVersion":1,"presets":[...]}`. Each definition has an `id` and may have `extends`, `kind`, `label`, `width`, `depth` or `clearance`. References can point to custom or built-in parents. IDs are unique across both sources. `furniture remove --id ID` requires a custom ID with no dependents.
- For `apply`, put `preset` inside the object entity. Keep `name`, `center` and `rotation` explicit. An empty label overrides a preset label. An explicit clearance replaces the whole four-sided value. `apply --catalog FILE` selects the custom file for the batch. Persisted plans store concrete object fields, and comment proposals use the concrete object operation form.

## Object symbol orientation, sizing & placement

- **Flush placement (`0 cm` gap) is valid**: `boundsOverlap` uses strict `<`, so placing furniture flush against an inner wall face (`wallCenter ± thickness/2`) or joining adjacent kitchen/cabinet rectangles edge-to-edge at `0 cm` produces **zero** `OBJECT_WALL_COLLISION` errors and **zero** `OBJECT_COLLIDES` warnings. Do not leave artificial 4–7 cm gaps around wall-hugging furniture or between U/L-shaped kitchen counter runs.
- **Default orientation** (headboard / sofa backrest / toilet tank / desk back):

| `rotation` | Back / headboard / tank faces | Footprint X × Y |
| --- | --- | --- |
| `0` | north (+Y) | `width × depth` |
| `90` | west (−X) | `depth × width` |
| `180` | south (−Y) | `width × depth` |
| `270` | east (+X) | `depth × width` |

- **Symbol sizing caveats**:
  - `sofa` renders a straight 3-seat sofa spanning the full `depth` (use e.g. `width: 240–260, depth: 90–95`).
  - `sofa_corner` renders an L-shaped corner sofa with arm/seat depth `0.42 × min(width, depth)` — only use for true L-shaped footprints (e.g. `250 × 200`), never for a narrow straight sofa.
  - `desk` draws the tabletop in the back `62%` of `depth` and the chair in the front `38%` — author `depth: 95–100` for a real 60 cm deep desk + chair.
  - `kitchen_island` draws both a sink and a 4-burner stove; for plain counters/peninsulas omit `kind` and use a labeled rectangle.
- **Default real-world furniture dimensions (IKEA METOD / PAX / MALM baseline)**:
  - **Kitchen (METOD)**: base cabinets / counters depth **60 cm** (shallow **37 cm**); module widths **40 / 60 / 80 cm** (corner bases **87.5 cm** or **127.5 cm**).
  - **Wardrobes (PAX)**: depth **58 cm** (shallow **35 cm** for narrow niches); module widths **50 / 75 / 100 cm** (sliding sets **150 cm** or **200 cm**).
  - **Beds (MALM outer frame)**: single 90×200 mattress → **105 × 210 cm**; double 140×200 → **155 × 210 cm**; double 160×200 → **175 × 210 cm**.
- **Dimensions (`dimension.upsert`)**: `offset` shifts along the left normal to `a → b` — for horizontal `left → right` lines, `+offset` shifts north (`+Y`) and `-offset` shifts south (`-Y`); for vertical `bottom → top` lines, `+offset` shifts west (`-X`) and `-offset` shifts east (`+X`).
</operation_contract>

<geometry_and_access>
- Source wall centerlines remain as authored; intersections and T-junctions produce derived topology. For rectangular zoning only, a free interior wall endpoint can virtually extend to a perpendicular authored wall. This extension does not appear in the saved walls or SVG; the uncovered physical gap can be an open passage.
- Rooms must resolve to unique derived faces. Circulation from an exterior entry door uses interior doors or physical open passages; a window does not provide access. Reachability is checked per storey; paired stairs do not establish cross-storey reachability.
- A generic object's occupied box crossing wall thickness is a hard `OBJECT_WALL_COLLISION`; door-stair rectangular approach obstruction is hard `DOOR_STAIR_APPROACH_COLLISION`. `CLEARANCE_WALL_COLLISION` is a warning. Other diagnostic codes and severities should be read from the current CLI response rather than guessed.
- An invalid batch can contain a mixture of interacting failures: use `error.diagnostics[].location`, `measured`, `suggestion`, correct the authored operations, and preview again. Do not suppress errors by calling render directly.
</geometry_and_access>

<minimal_operation_example>
For a new plan, this valid batch establishes a level without pretending to define a finished room or a building:
```json
[
  {"kind":"level.upsert","name":"ground","elevationCm":0,"order":0}
]
```
For an actual floor plan, author walls, room seeds, openings and any paired stairs together as necessary; derive details from `schema` and the reference fixture. Do not claim a bare level is a complete house design.
</minimal_operation_example>
