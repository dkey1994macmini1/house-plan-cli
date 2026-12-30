import * as Option from "effect/Option";
import { type Opening, type Wall, WallSegment } from "../plan/index.js";
import { type PlanRect, planRectToBox3d } from "./coordinates.js";
import type { WallPiece3d } from "./model.js";

const isPhysicalWallSegment = (segment: WallSegment): boolean =>
  !segment.isVirtual &&
  segment.isOrthogonal &&
  segment.hasValidMeasurements &&
  segment.lengthCm > 0;

/** A wall that can carry solid 3D geometry and hosted openings. */
export const solidWallSegment = (wall: Wall): Option.Option<WallSegment> => {
  const segment = new WallSegment(wall);
  return isPhysicalWallSegment(segment) ? Option.some(segment) : Option.none();
};

export const wallPlanRect = (
  wall: Wall,
  tStart: number,
  tEnd: number,
  depth: number,
): PlanRect => {
  const horizontal = wall.a.y === wall.b.y;
  const halfDepth = depth / 2;
  if (horizontal) {
    const direction = Math.sign(wall.b.x - wall.a.x) || 1;
    const first = wall.a.x + direction * tStart;
    const second = wall.a.x + direction * tEnd;
    return {
      xMin: Math.min(first, second),
      xMax: Math.max(first, second),
      yMin: wall.a.y - halfDepth,
      yMax: wall.a.y + halfDepth,
    };
  }
  const direction = Math.sign(wall.b.y - wall.a.y) || 1;
  const first = wall.a.y + direction * tStart;
  const second = wall.a.y + direction * tEnd;
  return {
    xMin: wall.a.x - halfDepth,
    xMax: wall.a.x + halfDepth,
    yMin: Math.min(first, second),
    yMax: Math.max(first, second),
  };
};

export const hostedOpeningsForWall = (
  wall: Wall,
  openings: readonly Opening[],
  segment: WallSegment,
): readonly Opening[] =>
  openings
    .filter(
      (opening) =>
        opening.wall === wall.name &&
        (opening.type === "door" || opening.type === "window") &&
        segment.containsOpening(opening),
    )
    .toSorted(
      (left, right) =>
        left.offset - right.offset || left.id.localeCompare(right.id),
    );

const solidWallPiecesFor = (
  wall: Wall,
  segment: WallSegment,
  openings: readonly Opening[],
  levelWallHeightCm: number | undefined,
): readonly WallPiece3d[] => {
  const heightCm = segment.effectiveHeightCm(levelWallHeightCm);
  if (!Number.isFinite(heightCm) || heightCm <= 0) return [];
  const wallKind = wall.kind === "exterior" ? "exterior" : "interior";
  const exteriorSegmentId = wallKind === "exterior" ? wall.id : null;
  const hosted = hostedOpeningsForWall(wall, openings, segment);
  const pieces: WallPiece3d[] = [];
  let spanIndex = 0;
  const addSpan = (tStart: number, tEnd: number): void => {
    if (tEnd <= tStart) return;
    pieces.push({
      id: `${wall.id}:span:${spanIndex}`,
      wallId: wall.id,
      wallName: wall.name,
      wallKind,
      role: "wall_span",
      exteriorSegmentId,
      bounds: planRectToBox3d(
        wallPlanRect(wall, tStart, tEnd, wall.thickness),
        0,
        heightCm,
      ),
    });
    spanIndex += 1;
  };
  const addOpeningEdges = (opening: Opening): void => {
    const vertical = segment.resolveOpeningVerticalBounds(
      opening,
      levelWallHeightCm,
    );
    const tStart = opening.offset;
    const tEnd = opening.offset + opening.width;
    const sillTopCm = Math.min(Math.max(0, vertical.sillHeightCm), heightCm);
    if (sillTopCm > 0) {
      pieces.push({
        id: `${wall.id}:sill:${opening.id}`,
        wallId: wall.id,
        wallName: wall.name,
        wallKind,
        role: "sill",
        exteriorSegmentId,
        bounds: planRectToBox3d(
          wallPlanRect(wall, tStart, tEnd, wall.thickness),
          0,
          sillTopCm,
        ),
      });
    }
    const lintelBottomCm = Math.max(0, vertical.topHeightCm);
    if (lintelBottomCm < heightCm) {
      pieces.push({
        id: `${wall.id}:lintel:${opening.id}`,
        wallId: wall.id,
        wallName: wall.name,
        wallKind,
        role: "lintel",
        exteriorSegmentId,
        bounds: planRectToBox3d(
          wallPlanRect(wall, tStart, tEnd, wall.thickness),
          lintelBottomCm,
          heightCm,
        ),
      });
    }
  };

  let cursor = 0;
  for (const opening of hosted) {
    const start = opening.offset;
    const end = opening.offset + opening.width;
    if (start > cursor) addSpan(cursor, start);
    cursor = Math.max(cursor, end);
  }
  if (cursor < segment.lengthCm) addSpan(cursor, segment.lengthCm);
  for (const opening of hosted) addOpeningEdges(opening);
  return pieces;
};

export const deriveSolidWallPieces = (
  walls: readonly Wall[],
  openings: readonly Opening[],
  levelWallHeightCm: number | undefined,
): readonly WallPiece3d[] =>
  walls.flatMap((wall) => {
    const segment = solidWallSegment(wall);
    return Option.isNone(segment)
      ? []
      : solidWallPiecesFor(wall, segment.value, openings, levelWallHeightCm);
  });

/** Full wall plan footprints ignoring opening splits, used to close the roof-shadow caster. */
export const deriveWallFootprints = (
  walls: readonly Wall[],
): readonly PlanRect[] =>
  walls.flatMap((wall) => {
    const segment = solidWallSegment(wall);
    if (Option.isNone(segment)) return [];
    const lengthCm = segment.value.lengthCm;
    if (!Number.isFinite(lengthCm) || lengthCm <= 0) return [];
    return [wallPlanRect(wall, 0, lengthCm, wall.thickness)];
  });
