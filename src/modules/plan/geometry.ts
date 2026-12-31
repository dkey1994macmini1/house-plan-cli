import type { Bounds, Point, Wall } from "./model.js";

export const isGridCentimetre = (value: number): boolean =>
  Number.isFinite(value) && Number.isInteger(value * 10);

/** Whether an angle is a finite degree value in [0, 360) on the 0.1 degree grid. */
export const isGridAngle = (value: number): boolean =>
  Number.isFinite(value) &&
  value >= 0 &&
  value < 360 &&
  Number.isInteger(value * 10);

/** Normalizes any finite angle into [0, 360) on the 0.1 degree grid. */
export const canonicalAngle = (value: number): number => {
  if (!Number.isFinite(value)) return value;
  const normalized = ((value % 360) + 360) % 360;
  const rounded = Math.round(normalized * 10) / 10;
  return rounded === 0 || rounded === 360 ? 0 : rounded;
};

/** Canonical public-cm representation backed by integer millimetres. */
export const canonicalCentimetre = (value: number): number =>
  Math.round(value * 10) / 10;

export const hasOnlyGridCentimetres = (values: readonly number[]): boolean =>
  values.every(isGridCentimetre);

export const boundsFromCenter = (
  center: Point,
  width: number,
  height: number,
): Bounds => ({
  x: center.x - width / 2,
  y: center.y - height / 2,
  width,
  height,
});

export type OrientedRect = Readonly<{
  center: Point;
  width: number;
  height: number;
  rotationDeg: number;
}>;

const EPSILON = 1e-9;

type Axes = Readonly<{ x: Point; y: Point }>;

const cardinalAxes = (rotationDeg: number): Axes | undefined => {
  switch (rotationDeg) {
    case 0:
      return { x: { x: 1, y: 0 }, y: { x: 0, y: 1 } };
    case 90:
      return { x: { x: 0, y: 1 }, y: { x: -1, y: 0 } };
    case 180:
      return { x: { x: -1, y: 0 }, y: { x: 0, y: -1 } };
    case 270:
      return { x: { x: 0, y: -1 }, y: { x: 1, y: 0 } };
    default:
      return undefined;
  }
};

const rotatedAxes = (rotationDeg: number): Axes => {
  const cardinal = cardinalAxes(rotationDeg);
  if (cardinal) return cardinal;
  const radians = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: { x: cos, y: sin }, y: { x: -sin, y: cos } };
};

const isCardinalRotation = (rotationDeg: number): boolean =>
  cardinalAxes(rotationDeg) !== undefined;

/** Rotates a point counter-clockwise around a centre in plan coordinates. */
export const rotatePointAround = (
  point: Point,
  center: Point,
  rotationDeg: number,
): Point => {
  const axes = rotatedAxes(rotationDeg);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * axes.x.x + dy * axes.y.x,
    y: center.y + dx * axes.x.y + dy * axes.y.y,
  };
};

export const orientedRectCorners = (
  rect: OrientedRect,
): readonly [Point, Point, Point, Point] => {
  const axes = rotatedAxes(rect.rotationDeg);
  const halfWidth = rect.width / 2;
  const halfHeight = rect.height / 2;
  const corner = (localX: number, localY: number): Point => ({
    x: rect.center.x + localX * axes.x.x + localY * axes.y.x,
    y: rect.center.y + localX * axes.x.y + localY * axes.y.y,
  });
  return [
    corner(-halfWidth, -halfHeight),
    corner(halfWidth, -halfHeight),
    corner(halfWidth, halfHeight),
    corner(-halfWidth, halfHeight),
  ];
};

export const orientedRectBounds = (rect: OrientedRect): Bounds => {
  if (isCardinalRotation(rect.rotationDeg)) {
    const swapped = rect.rotationDeg === 90 || rect.rotationDeg === 270;
    return boundsFromCenter(
      rect.center,
      swapped ? rect.height : rect.width,
      swapped ? rect.width : rect.height,
    );
  }
  const corners = orientedRectCorners(rect);
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(...xs) - x,
    height: Math.max(...ys) - y,
  };
};

export const orientedRectsOverlap = (
  left: OrientedRect,
  right: OrientedRect,
): boolean => {
  const leftAxes = rotatedAxes(left.rotationDeg);
  const rightAxes = rotatedAxes(right.rotationDeg);
  const leftCorners = orientedRectCorners(left);
  const rightCorners = orientedRectCorners(right);
  const overlapsOnAxis = (axis: Point): boolean => {
    const project = (corners: readonly Point[]) => {
      const values = corners.map(
        (point) => point.x * axis.x + point.y * axis.y,
      );
      return { min: Math.min(...values), max: Math.max(...values) };
    };
    const leftProjection = project(leftCorners);
    const rightProjection = project(rightCorners);
    return (
      leftProjection.max > rightProjection.min + EPSILON &&
      rightProjection.max > leftProjection.min + EPSILON
    );
  };
  return [leftAxes.x, leftAxes.y, rightAxes.x, rightAxes.y].every(
    overlapsOnAxis,
  );
};

export const orientedRectOverlapsBounds = (
  rect: OrientedRect,
  bounds: Bounds,
): boolean => {
  if (isCardinalRotation(rect.rotationDeg)) {
    return boundsOverlap(orientedRectBounds(rect), bounds);
  }
  const other: OrientedRect = {
    center: {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    },
    width: bounds.width,
    height: bounds.height,
    rotationDeg: 0,
  };
  return orientedRectsOverlap(rect, other);
};

export const orientedRectContainsPoint = (
  rect: OrientedRect,
  point: Point,
): boolean => {
  const axes = rotatedAxes(rect.rotationDeg);
  const dx = point.x - rect.center.x;
  const dy = point.y - rect.center.y;
  const localX = dx * axes.x.x + dy * axes.x.y;
  const localY = dx * axes.y.x + dy * axes.y.y;
  return (
    Math.abs(localX) <= rect.width / 2 + EPSILON &&
    Math.abs(localY) <= rect.height / 2 + EPSILON
  );
};

export const orientedRectContainsBounds = (
  rect: OrientedRect,
  inner: Bounds,
): boolean =>
  faceVertices(inner).every((point) => orientedRectContainsPoint(rect, point));

export const orientedRectHorizontalChordWidth = (
  rect: OrientedRect,
): number => {
  if (isCardinalRotation(rect.rotationDeg)) {
    const swapped = rect.rotationDeg === 90 || rect.rotationDeg === 270;
    return swapped ? rect.height : rect.width;
  }
  const radians = (rect.rotationDeg * Math.PI) / 180;
  const horizontal = Math.abs(Math.cos(radians));
  const vertical = Math.abs(Math.sin(radians));
  return Math.min(rect.width / horizontal, rect.height / vertical);
};

export const containsPoint = (bounds: Bounds, point: Point): boolean =>
  point.x >= bounds.x &&
  point.x <= bounds.x + bounds.width &&
  point.y >= bounds.y &&
  point.y <= bounds.y + bounds.height;

export const containsBounds = (outer: Bounds, inner: Bounds): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

export const boundsOverlap = (left: Bounds, right: Bounds): boolean =>
  left.x < right.x + right.width &&
  right.x < left.x + left.width &&
  left.y < right.y + right.height &&
  right.y < left.y + left.height;

export const sameBounds = (left: Bounds, right: Bounds): boolean =>
  left.x === right.x &&
  left.y === right.y &&
  left.width === right.width &&
  left.height === right.height;

export const wallLength = (wall: Wall): number =>
  Math.abs(wall.a.x - wall.b.x) + Math.abs(wall.a.y - wall.b.y);

const key = (start: Point, end: Point): string =>
  `${start.x},${start.y}:${end.x},${end.y}`;

/** Returns a rectangular face only when all four authored boundary segments close it. */
export const extractSingleRectangularFace = (
  walls: readonly Wall[],
): Bounds | undefined => {
  if (walls.length < 4) return undefined;
  const xs = [
    ...new Set(walls.flatMap((wall) => [wall.a.x, wall.b.x])),
  ].toSorted((a, b) => a - b);
  const ys = [
    ...new Set(walls.flatMap((wall) => [wall.a.y, wall.b.y])),
  ].toSorted((a, b) => a - b);
  const [minX, maxX] = xs;
  const [minY, maxY] = ys;
  if (
    minX === undefined ||
    maxX === undefined ||
    minY === undefined ||
    maxY === undefined ||
    xs.length !== 2 ||
    ys.length !== 2
  )
    return undefined;
  const face = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  const required = [
    key({ x: minX, y: minY }, { x: maxX, y: minY }),
    key({ x: maxX, y: minY }, { x: maxX, y: maxY }),
    key({ x: maxX, y: maxY }, { x: minX, y: maxY }),
    key({ x: minX, y: maxY }, { x: minX, y: minY }),
  ];
  const authored = new Set(
    walls.flatMap((wall) => [key(wall.a, wall.b), key(wall.b, wall.a)]),
  );
  return required.every((segment) => authored.has(segment)) ? face : undefined;
};

export const faceVertices = (bounds: Bounds): readonly Point[] => [
  { x: bounds.x, y: bounds.y },
  { x: bounds.x + bounds.width, y: bounds.y },
  { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
  { x: bounds.x, y: bounds.y + bounds.height },
];
