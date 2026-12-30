import { horizontalAngleFromY } from "./geometry.js";
import type {
  AxisAlignedBox3d,
  HorizontalPoint,
  LeafLatchSide,
  Vec3,
} from "./model.js";
import type { OpeningStyle } from "./opening-style-catalog.js";
import {
  doorStyleSpecs,
  glazedLeafDetails,
  type LeafGeometry,
} from "./opening-style-door.js";
import {
  type BoxFace,
  faceOfBox,
  glazedPanelColumnCount,
  muntinMaxDepthCm,
  muntinWidthCm,
  orientedBox,
  roundCm,
  type StyleAxis,
  sashPaneRowCount,
} from "./opening-style-geometry.js";
import { windowBandBox } from "./opening-style-window.js";

export type PatioDoorStyleInput = Readonly<{
  openingBounds: AxisAlignedBox3d;
  widthAxis: StyleAxis;
  widthCm: number;
  heightCm: number;
  variant: string;
}>;

export type PatioLeafMovement =
  | Readonly<{
      kind: "hinge";
      pivot: HorizontalPoint;
      openRotationY: number;
    }>
  | Readonly<{
      kind: "slide";
      openTranslation: Vec3;
    }>;

export type PatioDoorLeaf = Readonly<{
  id: string;
  bounds: AxisAlignedBox3d;
  widthAxis: StyleAxis;
  latchSide: LeafLatchSide | null;
  geometry: LeafGeometry;
  movement: PatioLeafMovement;
}>;

export type PatioDoorComposition = Readonly<{
  fixedFrame: readonly AxisAlignedBox3d[];
  fixedGlass: readonly AxisAlignedBox3d[];
  fixedPanels: readonly AxisAlignedBox3d[];
  leaves: readonly PatioDoorLeaf[];
}>;

const patioWidthThresholdCm = 200;
const patioMullionWidthCm = 7.5;
const patioCenterShare = 0.57;
const patioKickRailCm = 20;
const patioTransomHeightCm = 8.5;
const patioTransomCenterShare = 0.78;
const patioOuterJambCm = 4;
const patioHeadRailCm = 4;
const patioLeafThicknessCm = 4;
const patioSlideStackShare = 0.92;

const axisPoint = (
  axis: StyleAxis,
  widthCoordinate: number,
  thicknessCoordinate: number,
): HorizontalPoint =>
  axis === "x"
    ? { x: roundCm(widthCoordinate), z: roundCm(thicknessCoordinate) }
    : { x: roundCm(thicknessCoordinate), z: roundCm(widthCoordinate) };

type PatioHalfSpan = Readonly<{ wMin: number; wMax: number }>;

const axisCenterOf = (box: AxisAlignedBox3d, axis: StyleAxis): number =>
  axis === "x" ? (box.min.x + box.max.x) / 2 : (box.min.z + box.max.z) / 2;

const axisExtentOf = (box: AxisAlignedBox3d, axis: StyleAxis): number =>
  axis === "x" ? box.max.x - box.min.x : box.max.z - box.min.z;

const slidingPanelsComposition = (
  input: PatioDoorStyleInput,
  face: BoxFace,
  style: OpeningStyle,
  panelCount: number,
  bottomY: number,
  topY: number,
  fixedFrame: readonly AxisAlignedBox3d[],
  fixedGlass: readonly AxisAlignedBox3d[],
): PatioDoorComposition => {
  const wallThickness = face.tMax - face.tMin;
  const leafThickness = Math.min(patioLeafThicknessCm, wallThickness);
  const tMid = (face.tMin + face.tMax) / 2;
  const totalWidth = face.wMax - face.wMin;
  const panelWidth = totalWidth / panelCount;
  const spec = doorStyleSpecs[style].glazed;
  const leaves: PatioDoorLeaf[] = [];
  if (!(panelWidth > 0) || !(topY > bottomY) || !(leafThickness > 0))
    return {
      fixedFrame,
      fixedGlass,
      fixedPanels: [],
      leaves,
    };
  for (let index = 0; index < panelCount; index += 1) {
    const wMin = face.wMin + index * panelWidth;
    const wMax = index === panelCount - 1 ? face.wMax : wMin + panelWidth;
    const bounds = orientedBox(
      input.widthAxis,
      wMin,
      wMax,
      bottomY,
      topY,
      tMid - leafThickness / 2,
      tMid + leafThickness / 2,
    );
    const latchSide: LeafLatchSide = index === 0 ? "max" : "min";
    const geometry = glazedLeafDetails(
      faceOfBox(bounds, input.widthAxis),
      latchSide,
      spec,
    );
    const stackShift =
      (panelCount - 1 - index) * panelWidth * patioSlideStackShare;
    const openTranslation: Vec3 =
      input.widthAxis === "x"
        ? { x: roundCm(stackShift), y: 0, z: 0 }
        : { x: 0, y: 0, z: roundCm(stackShift) };
    leaves.push({
      id: `panel-${index + 1}`,
      bounds,
      widthAxis: input.widthAxis,
      latchSide,
      geometry,
      movement: { kind: "slide", openTranslation },
    });
  }
  return { fixedFrame, fixedGlass, fixedPanels: [], leaves };
};

const midCenturyPatioComposition = (
  input: PatioDoorStyleInput,
  face: BoxFace,
): PatioDoorComposition => {
  const wallThickness = face.tMax - face.tMin;
  const frameDepth = Math.min(wallThickness, 8);
  const paneThickness = Math.min(2, wallThickness);
  const height = face.yMax - face.yMin;
  const transomHeight = 6;
  const transomCenterY = face.yMin + height * 0.8;
  const transomYMin = Math.max(face.yMin, transomCenterY - transomHeight / 2);
  const transomYMax = Math.min(face.yMax, transomCenterY + transomHeight / 2);
  const fixedFrame: AxisAlignedBox3d[] = [];
  const fixedGlass: AxisAlignedBox3d[] = [];
  if (transomYMax > transomYMin) {
    fixedFrame.push(
      windowBandBox(
        face,
        face.wMin,
        face.wMax,
        frameDepth,
        transomYMin,
        transomYMax,
      ),
    );
    if (face.yMax > transomYMax && paneThickness > 0)
      fixedGlass.push(
        windowBandBox(
          face,
          face.wMin,
          face.wMax,
          paneThickness,
          transomYMax,
          face.yMax,
        ),
      );
  }
  const panelCount = input.widthCm >= 320 ? 3 : 2;
  return slidingPanelsComposition(
    input,
    face,
    "mid-century",
    panelCount,
    face.yMin,
    transomYMin > face.yMin ? transomYMin : face.yMax,
    fixedFrame,
    fixedGlass,
  );
};

const farmhousePatioComposition = (
  input: PatioDoorStyleInput,
  face: BoxFace,
): PatioDoorComposition => {
  const wallThickness = face.tMax - face.tMin;
  const frameDepth = Math.min(wallThickness, 8);
  const paneThickness = Math.min(2, wallThickness);
  const leafThickness = Math.min(patioLeafThicknessCm, wallThickness);
  const tMid = (face.tMin + face.tMax) / 2;
  const muntinDepth = Math.min(
    muntinMaxDepthCm,
    Math.max(0.4, frameDepth * 0.55),
  );
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const mullionWidth = Math.min(patioMullionWidthCm, width * 0.05);
  const availableWidth = width - 2 * mullionWidth;
  const centerWidth = availableWidth * patioCenterShare;
  const sidelightWidth = (availableWidth - centerWidth) / 2;
  const transomCenterY = face.yMin + height * patioTransomCenterShare;
  const transomYMin = Math.max(
    face.yMin,
    transomCenterY - patioTransomHeightCm / 2,
  );
  const transomYMax = Math.min(
    face.yMax,
    transomCenterY + patioTransomHeightCm / 2,
  );
  const headRail = Math.min(patioHeadRailCm, height * 0.04);
  const jambWidth = Math.min(patioOuterJambCm, width * 0.02);
  const kickRail = Math.min(patioKickRailCm, height * 0.2);
  const upperYMin = transomYMax;
  const upperYMax = face.yMax - headRail;
  const emptyComposition: PatioDoorComposition = {
    fixedFrame: [],
    fixedGlass: [],
    fixedPanels: [],
    leaves: [],
  };
  if (
    !(mullionWidth > 0) ||
    !(sidelightWidth > 0) ||
    !(centerWidth > 0) ||
    !(transomYMin > face.yMin) ||
    !(transomYMax > transomYMin) ||
    !(leafThickness > 0)
  )
    return emptyComposition;
  const leftSide: PatioHalfSpan = {
    wMin: face.wMin,
    wMax: face.wMin + sidelightWidth,
  };
  const leftMullion: PatioHalfSpan = {
    wMin: leftSide.wMax,
    wMax: leftSide.wMax + mullionWidth,
  };
  const center: PatioHalfSpan = {
    wMin: leftMullion.wMax,
    wMax: leftMullion.wMax + centerWidth,
  };
  const rightMullion: PatioHalfSpan = {
    wMin: center.wMax,
    wMax: center.wMax + mullionWidth,
  };
  const rightSide: PatioHalfSpan = {
    wMin: rightMullion.wMax,
    wMax: face.wMax,
  };
  const fixedFrame: AxisAlignedBox3d[] = [
    windowBandBox(
      face,
      face.wMin,
      face.wMax,
      frameDepth,
      transomYMin,
      transomYMax,
    ),
    windowBandBox(
      face,
      leftMullion.wMin,
      leftMullion.wMax,
      frameDepth,
      face.yMin,
      transomYMin,
    ),
    windowBandBox(
      face,
      rightMullion.wMin,
      rightMullion.wMax,
      frameDepth,
      face.yMin,
      transomYMin,
    ),
  ];
  const fixedGlass: AxisAlignedBox3d[] = [];
  const alignedVerticalCenters: number[] = [];
  if (jambWidth > 0) {
    for (const side of ["left", "right"] as const) {
      const wMin = side === "left" ? face.wMin : face.wMax - jambWidth;
      const wMax = side === "left" ? face.wMin + jambWidth : face.wMax;
      fixedFrame.push(
        windowBandBox(face, wMin, wMax, frameDepth, face.yMin, face.yMax),
      );
    }
  }
  if (headRail > 0)
    fixedFrame.push(
      windowBandBox(
        face,
        face.wMin,
        face.wMax,
        frameDepth,
        face.yMax - headRail,
        face.yMax,
      ),
    );
  const addSidelight = (side: PatioHalfSpan, outerOnLeft: boolean): void => {
    const innerWMin = outerOnLeft ? side.wMin + jambWidth : side.wMin;
    const innerWMax = outerOnLeft ? side.wMax : side.wMax - jambWidth;
    const lowerYMin = face.yMin + kickRail;
    const lowerYMax = transomYMin;
    if (!(innerWMax > innerWMin) || !(lowerYMax > lowerYMin)) return;
    fixedFrame.push(
      windowBandBox(
        face,
        side.wMin,
        side.wMax,
        frameDepth,
        face.yMin,
        lowerYMin,
      ),
    );
    if (paneThickness > 0)
      fixedGlass.push(
        windowBandBox(
          face,
          innerWMin,
          innerWMax,
          paneThickness,
          lowerYMin,
          lowerYMax,
        ),
      );
    const innerWidth = innerWMax - innerWMin;
    const lowerHeight = lowerYMax - lowerYMin;
    const muntinWidth = Math.min(
      muntinWidthCm,
      innerWidth / 12,
      lowerHeight / 12,
    );
    if (!(muntinWidth > 0)) return;
    const columns = glazedPanelColumnCount(innerWidth);
    for (let column = 1; column < columns; column += 1) {
      const centerW = innerWMin + (innerWidth * column) / columns;
      fixedFrame.push(
        windowBandBox(
          face,
          centerW - muntinWidth / 2,
          centerW + muntinWidth / 2,
          muntinDepth,
          lowerYMin,
          lowerYMax,
        ),
      );
      alignedVerticalCenters.push(centerW);
    }
    const rows = sashPaneRowCount(lowerHeight);
    for (let row = 1; row < rows; row += 1) {
      const centerY = lowerYMin + (lowerHeight * row) / rows;
      fixedFrame.push(
        windowBandBox(
          face,
          innerWMin,
          innerWMax,
          muntinDepth,
          centerY - muntinWidth / 2,
          centerY + muntinWidth / 2,
        ),
      );
    }
  };
  addSidelight(leftSide, true);
  addSidelight(rightSide, false);
  const centerMid = (center.wMin + center.wMax) / 2;
  const leafYMin = face.yMin;
  const leafYMax = transomYMin;
  const openDirection: HorizontalPoint =
    input.widthAxis === "x" ? { x: 0, z: 1 } : { x: 1, z: 0 };
  const leaves: PatioDoorLeaf[] = [];
  const addFrenchLeaf = (
    id: string,
    wMin: number,
    wMax: number,
    hingeW: number,
    closedDirectionSign: 1 | -1,
    latchSide: LeafLatchSide,
  ): void => {
    const bounds = orientedBox(
      input.widthAxis,
      wMin,
      wMax,
      leafYMin,
      leafYMax,
      tMid - leafThickness / 2,
      tMid + leafThickness / 2,
    );
    const geometry = glazedLeafDetails(
      faceOfBox(bounds, input.widthAxis),
      latchSide,
      doorStyleSpecs.farmhouse.glazed,
    );
    const closedDirection: HorizontalPoint =
      input.widthAxis === "x"
        ? { x: closedDirectionSign, z: 0 }
        : { x: 0, z: closedDirectionSign };
    leaves.push({
      id,
      bounds,
      widthAxis: input.widthAxis,
      latchSide,
      geometry,
      movement: {
        kind: "hinge",
        pivot: axisPoint(input.widthAxis, hingeW, tMid),
        openRotationY: horizontalAngleFromY(closedDirection, openDirection),
      },
    });
    for (const member of geometry.frame) {
      const memberWidth = axisExtentOf(member, input.widthAxis);
      const memberHeight = member.max.y - member.min.y;
      if (
        memberWidth <= muntinWidthCm + 0.2 &&
        memberHeight > 10 &&
        memberWidth < memberHeight
      )
        alignedVerticalCenters.push(axisCenterOf(member, input.widthAxis));
    }
  };
  addFrenchLeaf("french-left", center.wMin, centerMid, center.wMin, 1, "max");
  addFrenchLeaf("french-right", centerMid, center.wMax, center.wMax, -1, "min");
  if (upperYMax > upperYMin) {
    const glassWMin = face.wMin + jambWidth;
    const glassWMax = face.wMax - jambWidth;
    if (glassWMax > glassWMin && paneThickness > 0)
      fixedGlass.push(
        windowBandBox(
          face,
          glassWMin,
          glassWMax,
          paneThickness,
          upperYMin,
          upperYMax,
        ),
      );
    const upperMuntinWidth = Math.min(
      muntinWidthCm,
      width / 12,
      (upperYMax - upperYMin) / 8,
    );
    if (upperMuntinWidth > 0) {
      for (const centerW of alignedVerticalCenters) {
        if (!(centerW > glassWMin) || !(centerW < glassWMax)) continue;
        fixedFrame.push(
          windowBandBox(
            face,
            centerW - upperMuntinWidth / 2,
            centerW + upperMuntinWidth / 2,
            muntinDepth,
            upperYMin,
            upperYMax,
          ),
        );
      }
    }
  }
  return { fixedFrame, fixedGlass, fixedPanels: [], leaves };
};

export const patioDoorCompositionForStyle = (
  input: PatioDoorStyleInput,
  style: OpeningStyle,
): PatioDoorComposition | null => {
  if (style === "original") return null;
  if (input.variant !== "sliding" && input.variant !== "double") return null;
  if (!(input.widthCm >= patioWidthThresholdCm)) return null;
  if (!(input.heightCm > 0)) return null;
  const face = faceOfBox(input.openingBounds, input.widthAxis);
  if (!(face.wMax > face.wMin) || !(face.yMax > face.yMin)) return null;
  if (style === "farmhouse") return farmhousePatioComposition(input, face);
  if (style === "mid-century") return midCenturyPatioComposition(input, face);
  const panelCount = style === "modern-barn" ? 2 : input.widthCm >= 320 ? 4 : 3;
  return slidingPanelsComposition(
    input,
    face,
    style,
    panelCount,
    face.yMin,
    face.yMax,
    [],
    [],
  );
};
