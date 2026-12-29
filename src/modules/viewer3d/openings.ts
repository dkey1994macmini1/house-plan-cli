import * as Option from "effect/Option";
import type { Opening, Point, Wall, WallSegment } from "../plan/index.js";
import {
  type PlanRect,
  planRectToBox3d,
  roundCm,
  worldPointFromPlan,
} from "./coordinates.js";
import type {
  AxisAlignedBox3d,
  Door3d,
  DoorLeaf3d,
  MullionCue,
  Window3d,
} from "./model.js";
import {
  hostedOpeningsForWall,
  solidWallSegment,
  wallPlanRect,
} from "./walls.js";

export const doorLeafThicknessCm = 4;
const slidingPanelShare = 0.55;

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

const hingedLeaf = (
  id: string,
  hingeSide: "left" | "right",
  hinge: Point,
  openEnd: Point,
  heightCm: number,
): DoorLeaf3d => ({
  id,
  kind: "hinged",
  hingeSide,
  hinge: worldPointFromPlan(hinge),
  openEnd: worldPointFromPlan(openEnd),
  bounds: planRectToBox3d(
    leafPlanRect(hinge, openEnd, doorLeafThicknessCm),
    0,
    heightCm,
  ),
  thicknessCm: doorLeafThicknessCm,
});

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

const slidingLeaves = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  heightCm: number,
): readonly DoorLeaf3d[] => {
  const { start, end } = segment.openingEndpoints(opening);
  const offset = wall.thickness / 4;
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
  return panels.map(([from, to], index) => ({
    id: `${opening.id}:leaf:${index + 1}`,
    kind: "sliding",
    hingeSide: null,
    hinge: null,
    openEnd: null,
    bounds: planRectToBox3d(
      leafPlanRect(from, to, doorLeafThicknessCm),
      0,
      heightCm,
    ),
    thicknessCm: doorLeafThicknessCm,
  }));
};

const doubleHingedLeaves = (
  segment: WallSegment,
  opening: Opening,
  geometry: Readonly<{ hinge: Point; openLeaf: Point }>,
  heightCm: number,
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
  return [
    hingedLeaf(`${opening.id}:leaf:left`, "left", start, leftOpenEnd, heightCm),
    hingedLeaf(
      `${opening.id}:leaf:right`,
      "right",
      end,
      rightOpenEnd,
      heightCm,
    ),
  ];
};

const doorLeavesFor = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  heightCm: number,
): readonly DoorLeaf3d[] => {
  if (opening.variant === "sliding")
    return slidingLeaves(wall, segment, opening, heightCm);
  const geometry = segment.doorGeometry(opening);
  if (!geometry) return [];
  if (opening.variant === "double")
    return doubleHingedLeaves(segment, opening, geometry, heightCm);
  const hingeSide = opening.hinge === "right" ? "right" : "left";
  return [
    hingedLeaf(
      `${opening.id}:leaf`,
      hingeSide,
      geometry.hinge,
      geometry.openLeaf,
      heightCm,
    ),
  ];
};

type WindowAperture = Readonly<{
  wall: Wall;
  tStart: number;
  tEnd: number;
  yMin: number;
  yMax: number;
}>;

const windowApertureFor = (
  wall: Wall,
  opening: Opening,
  sillHeightCm: number,
  topHeightCm: number,
): WindowAperture => ({
  wall,
  tStart: opening.offset,
  tEnd: opening.offset + opening.width,
  yMin: sillHeightCm,
  yMax: topHeightCm,
});

const insetWindowAperture = (
  aperture: WindowAperture,
  inset: number,
): WindowAperture => ({
  wall: aperture.wall,
  tStart: aperture.tStart + inset,
  tEnd: aperture.tEnd - inset,
  yMin: aperture.yMin + inset,
  yMax: aperture.yMax - inset,
});

const mullionCuesByVariant: Readonly<Record<string, MullionCue>> = {
  casement: "vertical",
  "tilt-turn": "horizontal",
  sliding: "vertical",
};

const mullionCueFor = (variant: string): MullionCue =>
  mullionCuesByVariant[variant] ?? "none";

const windowBandBox = (
  wall: Wall,
  tStart: number,
  tEnd: number,
  depth: number,
  yMin: number,
  yMax: number,
): AxisAlignedBox3d =>
  planRectToBox3d(wallPlanRect(wall, tStart, tEnd, depth), yMin, yMax);

const windowBarThickness = (widthCm: number, heightCm: number): number =>
  Math.min(4, widthCm / 4, heightCm / 4);

const windowFrameBoxes = (
  aperture: WindowAperture,
  depth: number,
  bar: number,
): readonly AxisAlignedBox3d[] => {
  const { wall, tStart, tEnd, yMin, yMax } = aperture;
  return [
    windowBandBox(wall, tStart, tEnd, depth, yMax - bar, yMax),
    windowBandBox(wall, tStart, tEnd, depth, yMin, yMin + bar),
    windowBandBox(wall, tStart, tStart + bar, depth, yMin + bar, yMax - bar),
    windowBandBox(wall, tEnd - bar, tEnd, depth, yMin + bar, yMax - bar),
  ];
};

const windowPaneBox = (
  inner: WindowAperture,
  thickness: number,
): AxisAlignedBox3d =>
  windowBandBox(
    inner.wall,
    inner.tStart,
    inner.tEnd,
    thickness,
    inner.yMin,
    inner.yMax,
  );

const windowMullions = (
  inner: WindowAperture,
  cue: MullionCue,
  depth: number,
  bar: number,
): readonly AxisAlignedBox3d[] => {
  if (cue === "none") return [];
  const thickness = Math.min(3, bar);
  if (thickness <= 0) return [];
  if (cue === "vertical") {
    const center = (inner.tStart + inner.tEnd) / 2;
    return [
      windowBandBox(
        inner.wall,
        center - thickness / 2,
        center + thickness / 2,
        depth,
        inner.yMin,
        inner.yMax,
      ),
    ];
  }
  const center = (inner.yMin + inner.yMax) / 2;
  return [
    windowBandBox(
      inner.wall,
      inner.tStart,
      inner.tEnd,
      depth,
      center - thickness / 2,
      center + thickness / 2,
    ),
  ];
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
  const bar = windowBarThickness(opening.width, heightCm);
  if (!(bar > 0)) return [];
  const frameDepth = Math.min(wall.thickness, 8);
  const paneThickness = Math.min(2, wall.thickness);
  if (!(frameDepth > 0) || !(paneThickness > 0)) return [];
  const aperture = windowApertureFor(wall, opening, sillHeightCm, topHeightCm);
  const inner = insetWindowAperture(aperture, bar);
  const mullionCue = mullionCueFor(opening.variant);
  const window: Window3d = {
    id: opening.id,
    name: opening.name,
    wallId: wall.id,
    wallName: wall.name,
    variant: opening.variant,
    exteriorSegmentId: wall.kind === "exterior" ? wall.id : null,
    offsetCm: roundCm(opening.offset),
    widthCm: roundCm(opening.width),
    sillHeightCm,
    heightCm,
    topHeightCm,
    authored: vertical.authored,
    clamped: vertical.clamped,
    mullionCue,
    openingBounds: planRectToBox3d(
      wallPlanRect(
        aperture.wall,
        aperture.tStart,
        aperture.tEnd,
        wall.thickness,
      ),
      sillHeightCm,
      topHeightCm,
    ),
    frame: windowFrameBoxes(aperture, frameDepth, bar),
    pane: windowPaneBox(inner, paneThickness),
    mullions: windowMullions(inner, mullionCue, frameDepth, bar),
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
