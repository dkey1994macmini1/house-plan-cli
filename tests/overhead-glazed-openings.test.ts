import { describe, expect, it } from "vitest";
import {
  apply,
  emptyPlan,
  renderSvg,
  resolvePlan,
  validate,
} from "../src/house-plan.js";
import type {
  HousePlan,
  Opening,
  Operation,
} from "../src/modules/plan/model.js";
import {
  decodeHousePlan,
  decodeOperations,
  operationJsonSchema,
} from "../src/modules/plan/schema.js";

const rectangle = (
  level: string,
  prefix: string,
  x: number,
  y: number,
  width: number,
  height: number,
): readonly Operation[] => [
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
];

const applied = (operations: readonly Operation[]): HousePlan => {
  const result = apply(emptyPlan(), 0, operations);
  if ("ok" in result) throw new Error(result.error.message);
  return result;
};

const shell = applied([
  { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
  ...rectangle("ground", "shell", 0, 0, 600, 400),
]);

const planWithOpenings = (): HousePlan =>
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
        name: "garage-door",
        wall: "shell-south",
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
        name: "solid-garage-door",
        wall: "shell-north",
        type: "door",
        variant: "overhead",
        offset: 40,
        width: 200,
        glazed: false,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "terrace-slider",
        wall: "shell-east",
        type: "door",
        variant: "sliding",
        offset: 80,
        width: 120,
        glazed: true,
      },
    },
  ]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const propertyRecord = (
  value: unknown,
  key: string,
): Record<string, unknown> | undefined => {
  if (!isRecord(value)) return undefined;
  const property = value[key];
  return isRecord(property) ? property : undefined;
};

const openingVariant = (
  schema: unknown,
): Record<string, unknown> | undefined => {
  const definitions = propertyRecord(schema, "$defs");
  const list = propertyRecord(definitions, "HousePlanApplyOperationList");
  const items = propertyRecord(list, "items");
  if (!isRecord(items) || !Array.isArray(items.anyOf)) return undefined;
  for (const candidate of items.anyOf) {
    const properties = propertyRecord(candidate, "properties");
    const kind = propertyRecord(properties, "kind");
    const kinds = kind?.enum;
    if (
      Array.isArray(kinds) &&
      kinds.includes("opening.upsert") &&
      isRecord(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
};

const openingEntityProperties = (): Record<string, unknown> => {
  const variant = openingVariant(operationJsonSchema());
  const properties = propertyRecord(variant, "properties");
  const entity = propertyRecord(properties, "entity");
  return propertyRecord(entity, "properties") ?? {};
};

describe("overhead and glazed openings", () => {
  it("round-trips overhead doors and glazed flags through apply and persisted JSON", () => {
    const plan = planWithOpenings();
    const openings = plan.storeys[0]?.openings ?? [];
    expect(
      openings.find((opening) => opening.name === "garage-door"),
    ).toMatchObject({ variant: "overhead", glazed: true });
    expect(
      openings.find((opening) => opening.name === "solid-garage-door"),
    ).toMatchObject({ variant: "overhead", glazed: false });
    expect(
      openings.find((opening) => opening.name === "terrace-slider"),
    ).toMatchObject({ variant: "sliding", glazed: true });

    const reloaded = decodeHousePlan(JSON.parse(JSON.stringify(plan)));
    expect(
      reloaded.storeys[0]?.openings.find(
        (opening) => opening.name === "garage-door",
      ),
    ).toMatchObject({ variant: "overhead", glazed: true });
    expect(
      reloaded.storeys[0]?.openings.find(
        (opening) => opening.name === "solid-garage-door",
      ),
    ).toMatchObject({ variant: "overhead", glazed: false });

    expect(openingEntityProperties()).toHaveProperty("glazed");
    expect(validate(plan).filter((d) => d.severity === "error")).toEqual([]);
  });

  it("rejects hinge and swing on overhead doors deterministically", () => {
    const failed = apply(shell, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "swinging-garage",
          wall: "shell-south",
          type: "door",
          variant: "overhead",
          offset: 100,
          width: 200,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    expect(failed).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OPENING_INVALID_HINGE_SWING",
            severity: "error",
            location: { opening: "swinging-garage" },
          }),
        ]),
      },
    });

    const invalidOpening: Opening = {
      id: "op-invalid",
      name: "bad-overhead",
      wall: "shell-south",
      type: "door",
      variant: "overhead",
      offset: 100,
      width: 200,
      hinge: "left",
      swing: "in",
    };
    const invalidPlan: HousePlan = {
      ...shell,
      storeys: shell.storeys.map((storey) => ({
        ...storey,
        openings: [invalidOpening],
      })),
    };
    expect(validate(invalidPlan)).toContainEqual(
      expect.objectContaining({
        code: "OPENING_INVALID_HINGE_SWING",
        severity: "error",
        location: { opening: "bad-overhead" },
      }),
    );
  });

  it("rejects glazed on windows at the schema boundary and in validate", () => {
    const rawWindow = [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "glazed-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 120,
          glazed: true,
        },
      },
    ];
    expect(decodeOperations(rawWindow)._tag).toBe("Left");

    const failed = apply(shell, 1, [
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "glazed-window",
          wall: "shell-south",
          type: "window",
          variant: "fixed",
          offset: 100,
          width: 120,
          glazed: true,
        },
      },
    ]);
    expect(failed).toMatchObject({
      ok: false,
      error: {
        type: "invalid_input",
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "OPENING_INVALID_GLAZED",
            severity: "error",
            location: { opening: "glazed-window" },
          }),
        ]),
      },
    });

    const invalidWindow: Opening = {
      id: "op-window",
      name: "bad-window",
      wall: "shell-south",
      type: "window",
      variant: "fixed",
      offset: 100,
      width: 120,
      glazed: false,
    };
    const invalidPlan: HousePlan = {
      ...shell,
      storeys: shell.storeys.map((storey) => ({
        ...storey,
        openings: [invalidWindow],
      })),
    };
    expect(validate(invalidPlan)).toContainEqual(
      expect.objectContaining({
        code: "OPENING_INVALID_GLAZED",
        severity: "error",
        location: { opening: "bad-window" },
      }),
    );
  });

  it("renders an overhead sectional door symbol without swing arcs or sliding leaves", () => {
    const plan = applied([
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
      ...rectangle("ground", "shell", 0, 0, 600, 400),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "garage",
          wall: "shell-south",
          type: "door",
          variant: "overhead",
          offset: 100,
          width: 240,
        },
      },
    ]);
    const resolved = resolvePlan(plan);
    const [storey] = resolved.storeys;
    if (!storey) throw new Error("Expected a ground storey");

    const svg = renderSvg(resolved, storey);
    expect(svg).toContain('<g class="door-overhead">');
    expect(svg).toContain('class="door-overhead-panel"');
    expect(svg).toMatch(/class="door-overhead-track"[^>]*stroke-dasharray/);
    expect(svg).not.toContain('class="door-swing"');
    expect(svg).not.toContain('class="door-hinge"');
    expect(svg).not.toContain('class="door-sliding"');
  });
});
