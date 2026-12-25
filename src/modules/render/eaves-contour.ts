import type { SiteFeature } from "../plan/domain-objects.js";
import { faceVertices, isGridCentimetre } from "../plan/geometry.js";
import type { Point, Wall } from "../plan/model.js";

type Edge = Readonly<{ start: Point; end: Point }>;
type Span = Readonly<{ left: number; right: number }>;
type Strip = Span & Readonly<{ bottom: number; top: number }>;
type Extent = Readonly<{
  left: number;
  right: number;
  bottom: number;
  top: number;
}>;

const edgeBox = ({ start, end }: Edge): Strip => ({
  left: Math.min(start.x, end.x),
  right: Math.max(start.x, end.x),
  bottom: Math.min(start.y, end.y),
  top: Math.max(start.y, end.y),
});

const contact = (a: Strip, b: Strip) => ({
  width: Math.min(a.right, b.right) - Math.max(a.left, b.left),
  height: Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom),
});

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

const isSimpleBoundary = (edges: readonly Edge[]): boolean =>
  edges.length >= 4 &&
  edges.every((edge, index) => {
    if (edge.start.x !== edge.end.x && edge.start.y !== edge.end.y)
      return false;
    const box = edgeBox(edge);
    return edges.slice(index + 1).every((other, offset) => {
      const { width, height } = contact(box, edgeBox(other));
      if (width < 0 || height < 0) return true;
      const adjacent =
        offset === 0 || (index === 0 && offset === edges.length - 2);
      return adjacent && width === 0 && height === 0;
    });
  });

const toMillimetres = (value: number): number => value * 10;

const footprintVertices = (site: SiteFeature): readonly Point[] => {
  const { points, bounds } = site.value;
  if (points && points.length >= 3) {
    if (!points.every(({ x, y }) => isGridCentimetre(x) && isGridCentimetre(y)))
      return [];
    return points.map(({ x, y }) => ({
      x: toMillimetres(x),
      y: toMillimetres(y),
    }));
  }
  if (!bounds) return [];
  const { x, y, width, height } = bounds;
  if (
    width <= 0 ||
    height <= 0 ||
    ![x, y, width, height].every(isGridCentimetre)
  )
    return [];
  return faceVertices({
    x: toMillimetres(x),
    y: toMillimetres(y),
    width: toMillimetres(width),
    height: toMillimetres(height),
  });
};

const sortedLevels = (levels: readonly number[]) =>
  [...new Set(levels)].sort((a, b) => a - b);

const footprintStrips = (feature: SiteFeature): readonly Strip[] => {
  const vertices = footprintVertices(feature);
  const edges = vertices
    .map((start, index) => ({
      start,
      end: vertices[index + 1] ?? vertices[0] ?? start,
    }))
    .filter(({ start, end }) => !samePoint(start, end));
  if (!isSimpleBoundary(edges)) return [];

  const vertical = edges
    .filter(({ start, end }) => start.x === end.x)
    .map(edgeBox);
  const levels = sortedLevels(vertices.map(({ y }) => y));
  return levels.slice(1).flatMap((top, index) => {
    const bottom = levels[index] ?? top;
    const crossings = vertical
      .filter((edge) => edge.bottom <= bottom && edge.top >= top)
      .map(({ left }) => left)
      .sort((a, b) => a - b);
    // Between successive vertex levels the polygon interior alternates at each crossing.
    return crossings.flatMap((left, i) => {
      const right = crossings[i + 1];
      return i % 2 === 0 && right !== undefined
        ? [{ left, right, bottom, top }]
        : [];
    });
  });
};

const extentOf = (points: readonly Point[]): Extent => ({
  left: Math.min(...points.map(({ x }) => x)),
  right: Math.max(...points.map(({ x }) => x)),
  bottom: Math.min(...points.map(({ y }) => y)),
  top: Math.max(...points.map(({ y }) => y)),
});

const wallExtent = (walls: readonly Wall[]): Extent | undefined => {
  const points = walls
    .filter((wall) => wall.kind !== "virtual")
    .flatMap(({ a, b }) => [a, b])
    .map(({ x, y }) => ({ x: toMillimetres(x), y: toMillimetres(y) }));
  return points.length > 0 ? extentOf(points) : undefined;
};

const enclosingMargins = (eaves: Extent, walls: Extent): readonly number[] => {
  const enclosesWalls =
    eaves.left <= walls.left &&
    eaves.right >= walls.right &&
    eaves.bottom <= walls.bottom &&
    eaves.top >= walls.top;
  if (!enclosesWalls) return [];
  return [
    walls.left - eaves.left,
    eaves.right - walls.right,
    walls.bottom - eaves.bottom,
    eaves.top - walls.top,
  ].filter((margin) => margin > 0);
};

const authoredOverhang = (
  walls: readonly Wall[],
  eaves: readonly SiteFeature[],
): number => {
  const wallBounds = wallExtent(walls);
  if (!wallBounds) return 0;
  const margins = eaves.flatMap((feature) => {
    const points = footprintVertices(feature);
    return points.length >= 3
      ? enclosingMargins(extentOf(points), wallBounds)
      : [];
  });
  return margins.length > 0 ? Math.min(...margins) : 0;
};

const spreadStrips = (
  strips: readonly Strip[],
  distance: number,
): readonly Strip[] =>
  distance === 0
    ? strips
    : strips.map(({ left, right, bottom, top }) => ({
        left: left - distance,
        right: right + distance,
        bottom: bottom - distance,
        top: top + distance,
      }));

const canopyAttaches = (canopy: readonly Strip[], eaves: readonly Strip[]) =>
  canopy.some((strip) =>
    eaves.some((roof) => {
      const { width, height } = contact(strip, roof);
      return width >= 0 && height >= 0 && (width > 0 || height > 0);
    }),
  );

const coveredSpans = (
  strips: readonly Strip[],
  bottom: number,
  top: number,
): readonly Span[] => {
  const covered: Span[] = [];
  const sorted = strips
    .filter((strip) => strip.bottom <= bottom && strip.top >= top)
    .sort((a, b) => a.left - b.left);
  for (const { left, right } of sorted) {
    const previous = covered.at(-1);
    if (previous && previous.right >= left) {
      covered[covered.length - 1] = {
        left: previous.left,
        right: Math.max(previous.right, right),
      };
    } else {
      covered.push({ left, right });
    }
  }
  return covered;
};

const exposedSpans = (
  inside: readonly Span[],
  across: readonly Span[],
): readonly Span[] =>
  inside.flatMap(({ left, right }) => {
    const exposed: Span[] = [];
    let cursor = left;
    for (const span of across) {
      if (span.right <= cursor) continue;
      if (span.left >= right) break;
      if (span.left > cursor) exposed.push({ left: cursor, right: span.left });
      cursor = Math.max(cursor, span.right);
      if (cursor >= right) break;
    }
    if (cursor < right) exposed.push({ left: cursor, right });
    return exposed;
  });

const horizontalEdge = (y: number, from: number, to: number): Edge => ({
  start: { x: from, y },
  end: { x: to, y },
});

const exposedEdges = (strips: readonly Strip[]): readonly Edge[] => {
  const levels = sortedLevels(
    strips.flatMap(({ bottom, top }) => [bottom, top]),
  );
  let below: readonly Span[] = [];
  return levels.flatMap((y, index) => {
    const top = levels[index + 1];
    const above = top === undefined ? [] : coveredSpans(strips, y, top);
    // Orient exposed edges with roof coverage on their left.
    const edges = [
      ...exposedSpans(above, below).map(({ left, right }) =>
        horizontalEdge(y, left, right),
      ),
      ...exposedSpans(below, above).map(({ left, right }) =>
        horizontalEdge(y, right, left),
      ),
    ];
    if (top !== undefined) {
      for (const { left, right } of above) {
        edges.push(
          { start: { x: left, y: top }, end: { x: left, y } },
          { start: { x: right, y }, end: { x: right, y: top } },
        );
      }
    }
    below = above;
    return edges;
  });
};

const pointKey = ({ x, y }: Point): string => `${x},${y}`;
const direction = ({ start, end }: Edge): Point => ({
  x: Math.sign(end.x - start.x),
  y: Math.sign(end.y - start.y),
});

const turnsLeft = (from: Edge, to: Edge): boolean => {
  const a = direction(from);
  const b = direction(to);
  return a.x * b.y > a.y * b.x;
};

const exteriorRings = (
  edges: readonly Edge[],
): readonly (readonly Point[])[] => {
  const outgoing = new Map<string, Edge[]>();
  for (const edge of edges) {
    const key = pointKey(edge.start);
    const choices = outgoing.get(key);
    if (choices) choices.push(edge);
    else outgoing.set(key, [edge]);
  }

  const visited = new Set<Edge>();
  const rings: Point[][] = [];
  for (const first of edges) {
    if (visited.has(first)) continue;
    const corners: Point[] = [];
    let area = 0;
    let edge: Edge | undefined = first;
    while (edge && !visited.has(edge)) {
      const incoming: Edge = edge;
      visited.add(incoming);
      const { start, end } = incoming;
      area +=
        (start.x - first.start.x) * (end.y - first.start.y) -
        (end.x - first.start.x) * (start.y - first.start.y);

      const choices = outgoing.get(pointKey(end)) ?? [];
      // At a shared corner, take the left turn to keep the two contours separate.
      edge =
        choices.find((choice) => turnsLeft(incoming, choice)) ?? choices[0];
      if (edge && !samePoint(direction(incoming), direction(edge)))
        corners.push(end);
    }
    if (edge === first && area > 0)
      rings.push(corners.map(({ x, y }) => ({ x: x / 10, y: y / 10 })));
  }
  return rings;
};

export const eavesContours = (
  features: readonly SiteFeature[],
  walls: readonly Wall[] = [],
) => {
  const eaves: Strip[] = [];
  const outlined = new Set<SiteFeature>();
  const canopies = new Set<SiteFeature>();
  const outlinedEaves: SiteFeature[] = [];
  for (const feature of features) {
    if (feature.value.variant !== "eaves") continue;
    const strips = footprintStrips(feature);
    if (strips.length === 0) continue;
    outlined.add(feature);
    outlinedEaves.push(feature);
    eaves.push(...strips);
  }
  const overhang = authoredOverhang(walls, outlinedEaves);
  const cover = [...eaves];
  if (eaves.length > 0) {
    for (const feature of features) {
      if (feature.value.variant !== "driveway") continue;
      const strips = footprintStrips(feature);
      if (canopyAttaches(strips, eaves)) {
        cover.push(...spreadStrips(strips, overhang));
        canopies.add(feature);
      }
    }
  }
  return { outlined, canopies, rings: exteriorRings(exposedEdges(cover)) };
};
