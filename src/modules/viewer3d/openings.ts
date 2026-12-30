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
  MullionCue,
  Vec3,
  Window3d,
  WindowSashMotion3d,
} from "./model.js";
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

type LeafDetails = Readonly<{
  panels: readonly AxisAlignedBox3d[];
  frame: readonly AxisAlignedBox3d[];
  glass: readonly AxisAlignedBox3d[];
  hardware: readonly AxisAlignedBox3d[];
}>;

const emptyLeafDetails = (): LeafDetails => ({
  panels: [],
  frame: [],
  glass: [],
  hardware: [],
});

type LeafFace = Readonly<{
  axis: "x" | "z";
  wMin: number;
  wMax: number;
  tMin: number;
  tMax: number;
  yMin: number;
  yMax: number;
}>;

type LeafLatchSide = "min" | "max" | "center";

const leafFaceOf = (bounds: AxisAlignedBox3d, axis: LeafAxis): LeafFace =>
  axis === "x"
    ? {
        axis,
        wMin: bounds.min.x,
        wMax: bounds.max.x,
        tMin: bounds.min.z,
        tMax: bounds.max.z,
        yMin: bounds.min.y,
        yMax: bounds.max.y,
      }
    : {
        axis,
        wMin: bounds.min.z,
        wMax: bounds.max.z,
        tMin: bounds.min.x,
        tMax: bounds.max.x,
        yMin: bounds.min.y,
        yMax: bounds.max.y,
      };

const orientedBox = (
  axis: "x" | "z",
  wMin: number,
  wMax: number,
  yMin: number,
  yMax: number,
  tMin: number,
  tMax: number,
): AxisAlignedBox3d =>
  axis === "x"
    ? {
        min: { x: roundCm(wMin), y: roundCm(yMin), z: roundCm(tMin) },
        max: { x: roundCm(wMax), y: roundCm(yMax), z: roundCm(tMax) },
      }
    : {
        min: { x: roundCm(tMin), y: roundCm(yMin), z: roundCm(wMin) },
        max: { x: roundCm(tMax), y: roundCm(yMax), z: roundCm(wMax) },
      };

const fullDepthLeafBox = (
  face: LeafFace,
  wMin: number,
  wMax: number,
  yMin: number,
  yMax: number,
): AxisAlignedBox3d =>
  orientedBox(face.axis, wMin, wMax, yMin, yMax, face.tMin, face.tMax);

const centeredDepthLeafBox = (
  face: LeafFace,
  wMin: number,
  wMax: number,
  yMin: number,
  yMax: number,
  depth: number,
): AxisAlignedBox3d => {
  const tMid = (face.tMin + face.tMax) / 2;
  return orientedBox(
    face.axis,
    wMin,
    wMax,
    yMin,
    yMax,
    tMid - depth / 2,
    tMid + depth / 2,
  );
};

const proudLeafBox = (
  face: LeafFace,
  wMin: number,
  wMax: number,
  yMin: number,
  yMax: number,
  proud: number,
): AxisAlignedBox3d =>
  orientedBox(
    face.axis,
    wMin,
    wMax,
    yMin,
    yMax,
    face.tMin - proud,
    face.tMax + proud,
  );

const hardwareLeverLengthCm = 11;
const hardwareHeightCm = 2;
const hardwareProjectionCm = 2;

type HardwareMountSpan = Readonly<{ wMin: number; wMax: number }>;

const latchStileSpan = (
  face: LeafFace,
  latchSide: LeafLatchSide | null,
  stileWidth: number,
): HardwareMountSpan | null => {
  if (latchSide === null) return null;
  if (latchSide === "center") return { wMin: face.wMin, wMax: face.wMax };
  if (latchSide === "max")
    return {
      wMin: Math.max(face.wMin, face.wMax - stileWidth),
      wMax: face.wMax,
    };
  return {
    wMin: face.wMin,
    wMax: Math.min(face.wMax, face.wMin + stileWidth),
  };
};

const leafHardware = (
  face: LeafFace,
  mountSpan: HardwareMountSpan | null,
): readonly AxisAlignedBox3d[] => {
  if (mountSpan === null) return [];
  const spanWidth = mountSpan.wMax - mountSpan.wMin;
  const leverLength = Math.min(hardwareLeverLengthCm, spanWidth);
  if (!(spanWidth > 0) || !(leverLength > 0)) return [];
  const centerW = (mountSpan.wMin + mountSpan.wMax) / 2;
  const wMin = Math.max(mountSpan.wMin, centerW - leverLength / 2);
  const wMax = Math.min(mountSpan.wMax, centerW + leverLength / 2);
  const centerY = Math.min(
    face.yMax - 15,
    Math.max(face.yMin + 15, face.yMin + (face.yMax - face.yMin) * 0.5),
  );
  const yMin = centerY - hardwareHeightCm / 2;
  const yMax = centerY + hardwareHeightCm / 2;
  if (!(wMax > wMin) || !(yMax > yMin)) return [];
  return [
    orientedBox(
      face.axis,
      wMin,
      wMax,
      yMin,
      yMax,
      face.tMin - hardwareProjectionCm,
      face.tMin,
    ),
    orientedBox(
      face.axis,
      wMin,
      wMax,
      yMin,
      yMax,
      face.tMax,
      face.tMax + hardwareProjectionCm,
    ),
  ];
};

const farmhouseMuntinWidthCm = 2.4;
const farmhouseMuntinMaxDepthCm = 3;
const tallWindowHeightCm = 165;
const tallGlazedDoorHeightCm = 200;
const transomHeightCm = 8.5;
const transomCenterShare = 0.77;
const bayColumnCount = (bayWidthCm: number): number =>
  bayWidthCm < 45 ? 1 : bayWidthCm < 85 ? 2 : 3;
const sashPaneRowCount = (heightCm: number): number =>
  heightCm < 115 ? 2 : heightCm < 175 ? 3 : 4;

const glazedPanelColumnCount = (widthCm: number): number =>
  widthCm < 35 ? 1 : widthCm < 75 ? 2 : 3;

const muntinDepthFor = (face: LeafFace): number =>
  Math.min(
    farmhouseMuntinMaxDepthCm,
    Math.max(0.4, (face.tMax - face.tMin) * 0.75),
  );

const glazedLeafDetails = (
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
  latchSide: LeafLatchSide | null,
): LeafDetails => {
  const face = leafFaceOf(bounds, axis);
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const bar = Math.min(6, width * 0.14, height * 0.08);
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (!(bar > 0) || !(paneThickness > 0)) return emptyLeafDetails();
  const innerWMin = face.wMin + bar;
  const innerWMax = face.wMax - bar;
  const innerYMin = face.yMin + bar;
  const innerYMax = face.yMax - bar;
  if (!(innerWMax > innerWMin) || !(innerYMax > innerYMin))
    return emptyLeafDetails();
  const frame: AxisAlignedBox3d[] = [
    fullDepthLeafBox(face, face.wMin, face.wMax, face.yMax - bar, face.yMax),
    fullDepthLeafBox(face, face.wMin, face.wMax, face.yMin, face.yMin + bar),
    fullDepthLeafBox(face, face.wMin, innerWMin, innerYMin, innerYMax),
    fullDepthLeafBox(face, innerWMax, face.wMax, innerYMin, innerYMax),
  ];
  const innerWidth = innerWMax - innerWMin;
  const muntinWidth = Math.min(
    farmhouseMuntinWidthCm,
    innerWidth / 8,
    (innerYMax - innerYMin) / 8,
  );
  const transom =
    height >= tallGlazedDoorHeightCm && muntinWidth > 0
      ? (() => {
          const centerY = face.yMin + height * transomCenterShare;
          const half = transomHeightCm / 2;
          const yMin = Math.max(innerYMin, centerY - half);
          const yMax = Math.min(innerYMax, centerY + half);
          if (!(yMax > yMin)) return null;
          frame.push(fullDepthLeafBox(face, innerWMin, innerWMax, yMin, yMax));
          return { yMin, yMax };
        })()
      : null;
  const columns = glazedPanelColumnCount(innerWidth);
  const lowerYMin = innerYMin;
  const lowerYMax = transom ? transom.yMin : innerYMax;
  const lowerHeight = lowerYMax - lowerYMin;
  const muntinDepth = muntinDepthFor(face);
  const addVerticalMuntin = (centerW: number, yMin: number, yMax: number) => {
    if (!(yMax > yMin)) return;
    frame.push(
      centeredDepthLeafBox(
        face,
        centerW - muntinWidth / 2,
        centerW + muntinWidth / 2,
        yMin,
        yMax,
        muntinDepth,
      ),
    );
  };
  if (muntinWidth > 0) {
    for (let column = 1; column < columns; column += 1) {
      const centerW = innerWMin + (innerWidth * column) / columns;
      if (transom) {
        addVerticalMuntin(centerW, lowerYMin, transom.yMin);
        addVerticalMuntin(centerW, transom.yMax, innerYMax);
      } else {
        addVerticalMuntin(centerW, innerYMin, innerYMax);
      }
    }
    const rows = sashPaneRowCount(lowerHeight);
    for (let row = 1; row < rows; row += 1) {
      const centerY = lowerYMin + (lowerHeight * row) / rows;
      if (!(centerY - muntinWidth / 2 > lowerYMin)) continue;
      frame.push(
        centeredDepthLeafBox(
          face,
          innerWMin,
          innerWMax,
          centerY - muntinWidth / 2,
          centerY + muntinWidth / 2,
          muntinDepth,
        ),
      );
    }
  }
  const glass = [
    centeredDepthLeafBox(
      face,
      innerWMin,
      innerWMax,
      innerYMin,
      innerYMax,
      paneThickness,
    ),
  ];
  return {
    panels: [],
    frame,
    glass,
    hardware: leafHardware(face, latchStileSpan(face, latchSide, bar)),
  };
};

const solidDoorStileWidthCm = 10;
const solidDoorTopRailHeightCm = 12;
const solidDoorBottomRailHeightCm = 22;
const solidDoorMidRailHeightCm = 10;
const solidDoorFrameProudCm = 0.4;
const solidDoorPanelProudCm = 0.3;
const solidDoorPanelRevealCm = 1.2;

const solidLeafDetails = (
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
  latchSide: LeafLatchSide | null,
): LeafDetails => {
  const face = leafFaceOf(bounds, axis);
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const stileWidth = Math.min(solidDoorStileWidthCm, width * 0.16);
  const hardwareMount = latchStileSpan(face, latchSide, stileWidth);
  const topRail = Math.min(solidDoorTopRailHeightCm, height * 0.09);
  const bottomRail = Math.min(solidDoorBottomRailHeightCm, height * 0.16);
  const midRail = Math.min(solidDoorMidRailHeightCm, height * 0.07);
  const innerWMin = face.wMin + stileWidth;
  const innerWMax = face.wMax - stileWidth;
  const innerYMin = face.yMin + bottomRail;
  const innerYMax = face.yMax - topRail;
  if (
    !(innerWMax > innerWMin) ||
    !(innerYMax > innerYMin) ||
    !(stileWidth > 0) ||
    !(topRail > 0) ||
    !(bottomRail > 0)
  )
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount),
    };
  const availableHeight = innerYMax - innerYMin - midRail;
  if (!(availableHeight > 0))
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount),
    };
  const lowerHeight = availableHeight * 0.45;
  const lowerBand = { min: innerYMin, max: innerYMin + lowerHeight };
  const midBand = { min: lowerBand.max, max: lowerBand.max + midRail };
  const upperBand = { min: midBand.max, max: innerYMax };
  const frame = [
    proudLeafBox(
      face,
      face.wMin,
      innerWMin,
      face.yMin,
      face.yMax,
      solidDoorFrameProudCm,
    ),
    proudLeafBox(
      face,
      innerWMax,
      face.wMax,
      face.yMin,
      face.yMax,
      solidDoorFrameProudCm,
    ),
    proudLeafBox(
      face,
      innerWMin,
      innerWMax,
      face.yMax - topRail,
      face.yMax,
      solidDoorFrameProudCm,
    ),
    proudLeafBox(
      face,
      innerWMin,
      innerWMax,
      face.yMin,
      face.yMin + bottomRail,
      solidDoorFrameProudCm,
    ),
    proudLeafBox(
      face,
      innerWMin,
      innerWMax,
      midBand.min,
      midBand.max,
      solidDoorFrameProudCm,
    ),
  ];
  const insetPanel = (
    band: Readonly<{ min: number; max: number }>,
  ): AxisAlignedBox3d | null => {
    const wMin = innerWMin + solidDoorPanelRevealCm;
    const wMax = innerWMax - solidDoorPanelRevealCm;
    const yMin = band.min + solidDoorPanelRevealCm;
    const yMax = band.max - solidDoorPanelRevealCm;
    if (!(wMax > wMin) || !(yMax > yMin)) return null;
    return proudLeafBox(face, wMin, wMax, yMin, yMax, solidDoorPanelProudCm);
  };
  const panels = [insetPanel(lowerBand), insetPanel(upperBand)].filter(
    (panel): panel is AxisAlignedBox3d => panel !== null,
  );
  return {
    panels,
    frame,
    glass: [],
    hardware: leafHardware(face, hardwareMount),
  };
};

type OverheadSlice = Readonly<{ min: number; max: number }>;

const overheadPanelSlices = (
  yMin: number,
  yMax: number,
): readonly OverheadSlice[] => {
  const height = yMax - yMin;
  const count = height >= 100 ? 4 : height >= 48 ? 2 : 1;
  const gap = count > 1 && height >= 20 ? 1.5 : 0;
  const panelHeight = (height - gap * (count - 1)) / count;
  if (!(panelHeight > 0)) return [{ min: yMin, max: yMax }];
  return Array.from({ length: count }, (_, index) => {
    const start = yMin + index * (panelHeight + gap);
    return { min: start, max: start + panelHeight };
  });
};

const overheadPanelBox = (
  face: LeafFace,
  slice: OverheadSlice,
): AxisAlignedBox3d =>
  orientedBox(
    face.axis,
    face.wMin,
    face.wMax,
    slice.min,
    slice.max,
    face.tMin,
    face.tMax,
  );

const overheadGlazedTopDetails = (
  face: LeafFace,
  top: OverheadSlice,
): LeafDetails => {
  const width = face.wMax - face.wMin;
  const panelHeight = top.max - top.min;
  const bar = Math.min(4, panelHeight * 0.22, width * 0.06);
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (!(bar > 0) || !(paneThickness > 0))
    return { panels: [], frame: [], glass: [], hardware: [] };
  const tMid = (face.tMin + face.tMax) / 2;
  const mullion = Math.min(bar, Math.max(1, bar * 0.7));
  const innerWMin = face.wMin + bar;
  const innerWMax = face.wMax - bar;
  const innerYMin = top.min + bar;
  const innerYMax = top.max - bar;
  const liteWidth = (innerWMax - innerWMin - 2 * mullion) / 3;
  if (!(liteWidth > 0) || !(innerYMax > innerYMin))
    return { panels: [], frame: [], glass: [], hardware: [] };
  const frame: AxisAlignedBox3d[] = [
    orientedBox(
      face.axis,
      face.wMin,
      face.wMax,
      top.max - bar,
      top.max,
      face.tMin,
      face.tMax,
    ),
    orientedBox(
      face.axis,
      face.wMin,
      face.wMax,
      top.min,
      top.min + bar,
      face.tMin,
      face.tMax,
    ),
    orientedBox(
      face.axis,
      face.wMin,
      face.wMin + bar,
      innerYMin,
      innerYMax,
      face.tMin,
      face.tMax,
    ),
    orientedBox(
      face.axis,
      face.wMax - bar,
      face.wMax,
      innerYMin,
      innerYMax,
      face.tMin,
      face.tMax,
    ),
  ];
  const glass: AxisAlignedBox3d[] = [];
  for (let index = 0; index < 3; index += 1) {
    const liteMin = innerWMin + index * (liteWidth + mullion);
    const liteMax = liteMin + liteWidth;
    glass.push(
      orientedBox(
        face.axis,
        liteMin,
        liteMax,
        innerYMin,
        innerYMax,
        tMid - paneThickness / 2,
        tMid + paneThickness / 2,
      ),
    );
    if (index < 2)
      frame.push(
        orientedBox(
          face.axis,
          liteMax,
          liteMax + mullion,
          innerYMin,
          innerYMax,
          face.tMin,
          face.tMax,
        ),
      );
  }
  return { panels: [], frame, glass, hardware: [] };
};

const overheadLeafDetails = (
  bounds: AxisAlignedBox3d,
  glazed: boolean,
  axis: LeafAxis,
): LeafDetails => {
  const face = leafFaceOf(bounds, axis);
  const slices = overheadPanelSlices(face.yMin, face.yMax);
  if (!glazed)
    return {
      panels: slices.map((slice) => overheadPanelBox(face, slice)),
      frame: [],
      glass: [],
      hardware: [],
    };
  const top = slices.at(-1);
  if (!top) return emptyLeafDetails();
  const panels = slices
    .slice(0, -1)
    .map((slice) => overheadPanelBox(face, slice));
  const topDetails = overheadGlazedTopDetails(face, top);
  if (topDetails.glass.length === 0)
    return {
      panels: [...panels, overheadPanelBox(face, top)],
      frame: [],
      glass: [],
      hardware: [],
    };
  return {
    panels,
    frame: topDetails.frame,
    glass: topDetails.glass,
    hardware: [],
  };
};

const leafDetailsFor = (
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
  latchSide: LeafLatchSide | null,
): LeafDetails => {
  if (kind === "overhead") return overheadLeafDetails(bounds, glazed, axis);
  if (glazed) return glazedLeafDetails(bounds, axis, latchSide);
  return solidLeafDetails(bounds, axis, latchSide);
};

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
  bounds: openBounds,
  thicknessCm: doorLeafThicknessCm,
  ...leafDetailsFor(kind, glazed, openBounds, openAxis, latchSide),
  closed: closedGeometry,
});

const leafGeometryFor = (
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
  latchSide: LeafLatchSide | null,
): DoorLeafGeometry3d => ({
  bounds,
  ...leafDetailsFor(kind, glazed, bounds, axis, latchSide),
});

const latchSideForHinge = (
  closedBounds: AxisAlignedBox3d,
  closedAxis: LeafAxis,
  hinge: Point,
): LeafLatchSide => {
  const face = leafFaceOf(closedBounds, closedAxis);
  const hingeWorld = worldPointFromPlan(hinge);
  const hingePosition = closedAxis === "x" ? hingeWorld.x : hingeWorld.z;
  return hingePosition <= (face.wMin + face.wMax) / 2 ? "max" : "min";
};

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

const slidingLeaves = (
  wall: Wall,
  segment: WallSegment,
  opening: Opening,
  heightCm: number,
  glazed: boolean,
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
  return panels.map(([from, to], index) => {
    const bounds = planRectToBox3d(
      leafPlanRect(from, to, doorLeafThicknessCm),
      0,
      heightCm,
    );
    const axis = leafAxisBetween(from, to);
    const latchSide: LeafLatchSide = index === 0 ? "max" : "min";
    return doorLeaf(
      `${opening.id}:leaf:${index + 1}`,
      "sliding",
      glazed,
      bounds,
      axis,
      leafGeometryFor("sliding", glazed, bounds, axis, latchSide),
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

const windowFrameFaceCm = 6;
const structuralMullionWidthCm = 7;
const windowFrameThickness = (widthCm: number, heightCm: number): number =>
  Math.min(windowFrameFaceCm, widthCm / 4, heightCm / 4);

const windowBayCount = (widthCm: number): number => {
  if (widthCm < 130) return 1;
  if (widthCm < 220) return 2;
  if (widthCm < 320) return 3;
  return Math.max(3, Math.round(widthCm / 100));
};

const windowFrameBoxes = (
  aperture: WindowAperture,
  depth: number,
  bar: number,
): readonly AxisAlignedBox3d[] => {
  const { wall, tStart, tEnd, yMin, yMax } = aperture;
  const sillDepth = Math.min(wall.thickness + 2, depth + 2);
  return [
    windowBandBox(wall, tStart, tEnd, depth, yMax - bar, yMax),
    windowBandBox(wall, tStart, tEnd, sillDepth, yMin, yMin + bar),
    windowBandBox(wall, tStart, tStart + bar, depth, yMin + bar, yMax - bar),
    windowBandBox(wall, tEnd - bar, tEnd, depth, yMin + bar, yMax - bar),
  ];
};

type WindowBay = Readonly<{ tStart: number; tEnd: number }>;
type WindowBayLayout = Readonly<{
  mullions: readonly AxisAlignedBox3d[];
  bays: readonly WindowBay[];
}>;

const windowBayLayout = (
  inner: WindowAperture,
  widthCm: number,
  depth: number,
): WindowBayLayout => {
  const innerWidth = inner.tEnd - inner.tStart;
  if (!(innerWidth > 0)) return { mullions: [], bays: [] };
  const bayCount = windowBayCount(widthCm);
  if (bayCount <= 1)
    return {
      mullions: [],
      bays: [{ tStart: inner.tStart, tEnd: inner.tEnd }],
    };
  const mullionWidth = Math.min(
    structuralMullionWidthCm,
    innerWidth / (bayCount * 4),
  );
  const bayWidth = (innerWidth - (bayCount - 1) * mullionWidth) / bayCount;
  if (!(bayWidth > 0) || !(mullionWidth > 0))
    return {
      mullions: [],
      bays: [{ tStart: inner.tStart, tEnd: inner.tEnd }],
    };
  const bays = Array.from({ length: bayCount }, (_, index) => {
    const tStart = inner.tStart + index * (bayWidth + mullionWidth);
    return { tStart, tEnd: tStart + bayWidth };
  });
  const mullions = Array.from({ length: bayCount - 1 }, (_, index) => {
    const boundary = bays[index + 1]?.tStart ?? inner.tEnd;
    return windowBandBox(
      inner.wall,
      boundary - mullionWidth,
      boundary,
      depth,
      inner.yMin,
      inner.yMax,
    );
  });
  return { mullions, bays };
};

const windowTransomBox = (
  aperture: WindowAperture,
  inner: WindowAperture,
  depth: number,
  heightCm: number,
): AxisAlignedBox3d | null => {
  if (heightCm < tallWindowHeightCm) return null;
  const half = transomHeightCm / 2;
  const centerY =
    aperture.yMin + (aperture.yMax - aperture.yMin) * transomCenterShare;
  const yMin = Math.max(inner.yMin, centerY - half);
  const yMax = Math.min(inner.yMax, centerY + half);
  if (!(yMax > yMin)) return null;
  return windowBandBox(inner.wall, inner.tStart, inner.tEnd, depth, yMin, yMax);
};

const windowMuntins = (
  inner: WindowAperture,
  bays: readonly WindowBay[],
  transom: AxisAlignedBox3d | null,
  widthCm: number,
  heightCm: number,
  depth: number,
): readonly AxisAlignedBox3d[] => {
  if (widthCm < 50 || heightCm < 50) return [];
  const innerWidth = inner.tEnd - inner.tStart;
  const innerHeight = inner.yMax - inner.yMin;
  const muntinWidth = Math.min(
    farmhouseMuntinWidthCm,
    innerWidth / 12,
    innerHeight / 12,
  );
  if (!(muntinWidth > 0)) return [];
  const muntinDepth = Math.min(
    farmhouseMuntinMaxDepthCm,
    Math.max(0.4, depth * 0.55),
  );
  const muntins: AxisAlignedBox3d[] = [];
  for (const bay of bays) {
    const bayWidth = bay.tEnd - bay.tStart;
    const columns = bayColumnCount(bayWidth);
    for (let column = 1; column < columns; column += 1) {
      const center = bay.tStart + (bayWidth * column) / columns;
      const tMin = center - muntinWidth / 2;
      const tMax = center + muntinWidth / 2;
      if (transom) {
        if (transom.min.y > inner.yMin)
          muntins.push(
            windowBandBox(
              inner.wall,
              tMin,
              tMax,
              muntinDepth,
              inner.yMin,
              transom.min.y,
            ),
          );
        if (inner.yMax > transom.max.y)
          muntins.push(
            windowBandBox(
              inner.wall,
              tMin,
              tMax,
              muntinDepth,
              transom.max.y,
              inner.yMax,
            ),
          );
      } else {
        muntins.push(
          windowBandBox(
            inner.wall,
            tMin,
            tMax,
            muntinDepth,
            inner.yMin,
            inner.yMax,
          ),
        );
      }
    }
  }
  const lowerYMin = inner.yMin;
  const lowerYMax = transom ? transom.min.y : inner.yMax;
  const lowerHeight = lowerYMax - lowerYMin;
  if (lowerHeight > 0) {
    const rows = sashPaneRowCount(lowerHeight);
    for (let row = 1; row < rows; row += 1) {
      const centerY = lowerYMin + (lowerHeight * row) / rows;
      const yMin = centerY - muntinWidth / 2;
      const yMax = centerY + muntinWidth / 2;
      if (!(yMin > lowerYMin) || !(yMax < lowerYMax)) continue;
      for (const bay of bays)
        muntins.push(
          windowBandBox(
            inner.wall,
            bay.tStart,
            bay.tEnd,
            muntinDepth,
            yMin,
            yMax,
          ),
        );
    }
  }
  return muntins;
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
  inner: WindowAperture,
  pane: AxisAlignedBox3d,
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
    const paneWidthCm = inner.tEnd - inner.tStart;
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
  const frameWidth = windowFrameThickness(opening.width, heightCm);
  if (!(frameWidth > 0)) return [];
  const frameDepth = Math.min(wall.thickness, 8);
  const paneThickness = Math.min(2, wall.thickness);
  if (!(frameDepth > 0) || !(paneThickness > 0)) return [];
  const aperture = windowApertureFor(wall, opening, sillHeightCm, topHeightCm);
  const inner = insetWindowAperture(aperture, frameWidth);
  const pane = windowPaneBox(inner, paneThickness);
  const bayLayout = windowBayLayout(inner, opening.width, frameDepth);
  const transom = windowTransomBox(aperture, inner, frameDepth, heightCm);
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
    frame: windowFrameBoxes(aperture, frameDepth, frameWidth),
    pane,
    mullions: bayLayout.mullions,
    transoms: transom ? [transom] : [],
    muntins: windowMuntins(
      inner,
      bayLayout.bays,
      transom,
      opening.width,
      heightCm,
      frameDepth,
    ),
    sashMotion: windowSashMotionFor(wall, inner, pane, opening.variant),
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
