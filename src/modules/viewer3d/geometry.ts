import type { HorizontalPoint } from "./model.js";

/** Signed rotation about the Y axis that maps one horizontal world direction onto another. */
export const horizontalAngleFromY = (
  from: HorizontalPoint,
  to: HorizontalPoint,
): number =>
  Math.atan2(from.z * to.x - from.x * to.z, from.x * to.x + from.z * to.z);

/** Three.js Y-axis rotation (radians) for an authored plan object rotation (degrees). */
export const objectRotationYRadians = (rotationDegrees: number): number =>
  (rotationDegrees * Math.PI) / 180;
