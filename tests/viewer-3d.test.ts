import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { apply, emptyPlan, resolvePlan } from "../src/house-plan.js";
import type {
  Operation,
  ResolvedPlan,
  ResolvedStorey,
} from "../src/modules/plan/index.js";
import {
  buildPlan3dScene,
  type CutawayState,
  evaluateExteriorCutaway,
  exteriorCutawayStubHeightCm,
  type Plan3dScene,
  type Storey3dScene,
} from "../src/modules/viewer3d/index.js";

const appliedPlan = (operations: readonly Operation[]): ResolvedPlan => {
  const result = apply(emptyPlan(), 0, operations);
  if ("ok" in result) throw new Error(result.error.message);
  return resolvePlan(result);
};

const referencePlan = async (): Promise<ResolvedPlan> => {
  const operations = JSON.parse(
    await readFile(
      new URL("../examples/reference-ground-floor-ops.json", import.meta.url),
      "utf8",
    ),
  ) as readonly Operation[];
  return appliedPlan(operations);
};

const storey3d = (scene: Plan3dScene, levelName: string): Storey3dScene => {
  const storey = scene.storeys.find(
    (candidate) => candidate.levelName === levelName,
  );
  if (!storey) throw new Error(`Missing 3D storey for level '${levelName}'`);
  return storey;
};

const storeyByName = (
  plan: ResolvedPlan,
  levelName: string,
): ResolvedStorey => {
  const level = plan.levels.find((candidate) => candidate.name === levelName);
  const storey = plan.storeys.find(
    (candidate) => candidate.levelId === level?.id,
  );
  if (!storey)
    throw new Error(`Missing resolved storey for level '${levelName}'`);
  return storey;
};

const doorByName = (storey: Storey3dScene, name: string) => {
  const door = storey.doors.find((candidate) => candidate.name === name);
  if (!door) throw new Error(`Missing door '${name}'`);
  return door;
};

const windowByName = (storey: Storey3dScene, name: string) => {
  const window = storey.windows.find((candidate) => candidate.name === name);
  if (!window) throw new Error(`Missing window '${name}'`);
  return window;
};

const floorArea = (storey: Storey3dScene): number =>
  storey.floors.reduce((total, floor) => total + floor.width * floor.depth, 0);

const rectanglesOverlap = (
  left: Readonly<{ x: number; z: number; width: number; depth: number }>,
  right: Readonly<{ x: number; z: number; width: number; depth: number }>,
): boolean =>
  Math.min(left.x + left.width, right.x + right.width) >
    Math.max(left.x, right.x) &&
  Math.min(left.z + left.depth, right.z + right.depth) >
    Math.max(left.z, right.z);

const expectNoFloorOverlap = (floors: Storey3dScene["floors"]): void => {
  for (const [index, floor] of floors.entries()) {
    for (const other of floors.slice(index + 1)) {
      expect(rectanglesOverlap(floor, other)).toBe(false);
    }
  }
};

const floorOverlapsPlanBounds = (
  floor: Readonly<{ x: number; z: number; width: number; depth: number }>,
  bounds: Readonly<{ x: number; y: number; width: number; height: number }>,
): boolean => {
  const voidRect = {
    x: bounds.x,
    z: -(bounds.y + bounds.height),
    width: bounds.width,
    depth: bounds.height,
  };
  return rectanglesOverlap(floor, voidRect);
};

const expectFramingIsFinite = (framing: Storey3dScene["framing"]): void => {
  const values = [
    framing.min.x,
    framing.min.y,
    framing.min.z,
    framing.max.x,
    framing.max.y,
    framing.max.z,
    framing.center.x,
    framing.center.y,
    framing.center.z,
    framing.radiusCm,
  ];
  expect(values.every((value) => Number.isFinite(value))).toBe(true);
  expect(framing.radiusCm).toBeGreaterThan(0);
};

const rectangleOperations = (
  level: string,
  x: number,
  y: number,
  width: number,
  height: number,
): readonly Operation[] => [
  {
    kind: "wall.upsert",
    level,
    entity: {
      name: "shell-south",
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
      name: "shell-east",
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
      name: "shell-north",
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
      name: "shell-west",
      a: { x, y: y + height },
      b: { x, y },
      thickness: 20,
      kind: "exterior",
    },
  },
];

const boundaryWallOperations = (
  level: string,
  prefix: string,
  points: readonly Readonly<{ x: number; y: number }>[],
): readonly Operation[] =>
  points.flatMap((start, index) => {
    const end = points[(index + 1) % points.length];
    if (!end) return [];
    return [
      {
        kind: "wall.upsert" as const,
        level,
        entity: {
          name: `${prefix}-${index}`,
          a: start,
          b: end,
          thickness: 20,
          kind: "exterior" as const,
        },
      },
    ];
  });

const exteriorNormal = (storey: Storey3dScene, wallName: string) => {
  const segment = storey.exteriorSegments.find(
    (candidate) => candidate.wallName === wallName,
  );
  if (!segment) throw new Error(`Missing exterior segment '${wallName}'`);
  return segment.outwardNormal;
};

const exteriorSegment = (storey: Storey3dScene, wallName: string) => {
  const segment = storey.exteriorSegments.find(
    (candidate) => candidate.wallName === wallName,
  );
  if (!segment) throw new Error(`Missing exterior segment '${wallName}'`);
  return segment;
};

const cameraDirectionAtAngle = (angleDegrees: number) => {
  const radians = (angleDegrees * Math.PI) / 180;
  return { x: Math.sin(radians), z: Math.cos(radians) };
};

describe("3D scene derivation", () => {
  it("derives one 3D storey per resolved storey with default wall height solid pieces", async () => {
    const resolved = await referencePlan();
    const scene = buildPlan3dScene(resolved);

    expect(scene.units).toBe("cm");
    expect(scene.storeys.map((storey) => storey.levelName)).toEqual([
      "ground",
      "upper",
    ]);

    const ground = storey3d(scene, "ground");
    const northPieces = ground.wallPieces.filter(
      (piece) => piece.wallName === "north",
    );
    expect(northPieces.length).toBeGreaterThan(0);
    expect(
      northPieces.every(
        (piece) =>
          piece.wallKind === "exterior" &&
          piece.wallId ===
            storeyByName(resolved, "ground").walls.find(
              (wall) => wall.name === "north",
            )?.id,
      ),
    ).toBe(true);
    expect(Math.max(...northPieces.map((piece) => piece.bounds.max.y))).toBe(
      270,
    );
  });

  it("decomposes solid walls into spans, lintels, and sills around true rectangular openings", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const northPieces = ground.wallPieces.filter(
      (piece) => piece.wallName === "north",
    );
    const spans = northPieces.filter((piece) => piece.role === "wall_span");
    const lintels = northPieces.filter((piece) => piece.role === "lintel");
    const sills = northPieces.filter((piece) => piece.role === "sill");

    expect(spans).toHaveLength(2);
    expect(
      spans.map((piece) => [piece.bounds.min.x, piece.bounds.max.x]),
    ).toEqual([
      [0, 180],
      [320, 900],
    ]);
    expect(
      spans.every(
        (piece) =>
          piece.bounds.min.y === 0 &&
          piece.bounds.max.y === 270 &&
          piece.bounds.min.z === -1110 &&
          piece.bounds.max.z === -1090,
      ),
    ).toBe(true);
    expect(lintels).toHaveLength(1);
    expect(lintels[0]?.bounds).toEqual({
      min: { x: 180, y: 210, z: -1110 },
      max: { x: 320, y: 270, z: -1090 },
    });
    expect(sills).toHaveLength(1);
    expect(sills[0]?.bounds).toEqual({
      min: { x: 180, y: 0, z: -1110 },
      max: { x: 320, y: 90, z: -1090 },
    });

    const aperture = {
      min: { x: 180, y: 90, z: -1110 },
      max: { x: 320, y: 210, z: -1090 },
    };
    const overlapsInterior = (pieceBounds: typeof aperture): boolean =>
      Math.min(pieceBounds.max.x, aperture.max.x) >
        Math.max(pieceBounds.min.x, aperture.min.x) &&
      Math.min(pieceBounds.max.y, aperture.max.y) >
        Math.max(pieceBounds.min.y, aperture.min.y) &&
      Math.min(pieceBounds.max.z, aperture.max.z) >
        Math.max(pieceBounds.min.z, aperture.min.z);
    expect(northPieces.some((piece) => overlapsInterior(piece.bounds))).toBe(
      false,
    );
  });

  it("reuses authored wall heights, opening bounds, and clamped preview defaults", () => {
    const authored = appliedPlan([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 300,
      },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "shell-south",
          a: { x: 0, y: 0 },
          b: { x: 400, y: 0 },
          thickness: 20,
          kind: "exterior",
          heightCm: 240,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "short-door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 50,
          width: 80,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "authored-window",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 130,
          sillHeightCm: 100,
        },
      },
    ]);
    const authoredGround = storey3d(buildPlan3dScene(authored), "ground");
    const southPieces = authoredGround.wallPieces.filter(
      (piece) => piece.wallName === "shell-south",
    );
    expect(southPieces.every((piece) => piece.bounds.max.y <= 240)).toBe(true);
    expect(
      southPieces
        .filter((piece) => piece.role === "lintel")
        .map((piece) => [piece.bounds.min.y, piece.bounds.max.y]),
    ).toEqual([[210, 240]]);
    expect(southPieces.filter((piece) => piece.role === "sill")).toEqual([]);

    const northPieces = authoredGround.wallPieces.filter(
      (piece) => piece.wallName === "shell-north",
    );
    expect(
      northPieces
        .filter((piece) => piece.role === "lintel")
        .map((piece) => [piece.bounds.min.y, piece.bounds.max.y]),
    ).toEqual([[230, 300]]);
    expect(
      northPieces
        .filter((piece) => piece.role === "sill")
        .map((piece) => [piece.bounds.min.y, piece.bounds.max.y]),
    ).toEqual([[0, 100]]);

    const clamped = appliedPlan([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 200,
      },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "clamped-door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 50,
          width: 80,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "clamped-window",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
    ]);
    const clampedGround = storey3d(buildPlan3dScene(clamped), "ground");
    const clampedDoorPieces = clampedGround.wallPieces.filter(
      (piece) => piece.wallName === "shell-south",
    );
    expect(
      clampedDoorPieces.filter((piece) => piece.role === "lintel"),
    ).toEqual([]);
    const clampedWindowPieces = clampedGround.wallPieces.filter(
      (piece) => piece.wallName === "shell-north",
    );
    expect(
      clampedWindowPieces
        .filter((piece) => piece.role === "sill")
        .map((piece) => [piece.bounds.min.y, piece.bounds.max.y]),
    ).toEqual([[0, 80]]);
    expect(
      clampedWindowPieces.filter((piece) => piece.role === "lintel"),
    ).toEqual([]);
  });

  it("emits no solid wall geometry for virtual walls", () => {
    const resolved = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "open-plan-divider",
          a: { x: 200, y: 0 },
          b: { x: 200, y: 400 },
          thickness: 0,
          kind: "virtual",
        },
      },
    ]);
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    expect(
      ground.wallPieces.filter(
        (piece) => piece.wallName === "open-plan-divider",
      ),
    ).toEqual([]);
  });

  it("places single, double, and sliding door leaves matching 2D hinge side and swing without Y mirroring", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const frontEntry = doorByName(ground, "front-entry");

    expect(frontEntry).toMatchObject({
      variant: "single",
      wallName: "south",
      offsetCm: 175,
      widthCm: 80,
      sillHeightCm: 0,
      heightCm: 210,
      topHeightCm: 210,
      authored: false,
      clamped: false,
      openingBounds: {
        min: { x: 645, y: 0, z: -10 },
        max: { x: 725, y: 210, z: 10 },
      },
    });
    expect(frontEntry.leaves).toHaveLength(1);
    expect(frontEntry.leaves[0]).toMatchObject({
      kind: "hinged",
      hingeSide: "left",
      hinge: { x: 725, z: 0 },
      openEnd: { x: 725, z: -80 },
      thicknessCm: 4,
      bounds: {
        min: { x: 723, y: 0, z: -80 },
        max: { x: 727, y: 210, z: 0 },
      },
    });

    const bedroomDoor = doorByName(ground, "bedroom-1-door");
    expect(bedroomDoor.exteriorSegmentId).toBeNull();
    expect(bedroomDoor.wallName).toBe("bedroom1-east");

    const slidingDoor = doorByName(ground, "kitchen-corridor-door");
    expect(slidingDoor).toMatchObject({
      variant: "sliding",
      openingBounds: {
        min: { x: 344, y: 0, z: -930 },
        max: { x: 356, y: 210, z: -850 },
      },
    });
    expect(slidingDoor.leaves).toHaveLength(2);
    expect(
      slidingDoor.leaves.map((leaf) => ({
        kind: leaf.kind,
        hingeSide: leaf.hingeSide,
        hinge: leaf.hinge,
        openEnd: leaf.openEnd,
        bounds: leaf.bounds,
        closedBounds: leaf.closed.bounds,
      })),
    ).toEqual([
      {
        kind: "sliding",
        hingeSide: null,
        hinge: null,
        openEnd: null,
        bounds: {
          min: { x: 351, y: 0, z: -930 },
          max: { x: 355, y: 210, z: -886 },
        },
        closedBounds: {
          min: { x: 351, y: 0, z: -894 },
          max: { x: 355, y: 210, z: -850 },
        },
      },
      {
        kind: "sliding",
        hingeSide: null,
        hinge: null,
        openEnd: null,
        bounds: {
          min: { x: 345, y: 0, z: -930 },
          max: { x: 349, y: 210, z: -886 },
        },
        closedBounds: {
          min: { x: 345, y: 0, z: -930 },
          max: { x: 349, y: 210, z: -886 },
        },
      },
    ]);

    const withDouble = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "double-door",
          wall: "shell-south",
          type: "door",
          variant: "double",
          offset: 100,
          width: 100,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    const doubleGround = storey3d(buildPlan3dScene(withDouble), "ground");
    const doubleDoor = doorByName(doubleGround, "double-door");
    expect(doubleDoor.leaves).toHaveLength(2);
    expect(
      doubleDoor.leaves.map((leaf) => ({
        hingeSide: leaf.hingeSide,
        hinge: leaf.hinge,
        openEnd: leaf.openEnd,
        bounds: leaf.bounds,
      })),
    ).toEqual([
      {
        hingeSide: "left",
        hinge: { x: 100, z: 0 },
        openEnd: { x: 100, z: -50 },
        bounds: {
          min: { x: 98, y: 0, z: -50 },
          max: { x: 102, y: 210, z: 0 },
        },
      },
      {
        hingeSide: "right",
        hinge: { x: 200, z: 0 },
        openEnd: { x: 200, z: -50 },
        bounds: {
          min: { x: 198, y: 0, z: -50 },
          max: { x: 202, y: 210, z: 0 },
        },
      },
    ]);

    const clamped = appliedPlan([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 200,
      },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "clamped-door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 50,
          width: 80,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    const clampedDoor = doorByName(
      storey3d(buildPlan3dScene(clamped), "ground"),
      "clamped-door",
    );
    expect(clampedDoor).toMatchObject({
      heightCm: 200,
      topHeightCm: 200,
      authored: false,
      clamped: true,
    });
  });

  it("places window frames, glazing panes, and mullion cues inside each cutout", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const kitchenWindow = windowByName(ground, "kitchen-window");

    expect(kitchenWindow).toMatchObject({
      variant: "fixed",
      wallName: "north",
      offsetCm: 180,
      widthCm: 140,
      sillHeightCm: 90,
      heightCm: 120,
      topHeightCm: 210,
      authored: false,
      clamped: false,
      mullionCue: "none",
      openingBounds: {
        min: { x: 180, y: 90, z: -1110 },
        max: { x: 320, y: 210, z: -1090 },
      },
      pane: {
        min: { x: 184, y: 94, z: -1101 },
        max: { x: 316, y: 206, z: -1099 },
      },
    });
    expect(kitchenWindow.frame).toEqual([
      { min: { x: 180, y: 206, z: -1104 }, max: { x: 320, y: 210, z: -1096 } },
      { min: { x: 180, y: 90, z: -1104 }, max: { x: 320, y: 94, z: -1096 } },
      { min: { x: 180, y: 94, z: -1104 }, max: { x: 184, y: 206, z: -1096 } },
      { min: { x: 316, y: 94, z: -1104 }, max: { x: 320, y: 206, z: -1096 } },
    ]);
    expect(kitchenWindow.mullions).toEqual([]);

    const casement = windowByName(ground, "living-window");
    expect(casement).toMatchObject({
      variant: "casement",
      wallName: "east",
      offsetCm: 550,
      widthCm: 160,
      sillHeightCm: 90,
      heightCm: 120,
      topHeightCm: 210,
      mullionCue: "vertical",
      openingBounds: {
        min: { x: 890, y: 90, z: -550 },
        max: { x: 910, y: 210, z: -390 },
      },
      pane: {
        min: { x: 899, y: 94, z: -546 },
        max: { x: 901, y: 206, z: -394 },
      },
    });
    expect(casement.frame).toHaveLength(4);
    expect(casement.mullions).toHaveLength(1);
    const mullion = casement.mullions[0];
    if (!mullion) throw new Error("Expected a casement mullion");
    expect(mullion.min.y).toBe(94);
    expect(mullion.max.y).toBe(206);
    expect(mullion.min.z).toBeGreaterThanOrEqual(-550);
    expect(mullion.max.z).toBeLessThanOrEqual(-390);

    const variants = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "fixed-window",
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
          name: "casement-window",
          wall: "shell-east",
          type: "window",
          variant: "casement",
          offset: 100,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "tilt-window",
          wall: "shell-north",
          type: "window",
          variant: "tilt-turn",
          offset: 100,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "sliding-window",
          wall: "shell-west",
          type: "window",
          variant: "sliding",
          offset: 100,
          width: 100,
        },
      },
    ]);
    const variantGround = storey3d(buildPlan3dScene(variants), "ground");
    expect(
      Object.fromEntries(
        variantGround.windows.map((window) => [
          window.name,
          [window.mullionCue, window.mullions.length],
        ]),
      ),
    ).toEqual({
      "fixed-window": ["none", 0],
      "casement-window": ["vertical", 1],
      "tilt-window": ["horizontal", 1],
      "sliding-window": ["vertical", 1],
    });

    const authored = appliedPlan([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 300,
      },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "authored-window",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
          heightCm: 130,
          sillHeightCm: 100,
        },
      },
    ]);
    const authoredWindow = windowByName(
      storey3d(buildPlan3dScene(authored), "ground"),
      "authored-window",
    );
    expect(authoredWindow).toMatchObject({
      sillHeightCm: 100,
      heightCm: 130,
      topHeightCm: 230,
      authored: true,
      clamped: false,
    });

    const clamped = appliedPlan([
      {
        kind: "level.upsert",
        name: "ground",
        elevationCm: 0,
        order: 0,
        wallHeightCm: 200,
      },
      ...rectangleOperations("ground", 0, 0, 400, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "clamped-window",
          wall: "shell-north",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 100,
        },
      },
    ]);
    const clampedWindow = windowByName(
      storey3d(buildPlan3dScene(clamped), "ground"),
      "clamped-window",
    );
    expect(clampedWindow).toMatchObject({
      sillHeightCm: 80,
      heightCm: 120,
      topHeightCm: 200,
      authored: false,
      clamped: true,
    });
  });

  it("derives non-overlapping floor rectangles from room polygons", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");

    expect(ground.floors.length).toBeGreaterThan(0);
    expect(
      ground.floors.reduce(
        (total, floor) => total + floor.width * floor.depth,
        0,
      ),
    ).toBe(900000);
    expect(ground.floors.every((floor) => floor.y === 0)).toBe(true);
    for (const floor of ground.floors) {
      expect(floor.x).toBeGreaterThanOrEqual(0);
      expect(floor.x + floor.width).toBeLessThanOrEqual(900);
      expect(floor.z).toBeGreaterThanOrEqual(-1100);
      expect(floor.z + floor.depth).toBeLessThanOrEqual(0);
    }
    expectNoFloorOverlap(ground.floors);
  });

  it("subtracts stair voids that touch or cross room boundaries", () => {
    const resolved = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 400, 300),
      {
        kind: "room.upsert",
        level: "ground",
        entity: {
          name: "hall",
          type: "circulation",
          seed: { x: 200, y: 150 },
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "entry-door",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 250,
          width: 80,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "void.upsert",
        level: "ground",
        entity: {
          name: "interior-void",
          bounds: { x: 100, y: 100, width: 100, height: 100 },
        },
      },
      {
        kind: "void.upsert",
        level: "ground",
        entity: {
          name: "crossing-void",
          bounds: { x: 350, y: 100, width: 100, height: 100 },
        },
      },
      {
        kind: "void.upsert",
        level: "ground",
        entity: {
          name: "corner-void",
          bounds: { x: 0, y: 0, width: 50, height: 50 },
        },
      },
    ]);
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const voids = [
      { x: 100, y: 100, width: 100, height: 100 },
      { x: 350, y: 100, width: 100, height: 100 },
      { x: 0, y: 0, width: 50, height: 50 },
    ];

    expect(floorArea(ground)).toBe(102500);
    expectNoFloorOverlap(ground.floors);
    for (const floor of ground.floors) {
      const worldBox = {
        x: floor.x,
        z: floor.z,
        width: floor.width,
        depth: floor.depth,
      };
      for (const voidBounds of voids) {
        expect(floorOverlapsPlanBounds(worldBox, voidBounds)).toBe(false);
      }
    }
  });

  it("falls back to storey bounds minus voids when no rooms are labelled", () => {
    const resolved = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 400, 300),
      {
        kind: "void.upsert",
        level: "ground",
        entity: {
          name: "interior-void",
          bounds: { x: 100, y: 100, width: 100, height: 100 },
        },
      },
      {
        kind: "void.upsert",
        level: "ground",
        entity: {
          name: "crossing-void",
          bounds: { x: 350, y: 200, width: 100, height: 200 },
        },
      },
    ]);
    const ground = storey3d(buildPlan3dScene(resolved), "ground");

    expect(floorArea(ground)).toBe(105000);
    expectNoFloorOverlap(ground.floors);
    expect(ground.floors.every((floor) => floor.y === 0)).toBe(true);
  });

  it("computes safe framing bounds for wall-less and empty storeys", async () => {
    const resolved = await referencePlan();
    const referenceScene = buildPlan3dScene(resolved);
    const ground = storey3d(referenceScene, "ground");
    expect(ground.framing.min.x).toBeLessThanOrEqual(0);
    expect(ground.framing.max.x).toBeGreaterThanOrEqual(900);
    expect(ground.framing.min.z).toBeLessThanOrEqual(-1100);
    expect(ground.framing.max.z).toBeGreaterThanOrEqual(0);
    expect(ground.framing.max.y).toBeGreaterThanOrEqual(270);
    expect(ground.framing.radiusCm).toBeGreaterThan(0);

    const upper = storey3d(referenceScene, "upper");
    expect(upper.hasGeometry).toBe(true);
    expect(upper.emptyNotice).toBeNull();
    expect(upper.framing.min.x).toBeLessThanOrEqual(430);
    expect(upper.framing.max.x).toBeGreaterThanOrEqual(520);
    expect(upper.framing.min.z).toBeLessThanOrEqual(-400);
    expect(upper.framing.max.z).toBeGreaterThanOrEqual(-80);
    expect(upper.framing.max.y).toBeGreaterThan(0);
    expect(upper.framing.radiusCm).toBeGreaterThan(0);
    expectFramingIsFinite(upper.framing);

    const empty = appliedPlan([
      { kind: "level.upsert", name: "empty", elevationCm: 0, order: 0 },
    ]);
    const emptyStorey = storey3d(buildPlan3dScene(empty), "empty");
    expect(emptyStorey.hasGeometry).toBe(false);
    expect(emptyStorey.emptyNotice).not.toBeNull();
    expectFramingIsFinite(emptyStorey.framing);
    expect(
      emptyStorey.framing.max.x - emptyStorey.framing.min.x,
    ).toBeGreaterThan(0);
    expect(
      emptyStorey.framing.max.y - emptyStorey.framing.min.y,
    ).toBeGreaterThan(0);
    expect(
      emptyStorey.framing.max.z - emptyStorey.framing.min.z,
    ).toBeGreaterThan(0);
    expect(emptyStorey.framing.radiusCm).toBeGreaterThan(0);
  });

  it("adds floor finishes, net room area labels and authored objects and stairs to the reference diorama", async () => {
    const plan = await referencePlan();
    const scene = buildPlan3dScene(plan);
    const ground = storey3d(scene, "ground");
    expect(new Set(ground.floors.map((floor) => floor.finish))).toEqual(
      new Set(["oak", "stone", "terracotta"]),
    );
    const living = storeyByName(plan, "ground").rooms.find(
      (room) => room.name === "living",
    );
    expect(living).toBeDefined();
    expect(ground.roomLabels).toContainEqual(
      expect.objectContaining({
        name: "living",
        areaM2: (living?.netAreaCm2 ?? 0) / 10000,
      }),
    );
    expect(ground.objects).toContainEqual(
      expect.objectContaining({
        name: "bed-1",
        x: 160,
        z: -680,
        width: 200,
        depth: 110,
        rotation: 0,
      }),
    );
    expect(ground.stairs).toEqual([
      { x: 430, z: -400, width: 90, depth: 320, direction: "up", riseCm: 280 },
    ]);
    expect(storey3d(scene, "upper").stairs[0]).toMatchObject({
      direction: "down",
      riseCm: 280,
    });
  });

  it("uses canonical aligned stair pairs for the preview rise", async () => {
    const resolved = await referencePlan();
    const upperLevel = resolved.levels.find((level) => level.name === "upper");
    const misaligned: ResolvedPlan = {
      ...resolved,
      storeys: resolved.storeys.map((storey) =>
        storey.levelId === upperLevel?.id
          ? {
              ...storey,
              stairs: storey.stairs.map((stair) => ({
                ...stair,
                bounds: { ...stair.bounds, x: stair.bounds.x + 10 },
              })),
            }
          : storey,
      ),
    };
    const scene = buildPlan3dScene(misaligned);
    expect(storey3d(scene, "ground").stairs[0]).toMatchObject({
      direction: "up",
      riseCm: 270,
    });
    expect(storey3d(scene, "upper").stairs[0]).toMatchObject({
      direction: "down",
      riseCm: 270,
    });
  });

  it("is deterministic, JSON-serializable, and skips degenerate walls safely", async () => {
    const resolved = await referencePlan();
    const first = buildPlan3dScene(resolved);
    const second = buildPlan3dScene(resolved);
    expect(second).toEqual(first);
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);

    const degenerate: ResolvedPlan = {
      schemaVersion: 1,
      revision: 1,
      levels: [
        {
          id: "level-degenerate",
          name: "degenerate",
          elevationCm: 0,
          order: 0,
        },
      ],
      storeys: [
        {
          id: "storey-degenerate",
          levelId: "level-degenerate",
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          walls: [
            {
              id: "wall-zero",
              name: "zero",
              a: { x: 10, y: 10 },
              b: { x: 10, y: 10 },
              thickness: 20,
              kind: "exterior",
            },
            {
              id: "wall-diagonal",
              name: "diagonal",
              a: { x: 0, y: 0 },
              b: { x: 100, y: 100 },
              thickness: 20,
              kind: "exterior",
            },
          ],
          rooms: [],
          openings: [],
          objects: [],
          stairs: [],
          voids: [],
          annotations: [],
          dimensions: [],
        },
      ],
    };
    const scene = buildPlan3dScene(degenerate);
    const storey = storey3d(scene, "degenerate");
    expect(storey.wallPieces).toEqual([]);
    expect(storey.exteriorSegments).toEqual([]);
    expect(storey.hasGeometry).toBe(false);
    expectFramingIsFinite(storey.framing);
    expect(storey.framing.radiusCm).toBeGreaterThan(0);
  });

  it("derives exterior segment outward normals from derived faces on the reference plan", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");

    expect(ground.exteriorSegments).toHaveLength(4);
    expect(exteriorNormal(ground, "north")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(ground, "south")).toEqual({ x: 0, z: 1 });
    expect(exteriorNormal(ground, "east")).toEqual({ x: 1, z: 0 });
    expect(exteriorNormal(ground, "west")).toEqual({ x: -1, z: 0 });

    const northSegment = ground.exteriorSegments.find(
      (segment) => segment.wallName === "north",
    );
    expect(northSegment).toMatchObject({
      start: { x: 0, z: -1100 },
      end: { x: 900, z: -1100 },
    });
    expect(
      ground.wallPieces
        .filter((piece) => piece.wallName === "north")
        .every((piece) => piece.exteriorSegmentId === northSegment?.id),
    ).toBe(true);
    expect(
      ground.wallPieces
        .filter((piece) => piece.wallName === "bedroom-row")
        .every((piece) => piece.exteriorSegmentId === null),
    ).toBe(true);
  });

  it("points re-entrant exterior normals into the notch on concave L- and U-shaped perimeters", () => {
    const lShape = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...boundaryWallOperations("ground", "l", [
        { x: 0, y: 0 },
        { x: 600, y: 0 },
        { x: 600, y: 200 },
        { x: 300, y: 200 },
        { x: 300, y: 400 },
        { x: 0, y: 400 },
      ]),
    ]);
    const lGround = storey3d(buildPlan3dScene(lShape), "ground");
    expect(lGround.exteriorSegments).toHaveLength(6);
    expect(exteriorNormal(lGround, "l-0")).toEqual({ x: 0, z: 1 });
    expect(exteriorNormal(lGround, "l-1")).toEqual({ x: 1, z: 0 });
    expect(exteriorNormal(lGround, "l-2")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(lGround, "l-3")).toEqual({ x: 1, z: 0 });
    expect(exteriorNormal(lGround, "l-4")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(lGround, "l-5")).toEqual({ x: -1, z: 0 });

    const uShape = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...boundaryWallOperations("ground", "u", [
        { x: 0, y: 0 },
        { x: 600, y: 0 },
        { x: 600, y: 400 },
        { x: 450, y: 400 },
        { x: 450, y: 200 },
        { x: 150, y: 200 },
        { x: 150, y: 400 },
        { x: 0, y: 400 },
      ]),
    ]);
    const uGround = storey3d(buildPlan3dScene(uShape), "ground");
    expect(uGround.exteriorSegments).toHaveLength(8);
    expect(exteriorNormal(uGround, "u-0")).toEqual({ x: 0, z: 1 });
    expect(exteriorNormal(uGround, "u-1")).toEqual({ x: 1, z: 0 });
    expect(exteriorNormal(uGround, "u-2")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(uGround, "u-3")).toEqual({ x: -1, z: 0 });
    expect(exteriorNormal(uGround, "u-4")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(uGround, "u-5")).toEqual({ x: 1, z: 0 });
    expect(exteriorNormal(uGround, "u-6")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(uGround, "u-7")).toEqual({ x: -1, z: 0 });
  });

  it("falls back to pointing away from the storey centroid when there are no derived faces", () => {
    const resolved = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "top-wall",
          a: { x: 0, y: 200 },
          b: { x: 200, y: 200 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "bottom-wall",
          a: { x: 0, y: 0 },
          b: { x: 200, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      },
    ]);
    expect(storeyByName(resolved, "ground").bounds).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    expect(exteriorNormal(ground, "top-wall")).toEqual({ x: 0, z: -1 });
    expect(exteriorNormal(ground, "bottom-wall")).toEqual({ x: 0, z: 1 });
  });

  it("cuts only camera-facing exterior segments to the 22 cm stub and leaves interior walls untouched", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const south = exteriorSegment(ground, "south");
    const north = exteriorSegment(ground, "north");
    const east = exteriorSegment(ground, "east");
    const west = exteriorSegment(ground, "west");

    expect(exteriorCutawayStubHeightCm).toBe(22);
    const cutSouth = evaluateExteriorCutaway(
      ground.exteriorSegments,
      { x: 0, z: 1 },
      undefined,
    );
    expect(cutSouth.stubHeightCm).toBe(22);
    expect(cutSouth.cutSegmentIds).toEqual([south.id]);

    expect(
      evaluateExteriorCutaway(ground.exteriorSegments, { x: 0, z: -1 }, null)
        .cutSegmentIds,
    ).toEqual([north.id]);
    expect(
      evaluateExteriorCutaway(ground.exteriorSegments, { x: 1, z: 0 }, null)
        .cutSegmentIds,
    ).toEqual([east.id]);
    expect(
      evaluateExteriorCutaway(ground.exteriorSegments, { x: -1, z: 0 }, null)
        .cutSegmentIds,
    ).toEqual([west.id]);

    const cutIds = new Set(cutSouth.cutSegmentIds);
    const southWallPieces = ground.wallPieces.filter(
      (piece) => piece.exteriorSegmentId === south.id,
    );
    expect(southWallPieces.length).toBeGreaterThan(0);
    expect(
      southWallPieces.every(
        (piece) =>
          piece.exteriorSegmentId !== null &&
          cutIds.has(piece.exteriorSegmentId),
      ),
    ).toBe(true);
    expect(southWallPieces.some((piece) => piece.bounds.max.y > 22)).toBe(true);
    expect(doorByName(ground, "front-entry").exteriorSegmentId).toBe(south.id);
    expect(windowByName(ground, "porch-front-window").exteriorSegmentId).toBe(
      south.id,
    );
    expect(
      ground.wallPieces
        .filter((piece) => piece.exteriorSegmentId === null)
        .every((piece) => !cutIds.has(piece.wallId)),
    ).toBe(true);
  });

  it("cuts both facing exterior walls at every 45-degree corner azimuth while far walls stay full height", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const corners = [
      { azimuth: 45, facing: ["east", "south"], far: ["north", "west"] },
      { azimuth: 135, facing: ["east", "north"], far: ["south", "west"] },
      { azimuth: 225, facing: ["west", "north"], far: ["east", "south"] },
      { azimuth: 315, facing: ["west", "south"], far: ["east", "north"] },
    ];

    for (const corner of corners) {
      const cut = evaluateExteriorCutaway(
        ground.exteriorSegments,
        cameraDirectionAtAngle(corner.azimuth),
        null,
      );
      expect(cut.stubHeightCm).toBe(22);
      const cutIds = new Set(cut.cutSegmentIds);
      expect(cutIds.size).toBe(corner.facing.length);
      for (const name of corner.facing) {
        expect(cutIds.has(exteriorSegment(ground, name).id)).toBe(true);
      }
      for (const name of corner.far) {
        expect(cutIds.has(exteriorSegment(ground, name).id)).toBe(false);
      }
    }
  });

  it("applies angular hysteresis across the corner cutaway band without flickering", async () => {
    const resolved = await referencePlan();
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const south = exteriorSegment(ground, "south");
    const previousCut: CutawayState = {
      cutSegmentIds: [south.id],
      stubHeightCm: 22,
    };

    expect(
      evaluateExteriorCutaway([south], cameraDirectionAtAngle(45), null)
        .cutSegmentIds,
    ).toEqual([south.id]);
    expect(
      evaluateExteriorCutaway([south], cameraDirectionAtAngle(45), previousCut)
        .cutSegmentIds,
    ).toEqual([south.id]);

    expect(
      evaluateExteriorCutaway([south], cameraDirectionAtAngle(54), null)
        .cutSegmentIds,
    ).toEqual([south.id]);
    expect(
      evaluateExteriorCutaway([south], cameraDirectionAtAngle(56), null)
        .cutSegmentIds,
    ).toEqual([]);
    expect(
      evaluateExteriorCutaway([south], cameraDirectionAtAngle(64), previousCut)
        .cutSegmentIds,
    ).toEqual([south.id]);
    expect(
      evaluateExteriorCutaway([south], cameraDirectionAtAngle(66), previousCut)
        .cutSegmentIds,
    ).toEqual([]);

    expect(
      evaluateExteriorCutaway([south], { x: 0, z: 0 }, previousCut)
        .cutSegmentIds,
    ).toEqual([]);
    const first = evaluateExteriorCutaway(
      [south],
      cameraDirectionAtAngle(20),
      null,
    );
    const second = evaluateExteriorCutaway(
      [south],
      cameraDirectionAtAngle(20),
      null,
    );
    expect(second).toEqual(first);
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
  });
});

describe("overhead and glazed door derivation", () => {
  const doorsPlan = (): ResolvedPlan =>
    appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "garage-solid",
          wall: "shell-south",
          type: "door",
          variant: "overhead",
          offset: 40,
          width: 200,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "garage-glazed",
          wall: "shell-north",
          type: "door",
          variant: "overhead",
          offset: 40,
          width: 200,
          glazed: true,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "single-solid",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 280,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "single-glazed",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 400,
          width: 90,
          hinge: "left",
          swing: "in",
          glazed: true,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "slider-solid",
          wall: "shell-east",
          type: "door",
          variant: "sliding",
          offset: 60,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "slider-glazed",
          wall: "shell-east",
          type: "door",
          variant: "sliding",
          offset: 220,
          width: 100,
          glazed: true,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "double-glazed",
          wall: "shell-west",
          type: "door",
          variant: "double",
          offset: 80,
          width: 140,
          hinge: "left",
          swing: "in",
          glazed: true,
        },
      },
    ]);

  it("derives a full-width, full-height segmental overhead door with grooves and top glazed lites", () => {
    const ground = storey3d(buildPlan3dScene(doorsPlan()), "ground");
    const solid = doorByName(ground, "garage-solid");
    expect(solid).toMatchObject({
      variant: "overhead",
      glazed: false,
      widthCm: 200,
      sillHeightCm: 0,
      heightCm: 210,
      topHeightCm: 210,
    });
    expect(solid.leaves).toHaveLength(1);
    const solidLeaf = solid.leaves[0];
    expect(solidLeaf).toMatchObject({
      kind: "overhead",
      glazed: false,
      hingeSide: null,
      hinge: null,
      openEnd: null,
      bounds: {
        min: { x: 40, y: 0, z: -2 },
        max: { x: 240, y: 210, z: 2 },
      },
    });
    expect(solidLeaf?.panels).toHaveLength(4);
    expect(solidLeaf?.frame).toEqual([]);
    expect(solidLeaf?.glass).toEqual([]);
    const solidPanels = solidLeaf?.panels ?? [];
    expect(solidPanels[0]?.min.y).toBe(0);
    expect(solidPanels.at(-1)?.max.y).toBe(210);
    for (const [index, panel] of solidPanels.entries()) {
      expect(panel.min.x).toBeCloseTo(40);
      expect(panel.max.x).toBeCloseTo(240);
      const next = solidPanels[index + 1];
      if (next) expect(next.min.y).toBeGreaterThan(panel.max.y);
    }

    const glazed = doorByName(ground, "garage-glazed");
    expect(glazed).toMatchObject({ variant: "overhead", glazed: true });
    const glazedLeaf = glazed.leaves[0];
    expect(glazedLeaf).toMatchObject({ kind: "overhead", glazed: true });
    expect(glazedLeaf?.panels).toHaveLength(3);
    expect(glazedLeaf?.frame.length).toBeGreaterThan(0);
    expect(glazedLeaf?.glass).toHaveLength(3);
    const lites = [...(glazedLeaf?.glass ?? [])].toSorted(
      (left, right) => left.min.x - right.min.x,
    );
    for (const lite of lites) {
      expect(lite.min.y).toBeGreaterThan(150);
      expect(lite.max.y).toBeLessThanOrEqual(210);
      expect(lite.min.x).toBeGreaterThan(340);
      expect(lite.max.x).toBeLessThan(560);
    }
    expect(lites[1]?.min.x).toBeGreaterThan(lites[0]?.max.x ?? Infinity);
    expect(lites[2]?.min.x).toBeGreaterThan(lites[1]?.max.x ?? Infinity);
  });

  it("splits narrow glazed overhead lites along the opening span rather than across wall thickness", () => {
    const resolved = appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "narrow-glazed-overhead",
          wall: "shell-south",
          type: "door",
          variant: "overhead",
          offset: 100,
          width: 2,
          glazed: true,
        },
      },
    ]);
    const ground = storey3d(buildPlan3dScene(resolved), "ground");
    const leaf = doorByName(ground, "narrow-glazed-overhead").leaves[0];
    if (!leaf) throw new Error("Expected an overhead door leaf");
    expect(leaf.bounds).toMatchObject({
      min: { x: 100, y: 0, z: -2 },
      max: { x: 102, y: 210, z: 2 },
    });
    const lites = [...leaf.glass].toSorted(
      (left, right) => left.min.x - right.min.x,
    );
    expect(lites).toHaveLength(3);
    for (const [index, lite] of lites.entries()) {
      const previous = lites[index - 1];
      if (previous) expect(lite.min.x).toBeGreaterThan(previous.max.x);
      expect(lite.min.x).toBeGreaterThanOrEqual(leaf.bounds.min.x);
      expect(lite.max.x).toBeLessThanOrEqual(leaf.bounds.max.x);
      expect(lite.min.z).toBeGreaterThan(leaf.bounds.min.z);
      expect(lite.max.z).toBeLessThan(leaf.bounds.max.z);
    }
  });

  it("renders solid and glazed sliding doors with the same leaf geometry but framed glass panes when glazed", () => {
    const ground = storey3d(buildPlan3dScene(doorsPlan()), "ground");
    const solid = doorByName(ground, "slider-solid");
    const glazed = doorByName(ground, "slider-glazed");
    expect(solid).toMatchObject({ variant: "sliding", glazed: false });
    expect(glazed).toMatchObject({ variant: "sliding", glazed: true });
    expect(solid.leaves).toHaveLength(2);
    expect(glazed.leaves).toHaveLength(2);
    for (const leaf of solid.leaves) {
      expect(leaf).toMatchObject({ kind: "sliding", glazed: false });
      expect(leaf.frame).toEqual([]);
      expect(leaf.glass).toEqual([]);
      expect(leaf.panels).toEqual([]);
    }
    const leafSize = (bounds: {
      min: { x: number; y: number; z: number };
      max: { x: number; y: number; z: number };
    }) => ({
      x: bounds.max.x - bounds.min.x,
      y: bounds.max.y - bounds.min.y,
      z: bounds.max.z - bounds.min.z,
    });
    for (const [index, leaf] of glazed.leaves.entries()) {
      const solidLeaf = solid.leaves[index];
      expect(leaf).toMatchObject({ kind: "sliding", glazed: true });
      if (!solidLeaf) throw new Error("Expected a solid sliding leaf");
      expect(leafSize(leaf.bounds)).toEqual(leafSize(solidLeaf.bounds));
      expect(leaf.bounds.min.y).toBe(0);
      expect(leaf.bounds.max.y).toBe(210);
      expect(leaf.frame).toHaveLength(4);
      expect(leaf.glass).toHaveLength(1);
      const pane = leaf.glass[0];
      if (!pane) throw new Error("Expected a glazed sliding pane");
      expect(pane.min.y).toBeLessThan(8);
      expect(pane.max.y).toBeGreaterThan(202);
      expect(pane.min.x).toBeGreaterThan(leaf.bounds.min.x);
      expect(pane.max.x).toBeLessThan(leaf.bounds.max.x);
    }
  });

  it("gives glazed hinged single and double doors timber frames with inset glass panes", () => {
    const ground = storey3d(buildPlan3dScene(doorsPlan()), "ground");
    const solid = doorByName(ground, "single-solid");
    const glazed = doorByName(ground, "single-glazed");
    expect(solid).toMatchObject({ variant: "single", glazed: false });
    expect(glazed).toMatchObject({ variant: "single", glazed: true });
    const solidLeaf = solid.leaves[0];
    const glazedLeaf = glazed.leaves[0];
    if (!solidLeaf || !glazedLeaf)
      throw new Error("Expected single door leaves");
    expect(solidLeaf).toMatchObject({ kind: "hinged", glazed: false });
    expect(solidLeaf.frame).toEqual([]);
    expect(solidLeaf.glass).toEqual([]);
    expect(solidLeaf.panels).toEqual([]);
    expect(glazedLeaf).toMatchObject({ kind: "hinged", glazed: true });
    const extent = (
      bounds: Readonly<{
        min: { x: number; y: number; z: number };
        max: { x: number; y: number; z: number };
      }>,
    ) => ({
      x: bounds.max.x - bounds.min.x,
      y: bounds.max.y - bounds.min.y,
      z: bounds.max.z - bounds.min.z,
    });
    expect(extent(glazedLeaf.bounds)).toEqual(extent(solidLeaf.bounds));
    expect(glazedLeaf.frame).toHaveLength(4);
    expect(glazedLeaf.glass).toHaveLength(1);
    const pane = glazedLeaf.glass[0];
    if (!pane) throw new Error("Expected a glazed hinged pane");
    expect(pane.min.y).toBeGreaterThan(glazedLeaf.bounds.min.y);
    expect(pane.max.y).toBeLessThan(glazedLeaf.bounds.max.y);

    const doubleGlazed = doorByName(ground, "double-glazed");
    expect(doubleGlazed).toMatchObject({ variant: "double", glazed: true });
    expect(doubleGlazed.leaves).toHaveLength(2);
    for (const leaf of doubleGlazed.leaves) {
      expect(leaf).toMatchObject({ kind: "hinged", glazed: true });
      expect(leaf.frame).toHaveLength(4);
      expect(leaf.glass).toHaveLength(1);
    }
  });
});

describe("openings open and closed poses", () => {
  const openingsPlan = (): ResolvedPlan =>
    appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "single-solid",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 40,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "double-solid",
          wall: "shell-north",
          type: "door",
          variant: "double",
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
          name: "slider-glazed",
          wall: "shell-east",
          type: "door",
          variant: "sliding",
          offset: 60,
          width: 100,
          glazed: true,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "overhead-glazed",
          wall: "shell-west",
          type: "door",
          variant: "overhead",
          offset: 40,
          width: 180,
          glazed: true,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "fixed-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 300,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "casement-window",
          wall: "shell-east",
          type: "window",
          variant: "casement",
          offset: 220,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "tilt-window",
          wall: "shell-north",
          type: "window",
          variant: "tilt-turn",
          offset: 300,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "sliding-window",
          wall: "shell-west",
          type: "window",
          variant: "sliding",
          offset: 240,
          width: 100,
        },
      },
    ]);

  it("derives flush closed poses for hinged single and double leaves while preserving open bounds", () => {
    const ground = storey3d(buildPlan3dScene(openingsPlan()), "ground");
    const single = doorByName(ground, "single-solid");
    expect(single.leaves).toHaveLength(1);
    const singleLeaf = single.leaves[0];
    if (!singleLeaf) throw new Error("Expected the single door leaf");
    expect(singleLeaf.openEnd).toEqual({ x: 40, z: -90 });
    expect(singleLeaf.closedEnd).toEqual({ x: 130, z: 0 });
    expect(singleLeaf.bounds).toEqual({
      min: { x: 38, y: 0, z: -90 },
      max: { x: 42, y: 210, z: 0 },
    });
    expect(singleLeaf.closed.bounds).toEqual({
      min: { x: 40, y: 0, z: -2 },
      max: { x: 130, y: 210, z: 2 },
    });
    expect(singleLeaf.closed.panels).toEqual([]);
    expect(singleLeaf.closed.frame).toEqual([]);
    expect(singleLeaf.closed.glass).toEqual([]);

    const doubleDoor = doorByName(ground, "double-solid");
    expect(doubleDoor.leaves).toHaveLength(2);
    const [leftLeaf, rightLeaf] = doubleDoor.leaves;
    if (!leftLeaf || !rightLeaf)
      throw new Error("Expected both double door leaves");
    expect(leftLeaf.closedEnd).toEqual({ x: 450, z: -400 });
    expect(rightLeaf.closedEnd).toEqual({ x: 450, z: -400 });
    expect(leftLeaf.closed.bounds).toEqual({
      min: { x: 450, y: 0, z: -402 },
      max: { x: 500, y: 210, z: -398 },
    });
    expect(rightLeaf.closed.bounds).toEqual({
      min: { x: 400, y: 0, z: -402 },
      max: { x: 450, y: 210, z: -398 },
    });
    expect(leftLeaf.closed.bounds.min.x).toBe(rightLeaf.closed.bounds.max.x);
  });

  it("derives flush closed poses for sliding doors with an animated open leaf and keeps overhead leaves static", () => {
    const ground = storey3d(buildPlan3dScene(openingsPlan()), "ground");
    const slider = doorByName(ground, "slider-glazed");
    expect(slider.leaves).toHaveLength(2);
    for (const leaf of slider.leaves) {
      expect(leaf.kind).toBe("sliding");
      expect(leaf.closedEnd).toBeNull();
      expect(leaf.closed.frame).toHaveLength(4);
      expect(leaf.closed.glass).toHaveLength(1);
    }
    const sliderClosedBounds = slider.leaves.map((leaf) => leaf.closed.bounds);
    expect(sliderClosedBounds).toEqual([
      {
        min: { x: 603, y: 0, z: -115 },
        max: { x: 607, y: 210, z: -60 },
      },
      {
        min: { x: 593, y: 0, z: -160 },
        max: { x: 597, y: 210, z: -105 },
      },
    ]);
    expect(slider.leaves[0]?.bounds).toEqual({
      min: { x: 603, y: 0, z: -160 },
      max: { x: 607, y: 210, z: -105 },
    });
    expect(slider.leaves[0]?.bounds).not.toEqual(
      slider.leaves[0]?.closed.bounds,
    );
    expect(slider.leaves[1]?.bounds).toEqual(slider.leaves[1]?.closed.bounds);
    expect(Math.min(...sliderClosedBounds.map((bounds) => bounds.min.z))).toBe(
      -160,
    );
    expect(Math.max(...sliderClosedBounds.map((bounds) => bounds.max.z))).toBe(
      -60,
    );

    const overhead = doorByName(ground, "overhead-glazed");
    const overheadLeaf = overhead.leaves[0];
    if (!overheadLeaf) throw new Error("Expected the overhead leaf");
    expect(overheadLeaf.kind).toBe("overhead");
    expect(overheadLeaf.closedEnd).toBeNull();
    expect(overheadLeaf.closed.bounds).toEqual({
      min: { x: -2, y: 0, z: -360 },
      max: { x: 2, y: 210, z: -180 },
    });
    expect(overheadLeaf.closed.bounds).toEqual(overheadLeaf.bounds);
    expect(overheadLeaf.closed.panels).toHaveLength(3);
    expect(overheadLeaf.closed.glass).toHaveLength(3);
  });

  it("keeps window glazing flush and closed while openable variants expose sash motion", () => {
    const ground = storey3d(buildPlan3dScene(openingsPlan()), "ground");
    const fixed = windowByName(ground, "fixed-window");
    expect(fixed.sashMotion).toBeNull();
    expect(fixed.pane.min.y).toBe(94);
    expect(fixed.pane.max.y).toBe(206);

    const casement = windowByName(ground, "casement-window");
    const casementMotion = casement.sashMotion;
    if (!casementMotion) throw new Error("Expected casement sash motion");
    expect(Math.abs(casementMotion.openRotationYRadians)).toBeGreaterThan(0.1);
    expect(casementMotion.openTranslation).toEqual({ x: 0, y: 0, z: 0 });
    expect(casementMotion.pivot.x).toBeGreaterThanOrEqual(casement.pane.min.x);
    expect(casementMotion.pivot.x).toBeLessThanOrEqual(casement.pane.max.x);
    expect(casementMotion.pivot.z).toBe(casement.pane.max.z);

    const tilt = windowByName(ground, "tilt-window");
    const tiltMotion = tilt.sashMotion;
    if (!tiltMotion) throw new Error("Expected tilt-turn sash motion");
    expect(tiltMotion.openRotationYRadians).toBe(0);
    expect(Math.abs(tiltMotion.openTranslation.z)).toBeGreaterThan(0);
    expect(tiltMotion.openTranslation.y).toBe(0);

    const sliding = windowByName(ground, "sliding-window");
    const slidingMotion = sliding.sashMotion;
    if (!slidingMotion) throw new Error("Expected sliding sash motion");
    expect(slidingMotion.openRotationYRadians).toBe(0);
    expect(Math.abs(slidingMotion.openTranslation.z)).toBeGreaterThan(0);
  });
});

describe("sliding door leaf poses", () => {
  const slidingPosePlan = (): ResolvedPlan =>
    appliedPlan([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangleOperations("ground", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "slide-south",
          wall: "shell-south",
          type: "door",
          variant: "sliding",
          offset: 100,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "slide-north",
          wall: "shell-north",
          type: "door",
          variant: "sliding",
          offset: 100,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "slide-east-glazed",
          wall: "shell-east",
          type: "door",
          variant: "sliding",
          offset: 80,
          width: 100,
          glazed: true,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "slide-west",
          wall: "shell-west",
          type: "door",
          variant: "sliding",
          offset: 80,
          width: 100,
        },
      },
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "hinged-south",
          wall: "shell-south",
          type: "door",
          variant: "single",
          offset: 350,
          width: 90,
          hinge: "left",
          swing: "in",
        },
      },
    ]);

  type Box3d = Readonly<{
    min: Readonly<{ x: number; y: number; z: number }>;
    max: Readonly<{ x: number; y: number; z: number }>;
  }>;

  const centerOf = (bounds: Box3d) => ({
    x: (bounds.min.x + bounds.max.x) / 2,
    z: (bounds.min.z + bounds.max.z) / 2,
  });

  const translationOf = (
    leaf: Readonly<{ bounds: Box3d; closed: Readonly<{ bounds: Box3d }> }>,
  ) => {
    const open = centerOf(leaf.bounds);
    const closed = centerOf(leaf.closed.bounds);
    return { x: open.x - closed.x, z: open.z - closed.z };
  };

  it("keeps sliding closed bounds as the bypass pair and slides one leaf along a horizontal wall", () => {
    const ground = storey3d(buildPlan3dScene(slidingPosePlan()), "ground");
    const south = doorByName(ground, "slide-south");
    expect(south.leaves).toHaveLength(2);
    const [firstLeaf, secondLeaf] = south.leaves;
    if (!firstLeaf || !secondLeaf)
      throw new Error("Expected both sliding leaves");
    expect(firstLeaf.kind).toBe("sliding");
    expect(secondLeaf.kind).toBe("sliding");
    expect(firstLeaf.closed.bounds).toEqual({
      min: { x: 100, y: 0, z: -7 },
      max: { x: 155, y: 210, z: -3 },
    });
    expect(secondLeaf.closed.bounds).toEqual({
      min: { x: 145, y: 0, z: 3 },
      max: { x: 200, y: 210, z: 7 },
    });
    expect(firstLeaf.bounds).toEqual({
      min: { x: 145, y: 0, z: -7 },
      max: { x: 200, y: 210, z: -3 },
    });
    expect(firstLeaf.bounds).not.toEqual(firstLeaf.closed.bounds);
    expect(secondLeaf.bounds).toEqual(secondLeaf.closed.bounds);
    expect(translationOf(firstLeaf)).toEqual({ x: 45, z: 0 });
    expect(translationOf(secondLeaf)).toEqual({ x: 0, z: 0 });
    expect(translationOf(firstLeaf).x).toBeCloseTo(0.45 * south.widthCm, 5);
    expect(translationOf(firstLeaf).z).toBe(0);
    expect([firstLeaf.bounds.min.z, firstLeaf.bounds.max.z]).toEqual([
      firstLeaf.closed.bounds.min.z,
      firstLeaf.closed.bounds.max.z,
    ]);
  });

  it("translates sliding leaves along the wall axis on horizontal, vertical, and reversed walls", () => {
    const ground = storey3d(buildPlan3dScene(slidingPosePlan()), "ground");
    const cases = [
      {
        name: "slide-south",
        glazed: false,
        shift: { x: 45, z: 0 },
        closed: [
          {
            min: { x: 100, y: 0, z: -7 },
            max: { x: 155, y: 210, z: -3 },
          },
          {
            min: { x: 145, y: 0, z: 3 },
            max: { x: 200, y: 210, z: 7 },
          },
        ],
      },
      {
        name: "slide-north",
        glazed: false,
        shift: { x: -45, z: 0 },
        closed: [
          {
            min: { x: 445, y: 0, z: -407 },
            max: { x: 500, y: 210, z: -403 },
          },
          {
            min: { x: 400, y: 0, z: -397 },
            max: { x: 455, y: 210, z: -393 },
          },
        ],
      },
      {
        name: "slide-east-glazed",
        glazed: true,
        shift: { x: 0, z: -45 },
        closed: [
          {
            min: { x: 603, y: 0, z: -135 },
            max: { x: 607, y: 210, z: -80 },
          },
          {
            min: { x: 593, y: 0, z: -180 },
            max: { x: 597, y: 210, z: -125 },
          },
        ],
      },
      {
        name: "slide-west",
        glazed: false,
        shift: { x: 0, z: 45 },
        closed: [
          {
            min: { x: 3, y: 0, z: -320 },
            max: { x: 7, y: 210, z: -265 },
          },
          {
            min: { x: -7, y: 0, z: -275 },
            max: { x: -3, y: 210, z: -220 },
          },
        ],
      },
    ] as const;
    for (const testCase of cases) {
      const door = doorByName(ground, testCase.name);
      expect(door.glazed).toBe(testCase.glazed);
      expect(door.leaves).toHaveLength(2);
      const [firstLeaf, secondLeaf] = door.leaves;
      if (!firstLeaf || !secondLeaf)
        throw new Error(`Expected both sliding leaves for ${testCase.name}`);
      expect(firstLeaf.closed.bounds).toEqual(testCase.closed[0]);
      expect(secondLeaf.closed.bounds).toEqual(testCase.closed[1]);
      expect(firstLeaf.bounds).not.toEqual(firstLeaf.closed.bounds);
      expect(translationOf(firstLeaf)).toEqual(testCase.shift);
      expect(translationOf(secondLeaf)).toEqual({ x: 0, z: 0 });
      const horizontal = testCase.shift.x !== 0;
      const widthAxis = horizontal ? "x" : "z";
      const thicknessAxis = horizontal ? "z" : "x";
      for (const [index, leaf] of door.leaves.entries()) {
        const closedBounds = testCase.closed[index];
        if (!closedBounds) throw new Error("Expected closed bounds");
        expect([
          leaf.bounds.min[thicknessAxis],
          leaf.bounds.max[thicknessAxis],
        ]).toEqual([
          closedBounds.min[thicknessAxis],
          closedBounds.max[thicknessAxis],
        ]);
        if (testCase.glazed) {
          expect(leaf.closed.frame).toHaveLength(4);
          expect(leaf.closed.glass).toHaveLength(1);
          expect(leaf.frame).toHaveLength(4);
          expect(leaf.glass).toHaveLength(1);
          const pane = leaf.glass[0];
          if (!pane) throw new Error("Expected a glazed sliding pane");
          expect(pane.min[widthAxis]).toBeGreaterThan(
            leaf.bounds.min[widthAxis],
          );
          expect(pane.max[widthAxis]).toBeLessThan(leaf.bounds.max[widthAxis]);
        } else {
          expect(leaf.closed.frame).toEqual([]);
          expect(leaf.closed.glass).toEqual([]);
          expect(leaf.frame).toEqual([]);
          expect(leaf.glass).toEqual([]);
        }
      }
      const openSpans = door.leaves.map((leaf) => [
        leaf.bounds.min[widthAxis],
        leaf.bounds.max[widthAxis],
      ]);
      const openMin = Math.min(...openSpans.map((span) => span[0] ?? 0));
      const openMax = Math.max(...openSpans.map((span) => span[1] ?? 0));
      const openingMin = door.openingBounds.min[widthAxis];
      const openingMax = door.openingBounds.max[widthAxis];
      expect(openMin).toBeGreaterThanOrEqual(openingMin);
      expect(openMax).toBeLessThanOrEqual(openingMax);
      const covered = openMax - openMin;
      expect(covered).toBeCloseTo(0.55 * door.widthCm, 5);
      expect(door.widthCm - covered).toBeGreaterThanOrEqual(
        0.45 * door.widthCm - 1e-6,
      );
    }
  });

  it("keeps hinged leaf open and closed poses unchanged", () => {
    const ground = storey3d(buildPlan3dScene(slidingPosePlan()), "ground");
    const hinged = doorByName(ground, "hinged-south");
    expect(hinged.leaves).toHaveLength(1);
    const leaf = hinged.leaves[0];
    if (!leaf) throw new Error("Expected the hinged leaf");
    expect(leaf.kind).toBe("hinged");
    expect(leaf.hinge).toEqual({ x: 350, z: 0 });
    expect(leaf.openEnd).toEqual({ x: 350, z: -90 });
    expect(leaf.closedEnd).toEqual({ x: 440, z: 0 });
    expect(leaf.bounds).toEqual({
      min: { x: 348, y: 0, z: -90 },
      max: { x: 352, y: 210, z: 0 },
    });
    expect(leaf.closed.bounds).toEqual({
      min: { x: 350, y: 0, z: -2 },
      max: { x: 440, y: 210, z: 2 },
    });
    expect(leaf.bounds).not.toEqual(leaf.closed.bounds);
  });
});

describe("3D framing and room label obstacles for angled furniture", () => {
  it("frames a 45 degree object using its enclosing rotated bounds", () => {
    const plan: ResolvedPlan = {
      schemaVersion: 1,
      revision: 1,
      levels: [
        { id: "level-ground", name: "ground", elevationCm: 0, order: 0 },
      ],
      storeys: [
        {
          id: "storey-ground",
          levelId: "level-ground",
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          walls: [],
          rooms: [],
          openings: [],
          objects: [
            {
              id: "obj-angled",
              name: "angled",
              label: "Angled",
              center: { x: 300, y: 300 },
              width: 200,
              depth: 40,
              rotation: 45,
            },
          ],
          stairs: [],
          voids: [],
          annotations: [],
          dimensions: [],
        },
      ],
    };
    const storey = storey3d(buildPlan3dScene(plan), "ground");
    expect(storey.framing.min.x).toBeCloseTo(215.1, 5);
    expect(storey.framing.max.x).toBeCloseTo(384.9, 5);
    expect(storey.framing.min.z).toBeCloseTo(-384.9, 5);
    expect(storey.framing.max.z).toBeCloseTo(-215.1, 5);
  });

  it("places a room label clear of the true enclosing bounds of a 45 degree object", () => {
    const plan = appliedPlan([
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
          name: "east",
          a: { x: 600, y: 0 },
          b: { x: 600, y: 600 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "north",
          a: { x: 600, y: 600 },
          b: { x: 0, y: 600 },
          thickness: 20,
          kind: "exterior",
        },
      },
      {
        kind: "wall.upsert",
        level: "ground",
        entity: {
          name: "west",
          a: { x: 0, y: 600 },
          b: { x: 0, y: 0 },
          thickness: 20,
          kind: "exterior",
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
          wall: "south",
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
          name: "long-bench",
          label: "Bench",
          center: { x: 300, y: 300 },
          width: 300,
          depth: 20,
          rotation: 45,
        },
      },
    ]);
    const storey = storey3d(buildPlan3dScene(plan), "ground");
    const label = storey.roomLabels.find(
      (candidate) => candidate.name === "living",
    );
    expect(label).toBeDefined();
    if (!label) throw new Error("missing fixture");
    const objectBounds = {
      x: 300 - 160 / Math.SQRT2,
      y: 300 - 160 / Math.SQRT2,
      width: (2 * 160) / Math.SQRT2,
      height: (2 * 160) / Math.SQRT2,
    };
    const height = label.width * 0.36;
    const labelBounds = {
      x: label.x - label.width / 2,
      y: -label.z - height / 2,
      width: label.width,
      height,
    };
    const overlaps = (
      left: Readonly<{ x: number; y: number; width: number; height: number }>,
      right: Readonly<{ x: number; y: number; width: number; height: number }>,
    ): boolean =>
      Math.min(left.x + left.width, right.x + right.width) >
        Math.max(left.x, right.x) &&
      Math.min(left.y + left.height, right.y + right.height) >
        Math.max(left.y, right.y);
    expect(overlaps(labelBounds, objectBounds)).toBe(false);
  });
});
