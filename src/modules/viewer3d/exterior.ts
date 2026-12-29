import * as Option from "effect/Option";
import {
  DerivedTopology,
  type Point,
  type ResolvedStorey,
  type Wall,
} from "../plan/index.js";
import { worldPointFromPlan } from "./coordinates.js";
import type { ExteriorWallSegment3d, HorizontalDirection } from "./model.js";
import { solidWallSegment } from "./walls.js";

type PlanVector = Readonly<{ x: number; y: number }>;

const probeDistanceCm = 1;

const cleanZero = (value: number): number => (value === 0 ? 0 : value);

const perpendicularPlanDirections = (
  wall: Wall,
): readonly [PlanVector, PlanVector] =>
  wall.a.y === wall.b.y
    ? [
        { x: 0, y: 1 },
        { x: 0, y: -1 },
      ]
    : [
        { x: 1, y: 0 },
        { x: -1, y: 0 },
      ];

const normalizeWorldDirection = (
  planVector: PlanVector,
): HorizontalDirection => {
  const length = Math.hypot(planVector.x, planVector.y);
  if (!Number.isFinite(length) || length === 0) return { x: 0, z: 0 };
  return {
    x: cleanZero(planVector.x / length),
    z: cleanZero(-planVector.y / length),
  };
};

const midpoint = (start: Point, end: Point): Point => ({
  x: (start.x + end.x) / 2,
  y: (start.y + end.y) / 2,
});

const exteriorSegmentVotes = (
  topology: DerivedTopology,
  wall: Wall,
): readonly PlanVector[] => {
  const sides = perpendicularPlanDirections(wall);
  const [firstSide, secondSide] = sides;
  const votes: PlanVector[] = [];
  for (const segment of topology.splitSegments) {
    if (segment.wall.id !== wall.id) continue;
    const middle = midpoint(segment.start, segment.end);
    const firstProbe = {
      x: middle.x + firstSide.x * probeDistanceCm,
      y: middle.y + firstSide.y * probeDistanceCm,
    };
    const secondProbe = {
      x: middle.x + secondSide.x * probeDistanceCm,
      y: middle.y + secondSide.y * probeDistanceCm,
    };
    const firstInside = topology.faceContaining(firstProbe) !== undefined;
    const secondInside = topology.faceContaining(secondProbe) !== undefined;
    if (firstInside === secondInside) continue;
    votes.push(firstInside ? secondSide : firstSide);
  }
  return votes;
};

const sumDirections = (directions: readonly PlanVector[]): PlanVector =>
  directions.reduce(
    (sum, direction) => ({
      x: sum.x + direction.x,
      y: sum.y + direction.y,
    }),
    { x: 0, y: 0 },
  );

const storeyPlanCentroid = (
  storey: ResolvedStorey,
  topology: DerivedTopology,
): PlanVector => {
  const { x, y, width, height } = storey.bounds;
  if (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  )
    return { x: x + width / 2, y: y + height / 2 };
  const points =
    topology.faces.length > 0
      ? topology.faces.flatMap((face) => face.vertices)
      : storey.walls
          .flatMap((wall) => [wall.a, wall.b])
          .filter(
            (point) => Number.isFinite(point.x) && Number.isFinite(point.y),
          );
  if (points.length === 0) return { x: 0, y: 0 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
};

const centroidFallbackDirection = (
  wall: Wall,
  centroid: PlanVector,
): PlanVector => {
  const wallMidpoint = midpoint(wall.a, wall.b);
  const away = {
    x: wallMidpoint.x - centroid.x,
    y: wallMidpoint.y - centroid.y,
  };
  const [first, second] = perpendicularPlanDirections(wall);
  const firstDot = away.x * first.x + away.y * first.y;
  const secondDot = away.x * second.x + away.y * second.y;
  return firstDot >= secondDot ? first : second;
};

export const deriveExteriorSegments = (
  storey: ResolvedStorey,
): readonly ExteriorWallSegment3d[] => {
  const exteriorWalls = storey.walls.filter(
    (wall) => wall.kind === "exterior" && Option.isSome(solidWallSegment(wall)),
  );
  if (exteriorWalls.length === 0) return [];
  const topology = new DerivedTopology(storey.walls);
  const centroid = storeyPlanCentroid(storey, topology);
  return exteriorWalls.map((wall) => {
    const votes = exteriorSegmentVotes(topology, wall);
    const summed = sumDirections(votes);
    const planNormal =
      votes.length > 0 && (summed.x !== 0 || summed.y !== 0)
        ? summed
        : centroidFallbackDirection(wall, centroid);
    const segment: ExteriorWallSegment3d = {
      id: wall.id,
      wallId: wall.id,
      wallName: wall.name,
      start: worldPointFromPlan(wall.a),
      end: worldPointFromPlan(wall.b),
      outwardNormal: normalizeWorldDirection(planNormal),
    };
    return segment;
  });
};
