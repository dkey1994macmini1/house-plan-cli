import { describe, expect, it } from "vitest";
import { apply, emptyPlan, resolvePlan } from "../src/house-plan.js";
import type { Operation, ResolvedPlan } from "../src/modules/plan/index.js";
import {
  type AxisAlignedBox3d,
  buildPlan3dScene,
  type DoorLeaf3d,
  leafGeometryForStyle,
  type OpeningStyle,
  openingStyleColors,
  openingStyleDarkColors,
  openingStyleSurfaceColors,
  openingStyleSurfaceColorsFor,
  openingStyleSurfaceRoughness,
  openingStyles,
  patioDoorCompositionForStyle,
  type Storey3dScene,
  type Window3d,
  windowGeometryForStyle,
} from "../src/modules/viewer3d/index.js";

const appliedPlan = (operations: readonly Operation[]): ResolvedPlan => {
  const result = apply(emptyPlan(), 0, operations);
  if ("ok" in result) throw new Error(result.error.message);
  return resolvePlan(result);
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

const farmhousePlan = (): ResolvedPlan =>
  appliedPlan([
    {
      kind: "level.upsert",
      name: "ground",
      elevationCm: 0,
      order: 0,
      wallHeightCm: 320,
    },
    ...rectangleOperations("ground", 0, 0, 800, 600),
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "tall-window",
        wall: "shell-south",
        type: "window",
        variant: "casement",
        offset: 100,
        width: 300,
        heightCm: 220,
        sillHeightCm: 70,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "short-window",
        wall: "shell-north",
        type: "window",
        variant: "fixed",
        offset: 100,
        width: 140,
        heightCm: 120,
        sillHeightCm: 90,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "tiny-window",
        wall: "shell-north",
        type: "window",
        variant: "fixed",
        offset: 320,
        width: 40,
        heightCm: 40,
        sillHeightCm: 100,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "glazed-single",
        wall: "shell-east",
        type: "door",
        variant: "single",
        offset: 60,
        width: 100,
        hinge: "left",
        swing: "in",
        glazed: true,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "glazed-slider",
        wall: "shell-east",
        type: "door",
        variant: "sliding",
        offset: 260,
        width: 140,
        glazed: true,
      },
    },
    {
      kind: "wall.upsert",
      level: "ground",
      entity: {
        name: "interior-partition",
        a: { x: 400, y: 0 },
        b: { x: 400, y: 600 },
        thickness: 12,
        kind: "interior",
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "solid-interior",
        wall: "interior-partition",
        type: "door",
        variant: "single",
        offset: 240,
        width: 90,
        hinge: "left",
        swing: "in",
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "solid-single",
        wall: "shell-west",
        type: "door",
        variant: "single",
        offset: 100,
        width: 100,
        hinge: "right",
        swing: "in",
      },
    },
  ]);

const storey = (): Storey3dScene => {
  const scene = buildPlan3dScene(farmhousePlan());
  const ground = scene.storeys.find(
    (candidate) => candidate.levelName === "ground",
  );
  if (!ground) throw new Error("Missing ground storey");
  return ground;
};

const windowByName = (source: Storey3dScene, name: string) => {
  const window = source.windows.find((candidate) => candidate.name === name);
  if (!window) throw new Error(`Missing window '${name}'`);
  return window;
};

const doorByName = (source: Storey3dScene, name: string) => {
  const door = source.doors.find((candidate) => candidate.name === name);
  if (!door) throw new Error(`Missing door '${name}'`);
  return door;
};

const styledWindowFor = (
  window: Window3d,
  style: OpeningStyle,
): ReturnType<typeof windowGeometryForStyle> =>
  windowGeometryForStyle(
    {
      openingBounds: window.openingBounds,
      widthAxis: window.widthAxis,
      widthCm: window.widthCm,
      heightCm: window.heightCm,
      mullionCue: window.mullionCue,
    },
    style,
  );

const styledOpenLeafFor = (leaf: DoorLeaf3d, style: OpeningStyle) =>
  leafGeometryForStyle(
    {
      kind: leaf.kind,
      glazed: leaf.glazed,
      bounds: leaf.bounds,
      widthAxis: leaf.widthAxis,
      latchSide: leaf.latchSide,
    },
    style,
  );

const styledClosedLeafFor = (
  leaf: DoorLeaf3d,
  style: OpeningStyle,
  options: Readonly<{ isExterior?: boolean }> = {},
) =>
  leafGeometryForStyle(
    {
      kind: leaf.kind,
      glazed: leaf.glazed,
      bounds: leaf.closed.bounds,
      widthAxis: leaf.closed.widthAxis,
      latchSide: leaf.closed.latchSide,
      ...(options.isExterior === undefined
        ? {}
        : { isExterior: options.isExterior }),
    },
    style,
  );

const horizontalExtents = (box: AxisAlignedBox3d) => ({
  x: box.max.x - box.min.x,
  z: box.max.z - box.min.z,
});

const horizontalMinorExtent = (box: AxisAlignedBox3d): number => {
  const extents = horizontalExtents(box);
  return Math.min(extents.x, extents.z);
};

const horizontalMajorExtent = (box: AxisAlignedBox3d): number => {
  const extents = horizontalExtents(box);
  return Math.max(extents.x, extents.z);
};

const verticalExtent = (box: AxisAlignedBox3d): number => box.max.y - box.min.y;

const sortedCentersAlong = (
  boxes: readonly AxisAlignedBox3d[],
  axis: "x" | "z",
): readonly number[] =>
  boxes
    .map((box) =>
      axis === "x" ? (box.min.x + box.max.x) / 2 : (box.min.z + box.max.z) / 2,
    )
    .toSorted((left, right) => left - right);

const extentAlong = (box: AxisAlignedBox3d, axis: "x" | "y" | "z"): number =>
  box.max[axis] - box.min[axis];

const centerAlong = (box: AxisAlignedBox3d, axis: "x" | "y" | "z"): number =>
  (box.min[axis] + box.max[axis]) / 2;

const intervalsOverlapOrTouch = (
  leftMin: number,
  leftMax: number,
  rightMin: number,
  rightMax: number,
): boolean => leftMin <= rightMax + 1e-6 && rightMin <= leftMax + 1e-6;

const widthAxisOf = (bounds: AxisAlignedBox3d): "x" | "z" => {
  const extents = horizontalExtents(bounds);
  return extents.x > extents.z ? "x" : "z";
};

const thicknessAxisOf = (bounds: AxisAlignedBox3d): "x" | "z" =>
  widthAxisOf(bounds) === "x" ? "z" : "x";

const glazedLatchStiles = (
  geometry: Readonly<{
    bounds: AxisAlignedBox3d;
    frame: readonly AxisAlignedBox3d[];
  }>,
): readonly AxisAlignedBox3d[] => {
  const widthAxis = widthAxisOf(geometry.bounds);
  const thicknessAxis = thicknessAxisOf(geometry.bounds);
  const leafHeight = verticalExtent(geometry.bounds);
  const leafThickness = extentAlong(geometry.bounds, thicknessAxis);
  return geometry.frame.filter(
    (member) =>
      Math.abs(extentAlong(member, thicknessAxis) - leafThickness) < 0.01 &&
      extentAlong(member, widthAxis) <= 8 &&
      verticalExtent(member) > leafHeight * 0.8,
  );
};

const expectHardwareOnLatchStiles = (
  geometry: Readonly<{
    bounds: AxisAlignedBox3d;
    frame: readonly AxisAlignedBox3d[];
    hardware: readonly AxisAlignedBox3d[];
  }>,
): void => {
  expect(geometry.hardware).toHaveLength(2);
  const stiles = glazedLatchStiles(geometry);
  expect(stiles).toHaveLength(2);
  const widthAxis = widthAxisOf(geometry.bounds);
  const thicknessAxis = thicknessAxisOf(geometry.bounds);
  for (const hardware of geometry.hardware) {
    const mountedStile = stiles.find((stile) => {
      const overlapsWidth = intervalsOverlapOrTouch(
        hardware.min[widthAxis],
        hardware.max[widthAxis],
        stile.min[widthAxis],
        stile.max[widthAxis],
      );
      const overlapsHeight = intervalsOverlapOrTouch(
        hardware.min.y,
        hardware.max.y,
        stile.min.y,
        stile.max.y,
      );
      const touchesFace = intervalsOverlapOrTouch(
        hardware.min[thicknessAxis],
        hardware.max[thicknessAxis],
        stile.min[thicknessAxis],
        stile.max[thicknessAxis],
      );
      const overlapsWidthPositively =
        Math.min(hardware.max[widthAxis], stile.max[widthAxis]) -
          Math.max(hardware.min[widthAxis], stile.min[widthAxis]) >
        0;
      const overlapsHeightPositively =
        Math.min(hardware.max.y, stile.max.y) -
          Math.max(hardware.min.y, stile.min.y) >
        0;
      return (
        overlapsWidth &&
        overlapsHeight &&
        touchesFace &&
        overlapsWidthPositively &&
        overlapsHeightPositively
      );
    });
    expect(mountedStile).toBeDefined();
    if (!mountedStile) continue;
    expect(centerAlong(hardware, widthAxis)).toBeCloseTo(
      centerAlong(mountedStile, widthAxis),
      5,
    );
  }
};

const latchSideFor = (
  geometry: Readonly<{
    bounds: AxisAlignedBox3d;
    hardware: readonly AxisAlignedBox3d[];
  }>,
  hinge: { x: number; z: number },
  latchEnd: { x: number; z: number },
): void => {
  const axis = widthAxisOf(geometry.bounds);
  const midpoint = centerAlong(geometry.bounds, axis);
  const hingeCoordinate = hinge[axis];
  const latchCoordinate = latchEnd[axis];
  const latchSign = Math.sign(latchCoordinate - midpoint);
  expect(latchSign).not.toBe(0);
  expect(Math.sign(hingeCoordinate - midpoint)).toBe(-latchSign);
  expect(geometry.hardware.length).toBeGreaterThan(0);
  for (const hardware of geometry.hardware) {
    const hardwareCenter = centerAlong(hardware, axis);
    expect(Math.sign(hardwareCenter - midpoint)).toBe(latchSign);
    expect(Math.abs(hardwareCenter - latchCoordinate)).toBeLessThan(
      Math.abs(hardwareCenter - hingeCoordinate),
    );
  }
};

const styleIdsWithFixedHardware: readonly OpeningStyle[] = [
  "farmhouse",
  "japandi",
  "modern-barn",
  "mid-century",
];

describe("3D opening styles — original default", () => {
  it("keeps the original warm light wood minimal look with no decorative muntins, transoms or hardware", () => {
    const ground = storey();
    const tall = windowByName(ground, "tall-window");
    const tallStyled = styledWindowFor(tall, "original");
    expect(tallStyled.transoms).toEqual([]);
    expect(tallStyled.muntins).toEqual([]);
    expect(tallStyled.frame).toEqual(tall.frame);
    expect(tallStyled.pane).toEqual(tall.pane);
    expect(tallStyled.mullions).toEqual(tall.mullions);
    expect(tallStyled.mullions).toHaveLength(1);
    expect(
      horizontalMinorExtent(tallStyled.mullions[0] ?? tall.pane),
    ).toBeCloseTo(3, 1);

    const short = windowByName(ground, "short-window");
    const shortStyled = styledWindowFor(short, "original");
    expect(shortStyled.mullions).toEqual([]);
    expect(shortStyled.transoms).toEqual([]);
    expect(shortStyled.muntins).toEqual([]);

    const tiny = windowByName(ground, "tiny-window");
    const tinyStyled = styledWindowFor(tiny, "original");
    expect(tinyStyled.mullions).toEqual([]);
    expect(tinyStyled.muntins).toEqual([]);
    expect(tinyStyled.transoms).toEqual([]);

    const glazed = doorByName(ground, "glazed-single").leaves[0];
    if (!glazed) throw new Error("Expected a glazed door leaf");
    const glazedOpen = styledOpenLeafFor(glazed, "original");
    expect(glazedOpen.frame).toEqual(glazed.frame);
    expect(glazedOpen.glass).toEqual(glazed.glass);
    expect(glazedOpen.hardware).toEqual([]);
    expect(glazedOpen.panels).toEqual([]);
    expect(glazedOpen.frame).toHaveLength(4);
    const glazedClosed = styledClosedLeafFor(glazed, "original");
    expect(glazedClosed.frame).toEqual(glazed.closed.frame);
    expect(glazedClosed.glass).toEqual(glazed.closed.glass);
    expect(glazedClosed.hardware).toEqual([]);

    const solid = doorByName(ground, "solid-single").leaves[0];
    if (!solid) throw new Error("Expected a solid door leaf");
    expect(solid.frame).toEqual([]);
    expect(solid.panels).toEqual([]);
    expect(solid.glass).toEqual([]);
    const solidStyled = styledClosedLeafFor(solid, "original");
    expect(solidStyled).toEqual({
      panels: [],
      frame: [],
      glass: [],
      hardware: [],
    });
  });
});

describe("3D opening styles — popular current styles", () => {
  it("gives farmhouse tall windows a thick transom bar, aligned muntins and heavy bay mullions", () => {
    const ground = storey();
    const window = windowByName(ground, "tall-window");
    const styled = styledWindowFor(window, "farmhouse");
    expect(styled.transoms).toHaveLength(1);
    const transom = styled.transoms[0];
    if (!transom) throw new Error("Expected a farmhouse transom bar");
    const transomHeight = verticalExtent(transom);
    expect(transomHeight).toBeGreaterThanOrEqual(7);
    expect(transomHeight).toBeLessThanOrEqual(9);
    const transomCenterRatio =
      ((transom.min.y + transom.max.y) / 2 - window.sillHeightCm) /
      window.heightCm;
    expect(transomCenterRatio).toBeGreaterThan(0.74);
    expect(transomCenterRatio).toBeLessThan(0.8);

    const frameDepth = horizontalMinorExtent(styled.frame[0] ?? transom);
    expect(horizontalMinorExtent(transom)).toBeCloseTo(frameDepth, 1);

    const verticalMuntins = styled.muntins.filter(
      (member) =>
        horizontalMajorExtent(member) <= 3 && verticalExtent(member) > 20,
    );
    const horizontalMuntins = styled.muntins.filter(
      (member) => verticalExtent(member) <= 3,
    );
    expect(verticalMuntins.length).toBeGreaterThan(0);
    expect(horizontalMuntins.length).toBeGreaterThan(0);
    for (const member of styled.muntins) {
      const thickness = Math.min(
        horizontalMinorExtent(member),
        verticalExtent(member),
      );
      expect(thickness).toBeLessThanOrEqual(2.6);
      expect(transomHeight).toBeGreaterThan(thickness * 2);
    }
    for (const horizontal of horizontalMuntins)
      expect(horizontal.max.y).toBeLessThanOrEqual(transom.min.y);
    const lowerMuntins = verticalMuntins.filter(
      (member) => member.max.y <= transom.min.y,
    );
    const upperMuntins = verticalMuntins.filter(
      (member) => member.min.y >= transom.max.y,
    );
    expect(lowerMuntins.length).toBeGreaterThan(0);
    expect(upperMuntins.length).toBe(lowerMuntins.length);
    expect(sortedCentersAlong(upperMuntins, "x")).toEqual(
      sortedCentersAlong(lowerMuntins, "x"),
    );

    expect(styled.mullions).toHaveLength(2);
    const muntinWidth = Math.max(
      ...styled.muntins.map((member) => horizontalMinorExtent(member)),
    );
    for (const mullion of styled.mullions) {
      expect(horizontalMinorExtent(mullion)).toBeGreaterThanOrEqual(6.9);
      expect(horizontalMinorExtent(mullion)).toBeLessThanOrEqual(7.2);
      expect(horizontalMinorExtent(mullion)).toBeGreaterThan(muntinWidth);
      expect(mullion.min.y).toBe(window.sillHeightCm + 4);
      expect(mullion.max.y).toBe(window.topHeightCm - 4);
    }
  });

  it("keeps short and tiny farmhouse windows uncluttered", () => {
    const ground = storey();
    const short = styledWindowFor(
      windowByName(ground, "short-window"),
      "farmhouse",
    );
    expect(short.transoms).toEqual([]);
    expect(short.mullions).toHaveLength(1);
    expect(short.muntins.length).toBeGreaterThan(0);

    const tiny = styledWindowFor(
      windowByName(ground, "tiny-window"),
      "farmhouse",
    );
    expect(tiny.transoms).toEqual([]);
    expect(tiny.muntins).toEqual([]);
    expect(tiny.mullions).toEqual([]);
  });

  it("derives distinct geometry and fixed colours for all five popular styles", () => {
    const ground = storey();
    const tall = windowByName(ground, "tall-window");

    const farmhouse = styledWindowFor(tall, "farmhouse");
    const midCentury = styledWindowFor(tall, "mid-century");
    const japandi = styledWindowFor(tall, "japandi");
    const modernBarn = styledWindowFor(tall, "modern-barn");

    expect(farmhouse.transoms).toHaveLength(1);
    const farmhouseTransom = farmhouse.transoms[0];
    if (!farmhouseTransom) throw new Error("Expected a farmhouse transom bar");
    expect(verticalExtent(farmhouseTransom)).toBeCloseTo(8.5, 0);
    expect(farmhouse.muntins.length).toBeGreaterThan(0);
    expect(
      farmhouse.muntins.some(
        (member) => member.max.y <= farmhouseTransom.min.y,
      ),
    ).toBe(true);

    expect(midCentury.transoms).toHaveLength(1);
    const midTransom = midCentury.transoms[0];
    if (!midTransom)
      throw new Error("Expected a mid-century clerestory transom");
    expect(verticalExtent(midTransom)).toBeCloseTo(6, 0);
    const midRatio =
      ((midTransom.min.y + midTransom.max.y) / 2 - tall.sillHeightCm) /
      tall.heightCm;
    expect(midRatio).toBeGreaterThan(0.78);
    expect(midRatio).toBeLessThan(0.82);
    expect(midCentury.muntins).toEqual([]);

    for (const styled of [japandi, modernBarn]) {
      expect(styled.transoms).toEqual([]);
      expect(styled.muntins).toEqual([]);
      expect(styled.mullions).toHaveLength(2);
    }
    const japandiSillDepth = horizontalMinorExtent(
      japandi.frame[1] ?? tall.pane,
    );
    const japandiHeadDepth = horizontalMinorExtent(
      japandi.frame[0] ?? tall.pane,
    );
    expect(japandiSillDepth).toBeGreaterThan(japandiHeadDepth + 6);

    const farmhouseFrameFace = verticalExtent(farmhouse.frame[0] ?? tall.pane);
    expect(farmhouseFrameFace).toBeCloseTo(4, 1);
    const midCenturyFrameFace = verticalExtent(
      midCentury.frame[0] ?? tall.pane,
    );
    expect(midCenturyFrameFace).toBeCloseTo(4.5, 1);
    const japandiFrameFace = verticalExtent(japandi.frame[0] ?? tall.pane);
    expect(japandiFrameFace).toBeCloseTo(3.5, 1);
    const modernBarnFrameFace = verticalExtent(
      modernBarn.frame[0] ?? tall.pane,
    );
    expect(modernBarnFrameFace).toBeCloseTo(3.5, 1);

    expect(openingStyles).toEqual([
      "original",
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ]);
    expect(openingStyleColors.farmhouse.windowFrame).toBe(0xf2ede3);
    expect(openingStyleColors.farmhouse.doorGlazedFrame).toBe(0xf2ede3);
    expect(openingStyleColors.farmhouse.doorSolidFrame).toBe(0xf2ede3);
    expect(openingStyleColors.farmhouse.doorPanel).toBe(0xe8e1d3);
    expect(openingStyleColors.farmhouse.doorExteriorFrame).toBe(0xc5a47e);
    expect(openingStyleColors.farmhouse.doorExteriorPanel).toBe(0xc5a47e);
    expect(openingStyleColors.farmhouse.hardware).toBe(0x3b342c);
    expect(openingStyleDarkColors.farmhouse.windowFrame).toBe(0xdcd6ca);
    expect(openingStyleDarkColors.farmhouse.doorPanel).toBe(0xcfc8ba);
    expect(openingStyleDarkColors.farmhouse.doorExteriorFrame).toBe(0x9a7d5c);
    expect(openingStyleColors.japandi.windowFrame).toBe(0xd6be9b);
    expect(openingStyleColors["modern-barn"].windowFrame).toBe(0x2a2e33);
    expect(openingStyleColors["mid-century"].windowFrame).toBe(0x9b5b36);
  });

  it("defines cohesive natural architectural surface palettes for every non-original style", () => {
    expect(openingStyleSurfaceColorsFor("farmhouse", "light")).toEqual(
      openingStyleSurfaceColors.farmhouse.light,
    );
    expect(openingStyleSurfaceColorsFor("farmhouse", "dark")).toEqual(
      openingStyleSurfaceColors.farmhouse.dark,
    );
    expect(openingStyleSurfaceColors.farmhouse.light).toEqual({
      wall: 0xf6f2ea,
      wallTop: 0xeae3d6,
      timberFloor: 0xd8be9a,
      stoneTile: 0xe5dec9,
      plinth: 0xc7bca8,
    });
    expect(openingStyleSurfaceColors.farmhouse.dark).toEqual({
      wall: 0x35322d,
      wallTop: 0x423e37,
      timberFloor: 0x6e5b46,
      stoneTile: 0x555046,
      plinth: 0x45413a,
    });
    expect(openingStyleSurfaceColors["modern-barn"].light).toEqual({
      wall: 0xeae8e3,
      wallTop: 0xd6d4ce,
      timberFloor: 0xb9a389,
      stoneTile: 0xc9ccc8,
      plinth: 0x6d7175,
    });
    expect(openingStyleSurfaceColors["modern-barn"].dark).toEqual({
      wall: 0x2e3033,
      wallTop: 0x3c3f43,
      timberFloor: 0x5c4f42,
      stoneTile: 0x45484b,
      plinth: 0x34373b,
    });
    expect(openingStyleSurfaceColors.japandi.light).toEqual({
      wall: 0xede5d7,
      wallTop: 0xdfd5c3,
      timberFloor: 0xdec9a8,
      stoneTile: 0xdbd3c5,
      plinth: 0xc4b8a5,
    });
    expect(openingStyleSurfaceColors.japandi.dark).toEqual({
      wall: 0x34302a,
      wallTop: 0x423c34,
      timberFloor: 0x73644e,
      stoneTile: 0x4f4b43,
      plinth: 0x443f38,
    });
    expect(openingStyleSurfaceColors["mid-century"].light).toEqual({
      wall: 0xf4efe6,
      wallTop: 0xe3dacb,
      timberFloor: 0xb8845a,
      stoneTile: 0xdfc8af,
      plinth: 0xc6b49d,
    });
    expect(openingStyleSurfaceColors["mid-century"].dark).toEqual({
      wall: 0x322f2b,
      wallTop: 0x403a33,
      timberFloor: 0x5f432e,
      stoneTile: 0x594a3d,
      plinth: 0x473f36,
    });
    expect(Object.keys(openingStyleSurfaceColors)).toEqual([
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ]);
    for (const style of [
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ] as const) {
      const roughness = openingStyleSurfaceRoughness[style];
      for (const value of Object.values(roughness)) {
        expect(value).toBeGreaterThan(0.4);
        expect(value).toBeLessThanOrEqual(1);
      }
      expect(roughness.timberFloor).not.toBe(0.89);
      expect(roughness.wall).not.toBe(0.89);
    }
  });

  it("gives glazed doors style-accurate transoms, French grids and stile-flush hardware", () => {
    const ground = storey();
    for (const name of ["glazed-single", "glazed-slider"]) {
      const door = doorByName(ground, name);
      expect(door.glazed).toBe(true);
      for (const leaf of door.leaves) {
        for (const style of styleIdsWithFixedHardware) {
          const closed = styledClosedLeafFor(leaf, style);
          expect(closed.glass, `${name} ${style}`).toHaveLength(1);
          expect(closed.panels, `${name} ${style}`).toEqual([]);
          expectHardwareOnLatchStiles({
            bounds: leaf.closed.bounds,
            frame: closed.frame,
            hardware: closed.hardware,
          });
          if (style === "farmhouse") {
            const transom = closed.frame.find(
              (member) =>
                verticalExtent(member) >= 7 &&
                verticalExtent(member) < 20 &&
                horizontalMajorExtent(member) >=
                  horizontalMajorExtent(leaf.closed.bounds) * 0.7,
            );
            expect(transom, `${name} ${style} transom`).toBeDefined();
            const bottomRail = closed.frame.find(
              (member) =>
                verticalExtent(member) >= 18 &&
                verticalExtent(member) <= 21 &&
                horizontalMajorExtent(member) >=
                  horizontalMajorExtent(leaf.closed.bounds) * 0.8,
            );
            expect(bottomRail, `${name} ${style} bottom rail`).toBeDefined();
            const thinMuntins = closed.frame.filter(
              (member) =>
                horizontalMinorExtent(member) < leaf.thicknessCm - 0.5,
            );
            expect(
              thinMuntins.length,
              `${name} ${style} muntins`,
            ).toBeGreaterThan(0);
          } else {
            expect(closed.frame, `${name} ${style}`).toHaveLength(4);
          }
        }
        const original = styledClosedLeafFor(leaf, "original");
        expect(original.frame).toHaveLength(4);
        expect(original.hardware).toEqual([]);
      }
    }
  });

  it("styles solid doors as oak Craftsman 6-lite exterior and cream 3-panel Shaker interior", () => {
    const ground = storey();
    const exterior = doorByName(ground, "solid-single");
    const interior = doorByName(ground, "solid-interior");
    expect(exterior.exteriorSegmentId).not.toBeNull();
    expect(interior.exteriorSegmentId).toBeNull();
    const exteriorLeaf = exterior.leaves[0];
    const interiorLeaf = interior.leaves[0];
    if (!exteriorLeaf || !interiorLeaf)
      throw new Error("Expected solid door leaves");
    const exteriorBounds = exteriorLeaf.closed.bounds;
    const exteriorStyled = styledClosedLeafFor(exteriorLeaf, "farmhouse", {
      isExterior: true,
    });
    expect(exteriorStyled.glass).toHaveLength(6);
    expect(exteriorStyled.panels).toHaveLength(1);
    expect(exteriorStyled.frame.length).toBeGreaterThan(5);
    expect(exteriorStyled.hardware).toHaveLength(2);
    const exteriorPanel = exteriorStyled.panels[0];
    if (!exteriorPanel) throw new Error("Expected a lower entry panel");
    for (const lite of exteriorStyled.glass) {
      expect(lite.min.y).toBeGreaterThan(exteriorPanel.max.y);
      expect(lite.min.y).toBeGreaterThan(exteriorBounds.min.y);
      expect(lite.max.y).toBeLessThan(exteriorBounds.max.y);
    }
    const liteColumns = new Set(
      exteriorStyled.glass.map((lite) =>
        centerAlong(lite, widthAxisOf(exteriorBounds)).toFixed(1),
      ),
    );
    const liteRows = new Set(
      exteriorStyled.glass.map((lite) => centerAlong(lite, "y").toFixed(1)),
    );
    expect(liteColumns.size).toBe(2);
    expect(liteRows.size).toBe(3);
    expect(exteriorStyled.glass[0]?.min.y ?? 0).toBeGreaterThan(
      exteriorBounds.min.y + verticalExtent(exteriorBounds) * 0.35,
    );
    expect(
      (exteriorStyled.glass[0]?.max.y ?? 0) -
        (exteriorStyled.glass[0]?.min.y ?? 0),
    ).toBeLessThan(verticalExtent(exteriorBounds) * 0.25);

    const interiorBounds = interiorLeaf.closed.bounds;
    const interiorStyled = styledClosedLeafFor(interiorLeaf, "farmhouse", {
      isExterior: false,
    });
    expect(interiorStyled.panels).toHaveLength(3);
    expect(interiorStyled.frame).toHaveLength(6);
    expect(interiorStyled.glass).toEqual([]);
    expect(interiorStyled.hardware).toHaveLength(2);
    const stackedPanels = [...interiorStyled.panels].toSorted(
      (left, right) => left.min.y - right.min.y,
    );
    const interiorAxis = widthAxisOf(interiorBounds);
    for (const [index, panel] of stackedPanels.entries()) {
      const previous = stackedPanels[index - 1];
      if (previous) expect(panel.min.y).toBeGreaterThan(previous.max.y);
      expect(panel.min[interiorAxis]).toBeGreaterThanOrEqual(
        interiorBounds.min[interiorAxis],
      );
      expect(panel.max[interiorAxis]).toBeLessThanOrEqual(
        interiorBounds.max[interiorAxis],
      );
    }

    for (const style of ["japandi", "modern-barn"] as const) {
      const styled = styledClosedLeafFor(exteriorLeaf, style);
      expect(styled.panels, style).toEqual([]);
      expect(styled.frame, style).toEqual([]);
      expect(styled.glass, style).toEqual([]);
      expect(styled.hardware, style).toHaveLength(2);
      const widthAxis = widthAxisOf(exteriorBounds);
      for (const hardware of styled.hardware) {
        const width = extentAlong(hardware, widthAxis);
        const height = verticalExtent(hardware);
        if (style === "modern-barn") {
          expect(height).toBeGreaterThan(width * 4);
          expect(height).toBeGreaterThan(30);
        } else {
          expect(width).toBeLessThanOrEqual(8);
          expect(height).toBeLessThan(width);
        }
      }
    }

    const midCentury = styledClosedLeafFor(exteriorLeaf, "mid-century");
    expect(midCentury.glass).toHaveLength(3);
    expect(midCentury.frame.length).toBeGreaterThan(4);
    expect(midCentury.hardware).toHaveLength(2);
    const lites = [...midCentury.glass].toSorted(
      (left, right) => left.min.y - right.min.y,
    );
    for (const [index, lite] of lites.entries()) {
      const previous = lites[index - 1];
      if (previous) expect(lite.min.y).toBeGreaterThan(previous.max.y);
      expect(lite.min.x).toBeGreaterThanOrEqual(exteriorBounds.min.x);
      expect(lite.max.x).toBeLessThanOrEqual(exteriorBounds.max.x);
      expect(lite.min.y).toBeGreaterThan(exteriorBounds.min.y);
      expect(lite.max.y).toBeLessThan(exteriorBounds.max.y);
    }
    const centerLite = lites[1];
    if (!centerLite) throw new Error("Expected a middle mid-century lite");
    expect(centerAlong(centerLite, "x")).toBeCloseTo(
      centerAlong(exteriorBounds, "x"),
      1,
    );
  });

  it("places hardware on the latch side in open and closed poses for every style (R2)", () => {
    const walls = [
      "shell-south",
      "shell-east",
      "shell-north",
      "shell-west",
    ] as const;
    for (const wall of walls)
      for (const hinge of ["left", "right"] as const)
        for (const swing of ["in", "out"] as const)
          for (const glazed of [false, true]) {
            const plan = appliedPlan([
              {
                kind: "level.upsert",
                name: "ground",
                elevationCm: 0,
                order: 0,
                wallHeightCm: 320,
              },
              ...rectangleOperations("ground", 0, 0, 800, 600),
              {
                kind: "opening.upsert",
                level: "ground",
                entity: {
                  name: "probe-door",
                  wall,
                  type: "door",
                  variant: "single",
                  offset: 150,
                  width: 90,
                  hinge,
                  swing,
                  ...(glazed ? { glazed: true } : {}),
                },
              },
            ]);
            const scene = buildPlan3dScene(plan);
            const ground = scene.storeys.find(
              (candidate) => candidate.levelName === "ground",
            );
            if (!ground) throw new Error("Missing ground storey");
            const leaf = doorByName(ground, "probe-door").leaves[0];
            if (!leaf) throw new Error("Expected a single hinged leaf");
            if (leaf.hinge === null || leaf.openEnd === null)
              throw new Error(
                "Expected hinged leaf endpoints on the open pose",
              );
            if (leaf.closedEnd === null)
              throw new Error("Expected a closed endpoint on the hinged leaf");
            for (const style of styleIdsWithFixedHardware) {
              const openStyled = styledOpenLeafFor(leaf, style);
              latchSideFor(
                { bounds: leaf.bounds, hardware: openStyled.hardware },
                leaf.hinge,
                leaf.openEnd,
              );
              const closedStyled = styledClosedLeafFor(leaf, style);
              latchSideFor(
                { bounds: leaf.closed.bounds, hardware: closedStyled.hardware },
                leaf.hinge,
                leaf.closedEnd,
              );
            }
            const originalOpen = styledOpenLeafFor(leaf, "original");
            expect(originalOpen.hardware).toEqual([]);
            const originalClosed = styledClosedLeafFor(leaf, "original");
            expect(originalClosed.hardware).toEqual([]);
          }
  });
});

const widePatioPlan = (): ResolvedPlan =>
  appliedPlan([
    {
      kind: "level.upsert",
      name: "ground",
      elevationCm: 0,
      order: 0,
      wallHeightCm: 320,
    },
    ...rectangleOperations("ground", 0, 0, 1000, 700),
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "patio-slider",
        wall: "shell-south",
        type: "door",
        variant: "sliding",
        offset: 200,
        width: 240,
        glazed: true,
      },
    },
    {
      kind: "opening.upsert",
      level: "ground",
      entity: {
        name: "patio-double-wide",
        wall: "shell-north",
        type: "door",
        variant: "double",
        offset: 150,
        width: 340,
        hinge: "left",
        swing: "in",
        glazed: true,
      },
    },
  ]);

const widePatioStorey = (): Storey3dScene => {
  const scene = buildPlan3dScene(widePatioPlan());
  const ground = scene.storeys.find(
    (candidate) => candidate.levelName === "ground",
  );
  if (!ground) throw new Error("Missing wide patio storey");
  return ground;
};

const patioCompositionFor = (
  door: Storey3dScene["doors"][number],
  style: OpeningStyle,
) =>
  patioDoorCompositionForStyle(
    {
      openingBounds: door.openingBounds,
      widthAxis: widthAxisOf(door.openingBounds),
      widthCm: door.widthCm,
      heightCm: door.heightCm,
      variant: door.variant,
    },
    style,
  );

describe("3D opening styles — wide glazed patio door compositions", () => {
  it("builds a farmhouse 4-bay French patio with flanking sidelights and full-width transom", () => {
    const ground = widePatioStorey();
    const door = doorByName(ground, "patio-slider");
    const composition = patioCompositionFor(door, "farmhouse");
    if (!composition) throw new Error("Expected a farmhouse patio composition");
    const width = door.widthCm;
    const axis = widthAxisOf(door.openingBounds);
    expect(composition.fixedFrame.length).toBeGreaterThan(8);
    expect(composition.fixedGlass.length).toBeGreaterThanOrEqual(3);
    expect(composition.leaves).toHaveLength(2);

    const transom = composition.fixedFrame.find(
      (member) =>
        Math.abs(verticalExtent(member) - 8.5) < 0.5 &&
        horizontalMajorExtent(member) >= width * 0.95,
    );
    if (!transom) throw new Error("Expected a full-width transom bar");
    const transomCenterRatio =
      ((transom.min.y + transom.max.y) / 2 - door.sillHeightCm) / door.heightCm;
    expect(transomCenterRatio).toBeGreaterThan(0.75);
    expect(transomCenterRatio).toBeLessThan(0.81);

    const structuralMullions = composition.fixedFrame.filter(
      (member) =>
        horizontalMinorExtent(member) >= 6.9 &&
        horizontalMinorExtent(member) <= 7.8 &&
        verticalExtent(member) > door.heightCm * 0.4,
    );
    expect(structuralMullions).toHaveLength(2);

    const kickplateRails = composition.fixedFrame.filter(
      (member) =>
        Math.abs(verticalExtent(member) - 20) < 1.5 &&
        horizontalMajorExtent(member) >= width * 0.17 &&
        horizontalMajorExtent(member) <= width * 0.25,
    );
    expect(kickplateRails).toHaveLength(2);
    for (const rail of kickplateRails)
      expect(rail.min.y).toBeCloseTo(door.sillHeightCm, 1);

    const leafWidths = composition.leaves.map((leaf) =>
      extentAlong(leaf.bounds, axis),
    );
    const centerShare =
      leafWidths.reduce((total, value) => total + value, 0) / width;
    expect(centerShare).toBeGreaterThan(0.52);
    expect(centerShare).toBeLessThan(0.6);
    expect(Math.abs((leafWidths[0] ?? 0) - (leafWidths[1] ?? 0))).toBeLessThan(
      0.1,
    );

    for (const leaf of composition.leaves) {
      expect(leaf.movement.kind).toBe("hinge");
      if (leaf.movement.kind === "hinge")
        expect(Math.abs(leaf.movement.openRotationY)).toBeGreaterThan(1);
      expect(leaf.bounds.max.y).toBeLessThanOrEqual(transom.min.y + 0.01);
      const thickness = horizontalMinorExtent(leaf.bounds);
      const bottomRail = leaf.geometry.frame.find(
        (member) =>
          Math.abs(verticalExtent(member) - 20) < 1.5 &&
          horizontalMajorExtent(member) >=
            horizontalMajorExtent(leaf.bounds) * 0.8,
      );
      expect(bottomRail).toBeDefined();
      const muntins = leaf.geometry.frame.filter(
        (member) => horizontalMinorExtent(member) < thickness - 0.5,
      );
      expect(muntins.length).toBeGreaterThan(1);
      expect(leaf.geometry.hardware).toHaveLength(2);
    }
    const [leftLeaf, rightLeaf] = composition.leaves;
    if (!leftLeaf || !rightLeaf)
      throw new Error("Expected two center French leaves");
    const leftHardwareCenter = centerAlong(
      leftLeaf.geometry.hardware[0] ?? leftLeaf.bounds,
      axis,
    );
    const rightHardwareCenter = centerAlong(
      rightLeaf.geometry.hardware[0] ?? rightLeaf.bounds,
      axis,
    );
    expect(leftHardwareCenter).toBeGreaterThan(
      centerAlong(leftLeaf.bounds, axis),
    );
    expect(rightHardwareCenter).toBeLessThan(
      centerAlong(rightLeaf.bounds, axis),
    );

    const upperMuntins = composition.fixedFrame.filter(
      (member) =>
        horizontalMinorExtent(member) <= 3 &&
        verticalExtent(member) <= door.heightCm * 0.3 &&
        member.min.y >= transom.max.y - 0.01,
    );
    expect(upperMuntins.length).toBeGreaterThan(0);
    const leafVerticalMuntins = leftLeaf.geometry.frame.filter(
      (member) =>
        horizontalMinorExtent(member) <= 3 &&
        verticalExtent(member) > 10 &&
        extentAlong(member, axis) < verticalExtent(member),
    );
    expect(leafVerticalMuntins.length).toBeGreaterThan(0);
    const alignedCenters = leafVerticalMuntins.map((member) =>
      centerAlong(member, axis),
    );
    expect(
      upperMuntins.some((member) =>
        alignedCenters.some(
          (aligned) => Math.abs(centerAlong(member, axis) - aligned) < 0.1,
        ),
      ),
    ).toBe(true);
  });

  it("gives modern barn two uninterrupted anthracite panorama panels with no sidelights or muntins", () => {
    const ground = widePatioStorey();
    const door = doorByName(ground, "patio-slider");
    const composition = patioCompositionFor(door, "modern-barn");
    if (!composition) throw new Error("Expected a modern barn composition");
    expect(composition.fixedFrame).toEqual([]);
    expect(composition.fixedGlass).toEqual([]);
    expect(composition.leaves).toHaveLength(2);
    for (const leaf of composition.leaves) {
      expect(leaf.geometry.frame).toHaveLength(4);
      expect(leaf.geometry.glass).toHaveLength(1);
      expect(leaf.movement.kind).toBe("slide");
    }
    expect(composition.leaves[0]?.movement.kind).toBe("slide");
    if (composition.leaves[0]?.movement.kind === "slide")
      expect(
        Math.hypot(
          composition.leaves[0].movement.openTranslation.x,
          composition.leaves[0].movement.openTranslation.z,
        ),
      ).toBeGreaterThan(10);
  });

  it("gives japandi 3 or 4 clean pale-ash sliding panels without colonial grids", () => {
    const ground = widePatioStorey();
    const slider = doorByName(ground, "patio-slider");
    const wideDouble = doorByName(ground, "patio-double-wide");
    const narrow = patioCompositionFor(slider, "japandi");
    const wide = patioCompositionFor(wideDouble, "japandi");
    if (!narrow || !wide)
      throw new Error("Expected japandi patio compositions");
    expect(narrow.leaves).toHaveLength(3);
    expect(wide.leaves).toHaveLength(4);
    expect(narrow.fixedFrame).toEqual([]);
    expect(narrow.fixedGlass).toEqual([]);
    for (const leaf of [...narrow.leaves, ...wide.leaves]) {
      expect(leaf.geometry.frame).toHaveLength(4);
      expect(leaf.geometry.glass).toHaveLength(1);
      expect(leaf.movement.kind).toBe("slide");
    }
  });

  it("gives mid-century sliding panels under a continuous high clerestory transom", () => {
    const ground = widePatioStorey();
    const door = doorByName(ground, "patio-slider");
    const composition = patioCompositionFor(door, "mid-century");
    if (!composition) throw new Error("Expected a mid-century composition");
    const transom = composition.fixedFrame.find(
      (member) =>
        horizontalMajorExtent(member) >= door.widthCm * 0.95 &&
        Math.abs(verticalExtent(member) - 6) < 0.5,
    );
    if (!transom) throw new Error("Expected a clerestory transom bar");
    const ratio =
      ((transom.min.y + transom.max.y) / 2 - door.sillHeightCm) / door.heightCm;
    expect(ratio).toBeGreaterThan(0.78);
    expect(ratio).toBeLessThan(0.82);
    expect(composition.fixedGlass).toHaveLength(1);
    const upperGlass = composition.fixedGlass[0];
    if (!upperGlass) throw new Error("Expected clerestory glass");
    expect(upperGlass.min.y).toBeGreaterThanOrEqual(transom.max.y - 0.01);
    expect(composition.leaves).toHaveLength(2);
    for (const leaf of composition.leaves) {
      expect(leaf.bounds.max.y).toBeLessThanOrEqual(transom.min.y + 0.01);
      expect(leaf.geometry.frame).toHaveLength(4);
      expect(leaf.movement.kind).toBe("slide");
    }
  });

  it("leaves the original wide patio leaves unchanged and ignores non-patio widths", () => {
    const ground = widePatioStorey();
    const door = doorByName(ground, "patio-slider");
    expect(patioCompositionFor(door, "original")).toBeNull();
    const narrowDoor = doorByName(storey(), "glazed-slider");
    expect(patioCompositionFor(narrowDoor, "farmhouse")).toBeNull();
  });
});
