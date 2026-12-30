import type { AxisAlignedBox3d, LeafLatchSide, MullionCue } from "./model.js";

/** Canonical 0.1 cm value with negative zero normalised; local so the browser bundle stays plan-free. */
const roundCm = (value: number): number => {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
};

/** Selectable 3D window and door appearance presets. */
export const openingStyles = [
  "original",
  "farmhouse",
  "japandi",
  "modern-barn",
  "mid-century",
  "soft-classic",
] as const;

export type OpeningStyle = (typeof openingStyles)[number];

export const defaultOpeningStyle: OpeningStyle = "original";

export const openingStyleLabels: Readonly<Record<OpeningStyle, string>> = {
  original: "Original",
  farmhouse: "Modern Farmhouse",
  japandi: "Japandi",
  "modern-barn": "Modern Barn",
  "mid-century": "Mid-Century",
  "soft-classic": "Soft Classic",
};

export const isOpeningStyle = (value: unknown): value is OpeningStyle =>
  typeof value === "string" &&
  (openingStyles as readonly string[]).includes(value);

type StyleAxis = "x" | "z";

type BoxFace = Readonly<{
  axis: StyleAxis;
  wMin: number;
  wMax: number;
  tMin: number;
  tMax: number;
  yMin: number;
  yMax: number;
}>;

const faceOfBox = (bounds: AxisAlignedBox3d, axis: StyleAxis): BoxFace =>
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
  axis: StyleAxis,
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
  face: BoxFace,
  wMin: number,
  wMax: number,
  yMin: number,
  yMax: number,
): AxisAlignedBox3d =>
  orientedBox(face.axis, wMin, wMax, yMin, yMax, face.tMin, face.tMax);

const centeredDepthLeafBox = (
  face: BoxFace,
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
  face: BoxFace,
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

type HardwareShape = "none" | "lever" | "pull-bar" | "recessed";

type HardwareMountSpan = Readonly<{ wMin: number; wMax: number }>;

const latchStileSpan = (
  face: BoxFace,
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

const leverHardware = (
  face: BoxFace,
  mountSpan: HardwareMountSpan,
  lengthCm: number,
  heightCm: number,
  projectionCm: number,
): readonly AxisAlignedBox3d[] => {
  const spanWidth = mountSpan.wMax - mountSpan.wMin;
  const leverLength = Math.min(lengthCm, spanWidth);
  if (!(spanWidth > 0) || !(leverLength > 0)) return [];
  const centerW = (mountSpan.wMin + mountSpan.wMax) / 2;
  const wMin = Math.max(mountSpan.wMin, centerW - leverLength / 2);
  const wMax = Math.min(mountSpan.wMax, centerW + leverLength / 2);
  const centerY = Math.min(
    face.yMax - 15,
    Math.max(face.yMin + 15, face.yMin + (face.yMax - face.yMin) * 0.5),
  );
  const yMin = centerY - heightCm / 2;
  const yMax = centerY + heightCm / 2;
  if (!(wMax > wMin) || !(yMax > yMin)) return [];
  return [
    orientedBox(
      face.axis,
      wMin,
      wMax,
      yMin,
      yMax,
      face.tMin - projectionCm,
      face.tMin,
    ),
    orientedBox(
      face.axis,
      wMin,
      wMax,
      yMin,
      yMax,
      face.tMax,
      face.tMax + projectionCm,
    ),
  ];
};

const pullBarHardware = (
  face: BoxFace,
  mountSpan: HardwareMountSpan,
): readonly AxisAlignedBox3d[] => {
  const spanWidth = mountSpan.wMax - mountSpan.wMin;
  const barWidth = Math.min(2.6, spanWidth);
  const faceHeight = face.yMax - face.yMin;
  const barHeight = Math.min(46, faceHeight * 0.42);
  if (!(barWidth > 0) || !(barHeight > 0)) return [];
  const centerW = (mountSpan.wMin + mountSpan.wMax) / 2;
  const wMin = Math.max(mountSpan.wMin, centerW - barWidth / 2);
  const wMax = Math.min(mountSpan.wMax, centerW + barWidth / 2);
  const preferredCenter = face.yMin + faceHeight * 0.55;
  const minCenter = face.yMin + barHeight / 2 + 4;
  const maxCenter = face.yMax - barHeight / 2 - 4;
  const centerY = Math.max(minCenter, Math.min(maxCenter, preferredCenter));
  const yMin = centerY - barHeight / 2;
  const yMax = centerY + barHeight / 2;
  if (!(wMax > wMin) || !(yMax > yMin)) return [];
  return [
    orientedBox(face.axis, wMin, wMax, yMin, yMax, face.tMin - 2.2, face.tMin),
    orientedBox(face.axis, wMin, wMax, yMin, yMax, face.tMax, face.tMax + 2.2),
  ];
};

const leafHardware = (
  face: BoxFace,
  mountSpan: HardwareMountSpan | null,
  shape: HardwareShape,
): readonly AxisAlignedBox3d[] => {
  if (shape === "none" || mountSpan === null) return [];
  if (shape === "pull-bar") return pullBarHardware(face, mountSpan);
  if (shape === "recessed") return leverHardware(face, mountSpan, 8, 1.6, 0.9);
  return leverHardware(face, mountSpan, 11, 2, 2);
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

const muntinWidthCm = 2.4;
const muntinMaxDepthCm = 3;
const transomDefaultHeightCm = 8.5;
const transomCenterShare = 0.77;

const bayColumnCount = (bayWidthCm: number): number =>
  bayWidthCm < 45 ? 1 : bayWidthCm < 85 ? 2 : 3;

const sashPaneRowCount = (heightCm: number): number =>
  heightCm < 115 ? 2 : heightCm < 175 ? 3 : 4;

const glazedPanelColumnCount = (widthCm: number): number =>
  widthCm < 35 ? 1 : widthCm < 75 ? 2 : 3;

const windowBayCount = (widthCm: number): number => {
  if (widthCm < 130) return 1;
  if (widthCm < 220) return 2;
  if (widthCm < 320) return 3;
  return Math.max(3, Math.round(widthCm / 100));
};

const muntinDepthForLeaf = (face: BoxFace): number =>
  Math.min(muntinMaxDepthCm, Math.max(0.4, (face.tMax - face.tMin) * 0.75));

type TransomSpec = Readonly<{
  heightCm: number;
  centerShare: number;
  minHeightCm: number;
}>;

type WindowStyleSpec = Readonly<{
  frameFaceCm: number;
  sillExtraCm: number;
  mullionMode: "cue" | "bay";
  mullionWidthCm: number;
  transom: TransomSpec | null;
  muntins: "none" | "grid" | "upper-transom";
}>;

const windowStyleSpecs: Readonly<Record<OpeningStyle, WindowStyleSpec>> = {
  original: {
    frameFaceCm: 4,
    sillExtraCm: 0,
    mullionMode: "cue",
    mullionWidthCm: 3,
    transom: null,
    muntins: "none",
  },
  farmhouse: {
    frameFaceCm: 4,
    sillExtraCm: 2,
    mullionMode: "bay",
    mullionWidthCm: 7,
    transom: {
      heightCm: transomDefaultHeightCm,
      centerShare: transomCenterShare,
      minHeightCm: 165,
    },
    muntins: "grid",
  },
  japandi: {
    frameFaceCm: 3.5,
    sillExtraCm: 8,
    mullionMode: "bay",
    mullionWidthCm: 4.5,
    transom: null,
    muntins: "none",
  },
  "modern-barn": {
    frameFaceCm: 3.5,
    sillExtraCm: 1,
    mullionMode: "bay",
    mullionWidthCm: 4.5,
    transom: null,
    muntins: "none",
  },
  "mid-century": {
    frameFaceCm: 4.5,
    sillExtraCm: 3,
    mullionMode: "bay",
    mullionWidthCm: 6,
    transom: { heightCm: 6, centerShare: 0.8, minHeightCm: 165 },
    muntins: "none",
  },
  "soft-classic": {
    frameFaceCm: 4.5,
    sillExtraCm: 2,
    mullionMode: "bay",
    mullionWidthCm: 7,
    transom: {
      heightCm: transomDefaultHeightCm,
      centerShare: transomCenterShare,
      minHeightCm: 165,
    },
    muntins: "upper-transom",
  },
};

export type WindowStyleInput = Readonly<{
  openingBounds: AxisAlignedBox3d;
  widthAxis: StyleAxis;
  widthCm: number;
  heightCm: number;
  mullionCue: MullionCue;
}>;

export type WindowGeometry = Readonly<{
  frame: readonly AxisAlignedBox3d[];
  pane: AxisAlignedBox3d;
  mullions: readonly AxisAlignedBox3d[];
  transoms: readonly AxisAlignedBox3d[];
  muntins: readonly AxisAlignedBox3d[];
}>;

type WindowInner = Readonly<{
  wMin: number;
  wMax: number;
  yMin: number;
  yMax: number;
}>;

type WindowBayLayout = Readonly<{
  mullions: readonly AxisAlignedBox3d[];
  bays: readonly WindowInner[];
}>;

const windowBandBox = (
  face: BoxFace,
  wMin: number,
  wMax: number,
  depth: number,
  yMin: number,
  yMax: number,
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

const windowBayLayout = (
  face: BoxFace,
  inner: WindowInner,
  widthCm: number,
  spec: WindowStyleSpec,
): WindowBayLayout => {
  const innerWidth = inner.wMax - inner.wMin;
  const singleBay = { mullions: [], bays: [inner] } as const;
  if (!(innerWidth > 0)) return { mullions: [], bays: [] };
  if (spec.mullionMode === "cue") return singleBay;
  const bayCount = windowBayCount(widthCm);
  if (bayCount <= 1) return singleBay;
  const mullionWidth = Math.min(
    spec.mullionWidthCm,
    innerWidth / (bayCount * 4),
  );
  const bayWidth = (innerWidth - (bayCount - 1) * mullionWidth) / bayCount;
  if (!(bayWidth > 0) || !(mullionWidth > 0)) return singleBay;
  const bays = Array.from({ length: bayCount }, (_, index) => {
    const wMin = inner.wMin + index * (bayWidth + mullionWidth);
    return { wMin, wMax: wMin + bayWidth, yMin: inner.yMin, yMax: inner.yMax };
  });
  const mullions = Array.from({ length: bayCount - 1 }, (_, index) => {
    const boundary = bays[index + 1]?.wMin ?? inner.wMax;
    return windowBandBox(
      face,
      boundary - mullionWidth,
      boundary,
      Math.min(face.tMax - face.tMin, 8),
      inner.yMin,
      inner.yMax,
    );
  });
  return { mullions, bays };
};

const cueMullions = (
  face: BoxFace,
  inner: WindowInner,
  mullionCue: MullionCue,
  bar: number,
  depth: number,
): readonly AxisAlignedBox3d[] => {
  if (mullionCue === "none") return [];
  const thickness = Math.min(3, bar);
  if (!(thickness > 0)) return [];
  if (mullionCue === "vertical") {
    const center = (inner.wMin + inner.wMax) / 2;
    return [
      windowBandBox(
        face,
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
      face,
      inner.wMin,
      inner.wMax,
      depth,
      center - thickness / 2,
      center + thickness / 2,
    ),
  ];
};

type TransomInterval = Readonly<{ min: number; max: number }>;

const windowTransomFor = (
  face: BoxFace,
  inner: WindowInner,
  spec: WindowStyleSpec,
  heightCm: number,
  depth: number,
): Readonly<{
  box: AxisAlignedBox3d | null;
  interval: TransomInterval | null;
}> => {
  const transom = spec.transom;
  if (transom === null || heightCm < transom.minHeightCm)
    return { box: null, interval: null };
  const half = transom.heightCm / 2;
  const centerY = face.yMin + (face.yMax - face.yMin) * transom.centerShare;
  const yMin = Math.max(inner.yMin, centerY - half);
  const yMax = Math.min(inner.yMax, centerY + half);
  if (!(yMax > yMin)) return { box: null, interval: null };
  return {
    box: windowBandBox(face, inner.wMin, inner.wMax, depth, yMin, yMax),
    interval: { min: yMin, max: yMax },
  };
};

const windowStyleMuntins = (
  face: BoxFace,
  inner: WindowInner,
  bays: readonly WindowInner[],
  transom: TransomInterval | null,
  widthCm: number,
  heightCm: number,
  depth: number,
  muntinMode: WindowStyleSpec["muntins"],
): readonly AxisAlignedBox3d[] => {
  if (muntinMode === "none") return [];
  if (muntinMode === "upper-transom" && transom === null) return [];
  if (widthCm < 50 || heightCm < 50) return [];
  const innerWidth = inner.wMax - inner.wMin;
  const innerHeight = inner.yMax - inner.yMin;
  const gridMuntinWidth = Math.min(
    muntinWidthCm,
    innerWidth / 12,
    innerHeight / 12,
  );
  const upperMuntinWidth = Math.min(2.2, innerWidth / 14, innerHeight / 14);
  const muntinWidth =
    muntinMode === "grid" ? gridMuntinWidth : upperMuntinWidth;
  if (!(muntinWidth > 0)) return [];
  const muntinDepth = Math.min(muntinMaxDepthCm, Math.max(0.4, depth * 0.55));
  const muntins: AxisAlignedBox3d[] = [];
  if (muntinMode === "upper-transom") {
    if (transom === null) return [];
    const upperYMin = transom.max;
    const upperYMax = inner.yMax;
    if (!(upperYMax > upperYMin)) return [];
    for (const bay of bays) {
      const bayWidth = bay.wMax - bay.wMin;
      const columns = bayWidth < 60 ? 1 : 2;
      for (let column = 1; column < columns; column += 1) {
        const center = bay.wMin + (bayWidth * column) / columns;
        muntins.push(
          windowBandBox(
            face,
            center - muntinWidth / 2,
            center + muntinWidth / 2,
            muntinDepth,
            upperYMin,
            upperYMax,
          ),
        );
      }
    }
    return muntins;
  }
  for (const bay of bays) {
    const bayWidth = bay.wMax - bay.wMin;
    const columns = bayColumnCount(bayWidth);
    for (let column = 1; column < columns; column += 1) {
      const center = bay.wMin + (bayWidth * column) / columns;
      const wMin = center - muntinWidth / 2;
      const wMax = center + muntinWidth / 2;
      if (transom) {
        if (transom.min > inner.yMin)
          muntins.push(
            windowBandBox(
              face,
              wMin,
              wMax,
              muntinDepth,
              inner.yMin,
              transom.min,
            ),
          );
        if (inner.yMax > transom.max)
          muntins.push(
            windowBandBox(
              face,
              wMin,
              wMax,
              muntinDepth,
              transom.max,
              inner.yMax,
            ),
          );
      } else {
        muntins.push(
          windowBandBox(face, wMin, wMax, muntinDepth, inner.yMin, inner.yMax),
        );
      }
    }
  }
  const lowerYMin = inner.yMin;
  const lowerYMax = transom ? transom.min : inner.yMax;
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
          windowBandBox(face, bay.wMin, bay.wMax, muntinDepth, yMin, yMax),
        );
    }
  }
  return muntins;
};

export const windowGeometryForStyle = (
  input: WindowStyleInput,
  style: OpeningStyle,
): WindowGeometry => {
  const spec = windowStyleSpecs[style];
  const face = faceOfBox(input.openingBounds, input.widthAxis);
  const wallThickness = face.tMax - face.tMin;
  const frameDepth = Math.min(wallThickness, 8);
  const paneThickness = Math.min(2, wallThickness);
  const bar = Math.min(spec.frameFaceCm, input.widthCm / 4, input.heightCm / 4);
  const clampBar = Math.max(0.1, bar);
  const sillDepth = Math.min(
    wallThickness + spec.sillExtraCm,
    frameDepth + spec.sillExtraCm,
  );
  const frame = [
    windowBandBox(
      face,
      face.wMin,
      face.wMax,
      frameDepth,
      face.yMax - clampBar,
      face.yMax,
    ),
    windowBandBox(
      face,
      face.wMin,
      face.wMax,
      sillDepth,
      face.yMin,
      face.yMin + clampBar,
    ),
    windowBandBox(
      face,
      face.wMin,
      face.wMin + clampBar,
      frameDepth,
      face.yMin + clampBar,
      face.yMax - clampBar,
    ),
    windowBandBox(
      face,
      face.wMax - clampBar,
      face.wMax,
      frameDepth,
      face.yMin + clampBar,
      face.yMax - clampBar,
    ),
  ];
  const inner: WindowInner = {
    wMin: face.wMin + clampBar,
    wMax: face.wMax - clampBar,
    yMin: face.yMin + clampBar,
    yMax: face.yMax - clampBar,
  };
  const pane = windowBandBox(
    face,
    inner.wMin,
    inner.wMax,
    paneThickness,
    inner.yMin,
    inner.yMax,
  );
  const bayLayout = windowBayLayout(face, inner, input.widthCm, spec);
  const mullions =
    spec.mullionMode === "cue"
      ? cueMullions(face, inner, input.mullionCue, clampBar, frameDepth)
      : bayLayout.mullions;
  const transom = windowTransomFor(
    face,
    inner,
    spec,
    input.heightCm,
    frameDepth,
  );
  const muntins = windowStyleMuntins(
    face,
    inner,
    bayLayout.bays,
    transom.interval,
    input.widthCm,
    input.heightCm,
    frameDepth,
    spec.muntins,
  );
  return {
    frame,
    pane,
    mullions,
    transoms: transom.box === null ? [] : [transom.box],
    muntins,
  };
};

type GlazedDoorSpec = Readonly<{
  maxBarCm: number;
  widthShare: number;
  heightShare: number;
  transom: TransomSpec | null;
  muntins: "none" | "grid";
  muntinWidthCm: number;
  hardware: HardwareShape;
}>;

type SolidDoorSpec = Readonly<{
  mode: "slab" | "paneled" | "flush" | "lites";
  hardware: HardwareShape;
}>;

type DoorStyleSpec = Readonly<{
  glazed: GlazedDoorSpec;
  solid: SolidDoorSpec;
}>;

const doorStyleSpecs: Readonly<Record<OpeningStyle, DoorStyleSpec>> = {
  original: {
    glazed: {
      maxBarCm: 5,
      widthShare: 0.12,
      heightShare: 0.12,
      transom: null,
      muntins: "none",
      muntinWidthCm,
      hardware: "none",
    },
    solid: { mode: "slab", hardware: "none" },
  },
  farmhouse: {
    glazed: {
      maxBarCm: 6,
      widthShare: 0.14,
      heightShare: 0.08,
      transom: {
        heightCm: transomDefaultHeightCm,
        centerShare: transomCenterShare,
        minHeightCm: 200,
      },
      muntins: "grid",
      muntinWidthCm,
      hardware: "lever",
    },
    solid: { mode: "paneled", hardware: "lever" },
  },
  japandi: {
    glazed: {
      maxBarCm: 4,
      widthShare: 0.1,
      heightShare: 0.07,
      transom: null,
      muntins: "none",
      muntinWidthCm,
      hardware: "recessed",
    },
    solid: { mode: "flush", hardware: "recessed" },
  },
  "modern-barn": {
    glazed: {
      maxBarCm: 4,
      widthShare: 0.1,
      heightShare: 0.05,
      transom: null,
      muntins: "none",
      muntinWidthCm,
      hardware: "pull-bar",
    },
    solid: { mode: "flush", hardware: "pull-bar" },
  },
  "mid-century": {
    glazed: {
      maxBarCm: 5,
      widthShare: 0.12,
      heightShare: 0.1,
      transom: null,
      muntins: "none",
      muntinWidthCm,
      hardware: "lever",
    },
    solid: { mode: "lites", hardware: "lever" },
  },
  "soft-classic": {
    glazed: {
      maxBarCm: 5.5,
      widthShare: 0.13,
      heightShare: 0.1,
      transom: {
        heightCm: transomDefaultHeightCm,
        centerShare: transomCenterShare,
        minHeightCm: 200,
      },
      muntins: "grid",
      muntinWidthCm: 2.2,
      hardware: "lever",
    },
    solid: { mode: "paneled", hardware: "lever" },
  },
};

const glazedLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  spec: GlazedDoorSpec,
): LeafDetails => {
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const bar = Math.min(
    spec.maxBarCm,
    width * spec.widthShare,
    height * spec.heightShare,
  );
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
    spec.muntinWidthCm,
    innerWidth / 8,
    (innerYMax - innerYMin) / 8,
  );
  const transom =
    spec.transom !== null &&
    height >= spec.transom.minHeightCm &&
    muntinWidth > 0
      ? (() => {
          const centerY = face.yMin + height * spec.transom.centerShare;
          const half = spec.transom.heightCm / 2;
          const yMin = Math.max(innerYMin, centerY - half);
          const yMax = Math.min(innerYMax, centerY + half);
          if (!(yMax > yMin)) return null;
          frame.push(fullDepthLeafBox(face, innerWMin, innerWMax, yMin, yMax));
          return { yMin, yMax };
        })()
      : null;
  if (spec.muntins === "grid" && muntinWidth > 0) {
    const columns = glazedPanelColumnCount(innerWidth);
    const lowerYMin = innerYMin;
    const lowerYMax = transom ? transom.yMin : innerYMax;
    const lowerHeight = lowerYMax - lowerYMin;
    const muntinDepth = muntinDepthForLeaf(face);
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
    hardware: leafHardware(
      face,
      latchStileSpan(face, latchSide, bar),
      spec.hardware,
    ),
  };
};

const solidDoorStileWidthCm = 10;
const solidDoorTopRailHeightCm = 12;
const solidDoorBottomRailHeightCm = 22;
const solidDoorMidRailHeightCm = 10;
const solidDoorFrameProudCm = 0.4;
const solidDoorPanelProudCm = 0.3;
const solidDoorPanelRevealCm = 1.2;

const paneledLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  hardware: HardwareShape,
): LeafDetails => {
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
      hardware: leafHardware(face, hardwareMount, hardware),
    };
  const availableHeight = innerYMax - innerYMin - midRail;
  if (!(availableHeight > 0))
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount, hardware),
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
    hardware: leafHardware(face, hardwareMount, hardware),
  };
};

const flushLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  hardware: HardwareShape,
): LeafDetails => {
  const stileWidth = Math.min(9, (face.wMax - face.wMin) * 0.18);
  return {
    panels: [],
    frame: [],
    glass: [],
    hardware: leafHardware(
      face,
      latchStileSpan(face, latchSide, stileWidth),
      hardware,
    ),
  };
};

const litesLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  hardware: HardwareShape,
): LeafDetails => {
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const liteWidth = Math.min(32, width * 0.34);
  const stileWidth = (width - liteWidth) / 2;
  const topRail = Math.min(14, height * 0.09);
  const bottomRail = Math.min(24, height * 0.14);
  const railHeight = Math.min(8, height * 0.05);
  const innerWMin = face.wMin + stileWidth;
  const innerWMax = face.wMax - stileWidth;
  const innerYMin = face.yMin + bottomRail;
  const innerYMax = face.yMax - topRail;
  const liteZoneHeight = innerYMax - innerYMin - 2 * railHeight;
  const hardwareMount = latchStileSpan(face, latchSide, stileWidth);
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (
    !(liteWidth > 0) ||
    !(stileWidth > 0) ||
    !(liteZoneHeight > 0) ||
    !(paneThickness > 0)
  )
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount, hardware),
    };
  const liteHeight = liteZoneHeight / 3;
  const frame: AxisAlignedBox3d[] = [
    fullDepthLeafBox(face, face.wMin, innerWMin, innerYMin, innerYMax),
    fullDepthLeafBox(face, innerWMax, face.wMax, innerYMin, innerYMax),
    fullDepthLeafBox(
      face,
      face.wMin,
      face.wMax,
      face.yMax - topRail,
      face.yMax,
    ),
    fullDepthLeafBox(
      face,
      face.wMin,
      face.wMax,
      face.yMin,
      face.yMin + bottomRail,
    ),
  ];
  const glass: AxisAlignedBox3d[] = [];
  for (let index = 0; index < 3; index += 1) {
    const liteMin = innerYMin + index * (liteHeight + railHeight);
    const liteMax = liteMin + liteHeight;
    glass.push(
      centeredDepthLeafBox(
        face,
        innerWMin,
        innerWMax,
        liteMin,
        liteMax,
        paneThickness,
      ),
    );
    if (index < 2)
      frame.push(
        fullDepthLeafBox(
          face,
          innerWMin,
          innerWMax,
          liteMax,
          liteMax + railHeight,
        ),
      );
  }
  return {
    panels: [],
    frame,
    glass,
    hardware: leafHardware(face, hardwareMount, hardware),
  };
};

const solidLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  spec: SolidDoorSpec,
): LeafDetails => {
  if (spec.mode === "slab") return emptyLeafDetails();
  if (spec.mode === "paneled")
    return paneledLeafDetails(face, latchSide, spec.hardware);
  if (spec.mode === "flush")
    return flushLeafDetails(face, latchSide, spec.hardware);
  return litesLeafDetails(face, latchSide, spec.hardware);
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
  face: BoxFace,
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
  face: BoxFace,
  top: OverheadSlice,
): LeafDetails => {
  const width = face.wMax - face.wMin;
  const panelHeight = top.max - top.min;
  const bar = Math.min(4, panelHeight * 0.22, width * 0.06);
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (!(bar > 0) || !(paneThickness > 0)) return emptyLeafDetails();
  const tMid = (face.tMin + face.tMax) / 2;
  const mullion = Math.min(bar, Math.max(1, bar * 0.7));
  const innerWMin = face.wMin + bar;
  const innerWMax = face.wMax - bar;
  const innerYMin = top.min + bar;
  const innerYMax = top.max - bar;
  const liteWidth = (innerWMax - innerWMin - 2 * mullion) / 3;
  if (!(liteWidth > 0) || !(innerYMax > innerYMin)) return emptyLeafDetails();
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

const overheadLeafDetails = (face: BoxFace, glazed: boolean): LeafDetails => {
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

export type LeafStyleInput = Readonly<{
  kind: "hinged" | "sliding" | "overhead";
  glazed: boolean;
  bounds: AxisAlignedBox3d;
  widthAxis: StyleAxis;
  latchSide: LeafLatchSide | null;
}>;

export type LeafGeometry = Readonly<{
  panels: readonly AxisAlignedBox3d[];
  frame: readonly AxisAlignedBox3d[];
  glass: readonly AxisAlignedBox3d[];
  hardware: readonly AxisAlignedBox3d[];
}>;

export const leafGeometryForStyle = (
  input: LeafStyleInput,
  style: OpeningStyle,
): LeafGeometry => {
  const face = faceOfBox(input.bounds, input.widthAxis);
  if (input.kind === "overhead") return overheadLeafDetails(face, input.glazed);
  const spec = doorStyleSpecs[style];
  if (input.glazed)
    return glazedLeafDetails(face, input.latchSide, spec.glazed);
  return solidLeafDetails(face, input.latchSide, spec.solid);
};

export type OpeningStyleColors = Readonly<{
  windowFrame: number;
  doorGlazedFrame: number;
  doorSolidFrame: number;
  doorPanel: number;
  hardware: number;
}>;

/** Fixed finish colours for the non-original styles; Original follows the theme palette. */
export const openingStyleColors: Readonly<
  Record<Exclude<OpeningStyle, "original">, OpeningStyleColors>
> = {
  farmhouse: {
    windowFrame: 0x2e3236,
    doorGlazedFrame: 0x2e3236,
    doorSolidFrame: 0x2e3236,
    doorPanel: 0x23272b,
    hardware: 0x6b5233,
  },
  japandi: {
    windowFrame: 0xd6be9b,
    doorGlazedFrame: 0xd6be9b,
    doorSolidFrame: 0xd6be9b,
    doorPanel: 0xd6be9b,
    hardware: 0x4a4238,
  },
  "modern-barn": {
    windowFrame: 0x2a2e33,
    doorGlazedFrame: 0x2a2e33,
    doorSolidFrame: 0x2a2e33,
    doorPanel: 0x2a2e33,
    hardware: 0x8e979f,
  },
  "mid-century": {
    windowFrame: 0x9b5b36,
    doorGlazedFrame: 0x9b5b36,
    doorSolidFrame: 0x9b5b36,
    doorPanel: 0x7f4a2c,
    hardware: 0x3b342c,
  },
  "soft-classic": {
    windowFrame: 0xf4efe5,
    doorGlazedFrame: 0xf4efe5,
    doorSolidFrame: 0x5d7a72,
    doorPanel: 0x537069,
    hardware: 0xb8935a,
  },
};
