import * as Option from "effect/Option";
import {
  type Opening,
  OpeningConfiguration,
  type Point,
  type Wall,
  type WallSegment,
} from "../plan/index.js";
import {
  type PlanRect,
  planRectToBox3d,
  roundCm,
  worldPointFromPlan,
} from "./coordinates.js";
import { horizontalAngleFromY } from "./geometry.js";
import type {
  AxisAlignedBox3d,
  Door3d,
  DoorLeaf3d,
  DoorLeafGeometry3d,
  HorizontalPoint,
  LeafLatchSide,
  MullionCue,
  Vec3,
  Window3d,
  WindowSashMotion3d,
} from "./model.js";
import {
  defaultOpeningStyle,
  leafGeometryForStyle,
  windowGeometryForStyle,
} from "./opening-styles.js";
import {
  hostedOpeningsForWall,
  solidWallSegment,
  wallPlanRect,
} from "./walls.js";

export const doorLeafThicknessCm = 4;
const slidingPanelShare = 0.55;

type LeafAxis = "x" | "z";

const leafAxisBetween = (from: Point, to: Point): LeafAxis =>
  from.y === to.y ? "x" : "z";

const leafPlanRect = (from: Point, to: Point, thickness: number): PlanRect => {
  const half = thickness / 2;
  if (from.y === to.y)
    return {
      xMin: Math.min(from.x, to.x),
      xMax: Math.max(from.x, to.x),
      yMin: from.y - half,
      yMax: from.y + half,
    };
  return {
    xMin: from.x - half,
    xMax: from.x + half,
    yMin: Math.min(from.y, to.y),
    yMax: Math.max(from.y, to.y),
  };
};

const leafWidthSpan = (bounds: AxisAlignedBox3d, axis: LeafAxis): LeafFace =>
  axis === "x"
    ? { axis, wMin: bounds.min.x, wMax: bounds.max.x }
    : { axis, wMin: bounds.min.z, wMax: bounds.max.z };

type LeafFace = Readonly<{
  axis: "x" | "z";
  wMin: number;
  wMax: number;
}>;

const latchSideForHinge = (
  closedBounds: AxisAlignedBox3d,
  closedAxis: LeafAxis,
  hinge: Point,
): LeafLatchSide => {
  const face = leafWidthSpan(closedBounds, closedAxis);
  const hingeWorld = worldPointFromPlan(hinge);
  const hingePosition = closedAxis === "x" ? hingeWorld.x : hingeWorld.z;
  return hingePosition <= (face.wMin + face.wMax) / 2 ? "max" : "min";
};

const leafDetailsFor = (
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  bounds: AxisAlignedBox3d,
  widthAxis: LeafAxis,
  latchSide: LeafLatchSide | null,
): DoorLeafGeometry3d => ({
  bounds,
  widthAxis,
  latchSide,
  ...leafGeometryForStyle(
    { kind, glazed, bounds, widthAxis, latchSide },
    defaultOpeningStyle,
  ),
});

const doorLeaf = (
  id: string,
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  openBounds: AxisAlignedBox3d,
  openAxis: LeafAxis,
  closedGeometry: DoorLeafGeometry3d,
  placement: Readonly<{
    hingeSide: "left" | "right" | null;
    hinge: HorizontalPoint | null;
    openEnd: HorizontalPoint | null;
    closedEnd: HorizontalPoint | null;
  }>,
  latchSide: LeafLatchSide | null,
): DoorLeaf3d => ({
  id,
  kind,
  glazed,
  ...placement,
  latchSide,
  widthAxis: openAxis,
  bounds: openBounds,
  thicknessCm: doorLeafThicknessCm,
  ...leafGeometryForStyle(
    { kind, glazed, bounds: openBounds, widthAxis: openAxis, latchSide },
    defaultOpeningStyle,
  ),
  closed: closedGeometry,
});

const leafGeometryFor = (
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
  latchSide: LeafLatchSide | null,
): DoorLeafGeometry3d => leafDetailsFor(kind, glazed, bounds, axis, latchSide);

const hingedLeaf = (
  id: string,
  hingeSide: "left" | "right",
  hinge: Point,
  openEnd: Point,
  closedEnd: Point,
  heightCm: number,
  glazed: boolean,
): DoorLeaf3d => {
  const closedBounds = planRectToBox3d(
    leafPlanRect(hinge, closedEnd, doorLeafThicknessCm),
    0,
    heightCm,
  );
  const closedAxis = leafAxisBetween(hinge, closedEnd);
  const closedLatchSide = latchSideForHinge(closedBounds, closedAxis, hinge);
  const openBounds = planRectToBox3d(
    leafPlanRect(hinge, openEnd, doorLeafThicknessCm),
    0,
    heightCm,
  );
  const openAxis = leafAxisBetween(hinge, openEnd);
  const openLatchSide = latchSideForHinge(openBounds, openAxis, hinge);
  return doorLeaf(
    id,
    "hinged",
    glazed,
    openBounds,
    openAxis,
    leafGeometryFor(
      "hinged",
      glazed,
      closedBounds,
      closedAxis,
      closedLatchSide,
    ),
    {
      hingeSide,
      hinge: worldPointFromPlan(hinge),
      openEnd: worldPointFromPlan(openEnd),
      closedEnd: worldPointFromPlan(closedEnd),
    },
    openLatchSide,
  );
};

const pointAlong = (from: Point, to: Point, share: number): Point => ({
  x: from.x + (to.x - from.x) * share,
  y: from.y + (to.y - from.y) * share,
});

const shiftedOffWall = (
  wall: Wall,
  point: Point,
  side: 1 | -1,
  offset: number,
): Point =>
  wall.a.y === wall.b.y
    ? { x: point.x, y: point.y + side * offset }
    : { x: point.x + side * offset, y: point.y };

const translatedPoint = (
  point: Point,
  delta: Readonly<{ x: number; y: number }>,
): Point => ({ x: point.x + delta.x, y: point.y + delta.y });

const slidingPanelOpenShift = (
  start: Point,
  end: Point,
): Readonly<{ x: number; y: number }> => ({
  x: (end.x - start.x) * (1 - slidingPanelShare),
  y: (end.y - start.y) * (1 - slidingPanelShare),
});

const slidingLeafOpenSpan = (
  closedFrom: Point,
  closedTo: Point,
  openShift: Readonly<{ x: number; y: number }>,
  leafIndex: number,
): Readonly<{ from: Point; to: Point }> =>
  leafIndex === 0
    ? {
        from: translatedPoint(closedFrom, openShift),
        to: translatedPoint(closedTo, openShift),
      }
    : { from: closedFrom, to: closedTo };

const slidingLeaves = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  heightCm: number,
  glazed: boolean,
): readonly DoorLeaf3d[] => {
  const { start, end } = segment.openingEndpoints(opening);
  const offset = wall.thickness / 4;
  const openShift = slidingPanelOpenShift(start, end);
  const panels: readonly (readonly [Point, Point])[] = [
    [
      shiftedOffWall(wall, start, 1, offset),
      shiftedOffWall(
        wall,
        pointAlong(start, end, slidingPanelShare),
        1,
        offset,
      ),
    ],
    [
      shiftedOffWall(
        wall,
        pointAlong(end, start, slidingPanelShare),
        -1,
        offset,
      ),
      shiftedOffWall(wall, end, -1, offset),
    ],
  ];
  return panels.map(([from, to], index) => {
    const closedBounds = planRectToBox3d(
      leafPlanRect(from, to, doorLeafThicknessCm),
      0,
      heightCm,
    );
    const openSpan = slidingLeafOpenSpan(from, to, openShift, index);
    const openBounds = planRectToBox3d(
      leafPlanRect(openSpan.from, openSpan.to, doorLeafThicknessCm),
      0,
      heightCm,
    );
    const axis = leafAxisBetween(from, to);
    const latchSide: LeafLatchSide = index === 0 ? "max" : "min";
    return doorLeaf(
      `${opening.id}:leaf:${index + 1}`,
      "sliding",
      glazed,
      openBounds,
      axis,
      leafGeometryFor("sliding", glazed, closedBounds, axis, latchSide),
      {
        hingeSide: null,
        hinge: null,
        openEnd: null,
        closedEnd: null,
      },
      latchSide,
    );
  });
};

const overheadLeaf = (
  segment: WallSegment,
  opening: Opening,
  heightCm: number,
  glazed: boolean,
): DoorLeaf3d => {
  const { start, end } = segment.openingEndpoints(opening);
  const bounds = planRectToBox3d(
    leafPlanRect(start, end, doorLeafThicknessCm),
    0,
    heightCm,
  );
  const axis = leafAxisBetween(start, end);
  return doorLeaf(
    `${opening.id}:leaf`,
    "overhead",
    glazed,
    bounds,
    axis,
    leafGeometryFor("overhead", glazed, bounds, axis, null),
    { hingeSide: null, hinge: null, openEnd: null, closedEnd: null },
    null,
  );
};

const doubleHingedLeaves = (
  segment: WallSegment,
  opening: Opening,
  geometry: Readonly<{ hinge: Point; openLeaf: Point }>,
  heightCm: number,
  glazed: boolean,
): readonly DoorLeaf3d[] => {
  const { start, end } = segment.openingEndpoints(opening);
  const openDirection = {
    x: (geometry.openLeaf.x - geometry.hinge.x) / opening.width,
    y: (geometry.openLeaf.y - geometry.hinge.y) / opening.width,
  };
  const halfWidth = opening.width / 2;
  const leftOpenEnd = {
    x: start.x + openDirection.x * halfWidth,
    y: start.y + openDirection.y * halfWidth,
  };
  const rightOpenEnd = {
    x: end.x + openDirection.x * halfWidth,
    y: end.y + openDirection.y * halfWidth,
  };
  const midpoint = pointAlong(start, end, 0.5);
  return [
    hingedLeaf(
      `${opening.id}:leaf:left`,
      "left",
      start,
      leftOpenEnd,
      midpoint,
      heightCm,
      glazed,
    ),
    hingedLeaf(
      `${opening.id}:leaf:right`,
      "right",
      end,
      rightOpenEnd,
      midpoint,
      heightCm,
      glazed,
    ),
  ];
};

const doorLeavesFor = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  heightCm: number,
): readonly DoorLeaf3d[] => {
  const configuration = new OpeningConfiguration(opening);
  const glazed = configuration.isGlazedDoor;
  if (configuration.isOverheadDoor)
    return [overheadLeaf(segment, opening, heightCm, glazed)];
  if (configuration.isSlidingDoor)
    return slidingLeaves(wall, segment, opening, heightCm, glazed);
  const geometry = segment.doorGeometry(opening);
  if (!geometry) return [];
  if (opening.variant === "double")
    return doubleHingedLeaves(segment, opening, geometry, heightCm, glazed);
  const hingeSide = opening.hinge === "right" ? "right" : "left";
  return [
    hingedLeaf(
      `${opening.id}:leaf`,
      hingeSide,
      geometry.hinge,
      geometry.openLeaf,
      geometry.closedLeaf,
      heightCm,
      glazed,
    ),
  ];
};

const mullionCuesByVariant: Readonly<Record<string, MullionCue>> = {
  casement: "vertical",
  "tilt-turn": "horizontal",
  sliding: "vertical",
};

const mullionCueFor = (variant: string): MullionCue =>
  mullionCuesByVariant[variant] ?? "none";

const wallWidthAxis = (wall: Wall): "x" | "z" =>
  wall.a.y === wall.b.y ? "x" : "z";

const wallWorldAxis = (wall: Wall): HorizontalPoint => {
  if (wall.a.y === wall.b.y) {
    const direction = Math.sign(wall.b.x - wall.a.x) || 1;
    return { x: direction, z: 0 };
  }
  const direction = Math.sign(wall.b.y - wall.a.y) || 1;
  return { x: 0, z: -direction };
};

const perpendicularWorldAxis = (axis: HorizontalPoint): HorizontalPoint => ({
  x: -axis.z,
  z: axis.x,
});

const scaledPoint = (
  point: HorizontalPoint,
  scale: number,
): HorizontalPoint => ({
  x: roundCm(point.x * scale),
  z: roundCm(point.z * scale),
});

const translationOf = (point: HorizontalPoint): Vec3 => ({
  x: point.x,
  y: 0,
  z: point.z,
});

const windowSashMotionFor = (
  wall: Wall,
  pane: AxisAlignedBox3d,
  paneWidthCm: number,
  variant: string,
): WindowSashMotion3d | null => {
  if (variant === "fixed") return null;
  const axis = wallWorldAxis(wall);
  const normal = perpendicularWorldAxis(axis);
  const center: HorizontalPoint = {
    x: roundCm((pane.min.x + pane.max.x) / 2),
    z: roundCm((pane.min.z + pane.max.z) / 2),
  };
  if (variant === "sliding") {
    return {
      pivot: center,
      openRotationYRadians: 0,
      openTranslation: translationOf(scaledPoint(axis, 0.32 * paneWidthCm)),
    };
  }
  if (variant === "tilt-turn") {
    return {
      pivot: center,
      openRotationYRadians: 0,
      openTranslation: translationOf(scaledPoint(normal, 5)),
    };
  }
  const horizontalWall = wall.a.y === wall.b.y;
  const pivot: HorizontalPoint = horizontalWall
    ? {
        x: axis.x >= 0 ? pane.min.x : pane.max.x,
        z: center.z,
      }
    : {
        x: center.x,
        z: axis.z >= 0 ? pane.min.z : pane.max.z,
      };
  return {
    pivot,
    openRotationYRadians: horizontalAngleFromY(axis, normal) * 0.55,
    openTranslation: { x: 0, y: 0, z: 0 },
  };
};

const deriveDoorForOpening = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  levelWallHeightCm: number | undefined,
): readonly Door3d[] => {
  const vertical = segment.resolveOpeningVerticalBounds(
    opening,
    levelWallHeightCm,
  );
  if (!Number.isFinite(vertical.heightCm) || vertical.heightCm <= 0) return [];
  const aperture = wallPlanRect(
    wall,
    opening.offset,
    opening.offset + opening.width,
    wall.thickness,
  );
  const door: Door3d = {
    id: opening.id,
    name: opening.name,
    wallId: wall.id,
    wallName: wall.name,
    variant: opening.variant,
    glazed: new OpeningConfiguration(opening).isGlazedDoor,
    exteriorSegmentId: wall.kind === "exterior" ? wall.id : null,
    offsetCm: roundCm(opening.offset),
    widthCm: roundCm(opening.width),
    sillHeightCm: vertical.sillHeightCm,
    heightCm: vertical.heightCm,
    topHeightCm: vertical.topHeightCm,
    authored: vertical.authored,
    clamped: vertical.clamped,
    openingBounds: planRectToBox3d(
      aperture,
      vertical.sillHeightCm,
      vertical.topHeightCm,
    ),
    leaves: doorLeavesFor(wall, segment, opening, vertical.heightCm),
  };
  return [door];
};

export const deriveDoors = (
  walls: readonly Wall[],
  openings: readonly Opening[],
  levelWallHeightCm: number | undefined,
): readonly Door3d[] =>
  walls.flatMap((wall) => {
    const segment = solidWallSegment(wall);
    if (Option.isNone(segment)) return [];
    return hostedOpeningsForWall(wall, openings, segment.value)
      .filter((opening) => opening.type === "door")
      .flatMap((opening) =>
        deriveDoorForOpening(wall, segment.value, opening, levelWallHeightCm),
      );
  });

const paneExtentAlongX = (pane: AxisAlignedBox3d): number =>
  pane.max.x - pane.min.x;

const paneExtentAlongZ = (pane: AxisAlignedBox3d): number =>
  pane.max.z - pane.min.z;

const deriveWindowForOpening = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  levelWallHeightCm: number | undefined,
): readonly Window3d[] => {
  const vertical = segment.resolveOpeningVerticalBounds(
    opening,
    levelWallHeightCm,
  );
  const heightCm = roundCm(vertical.heightCm);
  const sillHeightCm = roundCm(Math.max(0, vertical.sillHeightCm));
  const topHeightCm = roundCm(vertical.topHeightCm);
  if (!Number.isFinite(heightCm) || heightCm <= 0) return [];
  if (!Number.isFinite(topHeightCm) || topHeightCm <= sillHeightCm) return [];
  if (!Number.isFinite(opening.width) || opening.width <= 0) return [];
  const widthCm = roundCm(opening.width);
  const widthAxis = wallWidthAxis(wall);
  const openingBounds = planRectToBox3d(
    wallPlanRect(
      wall,
      opening.offset,
      opening.offset + opening.width,
      wall.thickness,
    ),
    sillHeightCm,
    topHeightCm,
  );
  const mullionCue = mullionCueFor(opening.variant);
  const styled = windowGeometryForStyle(
    { openingBounds, widthAxis, widthCm, heightCm, mullionCue },
    defaultOpeningStyle,
  );
  const paneWidthCm =
    widthAxis === "x"
      ? paneExtentAlongX(styled.pane)
      : paneExtentAlongZ(styled.pane);
  const window: Window3d = {
    id: opening.id,
    name: opening.name,
    wallId: wall.id,
    wallName: wall.name,
    variant: opening.variant,
    exteriorSegmentId: wall.kind === "exterior" ? wall.id : null,
    offsetCm: roundCm(opening.offset),
    widthCm,
    sillHeightCm,
    heightCm,
    topHeightCm,
    authored: vertical.authored,
    clamped: vertical.clamped,
    mullionCue,
    widthAxis,
    openingBounds,
    frame: styled.frame,
    pane: styled.pane,
    mullions: styled.mullions,
    sashMotion: windowSashMotionFor(
      wall,
      styled.pane,
      paneWidthCm,
      opening.variant,
    ),
  };
  return [window];
};

export const deriveWindows = (
  walls: readonly Wall[],
  openings: readonly Opening[],
  levelWallHeightCm: number | undefined,
): readonly Window3d[] =>
  walls.flatMap((wall) => {
    const segment = solidWallSegment(wall);
    if (Option.isNone(segment)) return [];
    return hostedOpeningsForWall(wall, openings, segment.value)
      .filter((opening) => opening.type === "window")
      .flatMap((opening) =>
        deriveWindowForOpening(wall, segment.value, opening, levelWallHeightCm),
      );
  });
