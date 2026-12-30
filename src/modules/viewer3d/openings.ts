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
}>;

const emptyLeafDetails = (): LeafDetails => ({
  panels: [],
  frame: [],
  glass: [],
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

const glazedLeafDetails = (
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
): LeafDetails => {
  const face = leafFaceOf(bounds, axis);
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const bar = Math.min(5, width * 0.12, height * 0.12);
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (!(bar > 0) || !(paneThickness > 0)) return emptyLeafDetails();
  const tMid = (face.tMin + face.tMax) / 2;
  const frame = [
    orientedBox(
      face.axis,
      face.wMin,
      face.wMax,
      face.yMax - bar,
      face.yMax,
      face.tMin,
      face.tMax,
    ),
    orientedBox(
      face.axis,
      face.wMin,
      face.wMax,
      face.yMin,
      face.yMin + bar,
      face.tMin,
      face.tMax,
    ),
    orientedBox(
      face.axis,
      face.wMin,
      face.wMin + bar,
      face.yMin + bar,
      face.yMax - bar,
      face.tMin,
      face.tMax,
    ),
    orientedBox(
      face.axis,
      face.wMax - bar,
      face.wMax,
      face.yMin + bar,
      face.yMax - bar,
      face.tMin,
      face.tMax,
    ),
  ];
  const paneWMin = face.wMin + bar;
  const paneWMax = face.wMax - bar;
  const paneYMin = face.yMin + bar;
  const paneYMax = face.yMax - bar;
  const glass =
    paneWMax > paneWMin && paneYMax > paneYMin
      ? [
          orientedBox(
            face.axis,
            paneWMin,
            paneWMax,
            paneYMin,
            paneYMax,
            tMid - paneThickness / 2,
            tMid + paneThickness / 2,
          ),
        ]
      : [];
  return { panels: [], frame, glass };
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
    return { panels: [], frame: [], glass: [] };
  const tMid = (face.tMin + face.tMax) / 2;
  const mullion = Math.min(bar, Math.max(1, bar * 0.7));
  const innerWMin = face.wMin + bar;
  const innerWMax = face.wMax - bar;
  const innerYMin = top.min + bar;
  const innerYMax = top.max - bar;
  const liteWidth = (innerWMax - innerWMin - 2 * mullion) / 3;
  if (!(liteWidth > 0) || !(innerYMax > innerYMin))
    return { panels: [], frame: [], glass: [] };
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
  return { panels: [], frame, glass };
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
    };
  return {
    panels,
    frame: topDetails.frame,
    glass: topDetails.glass,
  };
};

const leafDetailsFor = (
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
): LeafDetails => {
  if (kind === "overhead") return overheadLeafDetails(bounds, glazed, axis);
  if (glazed) return glazedLeafDetails(bounds, axis);
  return emptyLeafDetails();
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
): DoorLeaf3d => ({
  id,
  kind,
  glazed,
  ...placement,
  bounds: openBounds,
  thicknessCm: doorLeafThicknessCm,
  ...leafDetailsFor(kind, glazed, openBounds, openAxis),
  closed: closedGeometry,
});

const leafGeometryFor = (
  kind: DoorLeaf3d["kind"],
  glazed: boolean,
  bounds: AxisAlignedBox3d,
  axis: LeafAxis,
): DoorLeafGeometry3d => ({
  bounds,
  ...leafDetailsFor(kind, glazed, bounds, axis),
});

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
  return doorLeaf(
    id,
    "hinged",
    glazed,
    planRectToBox3d(
      leafPlanRect(hinge, openEnd, doorLeafThicknessCm),
      0,
      heightCm,
    ),
    leafAxisBetween(hinge, openEnd),
    leafGeometryFor(
      "hinged",
      glazed,
      closedBounds,
      leafAxisBetween(hinge, closedEnd),
    ),
    {
      hingeSide,
      hinge: worldPointFromPlan(hinge),
      openEnd: worldPointFromPlan(openEnd),
      closedEnd: worldPointFromPlan(closedEnd),
    },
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
    return doorLeaf(
      `${opening.id}:leaf:${index + 1}`,
      "sliding",
      glazed,
      bounds,
      axis,
      leafGeometryFor("sliding", glazed, bounds, axis),
      {
        hingeSide: null,
        hinge: null,
        openEnd: null,
        closedEnd: null,
      },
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
    leafGeometryFor("overhead", glazed, bounds, axis),
    { hingeSide: null, hinge: null, openEnd: null, closedEnd: null },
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

const worldAngleFromY = (from: HorizontalPoint, to: HorizontalPoint): number =>
  Math.atan2(from.z * to.x - from.x * to.z, from.x * to.x + from.z * to.z);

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
    openRotationYRadians: worldAngleFromY(axis, normal) * 0.55,
    openTranslation: { x: 0, y: 0, z: 0 },
  };
};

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
  const bar = windowBarThickness(opening.width, heightCm);
  if (!(bar > 0)) return [];
  const frameDepth = Math.min(wall.thickness, 8);
  const paneThickness = Math.min(2, wall.thickness);
  if (!(frameDepth > 0) || !(paneThickness > 0)) return [];
  const aperture = windowApertureFor(wall, opening, sillHeightCm, topHeightCm);
  const inner = insetWindowAperture(aperture, bar);
  const mullionCue = mullionCueFor(opening.variant);
  const pane = windowPaneBox(inner, paneThickness);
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
    pane,
    mullions: windowMullions(inner, mullionCue, frameDepth, bar),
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
