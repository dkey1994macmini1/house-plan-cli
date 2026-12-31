import {
  defaultPreviewWallHeightCm,
  defaultSiteLocation,
  defaultSiteTopAzimuthDeg,
  orientedRectBounds,
  type ResolvedPlan,
  type ResolvedStorey,
} from "../plan/index.js";
import { roundCm } from "./coordinates.js";
import {
  dioramaObjects,
  dioramaStairs,
  roomLabels,
} from "./diorama-content.js";
import { deriveExteriorSegments } from "./exterior.js";
import { deriveFloorRectangles, deriveStoreyFootprint } from "./floors.js";
import type {
  Plan3dScene,
  RoofShadowPanel3d,
  SceneFraming3d,
  Storey3dScene,
} from "./model.js";
import { deriveDoors, deriveWindows } from "./openings.js";
import { deriveSolidWallPieces, deriveWallFootprints } from "./walls.js";

/** Effective storey wall-top elevation, independent of object tops and stair rise. */
const effectiveWallHeightCm = (
  levelWallHeightCm: number | undefined,
): number =>
  levelWallHeightCm !== undefined &&
  Number.isFinite(levelWallHeightCm) &&
  levelWallHeightCm > 0
    ? levelWallHeightCm
    : defaultPreviewWallHeightCm;

const roofShadowPanelsFor = (
  storey: ResolvedStorey,
  levelWallHeightCm: number | undefined,
): readonly RoofShadowPanel3d[] => {
  const wallTopCm = roundCm(effectiveWallHeightCm(levelWallHeightCm));
  const panelFromRect = (rect: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
  }): RoofShadowPanel3d => ({
    x: roundCm(rect.xMin),
    z: roundCm(-rect.yMax),
    width: roundCm(rect.xMax - rect.xMin),
    depth: roundCm(rect.yMax - rect.yMin),
    y: wallTopCm,
  });
  return [
    ...deriveStoreyFootprint(storey).map(panelFromRect),
    ...deriveWallFootprints(storey.walls).map(panelFromRect),
  ].filter((panel) => panel.width > 0 && panel.depth > 0);
};

const objectFramingPoints = (
  object: Storey3dScene["objects"][number],
): readonly Readonly<{ x: number; y: number; z: number }>[] => {
  const bounds = orientedRectBounds({
    center: { x: object.x, y: -object.z },
    width: object.width,
    height: object.depth,
    rotationDeg: object.rotation,
  });
  const top = object.height ?? 0;
  const minZ = -(bounds.y + bounds.height);
  const maxZ = -bounds.y;
  return [
    { x: bounds.x, y: 0, z: minZ },
    { x: bounds.x, y: top, z: minZ },
    { x: bounds.x + bounds.width, y: 0, z: maxZ },
    { x: bounds.x + bounds.width, y: top, z: maxZ },
  ];
};

const storeyFraming = (
  storey: ResolvedStorey,
  levelWallHeightCm: number | undefined,
  wallPieces: Storey3dScene["wallPieces"],
  objects: Storey3dScene["objects"],
  stairs: Storey3dScene["stairs"],
): SceneFraming3d => {
  const framingHeightCm = effectiveWallHeightCm(levelWallHeightCm);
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
    ...stairs.flatMap((stair) => [
      { x: stair.x, y: 0, z: stair.z },
      {
        x: stair.x + stair.width,
        y: stair.direction === "up" ? stair.riseCm : 0,
        z: stair.z + stair.depth,
      },
    ]),
    ...objects.flatMap(objectFramingPoints),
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
  const objects = dioramaObjects(storey);
  const stairs = dioramaStairs(plan, storey);
  const framing = storeyFraming(
    storey,
    levelWallHeightCm,
    wallPieces,
    objects,
    stairs,
  );
  const roofShadow = roofShadowPanelsFor(storey, levelWallHeightCm);
  const hasGeometry =
    wallPieces.length > 0 ||
    doors.length > 0 ||
    windows.length > 0 ||
    floors.length > 0 ||
    objects.length > 0 ||
    stairs.length > 0;
  return {
    storeyId: storey.id,
    levelId: storey.levelId,
    levelName: level?.name ?? "",
    elevationCm: level?.elevationCm ?? 0,
    wallPieces,
    doors,
    windows,
    floors,
    roomLabels: roomLabels(storey),
    objects,
    stairs,
    hasVoids: storey.voids.length > 0,
    exteriorSegments,
    framing,
    roofShadow,
    hasGeometry,
    emptyNotice: hasGeometry
      ? null
      : "This storey has no walls or rooms to display in 3D.",
  };
};

const siteOrientation3dFor = (plan: ResolvedPlan) => ({
  topAzimuthDeg: plan.site?.topAzimuthDeg ?? defaultSiteTopAzimuthDeg,
  isExplicit: plan.site?.topAzimuthDeg !== undefined,
});

const siteLocation3dFor = (plan: ResolvedPlan) => {
  const location = plan.site?.location;
  return {
    lat: location?.lat ?? defaultSiteLocation.lat,
    lon: location?.lon ?? defaultSiteLocation.lon,
    label: location?.label ?? null,
    timezone:
      location === undefined
        ? defaultSiteLocation.timezone
        : (location.timezone ?? null),
    isDefault: location === undefined,
  };
};

export const buildPlan3dScene = (resolvedPlan: ResolvedPlan): Plan3dScene => ({
  units: "cm",
  siteOrientation: siteOrientation3dFor(resolvedPlan),
  siteLocation: siteLocation3dFor(resolvedPlan),
  storeys: resolvedPlan.storeys.map((storey) =>
    buildStorey3dScene(resolvedPlan, storey),
  ),
});
