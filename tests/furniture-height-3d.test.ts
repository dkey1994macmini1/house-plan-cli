import { describe, expect, it } from "vitest";
import {
  apply,
  decodeHousePlan,
  emptyPlan,
  resolvePlan,
  transformPlan,
  validate,
} from "../src/house-plan.js";
import { builtInPresets } from "../src/modules/furniture/built-ins.js";
import type { HousePlan, Operation } from "../src/modules/plan/index.js";
import { surveyPlan } from "../src/modules/plan/index.js";
import {
  buildPlan3dScene,
  defaultFurnitureHeightCm,
  furnitureParts,
} from "../src/modules/viewer3d/index.js";

const applied = (operations: readonly Operation[]): HousePlan => {
  const result = apply(emptyPlan(), 0, operations);
  if ("ok" in result) throw new Error(result.error.message);
  return result;
};

const objectOperation = (
  entity: Readonly<Record<string, unknown>>,
): Operation =>
  ({
    kind: "object.upsert",
    level: "ground",
    entity: {
      name: "object",
      label: "",
      center: { x: 100, y: 100 },
      width: 60,
      depth: 40,
      rotation: 0,
      ...entity,
    },
  }) as Operation;

const planWithObjects = (objects: readonly Operation[]): HousePlan =>
  applied([
    { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    ...objects,
  ]);

const topOf = (parts: ReturnType<typeof furnitureParts>): number =>
  Math.max(...parts.map((part) => part.bottom + part.height));

describe("plan object height", () => {
  it("round-trips height through apply, canonical JSON, survey, transform and validate", () => {
    const plan = planWithObjects([
      objectOperation({ name: "pantry", kind: "pantry", height: 210.5 }),
    ]);
    const stored = plan.storeys[0]?.objects[0];
    expect(stored?.height).toBe(210.5);
    const roundTrip = decodeHousePlan(JSON.parse(JSON.stringify(plan)));
    expect(roundTrip.storeys[0]?.objects[0]?.height).toBe(210.5);
    expect(
      validate(roundTrip).some((entry) => entry.severity === "error"),
    ).toBe(false);
    expect(
      surveyPlan(roundTrip).levels[0]?.objectsOutsideRooms[0],
    ).toMatchObject({
      name: "pantry",
      heightCm: 210.5,
    });
    const transformed = transformPlan(roundTrip, roundTrip.revision, {
      mode: "translate",
      dx: 10,
      dy: 20,
    });
    if ("ok" in transformed) throw new Error(transformed.error.message);
    expect(transformed.storeys[0]?.objects[0]?.height).toBe(210.5);
  });

  it("keeps legacy plan objects without height valid and rejects invalid heights", () => {
    const plan = planWithObjects([
      objectOperation({ name: "legacy", label: "Sofa" }),
    ]);
    const legacy = JSON.parse(JSON.stringify(plan)) as HousePlan;
    const legacyObject = legacy.storeys[0]?.objects[0];
    expect(legacyObject).toBeDefined();
    expect("height" in (legacyObject ?? {})).toBe(false);
    const decoded = decodeHousePlan(legacy);
    expect(decoded.storeys[0]?.objects[0]?.height).toBeUndefined();
    expect(validate(decoded).some((entry) => entry.severity === "error")).toBe(
      false,
    );
    expect(
      surveyPlan(decoded).levels[0]?.objectsOutsideRooms[0]?.heightCm,
    ).toBeUndefined();

    const invalid = JSON.parse(JSON.stringify(plan)) as HousePlan;
    const invalidStoreys = invalid.storeys.map((storey, index) =>
      index !== 0
        ? storey
        : {
            ...storey,
            objects: storey.objects.map((object) => ({ ...object, height: 0 })),
          },
    );
    const withInvalidHeight: HousePlan = {
      ...invalid,
      storeys: invalidStoreys,
    };
    expect(
      validate(withInvalidHeight).some(
        (entry) =>
          entry.severity === "error" && entry.code === "OBJECT_INVALID",
      ),
    ).toBe(true);
  });
});

describe("kind and height based 3D furniture rendering", () => {
  it("projects object kind and height into the 3D scene", () => {
    const plan = resolvePlan(
      planWithObjects([
        objectOperation({
          name: "barbell bench",
          label: "Gym bench",
          center: { x: 100, y: 100 },
        }),
        objectOperation({
          name: "pantry",
          kind: "pantry",
          height: 210,
          center: { x: 250, y: 100 },
        }),
        objectOperation({
          name: "base",
          kind: "kitchen_base",
          height: 90,
          center: { x: 400, y: 100 },
        }),
      ]),
    );
    const storey = buildPlan3dScene(plan).storeys[0];
    if (!storey) throw new Error("Expected storey");
    expect(storey.objects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "barbell bench",
          label: "Gym bench",
        }),
        expect.objectContaining({
          name: "pantry",
          kind: "pantry",
          height: 210,
        }),
        expect.objectContaining({
          name: "base",
          kind: "kitchen_base",
          height: 90,
        }),
      ]),
    );
    const bench = storey.objects.find(
      (object) => object.name === "barbell bench",
    );
    expect(bench?.kind).toBeUndefined();
    expect(bench?.height).toBeUndefined();
  });

  it("renders objects with missing or unknown kind as one clean block of their height", () => {
    for (const object of [
      {
        name: "barbell bench",
        label: "Gym bench",
        x: 0,
        z: 0,
        width: 180,
        depth: 50,
        height: 120,
        rotation: 0,
      },
      {
        name: "barbell bench",
        label: "Gym bench",
        kind: "gym",
        x: 0,
        z: 0,
        width: 180,
        depth: 50,
        height: 120,
        rotation: 0,
      },
      {
        name: "legacy",
        label: "Sofa",
        x: 0,
        z: 0,
        width: 200,
        depth: 90,
        rotation: 0,
      },
    ]) {
      const parts = furnitureParts(object);
      expect(parts).toEqual([
        {
          finish: "linen",
          width: object.width,
          height: object.height ?? defaultFurnitureHeightCm,
          depth: object.depth,
          x: 0,
          bottom: 0,
          z: 0,
        },
      ]);
    }
  });

  it("keeps benches distinct from sofas and tall pantry cabinets tall", () => {
    const sofa = furnitureParts({
      name: "barbell bench",
      label: "Gym bench",
      kind: "sofa",
      x: 0,
      z: 0,
      width: 200,
      depth: 90,
      height: 88,
      rotation: 0,
    });
    const bench = furnitureParts({
      name: "entry bench",
      label: "Sofa",
      kind: "bench",
      x: 0,
      z: 0,
      width: 100,
      depth: 40,
      height: 45,
      rotation: 0,
    });
    expect(sofa.some((part) => part.finish === "upholstery")).toBe(true);
    expect(bench.some((part) => part.finish === "upholstery")).toBe(false);
    expect(topOf(bench)).toBeCloseTo(45);

    const pantry = furnitureParts({
      name: "kitchen counter",
      label: "Low counter",
      kind: "pantry",
      x: 0,
      z: 0,
      width: 60,
      depth: 60,
      height: 210,
      rotation: 0,
    });
    const counter = furnitureParts({
      name: "pantry cabinet",
      label: "Tall pantry",
      kind: "kitchen_base",
      x: 0,
      z: 0,
      width: 60,
      depth: 60,
      height: 90,
      rotation: 0,
    });
    expect(topOf(pantry)).toBeCloseTo(210);
    expect(topOf(counter)).toBeCloseTo(90);
    expect(topOf(pantry)).toBeGreaterThan(topOf(counter) * 2);
  });

  it("renders every built-in preset kind within its authored height", () => {
    for (const preset of builtInPresets) {
      const parts = furnitureParts({
        name: preset.id,
        label: preset.label,
        ...(preset.kind === undefined ? {} : { kind: preset.kind }),
        x: 0,
        z: 0,
        width: preset.width,
        depth: preset.depth,
        height: preset.height,
        rotation: 0,
      });
      expect(parts.length, preset.id).toBeGreaterThan(0);
      for (const part of parts) {
        expect(part.width, preset.id).toBeGreaterThan(0);
        expect(part.height, preset.id).toBeGreaterThan(0);
        expect(part.depth, preset.id).toBeGreaterThan(0);
        expect(Number.isFinite(part.x), preset.id).toBe(true);
        expect(Number.isFinite(part.bottom), preset.id).toBe(true);
        expect(Number.isFinite(part.z), preset.id).toBe(true);
      }
      expect(topOf(parts), preset.id).toBeLessThanOrEqual(preset.height + 1e-6);
    }
  });
});
