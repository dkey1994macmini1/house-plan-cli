import {
  type Bounds,
  defaultPreviewWallHeightCm,
  pointStrictlyInsideFace,
  type ResolvedPlan,
  type ResolvedRoom,
  type ResolvedStorey,
} from "../plan/index.js";
import type { FloorFinish, Object3d, RoomLabel3d, Stair3d } from "./model.js";

export const roomFloorFinish = (
  room: ResolvedRoom | undefined,
): FloorFinish => {
  const stone = /\b(bathroom|bath|wc|toilet|laundry|garage|kitchen|shower)\b/i;
  const clay = /\b(porch|vestibule|entry|mudroom)\b/i;
  const type = room?.type ?? "";
  if (stone.test(type)) return "stone";
  if (clay.test(type)) return "terracotta";
  if (/\b(circulation|hall|landing|living|bedroom|dining)\b/i.test(type))
    return "oak";
  const name = `${room?.name ?? ""} ${room?.id ?? ""}`;
  if (clay.test(name)) return "terracotta";
  if (stone.test(name)) return "stone";
  return "oak";
};

export const dioramaObjects = (storey: ResolvedStorey): readonly Object3d[] =>
  storey.objects
    .filter(({ width, depth }) => width > 0 && depth > 0)
    .map((object) => ({
      name: object.name,
      label: object.label,
      ...(object.kind === undefined ? {} : { kind: object.kind }),
      x: object.center.x,
      z: -object.center.y,
      width: object.width,
      depth: object.depth,
      rotation: object.rotation,
    }));

export const dioramaStairs = (
  plan: ResolvedPlan,
  storey: ResolvedStorey,
): readonly Stair3d[] =>
  storey.stairs
    .filter(({ bounds }) => bounds.width > 0 && bounds.height > 0)
    .map((stair) => {
      const { x, y, width, height } = stair.bounds;
      const here = plan.levels.find((level) => level.id === storey.levelId);
      const counterpart = plan.storeys.find(
        (other) =>
          other.id !== storey.id &&
          other.stairs.some(
            (candidate) =>
              candidate.run === stair.run &&
              candidate.direction !== stair.direction,
          ),
      );
      const there = plan.levels.find(
        (level) => level.id === counterpart?.levelId,
      );
      const rise = Math.abs(
        (there?.elevationCm ?? 0) - (here?.elevationCm ?? 0),
      );
      return {
        x,
        z: -y - height,
        width,
        depth: height,
        direction: stair.direction,
        riseCm: here && there && rise > 0 ? rise : defaultPreviewWallHeightCm,
      };
    });

const labelObstacles = (storey: ResolvedStorey): readonly Bounds[] => [
  ...storey.voids.map(({ bounds }) => bounds),
  ...storey.stairs.map(({ bounds }) => bounds),
  ...storey.objects.map((object) => {
    const sideways = object.rotation % 180 !== 0;
    const width = sideways ? object.depth : object.width;
    const height = sideways ? object.width : object.depth;
    return {
      x: object.center.x - width / 2,
      y: object.center.y - height / 2,
      width,
      height,
    };
  }),
];

const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

const labelFits = (
  room: ResolvedRoom,
  label: Bounds,
  obstacles: readonly Bounds[],
): boolean => {
  if (obstacles.some((bounds) => overlaps(bounds, label))) return false;
  const face = { bounds: room.netBounds, vertices: room.netFace };
  return [0, 0.5, 1].every((u) =>
    [0, 0.5, 1].every((v) =>
      pointStrictlyInsideFace(face, {
        x: label.x + u * label.width,
        y: label.y + v * label.height,
      }),
    ),
  );
};

const labelFor = (
  room: ResolvedRoom,
  obstacles: readonly Bounds[],
): RoomLabel3d | undefined => {
  const bounds = room.netBounds;
  const name = room.name.replace(/[-_]+/g, " ");
  const width = Math.min(
    290,
    Math.max(134, name.length * 15 + 24),
    bounds.width - 4,
  );
  const fractions = [0.12, 0.24, 0.36, 0.5, 0.64, 0.76, 0.88];
  const center = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
  const distanceToCenter = (point: { x: number; y: number }): number =>
    Math.hypot(
      (point.x - center.x) / bounds.width,
      (point.y - center.y) / bounds.height,
    );
  const candidates = [
    center,
    room.seed,
    ...fractions.flatMap((u) =>
      fractions.map((v) => ({
        x: bounds.x + bounds.width * u,
        y: bounds.y + bounds.height * v,
      })),
    ),
  ].sort((a, b) => distanceToCenter(a) - distanceToCenter(b));
  for (const scale of [1, 0.84, 0.68, 0.52]) {
    const w = width * scale;
    const h = w * 0.36;
    if (w <= 0) return undefined;
    const point = candidates.find(({ x, y }) =>
      labelFits(
        room,
        { x: x - w / 2, y: y - h / 2, width: w, height: h },
        obstacles,
      ),
    );
    if (point)
      return {
        name,
        areaM2: room.netAreaCm2 / 10000,
        x: point.x,
        z: -point.y,
        width: w,
      };
  }
  return undefined;
};

export const roomLabels = (storey: ResolvedStorey): readonly RoomLabel3d[] => {
  const obstacles = labelObstacles(storey);
  return storey.rooms.flatMap((room) => {
    const label = labelFor(room, obstacles);
    return label === undefined ? [] : [label];
  });
};
