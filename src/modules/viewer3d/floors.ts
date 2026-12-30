import * as Data from "effect/Data";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import {
  pointStrictlyInsideFace,
  type ResolvedRoom,
  type ResolvedStorey,
  type Void,
} from "../plan/index.js";
import { type PlanRect, roundCm } from "./coordinates.js";
import { roomFloorFinish } from "./diorama-content.js";
import type { FloorFinish, FloorRectangle3d } from "./model.js";

type FloorRegion = Data.TaggedEnum<{
  Rooms: {
    readonly rooms: readonly ResolvedRoom[];
    readonly extent: PlanRect;
  };
  Bounds: { readonly extent: PlanRect };
}>;

const FloorRegion = Data.taggedEnum<FloorRegion>();

type PlanPoint = Readonly<{ x: number; y: number }>;

type GridCell = Readonly<{
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}>;

const uniqueSorted = (values: readonly number[]): readonly number[] =>
  [...new Set(values.filter((value) => Number.isFinite(value)))].toSorted(
    (left, right) => left - right,
  );

const polygonPoints = (
  room: ResolvedRoom,
): readonly { x: number; y: number }[] => room.face;

const extentOfPoints = (
  points: readonly PlanPoint[],
): Option.Option<PlanRect> => {
  if (points.length === 0) return Option.none();
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  return Number.isFinite(xMin) &&
    Number.isFinite(xMax) &&
    Number.isFinite(yMin) &&
    Number.isFinite(yMax) &&
    xMax > xMin &&
    yMax > yMin
    ? Option.some({ xMin, xMax, yMin, yMax })
    : Option.none();
};

const roomRegion = (
  rooms: readonly ResolvedRoom[],
): Option.Option<FloorRegion> =>
  Option.map(extentOfPoints(rooms.flatMap(polygonPoints)), (extent) =>
    FloorRegion.Rooms({ rooms, extent }),
  );

const boundsRegion = (storey: ResolvedStorey): Option.Option<FloorRegion> => {
  const { x, y, width, height } = storey.bounds;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return Option.none();
  return Option.some(
    FloorRegion.Bounds({
      extent: { xMin: x, xMax: x + width, yMin: y, yMax: y + height },
    }),
  );
};

const floorRegionFor = (storey: ResolvedStorey): Option.Option<FloorRegion> =>
  storey.rooms.length > 0 ? roomRegion(storey.rooms) : boundsRegion(storey);

const pointInsideRoom = (room: ResolvedRoom, point: PlanPoint): boolean =>
  pointStrictlyInsideFace({ bounds: room.bounds, vertices: room.face }, point);

const pointInsideExtent = (extent: PlanRect, point: PlanPoint): boolean =>
  point.x > extent.xMin &&
  point.x < extent.xMax &&
  point.y > extent.yMin &&
  point.y < extent.yMax;

const insideRegion = (region: FloorRegion, point: PlanPoint): boolean =>
  Match.value(region).pipe(
    Match.tag("Rooms", ({ rooms }) =>
      rooms.some((room) => pointInsideRoom(room, point)),
    ),
    Match.tag("Bounds", ({ extent }) => pointInsideExtent(extent, point)),
    Match.exhaustive,
  );

const regionBoundaryPoints = (region: FloorRegion): readonly PlanPoint[] =>
  Match.value(region).pipe(
    Match.tag("Rooms", ({ rooms }) => rooms.flatMap(polygonPoints)),
    Match.tag("Bounds", () => []),
    Match.exhaustive,
  );

const within = (value: number, lower: number, upper: number): boolean =>
  value >= lower && value <= upper;

const gridCoordinates = (
  storey: ResolvedStorey,
  region: FloorRegion,
): Readonly<{ xs: readonly number[]; ys: readonly number[] }> => {
  const { xMin, xMax, yMin, yMax } = region.extent;
  const boundaryPoints = regionBoundaryPoints(region);
  const voidXs = storey.voids.flatMap((voidItem) => {
    const { x, width } = voidItem.bounds;
    return [x, x + width];
  });
  const voidYs = storey.voids.flatMap((voidItem) => {
    const { y, height } = voidItem.bounds;
    return [y, y + height];
  });
  return {
    xs: uniqueSorted([
      xMin,
      xMax,
      ...boundaryPoints.map((point) => point.x),
      ...voidXs.filter((value) => within(value, xMin, xMax)),
    ]),
    ys: uniqueSorted([
      yMin,
      yMax,
      ...boundaryPoints.map((point) => point.y),
      ...voidYs.filter((value) => within(value, yMin, yMax)),
    ]),
  };
};

const gridCells = (
  xs: readonly number[],
  ys: readonly number[],
): readonly GridCell[] => {
  const cells: GridCell[] = [];
  for (let xIndex = 0; xIndex < xs.length - 1; xIndex++) {
    const xMin = xs[xIndex];
    const xMax = xs[xIndex + 1];
    if (xMin === undefined || xMax === undefined || xMax <= xMin) continue;
    for (let yIndex = 0; yIndex < ys.length - 1; yIndex++) {
      const yMin = ys[yIndex];
      const yMax = ys[yIndex + 1];
      if (yMin === undefined || yMax === undefined || yMax <= yMin) continue;
      cells.push({ xMin, xMax, yMin, yMax });
    }
  }
  return cells;
};

const cellCenter = (cell: GridCell): PlanPoint => ({
  x: (cell.xMin + cell.xMax) / 2,
  y: (cell.yMin + cell.yMax) / 2,
});

const voidInteriorOverlapsCell = (
  voidBounds: Void["bounds"],
  cell: GridCell,
): boolean => {
  const { x, y, width, height } = voidBounds;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return false;
  return (
    Math.max(cell.xMin, x) < Math.min(cell.xMax, x + width) &&
    Math.max(cell.yMin, y) < Math.min(cell.yMax, y + height)
  );
};

const cellIsFloor = (
  region: FloorRegion,
  voids: readonly Void[],
  cell: GridCell,
): boolean =>
  insideRegion(region, cellCenter(cell)) &&
  !voids.some((voidItem) => voidInteriorOverlapsCell(voidItem.bounds, cell));

const floorRectangleFromCell = (
  index: number,
  cell: GridCell,
  finish: FloorFinish,
): FloorRectangle3d => ({
  id: `floor:${index}`,
  x: roundCm(cell.xMin),
  z: roundCm(-cell.yMax),
  width: roundCm(cell.xMax - cell.xMin),
  depth: roundCm(cell.yMax - cell.yMin),
  y: 0,
  finish,
});

export const deriveFloorRectangles = (
  storey: ResolvedStorey,
): readonly FloorRectangle3d[] =>
  Option.match(floorRegionFor(storey), {
    onNone: () => [],
    onSome: (region) => {
      const { xs, ys } = gridCoordinates(storey, region);
      return gridCells(xs, ys)
        .filter((cell) => cellIsFloor(region, storey.voids, cell))
        .map((cell, index) => {
          const room = storey.rooms.find((room) =>
            pointInsideRoom(room, cellCenter(cell)),
          );
          return floorRectangleFromCell(index, cell, roomFloorFinish(room));
        });
    },
  });

/**
 * Full closed storey footprint including stair and void openings, used to close
 * the roof-shadow caster over interior shafts.
 */
export const deriveStoreyFootprint = (
  storey: ResolvedStorey,
): readonly PlanRect[] =>
  Option.match(floorRegionFor(storey), {
    onNone: () => [],
    onSome: (region) => {
      const { xs, ys } = gridCoordinates(storey, region);
      return gridCells(xs, ys)
        .filter((cell) => insideRegion(region, cellCenter(cell)))
        .map((cell) => ({
          xMin: roundCm(cell.xMin),
          xMax: roundCm(cell.xMax),
          yMin: roundCm(cell.yMin),
          yMax: roundCm(cell.yMax),
        }));
    },
  });
