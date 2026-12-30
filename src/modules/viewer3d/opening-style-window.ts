import type { AxisAlignedBox3d, MullionCue } from "./model.js";
import type { OpeningStyle } from "./opening-style-catalog.js";
import {
  type BoxFace,
  bayColumnCount,
  faceOfBox,
  muntinMaxDepthCm,
  muntinWidthCm,
  orientedBox,
  type StyleAxis,
  sashPaneRowCount,
  type TransomSpec,
  transomCenterShare,
  transomDefaultHeightCm,
  windowBayCount,
} from "./opening-style-geometry.js";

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

export const windowBandBox = (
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
