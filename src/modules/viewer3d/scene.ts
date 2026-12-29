import {
  defaultPreviewWallHeightCm,
  type ResolvedPlan,
  type ResolvedStorey,
} from "../plan/index.js";
import { roundCm } from "./coordinates.js";
import { deriveExteriorSegments } from "./exterior.js";
import { deriveFloorRectangles } from "./floors.js";
import type { Plan3dScene, SceneFraming3d, Storey3dScene } from "./model.js";
import { deriveDoors, deriveWindows } from "./openings.js";
import { deriveSolidWallPieces } from "./walls.js";

const storeyFraming = (
  storey: ResolvedStorey,
  levelWallHeightCm: number | undefined,
  wallPieces: Storey3dScene["wallPieces"],
): SceneFraming3d => {
  const framingHeightCm =
    levelWallHeightCm !== undefined &&
    Number.isFinite(levelWallHeightCm) &&
    levelWallHeightCm > 0
      ? levelWallHeightCm
      : defaultPreviewWallHeightCm;
  const pieceBounds = wallPieces.flatMap((piece) => [
    piece.bounds.min,
    piece.bounds.max,
  ]);
  const points = [
    ...pieceBounds,
    ...storey.rooms.flatMap((room) =>
      room.face.map((point) => ({ x: point.x, y: 0, z: -point.y })),
    ),
    ...storey.voids.flatMap((voidBounds) => {
      const { x, y, width, height } = voidBounds.bounds;
      return [
        { x, y: 0, z: -y },
        { x: x + width, y: 0, z: -(y + height) },
      ];
    }),
    ...storey.stairs.flatMap((stair) => {
      const { x, y, width, height } = stair.bounds;
      return [
        { x, y: 0, z: -y },
        { x: x + width, y: 0, z: -(y + height) },
      ];
    }),
  ].filter(
    (point) =>
      Number.isFinite(point.x) &&
      Number.isFinite(point.y) &&
      Number.isFinite(point.z),
  );
  if (points.length === 0) {
    return {
      min: { x: -200, y: 0, z: -200 },
      max: { x: 200, y: roundCm(framingHeightCm), z: 200 },
      center: { x: 0, y: roundCm(framingHeightCm / 2), z: 0 },
      radiusCm: roundCm(Math.hypot(400, framingHeightCm, 400) / 2),
    };
  }
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const zs = points.map((point) => point.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const maxY = Math.max(framingHeightCm, ...ys);
  return {
    min: { x: roundCm(minX), y: 0, z: roundCm(minZ) },
    max: { x: roundCm(maxX), y: roundCm(maxY), z: roundCm(maxZ) },
    center: {
      x: roundCm((minX + maxX) / 2),
      y: roundCm(maxY / 2),
      z: roundCm((minZ + maxZ) / 2),
    },
    radiusCm: roundCm(Math.hypot(maxX - minX, maxY, maxZ - minZ) / 2),
  };
};

const buildStorey3dScene = (
  plan: ResolvedPlan,
  storey: ResolvedStorey,
): Storey3dScene => {
  const level = plan.levels.find(
    (candidate) => candidate.id === storey.levelId,
  );
  const levelWallHeightCm = level?.wallHeightCm;
  const wallPieces = deriveSolidWallPieces(
    storey.walls,
    storey.openings,
    levelWallHeightCm,
  );
  const doors = deriveDoors(storey.walls, storey.openings, levelWallHeightCm);
  const windows = deriveWindows(
    storey.walls,
    storey.openings,
    levelWallHeightCm,
  );
  const floors = deriveFloorRectangles(storey);
  const exteriorSegments = deriveExteriorSegments(storey);
  const framing = storeyFraming(storey, levelWallHeightCm, wallPieces);
  const hasGeometry =
    wallPieces.length > 0 ||
    doors.length > 0 ||
    windows.length > 0 ||
    floors.length > 0;
  return {
    storeyId: storey.id,
    levelId: storey.levelId,
    levelName: level?.name ?? "",
    elevationCm: level?.elevationCm ?? 0,
    wallPieces,
    doors,
    windows,
    floors,
    exteriorSegments,
    framing,
    hasGeometry,
    emptyNotice: hasGeometry
      ? null
      : "This storey has no walls or rooms to display in 3D.",
  };
};

export const buildPlan3dScene = (resolvedPlan: ResolvedPlan): Plan3dScene => ({
  units: "cm",
  storeys: resolvedPlan.storeys.map((storey) =>
    buildStorey3dScene(resolvedPlan, storey),
  ),
});
