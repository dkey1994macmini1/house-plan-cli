import { describe, expect, it } from "vitest";
import { apply, emptyPlan, resolvePlan } from "../src/house-plan.js";
import type { Operation, ResolvedPlan } from "../src/modules/plan/index.js";
import {
  type AxisAlignedBox3d,
  buildPlan3dScene,
  type Storey3dScene,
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

describe("farmhouse 3D window and door geometry", () => {
  it("gives tall windows a prominent transom bar at ~77% height with aligned upper and lower muntins", () => {
    const ground = storey();
    const window = windowByName(ground, "tall-window");
    expect(window).toMatchObject({
      variant: "casement",
      widthCm: 300,
      heightCm: 220,
      sillHeightCm: 70,
      topHeightCm: 290,
    });
    expect(window.transoms).toHaveLength(1);
    const transom = window.transoms[0];
    if (!transom) throw new Error("Expected a tall-window transom bar");
    const transomHeight = verticalExtent(transom);
    expect(transomHeight).toBeGreaterThanOrEqual(7);
    expect(transomHeight).toBeLessThanOrEqual(9);
    const transomCenterRatio =
      ((transom.min.y + transom.max.y) / 2 - window.sillHeightCm) /
      window.heightCm;
    expect(transomCenterRatio).toBeGreaterThan(0.74);
    expect(transomCenterRatio).toBeLessThan(0.8);

    const frameDepth = horizontalMinorExtent(window.frame[0] ?? transom);
    expect(horizontalMinorExtent(transom)).toBeCloseTo(frameDepth, 1);

    const verticalMuntins = window.muntins.filter(
      (member) =>
        horizontalMajorExtent(member) <= 3 && verticalExtent(member) > 20,
    );
    const horizontalMuntins = window.muntins.filter(
      (member) => verticalExtent(member) <= 3,
    );
    expect(verticalMuntins.length).toBeGreaterThan(0);
    expect(horizontalMuntins.length).toBeGreaterThan(0);
    for (const member of window.muntins) {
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
  });

  it("frames wide windows with heavy continuous vertical bay mullions", () => {
    const ground = storey();
    const window = windowByName(ground, "tall-window");
    expect(window.mullions).toHaveLength(2);
    const muntinWidth = Math.max(
      ...window.muntins.map((member) => horizontalMinorExtent(member)),
    );
    for (const mullion of window.mullions) {
      expect(horizontalMinorExtent(mullion)).toBeGreaterThanOrEqual(6.9);
      expect(horizontalMinorExtent(mullion)).toBeLessThanOrEqual(7.2);
      expect(horizontalMinorExtent(mullion)).toBeGreaterThan(muntinWidth);
      expect(mullion.min.y).toBe(76);
      expect(mullion.max.y).toBe(284);
    }
  });

  it("omits the heavy transom on shorter windows and keeps tiny windows uncluttered", () => {
    const ground = storey();
    const short = windowByName(ground, "short-window");
    expect(short.heightCm).toBe(120);
    expect(short.transoms).toEqual([]);
    expect(short.mullions).toHaveLength(1);
    expect(short.muntins.length).toBeGreaterThan(0);

    const tiny = windowByName(ground, "tiny-window");
    expect(tiny).toMatchObject({ widthCm: 40, heightCm: 40 });
    expect(tiny.transoms).toEqual([]);
    expect(tiny.muntins).toEqual([]);
  });

  it("builds tall glazed doors with a prominent transom, divided lights and handles", () => {
    const ground = storey();
    for (const name of ["glazed-single", "glazed-slider"]) {
      const door = doorByName(ground, name);
      expect(door.glazed).toBe(true);
      expect(door.leaves.length).toBeGreaterThan(0);
      for (const leaf of door.leaves) {
        expect(leaf.glazed).toBe(true);
        expect(leaf.glass).toHaveLength(1);
        expect(leaf.hardware).toHaveLength(2);
        const leafWidth = horizontalMajorExtent(leaf.closed.bounds);
        const leafThickness = horizontalMinorExtent(leaf.closed.bounds);
        const transomBars = leaf.closed.frame.filter(
          (member) =>
            verticalExtent(member) >= 7 &&
            verticalExtent(member) < 20 &&
            horizontalMajorExtent(member) >= leafWidth * 0.7,
        );
        expect(transomBars).toHaveLength(1);
        const transom = transomBars[0];
        if (!transom) throw new Error("Expected a glazed-door transom bar");
        expect(verticalExtent(transom)).toBeGreaterThanOrEqual(7);
        expect(verticalExtent(transom)).toBeLessThanOrEqual(9);
        const transomCenterRatio =
          ((transom.min.y + transom.max.y) / 2 - leaf.closed.bounds.min.y) /
          (leaf.closed.bounds.max.y - leaf.closed.bounds.min.y);
        expect(transomCenterRatio).toBeGreaterThan(0.73);
        expect(transomCenterRatio).toBeLessThan(0.81);
        const muntins = leaf.closed.frame.filter(
          (member) =>
            horizontalMinorExtent(member) < leafThickness - 0.5 &&
            verticalExtent(member) < 210,
        );
        expect(muntins.length).toBeGreaterThan(0);
        for (const muntin of muntins) {
          const thickness = Math.min(
            horizontalMinorExtent(muntin),
            verticalExtent(muntin),
          );
          expect(thickness).toBeLessThanOrEqual(2.6);
        }
        expect(leaf.frame.length).toBe(leaf.closed.frame.length);
        expect(leaf.panels).toEqual([]);
      }
    }
    const slider = doorByName(ground, "glazed-slider");
    for (const leaf of slider.leaves) {
      expect(leaf.closed.bounds).toEqual(leaf.bounds);
      expect(leaf.frame.length).toBe(leaf.closed.frame.length);
    }
  });

  it("paints solid doors with paneled farmhouse stiles, rails and dark hardware", () => {
    const ground = storey();
    const door = doorByName(ground, "solid-single");
    expect(door.glazed).toBe(false);
    const leaf = door.leaves[0];
    if (!leaf) throw new Error("Expected a solid door leaf");
    expect(leaf.glazed).toBe(false);
    expect(leaf.glass).toEqual([]);
    expect(leaf.panels).toHaveLength(2);
    expect(leaf.frame).toHaveLength(5);
    expect(leaf.hardware).toHaveLength(2);
    expect(leaf.closed.panels).toHaveLength(2);
    expect(leaf.closed.frame).toHaveLength(5);
    expect(leaf.closed.glass).toEqual([]);
    expect(leaf.closed.hardware).toHaveLength(2);
    const leafThickness = horizontalMinorExtent(leaf.closed.bounds);
    const boundsExtents = horizontalExtents(leaf.closed.bounds);
    const widthAxis = boundsExtents.x > boundsExtents.z ? "x" : "z";
    for (const panel of leaf.closed.panels) {
      expect(horizontalMinorExtent(panel)).toBeGreaterThan(leafThickness);
      expect(panel.min[widthAxis]).toBeGreaterThan(
        leaf.closed.bounds.min[widthAxis],
      );
      expect(panel.max[widthAxis]).toBeLessThan(
        leaf.closed.bounds.max[widthAxis],
      );
      expect(panel.min.y).toBeGreaterThan(leaf.closed.bounds.min.y);
      expect(panel.max.y).toBeLessThan(leaf.closed.bounds.max.y);
    }
    for (const hardware of leaf.closed.hardware) {
      expect(horizontalMinorExtent(hardware)).toBeGreaterThanOrEqual(2);
      expect(verticalExtent(hardware)).toBeGreaterThan(1);
    }
    expect(leaf.frame.length).toBe(leaf.closed.frame.length);
    expect(leaf.panels.length).toBe(leaf.closed.panels.length);
    expect(leaf.hardware.length).toBe(leaf.closed.hardware.length);
  });
});
