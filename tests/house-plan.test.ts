import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  apply,
  emptyPlan,
  PlanObject,
  renderSvg,
  resolvePlan,
  surveyPlan,
  transformPlan,
  validate,
  WallSegment,
} from "../src/house-plan.js";
import type {
  HousePlan,
  Opening,
  Operation,
  Wall,
} from "../src/modules/plan/model.js";
import {
  decodeApplyOperations,
  decodeHousePlan,
  decodeOperations,
  operationJsonSchema,
} from "../src/modules/plan/schema.js";
import { renderStairsLayer } from "../src/modules/render/circulation-layer.js";

const rectangle = (
  level: string,
  prefix: string,
  x: number,
  y: number,
  width: number,
  height: number,
) =>
  [
    {
      kind: "wall.upsert",
      level,
      entity: {
        name: `${prefix}-south`,
        a: { x, y },
        b: { x: x + width, y },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level,
      entity: {
        name: `${prefix}-east`,
        a: { x: x + width, y },
        b: { x: x + width, y: y + height },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level,
      entity: {
        name: `${prefix}-north`,
        a: { x: x + width, y: y + height },
        b: { x, y: y + height },
        thickness: 20,
        kind: "exterior",
      },
    },
    {
      kind: "wall.upsert",
      level,
      entity: {
        name: `${prefix}-west`,
        a: { x, y: y + height },
        b: { x, y },
        thickness: 20,
        kind: "exterior",
      },
    },
  ] as const;

const applied = (operations: readonly Operation[]) => {
  const result = apply(emptyPlan(), 0, operations);
  if ("ok" in result) throw new Error(result.error.message);
  return result;
};

const slidingDoor = (level: string, name: string, wall: string, offset = 150) =>
  ({
    kind: "opening.upsert",
    level,
    entity: {
      name,
      wall,
      type: "door",
      variant: "sliding",
      offset,
      width: 90,
    },
  }) as const;

const stairBounds = { x: 100, y: 100, width: 90, height: 200 };

const twoStoreyHouse = ({ withStairs }: { readonly withStairs: boolean }) =>
  [
    { kind: "level.upsert", name: "upper", elevationCm: 280, order: 1 },
    { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    ...rectangle("ground", "ground-shell", 0, 0, 400, 400),
    {
      kind: "room.upsert",
      level: "ground",
      entity: { name: "hall", type: "circulation", seed: { x: 300, y: 300 } },
    },
    slidingDoor("ground", "entry", "ground-shell-south", 250),
    ...rectangle("upper", "upper-shell", 0, 0, 400, 400),
    {
      kind: "room.upsert",
      level: "upper",
      entity: {
        name: "landing",
        type: "circulation",
        seed: { x: 300, y: 300 },
      },
    },
    ...(withStairs
      ? ([
          {
            kind: "stair.upsert",
            level: "ground",
            entity: {
              name: "stairs-up",
              run: "main",
              direction: "up",
              bounds: stairBounds,
            },
          },
          {
            kind: "stair.upsert",
            level: "upper",
            entity: {
              name: "stairs-down",
              run: "main",
              direction: "down",
              bounds: stairBounds,
            },
          },
          {
            kind: "void.upsert",
            level: "upper",
            entity: { name: "stair-void", bounds: stairBounds },
          },
        ] as const)
      : []),
  ] as readonly Operation[];

describe("HousePlanEngine", () => {
  it("reaches an upper-floor room whose only exit is a paired stair run", () => {
    const result = apply(emptyPlan(), 0, twoStoreyHouse({ withStairs: true }));

    expect(result).not.toHaveProperty("ok");
  });

  it("rejects an upper-floor room when no stair run connects it", () => {
    const result = apply(emptyPlan(), 0, twoStoreyHouse({ withStairs: false }));

    expect(result).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "ROOM_NOT_REACHABLE_FROM_ENTRY",
            location: { room: "landing" },
          }),
        ]),
      },
    });
  });

  it("surveys a stair run as a connection between the rooms it joins", () => {
    const plan = applied(twoStoreyHouse({ withStairs: true }));

    const survey = surveyPlan(plan);

    for (const level of survey.levels)
      expect(level.connections).toContainEqual({
        kind: "stair",
        opening: "main",
        widthCm: 90,
        sides: [["ground:hall"], ["upper:landing"]],
      });
  });

  it("reports how far an opening overruns its host wall", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
    ]);
    const invalid = {
      ...plan,
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        openings: [
          {
            id: "window-id",
            name: "too-wide",
            wall: "shell-south",
            type: "window" as const,
            variant: "fixed",
            offset: 350,
            width: 100,
          },
        ],
      })),
    };

    expect(validate(invalid)).toContainEqual(
      expect.objectContaining({
        code: "OPENING_OUTSIDE_WALL",
        measured: { value: 450, unit: "cm", limit: 400 },
      }),
    );
  });

  it("rejects removal of an entity that does not exist", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    ]);

    const result = apply(plan, 1, [
      { kind: "wall.remove", level: "ground", name: "missing" },
    ]);

    expect(result).toMatchObject({ ok: false, error: { type: "not_found" } });
  });

  it("removes a level together with its storey", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      { kind: "level.upsert", name: "attic", elevationCm: 280, order: 1 },
    ]);

    const result = apply(plan, 1, [{ kind: "level.remove", name: "attic" }]);

    expect(result).not.toHaveProperty("ok");
    if ("ok" in result) return;
    expect(result.levels.map((level) => level.name)).toEqual(["ground"]);
    expect(result.storeys).toHaveLength(1);
  });

  it("keeps an open gap on the concave edge of an L-shaped room walkable", () => {
    const wall = (
      name: string,
      a: { x: number; y: number },
      b: { x: number; y: number },
      kind: "exterior" | "interior" = "exterior",
    ) =>
      ({
        kind: "wall.upsert",
        level: "ground",
        entity: { name, a, b, thickness: 20, kind },
      }) as const;
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      wall("south", { x: 0, y: 0 }, { x: 600, y: 0 }),
      wall("east-lower", { x: 600, y: 0 }, { x: 600, y: 300 }),
      wall("east-upper", { x: 600, y: 300 }, { x: 600, y: 600 }),
      wall("north-right", { x: 600, y: 600 }, { x: 300, y: 600 }),
      wall("north-left", { x: 300, y: 600 }, { x: 0, y: 600 }),
      wall("west", { x: 0, y: 600 }, { x: 0, y: 0 }),
      wall(
        "nook-south-east",
        { x: 600, y: 300 },
        { x: 450, y: 300 },
        "interior",
      ),
      wall(
        "nook-south-west",
        { x: 350, y: 300 },
        { x: 300, y: 300 },
        "interior",
      ),
      wall("nook-west", { x: 300, y: 300 }, { x: 300, y: 600 }, "interior"),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 100, y: 100 } },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "nook", type: "living", seed: { x: 450, y: 450 } },
      },
      slidingDoor("ground", "entry", "south", 100),
    ]);

    const [ground] = surveyPlan(plan).levels;

    expect(ground?.faces.map((face) => face.rooms)).toEqual([
      ["living"],
      ["nook"],
    ]);
    expect(ground?.connections).toContainEqual({
      kind: "passage",
      widthCm: 100,
      sides: [["living"], ["nook"]],
    });
  });

  it("rejects a room around a freestanding enclosure instead of miscounting its area", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      slidingDoor("ground", "entry", "shell-south", 400),
    ]);
    const withCloset = {
      ...plan,
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        walls: [
          ...storey.walls,
          ...rectangle("ground", "closet", 100, 100, 150, 150).map(
            ({ entity }, index) => ({
              ...entity,
              id: `closet-wall-${index}`,
              kind: "interior" as const,
            }),
          ),
        ],
        rooms: [
          {
            id: "living-id",
            name: "living",
            type: "living",
            seed: { x: 500, y: 300 },
          },
          {
            id: "closet-id",
            name: "closet",
            type: "utility",
            seed: { x: 175, y: 175 },
          },
        ],
      })),
    };

    const diagnostics = validate(withCloset);
    const [ground] = surveyPlan(withCloset).levels;

    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "ROOM_FACE_NOT_FOUND",
        location: { room: "living" },
        suggestion: expect.stringContaining("freestanding"),
      }),
    );
    expect(ground?.faces).toEqual([
      expect.objectContaining({
        id: "100,100,150,150",
        areaCm2: 22500,
        rooms: ["closet"],
      }),
    ]);
  });

  it("removes a named resource in the transactional apply flow", () => {
    const withLevel = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    ]);
    if ("ok" in withLevel) throw new Error(withLevel.error.message);
    const withWall = apply(withLevel, 1, [
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "wall",
          a: { x: 0, y: 0 },
          b: { x: 100, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      },
    ]);
    if ("ok" in withWall) throw new Error(withWall.error.message);

    const result = apply(withWall, 2, [
      { kind: "wall.remove", level: "ground", name: "wall" } as Operation,
    ]);

    expect(result).not.toHaveProperty("ok");
    if ("ok" in result) return;
    expect(result.storeys[0]?.walls).toEqual([]);
  });
  it("derives exactly one closed face and its measurements from authored walls", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 250,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    const resolved = resolvePlan(plan);
    expect(resolved.storeys[0]?.rooms[0]).toMatchObject({
      name: "living",
      areaCm2: 240000,
      perimeterCm: 2000,
      bounds: { x: 0, y: 0, width: 600, height: 400 },
    });
  });

  it("resolves an L-shaped face using its polygon area and seeded room", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "south",
          a: { x: 0, y: 0 },
          b: { x: 600, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "east-lower",
          a: { x: 600, y: 0 },
          b: { x: 600, y: 200 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "notch-south",
          a: { x: 600, y: 200 },
          b: { x: 300, y: 200 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "notch-west",
          a: { x: 300, y: 200 },
          b: { x: 300, y: 400 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "north",
          a: { x: 300, y: 400 },
          b: { x: 0, y: 400 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "west",
          a: { x: 0, y: 400 },
          b: { x: 0, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 100, y: 300 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "notch-south",
          type: "door",
          variant: "single",
          offset: 50,
          width: 90,
        },
      },
    ]);

    expect(resolvePlan(plan).storeys[0]?.rooms).toEqual([
      expect.objectContaining({
        name: "living",
        bounds: { x: 0, y: 0, width: 600, height: 400 },
        areaCm2: 180000,
        perimeterCm: 2000,
        face: [
          { x: 0, y: 0 },
          { x: 600, y: 0 },
          { x: 600, y: 200 },
          { x: 300, y: 200 },
          { x: 300, y: 400 },
          { x: 0, y: 400 },
        ],
      }),
    ]);
    expect(surveyPlan(plan).levels[0]).toMatchObject({
      faceAreaCm2: 180000,
      roomClaimAreaCm2: 180000,
      faces: [
        {
          id: "polygon:0,0;600,0;600,200;300,200;300,400;0,400",
          areaCm2: 180000,
          rooms: ["living"],
        },
      ],
      rooms: [
        {
          name: "living",
          faceId: "polygon:0,0;600,0;600,200;300,200;300,400;0,400",
          areaCm2: 180000,
        },
      ],
    });
  });

  it("rejects a room whose seed has no unique derived closed face without changing the source", () => {
    const operations = [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 10, y: 10 } },
      },
    ] satisfies readonly Operation[];
    const result = apply(emptyPlan(), 0, operations);
    expect(result).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: [{ code: "ROOM_FACE_NOT_FOUND" }],
      },
    });
    expect(emptyPlan()).toEqual({
      schemaVersion: 1,
      revision: 0,
      levels: [],
      storeys: [],
    });
  });

  it("rejects overlapping openings on one wall atomically", () => {
    const result = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "door-a",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 100,
          width: 100,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "door-b",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 150,
          width: 100,
          hinge: "right",
          swing: "out",
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: { diagnostics: [{ code: "OPENING_OVERLAP" }] },
    });
  });

  it("validates paired cross-level stairs and upper void containment", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      { kind: "level.upsert", name: "upper", elevationCm: 280, order: 1 },
      {
        kind: "stair.upsert",
        level: "ground",
        entity: {
          name: "up",
          run: "main",
          direction: "up",
          bounds: { x: 0, y: 0, width: 100, height: 200 },
        },
      },
      {
        kind: "stair.upsert",
        level: "upper",
        entity: {
          name: "down",
          run: "main",
          direction: "down",
          bounds: { x: 0, y: 0, width: 100, height: 200 },
        },
      },
      {
        kind: "void.upsert",
        level: "upper",
        entity: {
          name: "stair-void",
          bounds: { x: -10, y: -10, width: 120, height: 220 },
        },
      },
    ]);
    expect(validate(plan).filter((d) => d.severity === "error")).toEqual([]);
  });

  it("renders technical layers for walls, openings, dimensions, annotations and swings deterministically", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 100,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 200,
          width: 120,
        },
      },
      {
        kind: "annotation.upsert",
        level: "ground",
        entity: { name: "note", text: "Concept only", at: { x: 20, y: 20 } },
      },
      {
        kind: "dimension.upsert",
        level: "ground",
        entity: {
          name: "width",
          a: { x: 0, y: 0 },
          b: { x: 600, y: 0 },
          offset: -60,
        },
      },
    ]);
    const [storey] = plan.storeys;
    if (!storey) throw new Error("Expected a ground storey");
    const svg = renderSvg(plan, storey);
    expect(svg).toContain('id="openings"');
    expect(svg).toContain('id="dimensions"');
    expect(svg).toContain('id="annotations"');
    expect(svg).toContain('class="door-swing"');
    expect(svg).toContain('class="door-leaf"');
    expect(svg).toContain('class="window"');
    expect(renderSvg(plan, storey)).toBe(svg);
  });

  it("places a room label fully inside its room and clear of furniture", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 300, 200),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "bathroom", type: "bathroom", seed: { x: 250, y: 30 } },
      },
      slidingDoor("ground", "entry", "shell-south", 20),
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "bathtub",
          label: "Bathtub",
          center: { x: 150, y: 120 },
          width: 170,
          depth: 70,
          rotation: 0,
        },
      },
    ]);
    const [storey] = plan.storeys;
    if (!storey) throw new Error("Expected a ground storey");

    const label = renderSvg(plan, storey).match(
      /<text class="room-label" x="([-\d.]+)" y="([-\d.]+)" font-size="(\d+)"[^>]*>([^<]+)<\/text>/,
    );

    expect(label).not.toBeNull();
    const [, x, svgY, fontSize, text] = label ?? [];
    const halfWidth = ((text?.length ?? 0) * Number(fontSize) * 0.5) / 2;
    const halfHeight = Number(fontSize) / 2;
    const box = {
      left: Number(x) - halfWidth,
      right: Number(x) + halfWidth,
      bottom: -Number(svgY) - halfHeight,
      top: -Number(svgY) + halfHeight,
    };
    const insideWallFaces =
      box.left >= 10 && box.right <= 290 && box.bottom >= 10 && box.top <= 190;
    const clearOfBathtub =
      box.right <= 65 || box.left >= 235 || box.top <= 85 || box.bottom >= 155;
    expect({ insideWallFaces, clearOfBathtub, box }).toMatchObject({
      insideWallFaces: true,
      clearOfBathtub: true,
    });
  });

  it("labels a stair once instead of stacking its void name on top of it", () => {
    const plan = applied(twoStoreyHouse({ withStairs: true }));
    const upper = plan.storeys.find(
      (storey) => storey.stairs[0]?.direction === "down",
    );
    if (!upper) throw new Error("Expected the upper storey");

    const svg = renderSvg(plan, upper);

    expect(svg).toContain("↓ main");
    expect(svg).not.toContain(">stair-void</text>");
    expect(svg).toContain("<title>stair-void</title>");
  });

  it("draws sliding doors as overlapping panels rather than a bare gap", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      slidingDoor("ground", "terrace", "shell-south", 200),
    ]);
    const [storey] = plan.storeys;
    if (!storey) throw new Error("Expected a ground storey");

    const panels = renderSvg(plan, storey).match(
      /<g class="door-sliding">(.*?)<\/g>/,
    );

    expect((panels?.[1]?.match(/<line /g) ?? []).length).toBe(2);
  });

  it("renders stair treads instead of an empty circulation rectangle", () => {
    const svg = renderStairsLayer([
      {
        id: "stairs",
        name: "up",
        run: "main",
        direction: "up",
        bounds: { x: 0, y: 0, width: 100, height: 200 },
      },
    ]);
    expect((svg.match(/<line /g) ?? []).length).toBe(9);
    expect(svg).toContain("↑ main");
  });

  it("reports authored clearance overlap as a warning without mutating geometry", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "table",
          label: "Table",
          center: { x: 100, y: 100 },
          width: 80,
          depth: 80,
          rotation: 0,
          clearance: { front: 100, back: 0, left: 0, right: 0 },
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "chair",
          label: "Chair",
          center: { x: 100, y: 190 },
          width: 40,
          depth: 40,
          rotation: 0,
        },
      },
    ]);
    expect(validate(plan)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "CLEARANCE_OBJECT_COLLISION",
          severity: "warning",
        }),
      ]),
    );
  });

  it("resolves two adjacent rooms to distinct derived faces", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "south",
          a: { x: 0, y: 0 },
          b: { x: 600, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "north",
          a: { x: 600, y: 400 },
          b: { x: 0, y: 400 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "west",
          a: { x: 0, y: 400 },
          b: { x: 0, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "east",
          a: { x: 600, y: 0 },
          b: { x: 600, y: 400 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "divider",
          a: { x: 300, y: 0 },
          b: { x: 300, y: 400 },
          thickness: 12,
          kind: "interior",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "west-room", type: "living", seed: { x: 150, y: 200 } },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: {
          name: "east-room",
          type: "kitchen",
          seed: { x: 450, y: 200 },
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "west-entry",
          wall: "south",
          type: "door",
          variant: "single",
          offset: 100,
          width: 80,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "connecting-door",
          wall: "divider",
          type: "door",
          variant: "single",
          offset: 150,
          width: 80,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    const [storey] = resolvePlan(plan).storeys;
    expect(storey?.rooms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "west-room",
          bounds: { x: 0, y: 0, width: 300, height: 400 },
          areaCm2: 120000,
        }),
        expect.objectContaining({
          name: "east-room",
          bounds: { x: 300, y: 0, width: 300, height: 400 },
          areaCm2: 120000,
        }),
      ]),
    );
  });

  it("rejects measurements outside the public 0.1 cm grid at input boundary", () => {
    expect(
      decodeOperations([
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "wall",
            a: { x: 0, y: 0 },
            b: { x: 12.34, y: 0 },
            thickness: 20,
            kind: "exterior",
          },
        },
      ])._tag,
    ).toBe("Left");
  });

  it("rejects stairs occupying the approach to a sliding door without a swing", () => {
    const result = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      { kind: "level.upsert", name: "upper", elevationCm: 280, order: 1 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "hall", type: "circulation", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "sliding",
          offset: 250,
          width: 80,
        },
      },
      ...(["ground", "upper"] as const).map((level) => ({
        kind: "stair.upsert" as const,
        level,
        entity: {
          name: `stairs-${level}`,
          run: "stairs",
          direction: level === "ground" ? ("up" as const) : ("down" as const),
          bounds: { x: 250, y: 10, width: 80, height: 90 },
        },
      })),
      {
        kind: "void.upsert",
        level: "upper",
        entity: {
          name: "stair-void",
          bounds: { x: 250, y: 10, width: 80, height: 90 },
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "DOOR_STAIR_APPROACH_COLLISION",
            location: { opening: "entry", stair: "stairs-ground" },
          }),
        ]),
      },
    });
  });

  it("rejects a furniture footprint that intersects wall thickness", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 250,
          width: 90,
        },
      },
    ]);
    const result = apply(plan, 1, [
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "wardrobe",
          label: "Wardrobe",
          center: { x: 15, y: 200 },
          width: 20,
          depth: 80,
          rotation: 0,
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OBJECT_WALL_COLLISION",
            location: { object: "wardrobe", wall: "shell-west" },
          }),
        ]),
      },
    });
    expect(plan.revision).toBe(1);
  });

  it("uses the rotated footprint and permits exact edge contact", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 250,
          width: 90,
        },
      },
    ]);
    const touching = apply(plan, 1, [
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "sideboard",
          label: "Sideboard",
          center: { x: 25, y: 200 },
          width: 30,
          depth: 60,
          rotation: 0,
        },
      },
    ]);
    expect("ok" in touching).toBe(false);
    const rotated = apply(plan, 1, [
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "rotated",
          label: "Rotated",
          center: { x: 50, y: 200 },
          width: 20,
          depth: 100,
          rotation: 90,
        },
      },
    ]);
    expect(rotated).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: "OBJECT_WALL_COLLISION" }),
        ]),
      },
    });
  });

  it("checks directional clearance after rotating a box", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "rotated-cabinet",
          label: "Cabinet",
          center: { x: 60, y: 200 },
          width: 100,
          depth: 20,
          rotation: 90,
          clearance: { front: 60, back: 0, left: 0, right: 0 },
        },
      },
    ]);
    expect(validate(plan)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "CLEARANCE_WALL_COLLISION",
          location: { object: "rotated-cabinet", wall: "shell-west" },
        }),
      ]),
    );
  });

  it("warns when two hinged door swings overlap without blocking apply", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "south-door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 20,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "west-door",
          wall: "shell-west",
          type: "door",
          variant: "single",
          offset: 290,
          width: 90,
          hinge: "right",
          swing: "out",
        },
      },
    ]);
    expect(validate(plan)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "DOOR_SWING_DOOR_COLLISION",
          severity: "warning",
          location: { opening: "south-door", otherOpening: "west-door" },
        }),
      ]),
    );
  });

  it("rejects rooms with local doors but no path to an exterior entry", () => {
    const result = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 900, 400),
      ...[300, 600].map((x) => ({
        kind: "wall.upsert" as const,
        level: "ground",
        entity: {
          name: `divider-${x}`,
          a: { x, y: 0 },
          b: { x, y: 400 },
          thickness: 12,
          kind: "interior" as const,
        },
      })),
      ...[150, 450, 750].map((x) => ({
        kind: "room.upsert" as const,
        level: "ground",
        entity: { name: `room-${x}`, type: "living", seed: { x, y: 200 } },
      })),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 80,
          width: 80,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "isolated-connection",
          wall: "divider-600",
          type: "door",
          variant: "single",
          offset: 150,
          width: 80,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window-only",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 80,
          width: 100,
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "ROOM_NOT_REACHABLE_FROM_ENTRY",
            location: { room: "room-450" },
          }),
          expect.objectContaining({
            code: "ROOM_NOT_REACHABLE_FROM_ENTRY",
            location: { room: "room-750" },
          }),
        ]),
      },
    });
  });

  it("does not use an exterior window as a room entrance", () => {
    const result = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "divider",
          a: { x: 300, y: 0 },
          b: { x: 300, y: 400 },
          thickness: 12,
          kind: "interior",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "entry-room", type: "hall", seed: { x: 150, y: 200 } },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: {
          name: "window-room",
          type: "bedroom",
          seed: { x: 450, y: 200 },
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 100,
          width: 80,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "ROOM_WITHOUT_DOOR",
            location: { room: "window-room" },
          }),
          expect.objectContaining({
            code: "ROOM_NOT_REACHABLE_FROM_ENTRY",
            location: { room: "window-room" },
          }),
        ]),
      },
    });
  });

  it("rejects a room seed placed on a shared derived face boundary", () => {
    const result = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "divider",
          a: { x: 300, y: 0 },
          b: { x: 300, y: 400 },
          thickness: 12,
          kind: "interior",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "shell-door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 200,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "ambiguous", type: "living", seed: { x: 300, y: 200 } },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: "ROOM_SEED_AMBIGUOUS" }),
        ]),
      },
    });
  });

  it("warns with WALL_JUNCTION_OVERSHOOT when an interior wall pokes past a perpendicular wall by a short stub", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 600),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "h-partition",
          a: { x: 0, y: 300 },
          b: { x: 600, y: 300 },
          thickness: 12,
          kind: "interior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "v-overshoot",
          a: { x: 300, y: 295.6 },
          b: { x: 300, y: 600 },
          thickness: 12,
          kind: "interior",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "master", type: "bedroom", seed: { x: 450, y: 150 } },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "room-nw", type: "bedroom", seed: { x: 150, y: 450 } },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "room-ne", type: "bedroom", seed: { x: 450, y: 450 } },
      },
      slidingDoor("ground", "entry", "shell-south", 100),
      slidingDoor("ground", "d-nw", "h-partition", 100),
      slidingDoor("ground", "d-ne", "h-partition", 400),
    ]);

    expect(validate(plan)).toContainEqual(
      expect.objectContaining({
        code: "WALL_JUNCTION_OVERSHOOT",
        severity: "warning",
        location: { wall: "v-overshoot" },
        measured: { value: 4.4, unit: "cm", limit: 25 },
      }),
    );
  });

  it("reflects a plan across the diagonal and round-trips back to identical room net areas and valid door swings", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 100,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "car",
          label: "",
          kind: "car",
          center: { x: 400, y: 200 },
          width: 180,
          depth: 300,
          rotation: 0,
        },
      },
      {
        kind: "site.upsert",
        level: "ground",
        entity: {
          name: "arrow",
          variant: "entry_arrow",
          bounds: { x: 120, y: -60, width: 40, height: 50 },
          direction: "north",
        },
      },
    ]);

    const reflected = transformPlan(plan, 1, { mode: "reflect-diagonal" });
    expect(reflected).not.toHaveProperty("ok");
    if ("ok" in reflected) return;

    const survey1 = surveyPlan(reflected).levels[0];
    expect(survey1?.bounds).toEqual({ x: 0, y: 0, width: 400, height: 600 });
    expect(survey1?.netFaceAreaCm2).toBe(
      surveyPlan(plan).levels[0]?.netFaceAreaCm2,
    );
    expect(reflected.storeys[0]?.objects[0]?.rotation).toBe(90);
    expect(reflected.storeys[0]?.sites?.[0]?.direction).toBe("west");

    const roundTrip = transformPlan(reflected, 2, { mode: "reflect-diagonal" });
    expect(roundTrip).not.toHaveProperty("ok");
    if ("ok" in roundTrip) return;

    expect(roundTrip.storeys[0]?.rooms[0]?.seed).toEqual({ x: 300, y: 200 });
    expect(roundTrip.storeys[0]?.openings[0]).toMatchObject({
      offset: 100,
      width: 90,
      hinge: "left",
      swing: "in",
    });
    expect(roundTrip.storeys[0]?.objects[0]?.rotation).toBe(0);
    expect(roundTrip.storeys[0]?.sites?.[0]?.direction).toBe("north");
  });
});

type SchemaProperties = Readonly<Record<string, unknown>>;
type OperationVariantSchema = Readonly<{
  properties: SchemaProperties &
    Readonly<{
      kind: Readonly<{ enum: readonly string[] }>;
      entity?: Readonly<{ properties: SchemaProperties }>;
    }>;
}>;

const operationVariantProperties = (
  kind: string,
): Readonly<{ top: SchemaProperties; entity: SchemaProperties }> => {
  // Effect JSONSchema7Root widens $defs values to JsonSchema7, so narrowing is needed to inspect the apply-operation union.
  const schema = operationJsonSchema() as unknown as Readonly<{
    $defs: Readonly<{
      HousePlanApplyOperationList: Readonly<{
        items: Readonly<{ anyOf: readonly OperationVariantSchema[] }>;
      }>;
    }>;
  }>;
  const variant = schema.$defs.HousePlanApplyOperationList.items.anyOf.find(
    (candidate) => candidate.properties.kind.enum.includes(kind),
  );
  if (!variant) throw new Error(`Missing operation schema variant ${kind}`);
  return {
    top: variant.properties,
    entity: variant.properties.entity?.properties ?? {},
  };
};

describe("vertical geometry", () => {
  it("round-trips an optional level wall height and exposes it in the operation schema", () => {
    const plan = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 300,
      },
    ]);

    expect(plan.levels[0]?.wallHeightCm).toBe(300);
    expect(
      decodeHousePlan(JSON.parse(JSON.stringify(plan))).levels[0]?.wallHeightCm,
    ).toBe(300);
    expect(operationVariantProperties("level.upsert").top).toHaveProperty(
      "wallHeightCm",
    );
  });

  it("round-trips an optional wall height override and resolves the effective wall height", () => {
    const plan = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 285,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "tall-interior",
          a: { x: 100, y: 100 },
          b: { x: 200, y: 100 },
          thickness: 10,
          kind: "interior",
          heightCm: 240,
        },
      },
    ]);
    const storey = plan.storeys[0];
    const tall = storey?.walls.find((wall) => wall.name === "tall-interior");
    const shell = storey?.walls.find((wall) => wall.name === "shell-south");
    if (!tall || !shell) throw new Error("missing walls");

    expect(tall.heightCm).toBe(240);
    expect(
      decodeHousePlan(JSON.parse(JSON.stringify(plan))).storeys[0]?.walls.find(
        (wall) => wall.name === "tall-interior",
      )?.heightCm,
    ).toBe(240);
    expect(resolvePlan(plan).storeys[0]?.walls).toContainEqual(
      expect.objectContaining({ name: "tall-interior", heightCm: 240 }),
    );
    expect(operationVariantProperties("wall.upsert").entity).toHaveProperty(
      "heightCm",
    );

    expect(new WallSegment(tall).effectiveHeightCm(285)).toBe(240);
    expect(new WallSegment(shell).effectiveHeightCm(285)).toBe(285);
    expect(new WallSegment(shell).effectiveHeightCm()).toBe(270);
  });

  it("round-trips optional opening height and window sill height through apply and persisted JSON", () => {
    const plan = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 260,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "front-door",
          wall: "shell-south",
          type: "door",
          variant: "sliding",
          offset: 100,
          width: 90,
          heightCm: 220,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "living-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 250,
          width: 100,
          heightCm: 130,
          sillHeightCm: 85,
        },
      },
    ]);
    const storey = plan.storeys[0];
    expect(
      storey?.openings.find((opening) => opening.name === "front-door")
        ?.heightCm,
    ).toBe(220);
    expect(
      storey?.openings.find((opening) => opening.name === "living-window"),
    ).toMatchObject({ heightCm: 130, sillHeightCm: 85 });

    const reloaded = decodeHousePlan(JSON.parse(JSON.stringify(plan)));
    expect(
      reloaded.storeys[0]?.openings.find(
        (opening) => opening.name === "living-window",
      ),
    ).toMatchObject({ heightCm: 130, sillHeightCm: 85 });

    const entityProperties =
      operationVariantProperties("opening.upsert").entity;
    expect(entityProperties).toHaveProperty("heightCm");
    expect(entityProperties).toHaveProperty("sillHeightCm");
  });

  const wallFixture = (overrides: Partial<Wall> = {}): Wall => ({
    id: "wall-1",
    name: "wall",
    a: { x: 0, y: 0 },
    b: { x: 1000, y: 0 },
    thickness: 20,
    kind: "exterior",
    ...overrides,
  });
  const doorFixture = (overrides: Partial<Opening> = {}): Opening => ({
    id: "opening-1",
    name: "door",
    wall: "wall",
    type: "door",
    variant: "single",
    offset: 100,
    width: 90,
    hinge: "left",
    swing: "in",
    ...overrides,
  });
  const windowFixture = (overrides: Partial<Opening> = {}): Opening => ({
    id: "opening-2",
    name: "window",
    wall: "wall",
    type: "window",
    variant: "fixed",
    offset: 100,
    width: 90,
    ...overrides,
  });

  it("resolves preview opening vertical bounds with authored precedence and safe default clamping", () => {
    const plain = new WallSegment(wallFixture());
    expect(plain.resolveOpeningVerticalBounds(doorFixture())).toEqual({
      sillHeightCm: 0,
      heightCm: 210,
      topHeightCm: 210,
      authored: false,
      clamped: false,
    });
    expect(plain.resolveOpeningVerticalBounds(windowFixture())).toEqual({
      sillHeightCm: 90,
      heightCm: 120,
      topHeightCm: 210,
      authored: false,
      clamped: false,
    });

    const shortWall = new WallSegment(wallFixture({ heightCm: 200 }));
    expect(shortWall.resolveOpeningVerticalBounds(doorFixture())).toEqual({
      sillHeightCm: 0,
      heightCm: 200,
      topHeightCm: 200,
      authored: false,
      clamped: true,
    });
    expect(shortWall.resolveOpeningVerticalBounds(windowFixture())).toEqual({
      sillHeightCm: 80,
      heightCm: 120,
      topHeightCm: 200,
      authored: false,
      clamped: true,
    });

    expect(
      shortWall.resolveOpeningVerticalBounds(
        windowFixture({ heightCm: 150, sillHeightCm: 90 }),
      ),
    ).toEqual({
      sillHeightCm: 90,
      heightCm: 150,
      topHeightCm: 240,
      authored: true,
      clamped: false,
    });
    expect(
      shortWall.resolveOpeningVerticalBounds(windowFixture({ heightCm: 150 })),
    ).toEqual({
      sillHeightCm: 50,
      heightCm: 150,
      topHeightCm: 200,
      authored: true,
      clamped: true,
    });
    expect(
      shortWall.resolveOpeningVerticalBounds(
        windowFixture({ sillHeightCm: 90 }),
      ),
    ).toEqual({
      sillHeightCm: 90,
      heightCm: 110,
      topHeightCm: 200,
      authored: true,
      clamped: true,
    });
    expect(
      shortWall.resolveOpeningVerticalBounds(doorFixture({ heightCm: 250 })),
    ).toEqual({
      sillHeightCm: 0,
      heightCm: 250,
      topHeightCm: 250,
      authored: true,
      clamped: false,
    });

    expect(plain.resolveOpeningVerticalBounds(windowFixture(), 250)).toEqual({
      sillHeightCm: 90,
      heightCm: 120,
      topHeightCm: 210,
      authored: false,
      clamped: false,
    });
    expect(plain.resolveOpeningVerticalBounds(windowFixture(), 80)).toEqual({
      sillHeightCm: 0,
      heightCm: 80,
      topHeightCm: 80,
      authored: false,
      clamped: true,
    });
    expect(plain.resolveOpeningVerticalBounds(doorFixture(), 80)).toEqual({
      sillHeightCm: 0,
      heightCm: 80,
      topHeightCm: 80,
      authored: false,
      clamped: true,
    });
  });

  it("reports LEVEL_INVALID_WALL_HEIGHT for programmatically invalid level wall heights", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    ]);

    for (const wallHeightCm of [0, -10, 270.25, Number.NaN]) {
      const invalid = {
        ...plan,
        levels: plan.levels.map((level) => ({ ...level, wallHeightCm })),
      };
      expect(validate(invalid), String(wallHeightCm)).toContainEqual(
        expect.objectContaining({
          code: "LEVEL_INVALID_WALL_HEIGHT",
          severity: "error",
          location: { level: "ground" },
        }),
      );
    }
  });

  it("reports WALL_INVALID_HEIGHT for virtual wall heightCm and programmatically invalid wall heights", () => {
    const virtual = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "zone-divider",
          a: { x: 100, y: 100 },
          b: { x: 200, y: 100 },
          thickness: 0,
          kind: "virtual",
          heightCm: 240,
        },
      },
    ]);

    expect(virtual).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "WALL_INVALID_HEIGHT",
            severity: "error",
            location: { wall: "zone-divider" },
          }),
        ]),
      },
    });

    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
    ]);
    for (const heightCm of [0, -5, 240.25, Number.NaN]) {
      const invalid = {
        ...plan,
        storeys: plan.storeys.map((storey) => ({
          ...storey,
          walls: storey.walls.map((wall) =>
            wall.name === "shell-south" ? { ...wall, heightCm } : wall,
          ),
        })),
      };
      expect(validate(invalid), String(heightCm)).toContainEqual(
        expect.objectContaining({
          code: "WALL_INVALID_HEIGHT",
          severity: "error",
          location: { wall: "shell-south" },
        }),
      );
    }
  });

  it("reports OPENING_INVALID_VERTICAL_GEOMETRY for door sills, over-height openings, and invalid opening numerics", () => {
    const base = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
    ]);
    const doorSill = apply(base, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "sliding",
          offset: 100,
          width: 90,
          sillHeightCm: 30,
        },
      },
    ]);
    expect(doorSill).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OPENING_INVALID_VERTICAL_GEOMETRY",
            location: { opening: "entry" },
          }),
        ]),
      },
    });

    const shortLevel = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 200,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
    ]);
    const tooTall = apply(shortLevel, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "tall-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 150,
          sillHeightCm: 90,
        },
      },
    ]);
    expect(tooTall).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OPENING_INVALID_VERTICAL_GEOMETRY",
            location: { opening: "tall-window", wall: "shell-south" },
            measured: { value: 240, unit: "cm", limit: 200 },
          }),
        ]),
      },
    });

    const tallerWall = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 200,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "shell-south",
          a: { x: 0, y: 0 },
          b: { x: 400, y: 0 },
          thickness: 20,
          kind: "exterior",
          heightCm: 250,
        },
      },
    ]);
    const allowed = apply(tallerWall, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "tall-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 150,
          sillHeightCm: 90,
        },
      },
    ]);
    expect(allowed).not.toHaveProperty("ok");

    const shortWall = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 180,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
    ]);
    const defaulted = apply(shortWall, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "door",
          wall: "shell-south",
          type: "door",
          variant: "sliding",
          offset: 250,
          width: 90,
        },
      },
    ]);
    if ("ok" in defaulted) throw new Error(defaulted.error.message);
    expect(
      validate(defaulted).some(
        (diagnostic) => diagnostic.code === "OPENING_INVALID_VERTICAL_GEOMETRY",
      ),
    ).toBe(false);

    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
    ]);
    const invalidCases = [
      { heightCm: 0 },
      { heightCm: -10 },
      { heightCm: 120.25 },
      { heightCm: Number.NaN },
      { sillHeightCm: -5 },
      { sillHeightCm: 45.55 },
      { sillHeightCm: Number.NaN },
    ];
    for (const overrides of invalidCases) {
      const invalid = {
        ...plan,
        storeys: plan.storeys.map((storey) => ({
          ...storey,
          openings: storey.openings.map((opening) =>
            opening.name === "window" ? { ...opening, ...overrides } : opening,
          ),
        })),
      };
      expect(validate(invalid), JSON.stringify(overrides)).toContainEqual(
        expect.objectContaining({
          code: "OPENING_INVALID_VERTICAL_GEOMETRY",
          severity: "error",
          location: { opening: "window" },
        }),
      );
    }
  });

  it("keeps vertical diagnostics deterministically ordered", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
    ]);
    const invalid = {
      ...plan,
      levels: plan.levels.map((level) => ({ ...level, wallHeightCm: -10 })),
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        walls: storey.walls.map((wall) =>
          wall.name === "shell-south" ? { ...wall, heightCm: -10 } : wall,
        ),
        openings: storey.openings.map((opening) => ({
          ...opening,
          heightCm: -10,
        })),
      })),
    };
    const verticalCodes = validate(invalid)
      .map((diagnostic) => diagnostic.code)
      .filter((code) =>
        [
          "LEVEL_INVALID_WALL_HEIGHT",
          "WALL_INVALID_HEIGHT",
          "OPENING_INVALID_VERTICAL_GEOMETRY",
        ].includes(code),
      );

    expect(verticalCodes).toEqual([
      "LEVEL_INVALID_WALL_HEIGHT",
      "OPENING_INVALID_VERTICAL_GEOMETRY",
      "WALL_INVALID_HEIGHT",
    ]);
  });

  it("rejects invalid vertical numeric values when decoding a persisted plan", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
    ]);
    const withLevel = (wallHeightCm: unknown) => ({
      ...plan,
      levels: plan.levels.map((level) => ({ ...level, wallHeightCm })),
    });
    expect(() => decodeHousePlan(withLevel(0))).toThrow();
    expect(() => decodeHousePlan(withLevel(-10))).toThrow();
    expect(() => decodeHousePlan(withLevel(270.25))).toThrow();

    const withWall = (heightCm: unknown) => ({
      ...plan,
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        walls: storey.walls.map((wall) => ({ ...wall, heightCm })),
      })),
    });
    expect(() => decodeHousePlan(withWall(0))).toThrow();
    expect(() => decodeHousePlan(withWall(240.05))).toThrow();

    const withOpening = (overrides: Record<string, unknown>) => ({
      ...plan,
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        openings: storey.openings.map((opening) => ({
          ...opening,
          ...overrides,
        })),
      })),
    });
    expect(() => decodeHousePlan(withOpening({ heightCm: 0 }))).toThrow();
    expect(() => decodeHousePlan(withOpening({ heightCm: 205.05 }))).toThrow();
    expect(() =>
      decodeHousePlan(withOpening({ sillHeightCm: -0.1 })),
    ).toThrow();
    expect(() =>
      decodeHousePlan(withOpening({ sillHeightCm: 80.25 })),
    ).toThrow();
  });

  it("accepts a decimal-grid window whose sill plus height equals its host wall height", () => {
    const plan = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 0.3,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "small-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 0.2,
          sillHeightCm: 0.1,
        },
      },
    ]);
    expect(
      validate(plan).filter(
        (diagnostic) => diagnostic.code === "OPENING_INVALID_VERTICAL_GEOMETRY",
      ),
    ).toEqual([]);
    const storey = plan.storeys[0];
    const wall = storey?.walls.find(
      (candidate) => candidate.name === "shell-south",
    );
    const opening = storey?.openings.find(
      (candidate) => candidate.name === "small-window",
    );
    if (!wall || !opening) throw new Error("missing fixture");
    expect(
      new WallSegment(wall).resolveOpeningVerticalBounds(opening, 0.3),
    ).toEqual({
      sillHeightCm: 0.1,
      heightCm: 0.2,
      topHeightCm: 0.3,
      authored: true,
      clamped: false,
    });
  });

  it("rejects a decimal-grid window whose top exceeds its host wall height", () => {
    const base = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 0.3,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
    ]);
    const result = apply(base, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "over-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 0.2,
          sillHeightCm: 0.2,
        },
      },
    ]);
    expect(result).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OPENING_INVALID_VERTICAL_GEOMETRY",
            location: { opening: "over-window", wall: "shell-south" },
            measured: { value: 0.4, unit: "cm", limit: 0.3 },
          }),
        ]),
      },
    });
  });

  it("clamps omitted preview window defaults onto the grid for decimal host walls and sills", () => {
    const wall = new WallSegment(wallFixture({ heightCm: 150.3 }));
    expect(
      wall.resolveOpeningVerticalBounds(windowFixture({ sillHeightCm: 90.1 })),
    ).toEqual({
      sillHeightCm: 90.1,
      heightCm: 60.2,
      topHeightCm: 150.3,
      authored: true,
      clamped: true,
    });
  });

  it("clamps an omitted window sill onto the grid for a decimal level wall height", () => {
    const plan = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 150.3,
      },
      ...rectangle("ground", "shell", 0, 0, 400, 300),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "decimal-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 120,
        },
      },
    ]);
    expect(
      validate(plan).filter(
        (diagnostic) => diagnostic.code === "OPENING_INVALID_VERTICAL_GEOMETRY",
      ),
    ).toEqual([]);
    const storey = plan.storeys[0];
    const wall = storey?.walls.find(
      (candidate) => candidate.name === "shell-south",
    );
    const opening = storey?.openings.find(
      (candidate) => candidate.name === "decimal-window",
    );
    if (!wall || !opening) throw new Error("missing fixture");
    expect(
      new WallSegment(wall).resolveOpeningVerticalBounds(opening, 150.3),
    ).toEqual({
      sillHeightCm: 30.3,
      heightCm: 120,
      topHeightCm: 150.3,
      authored: true,
      clamped: true,
    });
  });

  it("validates the reference plan without vertical fields and zero new diagnostics", async () => {
    const operations = JSON.parse(
      await readFile(
        new URL("../examples/reference-ground-floor-ops.json", import.meta.url),
        "utf8",
      ),
    ) as readonly Operation[];
    const plan = applied(operations);
    const diagnostics = validate(plan);

    expect(
      diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    ).toEqual([]);
    expect(
      diagnostics.filter((diagnostic) =>
        [
          "LEVEL_INVALID_WALL_HEIGHT",
          "WALL_INVALID_HEIGHT",
          "OPENING_INVALID_VERTICAL_GEOMETRY",
        ].includes(diagnostic.code),
      ),
    ).toEqual([]);
    const reloaded = decodeHousePlan(JSON.parse(JSON.stringify(plan)));
    expect(
      reloaded.levels.every((level) => level.wallHeightCm === undefined),
    ).toBe(true);
    expect(
      reloaded.storeys
        .flatMap((storey) => storey.walls)
        .every((wall) => wall.heightCm === undefined),
    ).toBe(true);
    expect(
      reloaded.storeys
        .flatMap((storey) => storey.openings)
        .every(
          (opening) =>
            opening.heightCm === undefined &&
            opening.sillHeightCm === undefined,
        ),
    ).toBe(true);
  });
});

describe("arbitrary furniture rotation angles", () => {
  const objectOperation = (
    rotation: number,
    overrides: Readonly<Record<string, unknown>> = {},
  ) => ({
    kind: "object.upsert",
    level: "ground",
    entity: {
      name: "angled-object",
      label: "Angled",
      center: { x: 300, y: 200 },
      width: 120,
      depth: 40,
      rotation,
      ...overrides,
    },
  });

  const furnishedRoom = (
    object: Extract<Operation, { kind: "object.upsert" }>["entity"],
  ) =>
    applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: object,
      },
    ]);

  it("accepts finite rotations on the 0.1 degree grid in [0, 360)", () => {
    for (const rotation of [0, 45, 22.5, 90, 135, 180, 270, 315.5, 359.9]) {
      expect(
        decodeApplyOperations([objectOperation(rotation)])._tag,
        `operation rotation=${rotation}`,
      ).toBe("Right");
      const plan = decodeHousePlan({
        schemaVersion: 1,
        revision: 0,
        levels: [{ id: "level-1", name: "ground", elevationCm: 0, order: 0 }],
        storeys: [
          {
            id: "storey-1",
            levelId: "level-1",
            walls: [],
            rooms: [],
            openings: [],
            objects: [
              {
                id: "obj-1",
                name: "angled-object",
                label: "Angled",
                center: { x: 300, y: 200 },
                width: 120,
                depth: 40,
                rotation,
              },
            ],
            stairs: [],
            voids: [],
            annotations: [],
            dimensions: [],
          },
        ],
      });
      expect(
        plan.storeys[0]?.objects[0]?.rotation,
        `plan rotation=${rotation}`,
      ).toBe(rotation);
    }
  });

  it("rejects negative, out-of-range, non-finite and sub-grid rotations", () => {
    for (const rotation of [
      -45,
      360,
      405,
      45.25,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(
        decodeApplyOperations([objectOperation(rotation)])._tag,
        `operation rotation=${rotation}`,
      ).toBe("Left");
      expect(
        () =>
          decodeHousePlan({
            schemaVersion: 1,
            revision: 0,
            levels: [
              { id: "level-1", name: "ground", elevationCm: 0, order: 0 },
            ],
            storeys: [
              {
                id: "storey-1",
                levelId: "level-1",
                walls: [],
                rooms: [],
                openings: [],
                objects: [
                  {
                    id: "obj-1",
                    name: "angled-object",
                    label: "Angled",
                    center: { x: 300, y: 200 },
                    width: 120,
                    depth: 40,
                    rotation,
                  },
                ],
                stairs: [],
                voids: [],
                annotations: [],
                dimensions: [],
              },
            ],
          }),
        `plan rotation=${rotation}`,
      ).toThrow();
    }
  });

  it("clears a wall when the rotated OBB clears it even though the AABB overlaps the wall end", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "stub",
          a: { x: 100, y: 0 },
          b: { x: 100, y: 100 },
          thickness: 20,
          kind: "interior",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "armchair",
          label: "Armchair",
          center: { x: 165, y: 160 },
          width: 120,
          depth: 40,
          rotation: 45,
        },
      },
    ]);
    const object = plan.storeys[0]?.objects[0];
    const stub = plan.storeys[0]?.walls.find((wall) => wall.name === "stub");
    if (!object || !stub) throw new Error("missing fixture");
    const aabb = new PlanObject(object).bounds;
    const wall = new WallSegment(stub).occupiedBounds;
    expect(aabb.x).toBeLessThan(wall.x + wall.width);
    expect(aabb.y).toBeLessThan(wall.y + wall.height);
    expect(
      validate(plan).filter(
        (diagnostic) => diagnostic.code === "OBJECT_WALL_COLLISION",
      ),
    ).toEqual([]);
  });

  it("rejects a rotated object whose OBB intersects a wall and ignores virtual walls", () => {
    const intersecting = apply(
      applied([
        { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
        ...rectangle("ground", "shell", 0, 0, 600, 400),
        {
          kind: "wall.upsert",
          level: "ground",
          entity: {
            name: "stub",
            a: { x: 100, y: 0 },
            b: { x: 100, y: 100 },
            thickness: 20,
            kind: "interior",
          },
        },
        {
          kind: "room.upsert",
          level: "ground",
          entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
        },
        {
          kind: "opening.upsert",
          level: "ground",
          entity: {
            name: "entry",
            wall: "shell-south",
            type: "door",
            variant: "single",
            offset: 450,
            width: 90,
            hinge: "left",
            swing: "in",
          },
        },
      ]),
      1,
      [
        {
          kind: "object.upsert",
          level: "ground",
          entity: {
            name: "armchair",
            label: "Armchair",
            center: { x: 150, y: 150 },
            width: 120,
            depth: 40,
            rotation: 45,
          },
        },
      ],
    );
    expect(intersecting).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OBJECT_WALL_COLLISION",
            severity: "error",
            location: { object: "armchair", wall: "stub" },
          }),
        ]),
      },
    });

    const withVirtualWall = applied([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
      },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "zone-divider",
          a: { x: 250, y: 200 },
          b: { x: 350, y: 200 },
          thickness: 0,
          kind: "virtual",
        },
      },
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 300 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "diagonal-settee",
          label: "Settee",
          center: { x: 300, y: 200 },
          width: 120,
          depth: 40,
          rotation: 45,
        },
      },
    ]);
    expect(withVirtualWall.storeys[0]?.objects[0]?.rotation).toBe(45);
    expect(
      validate(withVirtualWall).filter(
        (diagnostic) => diagnostic.code === "OBJECT_WALL_COLLISION",
      ),
    ).toEqual([]);
  });

  it("keeps 0 cm flush contact valid for rotated cardinal footprints", () => {
    const plan = furnishedRoom({
      name: "rotated-cabinet",
      label: "Cabinet",
      center: { x: 40, y: 200 },
      width: 30,
      depth: 60,
      rotation: 90,
    });
    expect(plan.storeys[0]?.objects[0]?.rotation).toBe(90);
    expect(
      validate(plan).filter(
        (diagnostic) => diagnostic.code === "OBJECT_WALL_COLLISION",
      ),
    ).toEqual([]);
  });

  it("uses OBB and SAT for rotated object-object collisions", () => {
    const withClearPartner = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "long-bench",
          label: "Bench",
          center: { x: 200, y: 200 },
          width: 120,
          depth: 40,
          rotation: 45,
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "corner-stool",
          label: "Stool",
          center: { x: 148, y: 148 },
          width: 10,
          depth: 10,
          rotation: 0,
        },
      },
    ]);
    expect(
      validate(withClearPartner).filter(
        (diagnostic) => diagnostic.code === "OBJECT_COLLIDES",
      ),
    ).toEqual([]);

    const overlapping = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "long-bench",
          label: "Bench",
          center: { x: 200, y: 200 },
          width: 120,
          depth: 40,
          rotation: 45,
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "second-bench",
          label: "Second",
          center: { x: 200, y: 220 },
          width: 40,
          depth: 40,
          rotation: 45,
        },
      },
    ]);
    expect(validate(overlapping)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "OBJECT_COLLIDES",
          severity: "warning",
        }),
      ]),
    );
  });

  it("checks rotated clearance OBBs against walls and other objects", () => {
    const wallClearance = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "angled-cabinet",
          label: "Cabinet",
          center: { x: 60, y: 200 },
          width: 100,
          depth: 20,
          rotation: 45,
          clearance: { front: 40, back: 0, left: 0, right: 0 },
        },
      },
    ]);
    expect(validate(wallClearance)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "CLEARANCE_WALL_COLLISION",
          severity: "warning",
          location: { object: "angled-cabinet", wall: "shell-west" },
        }),
      ]),
    );
    expect(
      validate(wallClearance).filter(
        (diagnostic) => diagnostic.code === "OBJECT_WALL_COLLISION",
      ),
    ).toEqual([]);

    const objectClearance = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "angled-table",
          label: "Table",
          center: { x: 200, y: 200 },
          width: 100,
          depth: 20,
          rotation: 45,
          clearance: { front: 40, back: 0, left: 0, right: 0 },
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "angled-chair",
          label: "Chair",
          center: { x: 185, y: 215 },
          width: 10,
          depth: 10,
          rotation: 0,
        },
      },
    ]);
    const diagnostics = validate(objectClearance);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "CLEARANCE_OBJECT_COLLISION",
          severity: "warning",
        }),
      ]),
    );
    expect(
      diagnostics.filter((diagnostic) => diagnostic.code === "OBJECT_COLLIDES"),
    ).toEqual([]);
  });

  it("checks rotated object and clearance OBBs against door swings", () => {
    const base = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 250,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    const swingCollision = apply(base, 1, [
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "angled-bench",
          label: "Bench",
          center: { x: 295, y: 80 },
          width: 120,
          depth: 40,
          rotation: 45,
        },
      },
    ]);
    expect(swingCollision).toMatchObject({
      ok: false,
      error: {
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "DOOR_SWING_OBJECT_COLLISION",
            severity: "error",
            location: { opening: "entry", object: "angled-bench" },
          }),
        ]),
      },
    });

    const clearancePlan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 250,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "angled-cabinet",
          label: "Cabinet",
          center: { x: 360, y: 160 },
          width: 120,
          depth: 40,
          rotation: 135,
          clearance: { front: 60, back: 0, left: 0, right: 0 },
        },
      },
    ]);
    const diagnostics = validate(clearancePlan);
    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "DOOR_SWING_CLEARANCE_COLLISION",
          severity: "warning",
          location: { opening: "entry", object: "angled-cabinet" },
        }),
      ]),
    );
    expect(
      diagnostics.filter(
        (diagnostic) => diagnostic.code === "DOOR_SWING_OBJECT_COLLISION",
      ),
    ).toEqual([]);
  });

  it("reports OBJECT_INVALID when a programmatic object carries an invalid rotation", () => {
    const plan = furnishedRoom({
      name: "angled-object",
      label: "Angled",
      center: { x: 300, y: 200 },
      width: 120,
      depth: 40,
      rotation: 45,
    });
    const invalid: HousePlan = {
      ...plan,
      storeys: plan.storeys.map((storey) => ({
        ...storey,
        objects: storey.objects.map((object) => ({
          ...object,
          rotation: -45,
        })),
      })),
    };
    expect(validate(invalid)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "OBJECT_INVALID",
          severity: "error",
          message: expect.stringContaining("rotation"),
        }),
      ]),
    );
  });

  it("transforms arbitrary angles continuously across all seven modes", () => {
    const expected: Readonly<Record<string, Readonly<Record<number, number>>>> =
      {
        translate: { 45: 45, 22.5: 22.5, 135: 135, 315.5: 315.5 },
        "rotate-90": { 45: 315, 22.5: 292.5, 135: 45, 315.5: 225.5 },
        "rotate-180": { 45: 225, 22.5: 202.5, 135: 315, 315.5: 135.5 },
        "rotate-270": { 45: 135, 22.5: 112.5, 135: 225, 315.5: 45.5 },
        "reflect-x": { 45: 315, 22.5: 337.5, 135: 225, 315.5: 44.5 },
        "reflect-y": { 45: 135, 22.5: 157.5, 135: 45, 315.5: 224.5 },
        "reflect-diagonal": { 45: 45, 22.5: 67.5, 135: 315, 315.5: 134.5 },
      };
    for (const mode of [
      "translate",
      "rotate-90",
      "rotate-180",
      "rotate-270",
      "reflect-x",
      "reflect-y",
      "reflect-diagonal",
    ] as const) {
      for (const rotation of [45, 22.5, 135, 315.5]) {
        const plan = applied([
          { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
          ...rectangle("ground", "shell", 0, 0, 600, 400),
          {
            kind: "room.upsert",
            level: "ground",
            entity: {
              name: "living",
              type: "living",
              seed: { x: 300, y: 200 },
            },
          },
          {
            kind: "opening.upsert",
            level: "ground",
            entity: {
              name: "entry",
              wall: "shell-south",
              type: "door",
              variant: "single",
              offset: 450,
              width: 90,
              hinge: "left",
              swing: "in",
            },
          },
          {
            kind: "object.upsert",
            level: "ground",
            entity: {
              name: "angled",
              label: "Angled",
              center: { x: 300, y: 200 },
              width: 120,
              depth: 40,
              rotation,
            },
          },
        ]);
        const transformed = transformPlan(plan, 1, { mode });
        expect(transformed).not.toHaveProperty("ok");
        if ("ok" in transformed) continue;
        expect(
          transformed.storeys[0]?.objects[0]?.rotation,
          `${mode} ${rotation}`,
        ).toBe(expected[mode]?.[rotation]);
        expect(
          validate(transformed).filter(
            (diagnostic) => diagnostic.code === "OBJECT_WALL_COLLISION",
          ),
          `${mode} ${rotation}`,
        ).toEqual([]);
      }
    }
  });

  it("satisfies rotation round-trip identities for arbitrary angles", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "room.upsert",
        level: "ground",
        entity: { name: "living", type: "living", seed: { x: 300, y: 200 } },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 450,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "angled",
          label: "Angled",
          center: { x: 300, y: 200 },
          width: 120,
          depth: 40,
          rotation: 22.5,
        },
      },
    ]);
    const rotate = (
      source: HousePlan,
      mode: "rotate-90" | "rotate-270" | "reflect-x" | "reflect-y",
    ) => {
      const result = transformPlan(source, source.revision, { mode });
      if ("ok" in result) throw new Error(result.error.message);
      return result;
    };
    let current = plan;
    for (let index = 0; index < 4; index += 1)
      current = rotate(current, "rotate-90");
    expect(current.storeys[0]?.objects[0]?.rotation).toBe(22.5);
    expect(rotate(plan, "rotate-90").storeys[0]?.objects[0]?.rotation).toBe(
      292.5,
    );
    expect(
      rotate(rotate(plan, "rotate-90"), "rotate-270").storeys[0]?.objects[0]
        ?.rotation,
    ).toBe(22.5);
    expect(
      rotate(rotate(plan, "reflect-x"), "reflect-x").storeys[0]?.objects[0]
        ?.rotation,
    ).toBe(22.5);
    expect(
      rotate(rotate(plan, "reflect-y"), "reflect-y").storeys[0]?.objects[0]
        ?.rotation,
    ).toBe(22.5);
  });
});
