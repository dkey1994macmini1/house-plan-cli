import { describe, expect, it } from "vitest";
import { apply, emptyPlan, resolvePlan } from "../src/house-plan.js";
import { renderPlanViewUpdate } from "../src/modules/comments/html-viewer.js";
import {
  compassDirectionFor,
  decodeHousePlan,
  decodeOperations,
  defaultPreviewWallHeightCm,
  type HousePlan,
  normalizeTopAzimuthDeg,
  type Operation,
  parseTopAzimuthInput,
  transformPlan,
  validate,
} from "../src/modules/plan/index.js";
import { renderSvg } from "../src/modules/render/svg-renderer.js";
import {
  buildPlan3dScene,
  type RoofShadowPanel3d,
  resolveTimezoneOffsetMinutes,
} from "../src/modules/viewer3d/index.js";
import {
  groundOperations,
  groundPlan,
  planFromOperations,
  twoStoreyPlan,
} from "./comments-fixture.js";

const applied = (
  plan: HousePlan,
  operations: readonly Operation[],
): HousePlan => {
  const result = apply(plan, plan.revision, operations);
  if ("ok" in result) throw new Error(result.error.message);
  return result;
};

const planWithSite = (
  topAzimuthDeg?: number,
  location?: Readonly<{
    lat: number;
    lon: number;
    label?: string;
    timezone?: string;
  }>,
): HousePlan => ({
  ...groundPlan(),
  site: {
    ...(topAzimuthDeg !== undefined ? { topAzimuthDeg } : {}),
    ...(location !== undefined ? { location } : {}),
  },
});

describe("plan site schema, operations and transforms", () => {
  it("parses numeric and cardinal top-azimuth inputs and normalises angles", () => {
    expect(parseTopAzimuthInput("SE")).toBe(135);
    expect(parseTopAzimuthInput("ne")).toBe(45);
    expect(parseTopAzimuthInput("0")).toBe(0);
    expect(parseTopAzimuthInput("360")).toBe(0);
    expect(parseTopAzimuthInput("270")).toBe(270);
    expect(parseTopAzimuthInput("361")).toBeUndefined();
    expect(parseTopAzimuthInput("-5")).toBeUndefined();
    expect(parseTopAzimuthInput("northwest")).toBeUndefined();
    expect(normalizeTopAzimuthDeg(-90)).toBe(270);
    expect(normalizeTopAzimuthDeg(725)).toBe(5);
    expect(compassDirectionFor(135)).toBe("SE");
    expect(compassDirectionFor(350)).toBe("N");
  });

  it("applies site orientation and location operations transactionally", () => {
    const base = emptyPlan();
    const result = applied(base, [
      { kind: "site.orientation.set", topAzimuthDeg: 135 },
      {
        kind: "site.location.set",
        lat: 52.2297,
        lon: 21.0122,
        label: "Warsaw",
        timezone: "Europe/Warsaw",
      },
    ]);
    expect(result.revision).toBe(1);
    expect(result.site).toEqual({
      topAzimuthDeg: 135,
      location: {
        lat: 52.2297,
        lon: 21.0122,
        label: "Warsaw",
        timezone: "Europe/Warsaw",
      },
    });
    expect(validate(result)).toEqual([]);
    expect(decodeHousePlan(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(
      validate(
        decodeHousePlan(
          JSON.parse(
            JSON.stringify(
              applied(base, [
                { kind: "site.orientation.set", topAzimuthDeg: 0 },
              ]),
            ),
          ),
        ),
      ),
    ).toEqual([]);
  });

  it("keeps plans without site fields backward compatible", () => {
    const plan = groundPlan();
    expect(plan.site).toBeUndefined();
    expect(decodeHousePlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
  });

  it("rejects invalid site operation inputs through the schema", () => {
    for (const payload of [
      [{ kind: "site.orientation.set", topAzimuthDeg: 360 }],
      [{ kind: "site.orientation.set", topAzimuthDeg: -10 }],
      [
        {
          kind: "site.location.set",
          lat: 91,
          lon: 19.5,
        },
      ],
      [
        {
          kind: "site.location.set",
          lat: 52,
          lon: 181,
        },
      ],
      [
        {
          kind: "site.location.set",
          lat: 52,
          lon: 19.5,
          label: "",
        },
      ],
      [
        {
          kind: "site.location.set",
          lat: 52,
          lon: 19.5,
          timezone: "Not/AZone",
        },
      ],
    ]) {
      const decoded = decodeOperations(payload);
      expect(decoded._tag).toBe("Left");
    }
  });

  it("reports invalid programmatic site values from validate", () => {
    const invalidOrientation = {
      ...emptyPlan(),
      site: { topAzimuthDeg: 400 },
    };
    expect(
      validate(invalidOrientation).map((diagnostic) => diagnostic.code),
    ).toContain("SITE_INVALID_ORIENTATION");
    const invalidLocation = {
      ...emptyPlan(),
      site: { location: { lat: 95, lon: 19.5 } },
    };
    expect(
      validate(invalidLocation).map((diagnostic) => diagnostic.code),
    ).toContain("SITE_INVALID_LOCATION");
  });

  it("rotates and reflects topAzimuthDeg coherently with transform modes", () => {
    const plan = planWithSite(30);
    const expected: Readonly<Record<string, number | undefined>> = {
      translate: 30,
      "reflect-x": 30,
      "reflect-y": 210,
      "reflect-diagonal": 300,
      "rotate-90": 300,
      "rotate-180": 210,
      "rotate-270": 120,
    };
    for (const [mode, topAzimuthDeg] of Object.entries(expected)) {
      const transformed = transformPlan(plan, plan.revision, {
        mode: mode as Parameters<typeof transformPlan>[2]["mode"],
      });
      if ("ok" in transformed) throw new Error(transformed.error.message);
      expect(transformed.site?.topAzimuthDeg, mode).toBe(topAzimuthDeg);
    }
    const withoutOrientation: HousePlan = {
      ...groundPlan(),
      site: { location: { lat: 52, lon: 19.5 } },
    };
    const rotated = transformPlan(
      withoutOrientation,
      withoutOrientation.revision,
      {
        mode: "rotate-90",
      },
    );
    if ("ok" in rotated) throw new Error(rotated.error.message);
    expect(rotated.site?.topAzimuthDeg).toBeUndefined();
    expect(rotated.site?.location).toEqual({ lat: 52, lon: 19.5 });
  });
});

const northMarker = (svg: string): string => {
  const match = svg.match(/<g class="north">([\s\S]*?)<\/g>/);
  if (!match) throw new Error("Missing north marker");
  return match[1] ?? "";
};

const northLabelPoint = (svg: string): Readonly<{ x: number; y: number }> => {
  const marker = northMarker(svg);
  const match = marker.match(
    /<text x="([^"]+)" y="([^"]+)" font-size="24" font-weight="bold"[^>]*>N<\/text>/,
  );
  if (!match) throw new Error("Missing upright N label");
  expect(match[0]).not.toContain("transform");
  return { x: Number(match[1]), y: Number(match[2]) };
};

const northTipPoint = (svg: string): Readonly<{ x: number; y: number }> => {
  const marker = northMarker(svg);
  const match = marker.match(/<polygon points="([^"]+)"/);
  if (!match) throw new Error("Missing north arrow polygon");
  const [x = "", y = ""] = String(match[1]).split(" ")[0]?.split(",") ?? [];
  return { x: Number(x), y: Number(y) };
};

const expectPoint = (
  actual: Readonly<{ x: number; y: number }>,
  expected: Readonly<{ x: number; y: number }>,
): void => {
  expect(actual.x).toBeCloseTo(expected.x, 2);
  expect(actual.y).toBeCloseTo(expected.y, 2);
};

describe("2D SVG north arrow rotation", () => {
  const render = (topAzimuthDeg?: number, interactive = true): string => {
    const plan = planWithSite(topAzimuthDeg);
    const storey = plan.storeys[0];
    if (!storey) throw new Error("Missing storey");
    return renderSvg(plan, storey, "presentation", "axis", { interactive });
  };

  it("keeps the default arrow identical and rotates it by -topAzimuthDeg around its pivot", () => {
    const base = northLabelPoint(render(0));
    const pivot = { x: base.x, y: base.y + 35 };
    const baseTip = northTipPoint(render(0));
    expectPoint(baseTip, { x: pivot.x, y: pivot.y - 20 });

    const expectations: readonly Readonly<{
      top: number;
      label: Readonly<{ x: number; y: number }>;
      tip: Readonly<{ x: number; y: number }>;
    }>[] = [
      {
        top: 90,
        label: { x: pivot.x - 35, y: pivot.y },
        tip: { x: pivot.x - 20, y: pivot.y },
      },
      {
        top: 135,
        label: {
          x: pivot.x - 35 * Math.SQRT1_2,
          y: pivot.y + 35 * Math.SQRT1_2,
        },
        tip: {
          x: pivot.x - 20 * Math.SQRT1_2,
          y: pivot.y + 20 * Math.SQRT1_2,
        },
      },
      {
        top: 180,
        label: { x: pivot.x, y: pivot.y + 35 },
        tip: { x: pivot.x, y: pivot.y + 20 },
      },
      {
        top: 270,
        label: { x: pivot.x + 35, y: pivot.y },
        tip: { x: pivot.x + 20, y: pivot.y },
      },
    ];
    for (const expectation of expectations) {
      const svg = render(expectation.top);
      expectPoint(northLabelPoint(svg), expectation.label);
      expectPoint(northTipPoint(svg), expectation.tip);
      expect(svg).not.toContain("+Y (przyjęte)");
      expect(svg).not.toContain("Góra:");
    }
  });

  it("shows the static orientation caption only when topAzimuthDeg is explicit", () => {
    const unset = render(undefined, false);
    expect(unset).toContain("+Y (przyjęte)");
    expect(unset).not.toContain("Góra:");

    const explicit = render(135, false);
    expect(explicit).toContain("Góra: SE (135°)");
    expect(explicit).not.toContain("+Y (przyjęte)");

    const north = render(0, false);
    expect(north).toContain("Góra: N (0°)");
  });
});

describe("3D scene site metadata and roof shadow footprint", () => {
  const panelsCoverPlanPoint = (
    panels: readonly RoofShadowPanel3d[],
    point: Readonly<{ x: number; y: number }>,
  ): boolean =>
    panels.some(
      (panel) =>
        point.x >= panel.x &&
        point.x <= panel.x + panel.width &&
        point.y >= -(panel.z + panel.depth) &&
        point.y <= -panel.z,
    );

  const expectFullCoverage = (
    panels: readonly RoofShadowPanel3d[],
    bounds: Readonly<{ x: number; y: number; width: number; height: number }>,
  ): void => {
    for (let dx = 5; dx < bounds.width; dx += 10) {
      for (let dy = 5; dy < bounds.height; dy += 10) {
        const point = { x: bounds.x + dx, y: bounds.y + dy };
        expect(
          panelsCoverPlanPoint(panels, point),
          `uncovered point (${point.x}, ${point.y})`,
        ).toBe(true);
      }
    }
  };

  it("exposes default Central Poland location and north-up orientation when unset", () => {
    const scene = buildPlan3dScene(resolvePlan(groundPlan()));
    expect(scene.siteOrientation).toEqual({
      topAzimuthDeg: 0,
      isExplicit: false,
    });
    expect(scene.siteLocation).toEqual({
      lat: 52,
      lon: 19.5,
      label: null,
      timezone: "Europe/Warsaw",
      isDefault: true,
    });
    for (const storey of scene.storeys) {
      expect(storey.roofShadow.length).toBeGreaterThan(0);
      expect(
        storey.roofShadow.every(
          (panel) =>
            panel.width > 0 &&
            panel.depth > 0 &&
            Number.isFinite(panel.y) &&
            panel.y === defaultPreviewWallHeightCm,
        ),
      ).toBe(true);
    }
  });

  it("closes roof-shadow panels over stair voids and full-height openings", () => {
    const plan = planFromOperations([
      ...groundOperations(),
      {
        kind: "opening.upsert",
        level: "ground",
        entity: {
          name: "full-height",
          wall: "floor-north",
          type: "door",
          variant: "single",
          offset: 200,
          width: 100,
          heightCm: defaultPreviewWallHeightCm,
          hinge: "left",
          swing: "in",
        },
      },
    ]);
    const ground = buildPlan3dScene(resolvePlan(plan)).storeys.find(
      (storey) => storey.levelName === "ground",
    );
    if (ground === undefined) throw new Error("Expected ground storey");
    const fullHeightOpening = { x: 200, y: 390, width: 100, height: 20 };
    expectFullCoverage(ground.roofShadow, fullHeightOpening);
    expect(
      ground.roofShadow.some((panel) =>
        panelsCoverPlanPoint([panel], { x: 250, y: 400 }),
      ),
    ).toBe(true);

    const upper = buildPlan3dScene(resolvePlan(twoStoreyPlan())).storeys.find(
      (storey) => storey.levelName === "upper",
    );
    if (upper === undefined) throw new Error("Expected upper storey");
    expect(upper.hasVoids).toBe(true);
    expectFullCoverage(upper.roofShadow, {
      x: 480,
      y: 40,
      width: 90,
      height: 260,
    });
  });

  it("keeps roof-shadow panels at wall height when a tall object exceeds it", () => {
    const plan = planFromOperations([
      ...groundOperations(),
      {
        kind: "object.upsert",
        level: "ground",
        entity: {
          name: "tall-shelf",
          label: "Tall shelf",
          center: { x: 300, y: 200 },
          width: 60,
          depth: 40,
          height: 420,
          rotation: 0,
        },
      },
    ]);
    const ground = buildPlan3dScene(resolvePlan(plan)).storeys[0];
    if (ground === undefined) throw new Error("Expected ground storey");
    expect(ground.framing.max.y).toBeGreaterThan(defaultPreviewWallHeightCm);
    expect(
      ground.roofShadow.every(
        (panel) => panel.y === defaultPreviewWallHeightCm,
      ),
    ).toBe(true);
  });

  it("leaves timezone unset for custom locations without one", () => {
    const plan = planWithSite(undefined, { lat: 40.7, lon: -74 });
    const scene = buildPlan3dScene(resolvePlan(plan));
    expect(scene.siteLocation).toEqual({
      lat: 40.7,
      lon: -74,
      label: null,
      timezone: null,
      isDefault: false,
    });
    expect(
      resolveTimezoneOffsetMinutes(scene.siteLocation.timezone, "2025-06-21", {
        lon: scene.siteLocation.lon,
        isDefault: scene.siteLocation.isDefault,
      }),
    ).toBe(-300);
  });

  it("includes site metadata in live plan view updates", () => {
    const plan = planWithSite(270, {
      lat: 10,
      lon: 20,
      label: "Test site",
      timezone: "Europe/Warsaw",
    });
    const update = renderPlanViewUpdate(plan);
    expect(update.scene3d.siteOrientation).toEqual({
      topAzimuthDeg: 270,
      isExplicit: true,
    });
    expect(update.scene3d.siteLocation).toEqual({
      lat: 10,
      lon: 20,
      label: "Test site",
      timezone: "Europe/Warsaw",
      isDefault: false,
    });
  });

  it("exposes explicit orientation and location on the 3D scene", () => {
    const plan = planWithSite(135, {
      lat: 40.7,
      lon: -74.0,
      label: "NYC",
      timezone: "America/New_York",
    });
    const scene = buildPlan3dScene(resolvePlan(plan));
    expect(scene.siteOrientation).toEqual({
      topAzimuthDeg: 135,
      isExplicit: true,
    });
    expect(scene.siteLocation).toEqual({
      lat: 40.7,
      lon: -74.0,
      label: "NYC",
      timezone: "America/New_York",
      isDefault: false,
    });
  });
});
