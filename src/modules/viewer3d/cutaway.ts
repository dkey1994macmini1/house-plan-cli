import * as Option from "effect/Option";
import type {
  CutawayState,
  ExteriorWallSegment3d,
  HorizontalDirection,
} from "./model.js";

/** Height of the remaining exterior wall stub for camera-facing cutaway segments (cm). */
export const exteriorCutawayStubHeightCm = 22;
/** Uncut segments start cutting once they face the camera within this angle of their normal. */
const exteriorCutawayEnterAngleDegrees = 55;
/** Cut segments stay cut until the camera passes beyond this angle from their normal. */
const exteriorCutawayExitAngleDegrees = 65;

const degreesToRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const enterDotThreshold = Math.cos(
  degreesToRadians(exteriorCutawayEnterAngleDegrees),
);
const exitDotThreshold = Math.cos(
  degreesToRadians(exteriorCutawayExitAngleDegrees),
);

const normalizedHorizontal = (
  direction: HorizontalDirection,
): Option.Option<HorizontalDirection> => {
  const length = Math.hypot(direction.x, direction.z);
  if (!Number.isFinite(length) || length === 0) return Option.none();
  return Option.some({ x: direction.x / length, z: direction.z / length });
};

/**
 * Pure camera-facing exterior cutaway evaluator.
 *
 * `cameraDirection` is the horizontal world X/Z vector pointing from the scene toward the camera
 * (`camera.position - orbitTarget`, y dropped). An exterior segment faces the camera when its
 * outward normal aligns with that direction. Near a corner the previous cut state is preserved:
 * uncut segments enter the cut within 55 degrees of the normal, while cut segments stay cut
 * until they pass 65 degrees, leaving a 10-degree hysteresis band. Both walls meeting at a 45-degree
 * corner fall inside the enter range, so the default corner view clears the interior sightlines. A zero or non-finite
 * camera direction clears the cut set. Returned ids preserve the input segment order.
 */
export const evaluateExteriorCutaway = (
  segments: readonly ExteriorWallSegment3d[],
  cameraDirection: HorizontalDirection,
  previousState?: CutawayState | null,
): CutawayState => {
  const camera = normalizedHorizontal(cameraDirection);
  if (Option.isNone(camera))
    return { cutSegmentIds: [], stubHeightCm: exteriorCutawayStubHeightCm };
  const previouslyCut = new Set(previousState?.cutSegmentIds ?? []);
  const cutSegmentIds: string[] = [];
  for (const segment of segments) {
    const normal = normalizedHorizontal(segment.outwardNormal);
    if (Option.isNone(normal)) continue;
    const alignment =
      normal.value.x * camera.value.x + normal.value.z * camera.value.z;
    const threshold = previouslyCut.has(segment.id)
      ? exitDotThreshold
      : enterDotThreshold;
    if (alignment >= threshold) cutSegmentIds.push(segment.id);
  }
  return {
    cutSegmentIds,
    stubHeightCm: exteriorCutawayStubHeightCm,
  };
};
