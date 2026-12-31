import { describe, expect, it } from "vitest";
import {
  type FurniturePartSpec,
  furnitureParts,
} from "../src/modules/viewer3d/furniture.js";
import { objectRotationYRadians } from "../src/modules/viewer3d/geometry.js";

const partsFor = (
  kind: string,
  width: number,
  depth: number,
  height = 88,
): readonly FurniturePartSpec[] =>
  furnitureParts({
    name: kind,
    label: kind,
    kind,
    x: 0,
    z: 0,
    width,
    depth,
    height,
    rotation: 0,
  });

const near = (actual: number, expected: number): boolean =>
  Math.abs(actual - expected) < 1e-6;

const expectWithinFootprint = (
  parts: readonly FurniturePartSpec[],
  width: number,
  depth: number,
): void => {
  for (const part of parts) {
    expect(Math.abs(part.x) + part.width / 2).toBeLessThanOrEqual(
      width / 2 + 1e-6,
    );
    expect(Math.abs(part.z) + part.depth / 2).toBeLessThanOrEqual(
      depth / 2 + 1e-6,
    );
  }
};

describe("deterministic 3D furniture orientation without aspect-ratio heuristics", () => {
  const aspectPairs = [
    { width: 90, depth: 97 },
    { width: 120, depth: 80 },
    { width: 100, depth: 100 },
  ] as const;

  it("keeps armchair and sofa backrest on the -Z back edge for width < depth and width > depth", () => {
    for (const kind of ["armchair", "sofa"]) {
      for (const { width, depth } of aspectPairs) {
        const height = 88;
        const parts = partsFor(kind, width, depth, height);
        const seatTop = height * 0.5;
        const thickness = Math.min(20, Math.min(width, depth) * 0.28);
        const armThickness = thickness * 0.7;
        const backrest = parts.find(
          (part) =>
            part.finish === "upholstery" &&
            near(part.bottom, seatTop) &&
            near(part.width, width),
        );
        expect(backrest, `${kind} ${width}x${depth}`).toBeDefined();
        expect(backrest?.depth).toBeCloseTo(thickness, 6);
        expect(backrest?.z).toBeCloseTo(-(depth - thickness) / 2, 6);
        expect(backrest?.z ?? 0).toBeLessThan(0);

        const arms = parts.filter(
          (part) =>
            part.finish === "upholstery" &&
            near(part.bottom, seatTop) &&
            !near(part.width, width),
        );
        expect(arms).toHaveLength(2);
        const armXs = arms.map((part) => part.x).toSorted((a, b) => a - b);
        expect(armXs[0]).toBeCloseTo(-(width - armThickness) / 2, 6);
        expect(armXs[1]).toBeCloseTo((width - armThickness) / 2, 6);
        for (const arm of arms) {
          expect(arm.width).toBeCloseTo(armThickness, 6);
          expect(arm.depth).toBeCloseTo(depth - thickness, 6);
          expect(arm.z).toBeCloseTo(thickness / 2, 6);
        }
        expectWithinFootprint(parts, width, depth);
      }
    }
  });

  it("keeps bed headboard and pillow on the -Z back edge and blanket toward +Z", () => {
    for (const kind of ["bed_single", "bed_double"]) {
      for (const { width, depth } of [
        { width: 90, depth: 200 },
        { width: 200, depth: 160 },
      ]) {
        const height = 60;
        const parts = partsFor(kind, width, depth, height);
        const headboard = parts.find(
          (part) => part.finish === "timber" && near(part.height, height),
        );
        expect(headboard, `${kind} ${width}x${depth}`).toBeDefined();
        expect(headboard?.width).toBeCloseTo(width, 6);
        expect(headboard?.depth).toBeCloseTo(depth * 0.045, 6);
        expect(headboard?.z).toBeCloseTo(-depth * 0.4775, 6);

        const pillow = parts.find((part) => part.finish === "ceramic");
        expect(pillow?.z).toBeCloseTo(-depth * 0.32, 6);
        expect(pillow?.width).toBeCloseTo(width * 0.65, 6);

        const blanket = parts.find((part) => part.finish === "accent");
        expect(blanket?.z).toBeCloseTo(depth * 0.167, 6);
        expect(blanket?.z ?? 0).toBeGreaterThan(0);

        const mattress = parts.find((part) => part.finish === "linen");
        expect(mattress?.width).toBeCloseTo(width * 0.94, 6);
        expect(mattress?.depth).toBeCloseTo(depth * 0.94, 6);
        expectWithinFootprint(parts, width, depth);
      }
    }
  });

  it("keeps dining set table long axis and chair rows on the fixed local axes", () => {
    for (const { width, depth } of [
      { width: 200, depth: 160 },
      { width: 120, depth: 200 },
    ]) {
      const height = 88;
      const parts = partsFor("dining_set", width, depth, height);
      const tableWidth = width * 0.56;
      const tableDepth = depth * 0.76;
      const tableTop = parts.find(
        (part) => part.finish === "timber" && part.bottom > 0,
      );
      expect(tableTop?.width).toBeCloseTo(tableWidth, 6);
      expect(tableTop?.depth).toBeCloseTo(tableDepth, 6);
      expect(tableTop?.depth ?? 0).toBeGreaterThan(tableTop?.width ?? 0);

      const seatThickness = height * 0.07;
      const seatParts = parts.filter(
        (part) =>
          part.finish === "upholstery" && near(part.height, seatThickness),
      );
      const sideSeats = seatParts.filter(
        (part) => Math.abs(part.x) > tableWidth / 2,
      );
      expect(sideSeats).toHaveLength(6);
      expect(sideSeats.filter((part) => part.x > 0)).toHaveLength(3);
      expect(sideSeats.filter((part) => part.x < 0)).toHaveLength(3);

      const endSeats = seatParts.filter(
        (part) => Math.abs(part.x) < 1e-6 && Math.abs(part.z) > tableDepth / 2,
      );
      expect(endSeats).toHaveLength(2);
      expect(endSeats.filter((part) => part.z > 0)).toHaveLength(1);
      expect(endSeats.filter((part) => part.z < 0)).toHaveLength(1);

      const backHeight = height * 0.42;
      const sideChairWidth = width * 0.14;
      const sideChairGap = width * 0.02;
      const sideBackThickness = sideChairWidth * 0.22;
      const sideBackOffset =
        tableWidth / 2 + sideChairGap + sideChairWidth - sideBackThickness / 2;
      const sideBacks = parts.filter(
        (part) =>
          part.finish === "upholstery" &&
          near(part.height, backHeight) &&
          near(part.width, sideBackThickness),
      );
      expect(sideBacks).toHaveLength(6);
      for (const back of sideBacks) {
        expect(Math.abs(back.x)).toBeCloseTo(sideBackOffset, 6);
      }
      expect(sideBacks.filter((back) => back.x > 0)).toHaveLength(3);
      expect(sideBacks.filter((back) => back.x < 0)).toHaveLength(3);

      const endChairWidth = tableWidth * 0.42;
      const endChairDepth = depth * 0.09;
      const endChairGap = depth * 0.02;
      const endBackThickness = endChairDepth * 0.22;
      const endBackOffset =
        tableDepth / 2 + endChairGap + endChairDepth - endBackThickness / 2;
      const endBacks = parts.filter(
        (part) =>
          part.finish === "upholstery" &&
          near(part.height, backHeight) &&
          near(part.width, endChairWidth * 0.92),
      );
      expect(endBacks).toHaveLength(2);
      for (const back of endBacks) {
        expect(Math.abs(back.z)).toBeCloseTo(endBackOffset, 6);
      }
      expect(endBacks.filter((back) => back.z > 0)).toHaveLength(1);
      expect(endBacks.filter((back) => back.z < 0)).toHaveLength(1);
      expectWithinFootprint(parts, width, depth);
    }
  });

  it("keeps front/back signs of directional fixtures independent of aspect ratio", () => {
    for (const { width, depth } of [
      { width: 60, depth: 70 },
      { width: 70, depth: 60 },
    ]) {
      const toilet = partsFor("toilet", width, depth, 80);
      const toiletTank = toilet.find((part) => near(part.height, 80));
      const toiletBowl = toilet.find((part) => !near(part.height, 80));
      expect(toiletTank?.z ?? 0).toBeLessThan(0);
      expect(toiletBowl?.z ?? 0).toBeGreaterThan(0);

      const bidet = partsFor("bidet", width, depth, 80);
      expect(bidet.find((part) => near(part.height, 80))?.z ?? 0).toBeLessThan(
        0,
      );
      expect(
        bidet.find((part) => part.height < 80 * 0.9)?.z ?? 0,
      ).toBeGreaterThan(0);

      const dishwasher = partsFor("dishwasher", width, depth, 85);
      expect(
        dishwasher.find((part) => part.depth < depth * 0.1)?.z ?? 0,
      ).toBeGreaterThan(0);

      const fridge = partsFor("fridge", width, depth, 180);
      for (const handle of fridge.filter(
        (part) => part.finish === "frame" && part.width < width * 0.1,
      )) {
        expect(handle.z).toBeGreaterThan(0);
      }

      const washer = partsFor("washer", width, depth, 85);
      expect(
        washer.find((part) => part.finish === "frame")?.z ?? 0,
      ).toBeGreaterThan(0);

      const wardrobe = partsFor("wardrobe", width, depth, 210);
      for (const door of wardrobe.filter(
        (part) => part.finish === "linen" && part.depth < depth * 0.1,
      )) {
        expect(door.z).toBeGreaterThan(0);
      }

      const tvUnit = partsFor("tv_unit", width, depth, 50);
      for (const drawer of tvUnit.filter((part) => part.finish === "linen")) {
        expect(drawer.z).toBeGreaterThan(0);
      }

      const sink = partsFor("sink", width, depth, 88);
      expect(sink.find((part) => part.finish === "frame")?.z ?? 0).toBeLessThan(
        0,
      );

      const corner = partsFor("sofa_corner", width, depth, 88);
      expect(
        corner.some(
          (part) => part.finish === "upholstery" && part.z > 0 && part.x < 0,
        ),
      ).toBe(true);
      expect(
        corner.some(
          (part) => part.finish === "upholstery" && part.z > 0 && part.x > 0,
        ),
      ).toBe(false);
    }
  });

  it("matches 2D plan rotation direction with the 3D Y rotation for cardinal and arbitrary angles", () => {
    const rotatePlanPoint = (
      rotationDegrees: number,
      point: readonly [number, number],
    ): readonly [number, number] => {
      const radians = (rotationDegrees * Math.PI) / 180;
      const [x, y] = point;
      return [
        x * Math.cos(radians) - y * Math.sin(radians),
        x * Math.sin(radians) + y * Math.cos(radians),
      ];
    };
    const rotateWorldPoint = (
      rotationYRadians: number,
      point: readonly [number, number],
    ): readonly [number, number] => {
      const [x, z] = point;
      return [
        x * Math.cos(rotationYRadians) + z * Math.sin(rotationYRadians),
        -x * Math.sin(rotationYRadians) + z * Math.cos(rotationYRadians),
      ];
    };
    for (const rotation of [0, 22.5, 45, 90, 135, 180, 270, 315]) {
      const radians = objectRotationYRadians(rotation);
      for (const localPlan of [
        [0, 1],
        [0, -1],
        [1, 0],
        [-1, 0],
      ] as const) {
        const [px, py] = localPlan;
        const rotatedPlan = rotatePlanPoint(rotation, [px, py]);
        const [wx, wz] = rotateWorldPoint(radians, [px, -py]);
        expect(wx, `x rotation=${rotation}`).toBeCloseTo(rotatedPlan[0], 9);
        expect(-wz, `y rotation=${rotation}`).toBeCloseTo(rotatedPlan[1], 9);
      }
    }
  });
});
