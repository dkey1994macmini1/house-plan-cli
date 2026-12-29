import { canonicalCentimetre, type Point } from "../plan/index.js";
import type { AxisAlignedBox3d, HorizontalPoint } from "./model.js";

export type PlanRect = Readonly<{
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}>;

/** Canonical 0.1 cm public value with negative zero normalised. */
export const roundCm = (value: number): number => {
  const rounded = canonicalCentimetre(value);
  return rounded === 0 ? 0 : rounded;
};

/** Maps a plan (x, y) centimetre point to the right-handed Y-up world frame (X = x, Z = -y). */
export const worldPointFromPlan = (point: Point): HorizontalPoint => ({
  x: roundCm(point.x),
  z: roundCm(-point.y),
});

export const planRectToBox3d = (
  rect: PlanRect,
  yMin: number,
  yMax: number,
): AxisAlignedBox3d => ({
  min: {
    x: roundCm(rect.xMin),
    y: roundCm(yMin),
    z: roundCm(-rect.yMax),
  },
  max: {
    x: roundCm(rect.xMax),
    y: roundCm(yMax),
    z: roundCm(-rect.yMin),
  },
});
