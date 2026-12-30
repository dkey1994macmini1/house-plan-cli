import type { AxisAlignedBox3d, LeafLatchSide } from "./model.js";

/** Canonical 0.1 cm value with negative zero normalised; local so the browser bundle stays plan-free. */
export const roundCm = (value: number): number => {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
};

export type StyleAxis = "x" | "z";

export type BoxFace = Readonly<{
  axis: StyleAxis;
  wMin: number;
  wMax: number;
  tMin: number;
  tMax: number;
  yMin: number;
  yMax: number;
}>;

export const faceOfBox = (
  bounds: AxisAlignedBox3d,
  axis: StyleAxis,
): BoxFace =>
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

export const orientedBox = (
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

export const fullDepthLeafBox = (
  face: BoxFace,
  wMin: number,
  wMax: number,
  yMin: number,
  yMax: number,
): AxisAlignedBox3d =>
  orientedBox(face.axis, wMin, wMax, yMin, yMax, face.tMin, face.tMax);

export const centeredDepthLeafBox = (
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

export const proudLeafBox = (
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

export type HardwareShape = "none" | "lever" | "pull-bar" | "recessed";

type HardwareMountSpan = Readonly<{ wMin: number; wMax: number }>;

export const latchStileSpan = (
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

export const leverHardware = (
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

export const pullBarHardware = (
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

export const leafHardware = (
  face: BoxFace,
  mountSpan: HardwareMountSpan | null,
  shape: HardwareShape,
): readonly AxisAlignedBox3d[] => {
  if (shape === "none" || mountSpan === null) return [];
  if (shape === "pull-bar") return pullBarHardware(face, mountSpan);
  if (shape === "recessed") return leverHardware(face, mountSpan, 8, 1.6, 0.9);
  return leverHardware(face, mountSpan, 11, 2, 2);
};

export type LeafDetails = Readonly<{
  panels: readonly AxisAlignedBox3d[];
  frame: readonly AxisAlignedBox3d[];
  glass: readonly AxisAlignedBox3d[];
  hardware: readonly AxisAlignedBox3d[];
}>;

export const emptyLeafDetails = (): LeafDetails => ({
  panels: [],
  frame: [],
  glass: [],
  hardware: [],
});

export const muntinWidthCm = 2.4;
export const muntinMaxDepthCm = 3;
export const transomDefaultHeightCm = 8.5;
export const transomCenterShare = 0.77;

export const bayColumnCount = (bayWidthCm: number): number =>
  bayWidthCm < 45 ? 1 : bayWidthCm < 85 ? 2 : 3;

export const sashPaneRowCount = (heightCm: number): number =>
  heightCm < 115 ? 2 : heightCm < 175 ? 3 : 4;

export const glazedPanelColumnCount = (widthCm: number): number =>
  widthCm < 35 ? 1 : widthCm < 75 ? 2 : 3;

export const windowBayCount = (widthCm: number): number => {
  if (widthCm < 130) return 1;
  if (widthCm < 220) return 2;
  if (widthCm < 320) return 3;
  return Math.max(3, Math.round(widthCm / 100));
};

export const muntinDepthForLeaf = (face: BoxFace): number =>
  Math.min(muntinMaxDepthCm, Math.max(0.4, (face.tMax - face.tMin) * 0.75));

export type TransomSpec = Readonly<{
  heightCm: number;
  centerShare: number;
  minHeightCm: number;
}>;
