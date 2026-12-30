import type {
  HorizontalDirection,
  HorizontalPoint,
  SceneFraming3d,
  Storey3dScene,
  Vec3,
  WallMode,
} from "./model.js";

/** Eye height above the active storey floor slab (cm). */
export const firstPersonEyeHeightCm = 168;

/** Comfortable indoor walking pace (cm/s). */
export const firstPersonWalkingSpeedCmPerSecond = 180;

export const maxFirstPersonPitchDegrees = 75;
export const maxFirstPersonPitchRadians =
  (maxFirstPersonPitchDegrees * Math.PI) / 180;

/** Radians of yaw/pitch per dragged screen pixel. */
export const firstPersonLookSensitivity = 0.0042;

export const firstPersonCameraFovDegrees = 68;
export const firstPersonViewConeHalfAngleRadians = (32 * Math.PI) / 180;

const twoPi = Math.PI * 2;

const finite = (value: number): boolean => Number.isFinite(value);

const clamp = (value: number, lower: number, upper: number): number =>
  Math.min(upper, Math.max(lower, value));

const clampUnit = (value: number): number => clamp(value, 0, 1);

/** Wraps yaw into (-pi, pi] so turning never accumulates unbounded rotation. */
export const normalizedYaw = (angle: number): number => {
  if (!finite(angle)) return 0;
  const wrapped = angle % twoPi;
  if (wrapped > Math.PI) return wrapped - twoPi;
  if (wrapped <= -Math.PI) return wrapped + twoPi;
  return wrapped;
};

/** Horizontal forward direction of a first-person camera with this yaw. */
export const horizontalForward = (yaw: number): HorizontalDirection => ({
  x: -Math.sin(yaw),
  z: -Math.cos(yaw),
});

/** Horizontal right-hand direction of a first-person camera with this yaw. */
export const horizontalRight = (yaw: number): HorizontalDirection => ({
  x: Math.cos(yaw),
  z: -Math.sin(yaw),
});

export type FirstPersonPose = Readonly<{
  x: number;
  z: number;
  yaw: number;
  pitch: number;
}>;

export type WalkInput = Readonly<{
  forward: number;
  strafe: number;
}>;

const walkKeyCodes = new Set([
  "KeyW",
  "KeyS",
  "KeyA",
  "KeyD",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

export const isFirstPersonWalkKey = (code: string): boolean =>
  walkKeyCodes.has(code);

/** Maps held keyboard codes to forward/strafe axes in [-1, 1]. */
export const walkInputFromKeys = (keys: ReadonlySet<string>): WalkInput => {
  const forwardKeys =
    (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) -
    (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
  const strafeKeys =
    (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) -
    (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
  return { forward: forwardKeys, strafe: strafeKeys };
};

/** Yaw that makes the camera look from `from` toward `to`. */
export const lookYawToward = (
  from: HorizontalPoint,
  to: HorizontalPoint,
): number => {
  const deltaX = to.x - from.x;
  const deltaZ = to.z - from.z;
  if (!finite(deltaX) || !finite(deltaZ)) return 0;
  if (Math.hypot(deltaX, deltaZ) < 0.001) return 0;
  return normalizedYaw(Math.atan2(-deltaX, -deltaZ));
};

/**
 * First-person walker: owns the person's floor position, look direction and
 * human-eye-level camera pose invariants.
 */
export class FirstPersonWalker {
  private xValue: number;
  private zValue: number;
  private yawValue: number;
  private pitchValue: number;

  private constructor(point: HorizontalPoint, yaw: number) {
    this.xValue = finite(point.x) ? point.x : 0;
    this.zValue = finite(point.z) ? point.z : 0;
    this.yawValue = normalizedYaw(yaw);
    this.pitchValue = 0;
  }

  static at(point: HorizontalPoint, yaw = 0): FirstPersonWalker {
    return new FirstPersonWalker(point, yaw);
  }

  get pose(): FirstPersonPose {
    return {
      x: this.xValue,
      z: this.zValue,
      yaw: this.yawValue,
      pitch: this.pitchValue,
    };
  }

  get position(): HorizontalPoint {
    return { x: this.xValue, z: this.zValue };
  }

  get eyePosition(): Vec3 {
    return {
      x: this.xValue,
      y: firstPersonEyeHeightCm,
      z: this.zValue,
    };
  }

  get yaw(): number {
    return this.yawValue;
  }

  get pitch(): number {
    return this.pitchValue;
  }

  /** Applies a look delta; yaw wraps 360° and pitch stays within ±75°. */
  lookBy(deltaYaw: number, deltaPitch: number): void {
    if (finite(deltaYaw))
      this.yawValue = normalizedYaw(this.yawValue + deltaYaw);
    if (finite(deltaPitch)) {
      this.pitchValue = clamp(
        this.pitchValue + deltaPitch,
        -maxFirstPersonPitchRadians,
        maxFirstPersonPitchRadians,
      );
    }
  }

  faceToward(target: HorizontalPoint): void {
    this.yawValue = lookYawToward(this.position, target);
    this.pitchValue = 0;
  }

  /** Moves along the look direction for the held walk axes and elapsed time. */
  walk(input: WalkInput, deltaSeconds: number): void {
    if (!finite(deltaSeconds) || deltaSeconds <= 0) return;
    const forwardAxis = finite(input.forward) ? input.forward : 0;
    const strafeAxis = finite(input.strafe) ? input.strafe : 0;
    const magnitude = Math.hypot(forwardAxis, strafeAxis);
    if (magnitude === 0) return;
    const diagonalScale = magnitude > 1 ? 1 / magnitude : 1;
    const distance =
      firstPersonWalkingSpeedCmPerSecond * deltaSeconds * diagonalScale;
    const forward = horizontalForward(this.yawValue);
    const right = horizontalRight(this.yawValue);
    this.xValue += (forward.x * forwardAxis + right.x * strafeAxis) * distance;
    this.zValue += (forward.z * forwardAxis + right.z * strafeAxis) * distance;
  }

  moveTo(point: HorizontalPoint): void {
    if (!finite(point.x) || !finite(point.z)) return;
    this.xValue = point.x;
    this.zValue = point.z;
  }

  forwardDirection(): HorizontalDirection {
    return horizontalForward(this.yawValue);
  }

  rightDirection(): HorizontalDirection {
    return horizontalRight(this.yawValue);
  }

  viewCone(
    lengthCm: number,
    halfAngleRadians = firstPersonViewConeHalfAngleRadians,
  ): readonly HorizontalPoint[] {
    return viewConeForPose(this.pose, lengthCm, halfAngleRadians);
  }
}

/** Polygon starting at the walker apex and arcing across the horizontal FOV. */
export const viewConeForPose = (
  pose: FirstPersonPose,
  lengthCm: number,
  halfAngleRadians = firstPersonViewConeHalfAngleRadians,
  arcSegments = 8,
): readonly HorizontalPoint[] => {
  const apex = { x: pose.x, z: pose.z };
  if (!finite(lengthCm) || lengthCm <= 0) return [apex];
  const segments = Math.max(1, Math.floor(arcSegments));
  const halfAngle = finite(halfAngleRadians)
    ? Math.abs(halfAngleRadians)
    : firstPersonViewConeHalfAngleRadians;
  const points: HorizontalPoint[] = [apex];
  for (let index = 0; index <= segments; index++) {
    const angle = pose.yaw - halfAngle + (2 * halfAngle * index) / segments;
    const direction = horizontalForward(angle);
    points.push({
      x: apex.x + direction.x * lengthCm,
      z: apex.z + direction.z * lengthCm,
    });
  }
  return points;
};

/** Largest floor rectangle centre on the active storey, avoiding walls. */
export const defaultPersonPosition = (
  storey: Storey3dScene,
): HorizontalPoint => {
  let bestFloor: Storey3dScene["floors"][number] | null = null;
  let bestArea = 0;
  for (const floor of storey.floors) {
    const area = floor.width * floor.depth;
    if (
      finite(floor.x) &&
      finite(floor.z) &&
      finite(area) &&
      area > bestArea &&
      floor.width > 0 &&
      floor.depth > 0
    ) {
      bestFloor = floor;
      bestArea = area;
    }
  }
  if (bestFloor !== null) {
    return {
      x: bestFloor.x + bestFloor.width / 2,
      z: bestFloor.z + bestFloor.depth / 2,
    };
  }
  let bestRoom: Storey3dScene["roomLabels"][number] | null = null;
  let bestRoomArea = 0;
  for (const room of storey.roomLabels) {
    if (
      finite(room.x) &&
      finite(room.z) &&
      finite(room.areaM2) &&
      room.areaM2 > bestRoomArea
    ) {
      bestRoom = room;
      bestRoomArea = room.areaM2;
    }
  }
  if (bestRoom !== null) return { x: bestRoom.x, z: bestRoom.z };
  const center = storey.framing.center;
  return {
    x: finite(center.x) ? center.x : 0,
    z: finite(center.z) ? center.z : 0,
  };
};

const pointInsideFloor = (
  floor: Storey3dScene["floors"][number],
  point: HorizontalPoint,
  toleranceCm: number,
): boolean =>
  point.x >= floor.x - toleranceCm &&
  point.x <= floor.x + floor.width + toleranceCm &&
  point.z >= floor.z - toleranceCm &&
  point.z <= floor.z + floor.depth + toleranceCm;

const pointInsideFraming = (
  storey: Storey3dScene,
  point: HorizontalPoint,
): boolean => {
  const { min, max } = storey.framing;
  return (
    point.x >= min.x && point.x <= max.x && point.z >= min.z && point.z <= max.z
  );
};

/** Whether a floor-plane point lies on an actual floor rectangle of the storey. */
export const pointLiesOnStoreyFloor = (
  storey: Storey3dScene,
  point: HorizontalPoint,
  toleranceCm = 0.5,
): boolean => {
  if (!finite(point.x) || !finite(point.z)) return false;
  if (storey.floors.length === 0) return pointInsideFraming(storey, point);
  return storey.floors.some((floor) =>
    pointInsideFloor(floor, point, toleranceCm),
  );
};

/** Clamps a free point onto the active storey's floor (nearest floor edge). */
export const interiorFloorPoint = (
  storey: Storey3dScene,
  point: HorizontalPoint,
): HorizontalPoint => {
  if (!finite(point.x) || !finite(point.z)) {
    return defaultPersonPosition(storey);
  }
  if (storey.floors.length === 0) {
    const { min, max } = storey.framing;
    return {
      x: clamp(point.x, min.x, max.x),
      z: clamp(point.z, min.z, max.z),
    };
  }
  if (storey.floors.some((floor) => pointInsideFloor(floor, point, 0.0001)))
    return { x: point.x, z: point.z };
  let bestPoint = defaultPersonPosition(storey);
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const floor of storey.floors) {
    const candidate = {
      x: clamp(point.x, floor.x, floor.x + floor.width),
      z: clamp(point.z, floor.z, floor.z + floor.depth),
    };
    const distance =
      (candidate.x - point.x) ** 2 + (candidate.z - point.z) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPoint = candidate;
    }
  }
  return bestPoint;
};

/** Intersects a world-space ray with the horizontal floor plane y = planeY. */
export const floorPointFromRay = (
  origin: Vec3,
  direction: Vec3,
  planeY = 0,
): HorizontalPoint | null => {
  if (
    !finite(origin.x) ||
    !finite(origin.y) ||
    !finite(origin.z) ||
    !finite(direction.x) ||
    !finite(direction.y) ||
    !finite(direction.z)
  )
    return null;
  if (Math.abs(direction.y) < 1e-6) return null;
  const distance = (planeY - origin.y) / direction.y;
  if (!finite(distance) || distance <= 0) return null;
  return {
    x: origin.x + direction.x * distance,
    z: origin.z + direction.z * distance,
  };
};

export type MiniMapProjection = Readonly<{
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  depth: number;
  worldToFraction: (
    point: HorizontalPoint,
  ) => Readonly<{ x: number; y: number }>;
  fractionToWorld: (fractionX: number, fractionY: number) => HorizontalPoint;
}>;

const positiveSpan = (
  min: number,
  max: number,
  center: number,
): readonly [number, number] => {
  if (finite(min) && finite(max) && max > min) return [min, max];
  const safeCenter = finite(center) ? center : 0;
  return [safeCenter - 100, safeCenter + 100];
};

/** Maps between world centimetres and normalized mini-map coordinates. */
export const miniMapProjectionForFraming = (
  framing: SceneFraming3d,
): MiniMapProjection => {
  const center = framing.center;
  const centerX = finite(center.x) ? center.x : 0;
  const centerZ = finite(center.z) ? center.z : 0;
  const [minX, maxX] = positiveSpan(framing.min.x, framing.max.x, centerX);
  const [minZ, maxZ] = positiveSpan(framing.min.z, framing.max.z, centerZ);
  const width = maxX - minX;
  const depth = maxZ - minZ;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    width,
    depth,
    worldToFraction: (point) => ({
      x: (point.x - minX) / width,
      y: (point.z - minZ) / depth,
    }),
    fractionToWorld: (fractionX, fractionY) => ({
      x: minX + clampUnit(fractionX) * width,
      z: minZ + clampUnit(fractionY) * depth,
    }),
  };
};

export const miniMapProjectionFor = (
  storey: Storey3dScene,
): MiniMapProjection => miniMapProjectionForFraming(storey.framing);

/** Converts a pointer event position over the mini-map into a world point. */
export const miniMapPointerToWorld = (
  projection: MiniMapProjection,
  rect: Readonly<{ left: number; top: number; width: number; height: number }>,
  clientX: number,
  clientY: number,
): HorizontalPoint | null => {
  if (
    !finite(rect.left) ||
    !finite(rect.top) ||
    !finite(rect.width) ||
    !finite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    !finite(clientX) ||
    !finite(clientY)
  )
    return null;
  return projection.fractionToWorld(
    (clientX - rect.left) / rect.width,
    (clientY - rect.top) / rect.height,
  );
};

/** Clamps a glide step onto the active storey floor, avoiding voids and walls. */
export const firstPersonGlidePoint = (
  from: HorizontalPoint,
  to: HorizontalPoint,
  progress: number,
  storey: Storey3dScene,
): HorizontalPoint => {
  const clampedProgress = finite(progress) ? clampUnit(progress) : 0;
  const glided = {
    x: from.x + (to.x - from.x) * clampedProgress,
    z: from.z + (to.z - from.z) * clampedProgress,
  };
  return interiorFloorPoint(storey, glided);
};

/** Remembers the orbit wall mode while first-person mode forces full walls. */
export class FirstPersonWallModeMemory {
  private savedMode: WallMode | null = null;

  enter(currentMode: WallMode): WallMode {
    if (this.savedMode === null) this.savedMode = currentMode;
    return "full";
  }

  exit(): WallMode {
    const restored = this.savedMode ?? "cutaway";
    this.savedMode = null;
    return restored;
  }

  get isWalking(): boolean {
    return this.savedMode !== null;
  }
}
