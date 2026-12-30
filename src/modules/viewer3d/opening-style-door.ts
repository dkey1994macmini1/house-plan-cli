import type { AxisAlignedBox3d, LeafLatchSide } from "./model.js";
import type { OpeningStyle } from "./opening-style-catalog.js";
import {
  type BoxFace,
  centeredDepthLeafBox,
  emptyLeafDetails,
  faceOfBox,
  fullDepthLeafBox,
  glazedPanelColumnCount,
  type HardwareShape,
  type LeafDetails,
  latchStileSpan,
  leafHardware,
  muntinDepthForLeaf,
  muntinWidthCm,
  orientedBox,
  proudLeafBox,
  type StyleAxis,
  sashPaneRowCount,
  type TransomSpec,
  transomCenterShare,
  transomDefaultHeightCm,
} from "./opening-style-geometry.js";

export type GlazedDoorSpec = Readonly<{
  maxBarCm: number;
  widthShare: number;
  heightShare: number;
  bottomRailCm?: number;
  transom: TransomSpec | null;
  muntins: "none" | "grid";
  muntinWidthCm: number;
  hardware: HardwareShape;
}>;

export type SolidDoorSpec = Readonly<{
  mode: "slab" | "paneled" | "flush" | "lites" | "craftsman" | "shaker";
  hardware: HardwareShape;
}>;

export type DoorStyleSpec = Readonly<{
  glazed: GlazedDoorSpec;
  solid: SolidDoorSpec;
  exteriorSolid?: SolidDoorSpec;
}>;

export const doorStyleSpecs: Readonly<Record<OpeningStyle, DoorStyleSpec>> = {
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
      bottomRailCm: 20,
      transom: {
        heightCm: transomDefaultHeightCm,
        centerShare: transomCenterShare,
        minHeightCm: 200,
      },
      muntins: "grid",
      muntinWidthCm,
      hardware: "lever",
    },
    solid: { mode: "shaker", hardware: "lever" },
    exteriorSolid: { mode: "craftsman", hardware: "lever" },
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
};

export const glazedLeafDetails = (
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
  const bottomBar =
    spec.bottomRailCm === undefined
      ? bar
      : Math.min(spec.bottomRailCm, height * 0.35);
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (!(bar > 0) || !(bottomBar > 0) || !(paneThickness > 0))
    return emptyLeafDetails();
  const innerWMin = face.wMin + bar;
  const innerWMax = face.wMax - bar;
  const innerYMin = face.yMin + bottomBar;
  const innerYMax = face.yMax - bar;
  if (!(innerWMax > innerWMin) || !(innerYMax > innerYMin))
    return emptyLeafDetails();
  const frame: AxisAlignedBox3d[] = [
    fullDepthLeafBox(face, face.wMin, face.wMax, face.yMax - bar, face.yMax),
    fullDepthLeafBox(face, face.wMin, face.wMax, face.yMin, innerYMin),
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

const shakerLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  hardware: HardwareShape,
): LeafDetails => {
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const stileWidth = Math.min(solidDoorStileWidthCm, width * 0.16);
  const hardwareMount = latchStileSpan(face, latchSide, stileWidth);
  const topRail = Math.min(solidDoorTopRailHeightCm, height * 0.08);
  const bottomRail = Math.min(18, height * 0.11);
  const midRail = Math.min(8, height * 0.05);
  const innerWMin = face.wMin + stileWidth;
  const innerWMax = face.wMax - stileWidth;
  const innerYMin = face.yMin + bottomRail;
  const innerYMax = face.yMax - topRail;
  const availableHeight = innerYMax - innerYMin - 2 * midRail;
  if (
    !(innerWMax > innerWMin) ||
    !(availableHeight > 0) ||
    !(stileWidth > 0) ||
    !(topRail > 0) ||
    !(bottomRail > 0)
  )
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount, hardware),
    };
  const panelHeight = availableHeight / 3;
  const bands = Array.from({ length: 3 }, (_, index) => {
    const start = innerYMin + index * (panelHeight + midRail);
    return { min: start, max: start + panelHeight };
  });
  const frame: AxisAlignedBox3d[] = [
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
      innerYMin,
      solidDoorFrameProudCm,
    ),
  ];
  for (let index = 0; index < bands.length - 1; index += 1) {
    const current = bands[index];
    const next = bands[index + 1];
    if (!current || !next) continue;
    frame.push(
      proudLeafBox(
        face,
        innerWMin,
        innerWMax,
        current.max,
        next.min,
        solidDoorFrameProudCm,
      ),
    );
  }
  const panels = bands
    .map((band) => {
      const wMin = innerWMin + solidDoorPanelRevealCm;
      const wMax = innerWMax - solidDoorPanelRevealCm;
      const yMin = band.min + solidDoorPanelRevealCm;
      const yMax = band.max - solidDoorPanelRevealCm;
      if (!(wMax > wMin) || !(yMax > yMin)) return null;
      return proudLeafBox(face, wMin, wMax, yMin, yMax, solidDoorPanelProudCm);
    })
    .filter((panel): panel is AxisAlignedBox3d => panel !== null);
  return {
    panels,
    frame,
    glass: [],
    hardware: leafHardware(face, hardwareMount, hardware),
  };
};

const craftsmanLeafDetails = (
  face: BoxFace,
  latchSide: LeafLatchSide | null,
  hardware: HardwareShape,
): LeafDetails => {
  const width = face.wMax - face.wMin;
  const height = face.yMax - face.yMin;
  const stileWidth = Math.min(solidDoorStileWidthCm, width * 0.16);
  const hardwareMount = latchStileSpan(face, latchSide, stileWidth);
  const topRail = Math.min(solidDoorTopRailHeightCm, height * 0.07);
  const bottomRail = Math.min(18, height * 0.1);
  const midRail = Math.min(10, height * 0.06);
  const innerWMin = face.wMin + stileWidth;
  const innerWMax = face.wMax - stileWidth;
  const innerYMin = face.yMin + bottomRail;
  const innerYMax = face.yMax - topRail;
  const availableHeight = innerYMax - innerYMin - midRail;
  if (
    !(innerWMax > innerWMin) ||
    !(availableHeight > 0) ||
    !(stileWidth > 0) ||
    !(topRail > 0) ||
    !(bottomRail > 0)
  )
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount, hardware),
    };
  const glassHeight = availableHeight * 0.5;
  const panelHeight = availableHeight - glassHeight;
  const panelBand = { min: innerYMin, max: innerYMin + panelHeight };
  const midRailBand = { min: panelBand.max, max: panelBand.max + midRail };
  const glassBand = { min: midRailBand.max, max: innerYMax };
  const columns = 2;
  const rows = 3;
  const glassWidth = innerWMax - innerWMin;
  const muntinThickness = Math.min(
    muntinWidthCm,
    glassWidth / (columns * 4),
    glassHeight / (rows * 4),
  );
  const paneThickness = Math.min(1.5, (face.tMax - face.tMin) / 3);
  if (!(muntinThickness > 0) || !(paneThickness > 0))
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount, hardware),
    };
  const liteWidth = (glassWidth - muntinThickness * (columns - 1)) / columns;
  const liteHeight = (glassHeight - muntinThickness * (rows - 1)) / rows;
  if (!(liteWidth > 0) || !(liteHeight > 0))
    return {
      ...emptyLeafDetails(),
      hardware: leafHardware(face, hardwareMount, hardware),
    };
  const frame: AxisAlignedBox3d[] = [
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
    fullDepthLeafBox(face, face.wMin, innerWMin, innerYMin, innerYMax),
    fullDepthLeafBox(face, innerWMax, face.wMax, innerYMin, innerYMax),
    fullDepthLeafBox(
      face,
      innerWMin,
      innerWMax,
      midRailBand.min,
      midRailBand.max,
    ),
  ];
  for (let column = 1; column < columns; column += 1) {
    const boundary =
      innerWMin + column * liteWidth + (column - 1) * muntinThickness;
    frame.push(
      fullDepthLeafBox(
        face,
        boundary,
        boundary + muntinThickness,
        glassBand.min,
        glassBand.max,
      ),
    );
  }
  for (let row = 1; row < rows; row += 1) {
    const boundary =
      glassBand.min + row * liteHeight + (row - 1) * muntinThickness;
    frame.push(
      fullDepthLeafBox(
        face,
        innerWMin,
        innerWMax,
        boundary,
        boundary + muntinThickness,
      ),
    );
  }
  const glass: AxisAlignedBox3d[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const wMin = innerWMin + column * (liteWidth + muntinThickness);
      const yMin = glassBand.min + row * (liteHeight + muntinThickness);
      glass.push(
        centeredDepthLeafBox(
          face,
          wMin,
          wMin + liteWidth,
          yMin,
          yMin + liteHeight,
          paneThickness,
        ),
      );
    }
  }
  const panelWMin = innerWMin + solidDoorPanelRevealCm;
  const panelWMax = innerWMax - solidDoorPanelRevealCm;
  const panelYMin = panelBand.min + solidDoorPanelRevealCm;
  const panelYMax = panelBand.max - solidDoorPanelRevealCm;
  const panels =
    panelWMax > panelWMin && panelYMax > panelYMin
      ? [
          proudLeafBox(
            face,
            panelWMin,
            panelWMax,
            panelYMin,
            panelYMax,
            solidDoorPanelProudCm,
          ),
        ]
      : [];
  return {
    panels,
    frame,
    glass,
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
  spec: DoorStyleSpec,
  isExterior: boolean,
): LeafDetails => {
  const selected =
    isExterior && spec.exteriorSolid ? spec.exteriorSolid : spec.solid;
  if (selected.mode === "slab") return emptyLeafDetails();
  if (selected.mode === "paneled")
    return paneledLeafDetails(face, latchSide, selected.hardware);
  if (selected.mode === "shaker")
    return shakerLeafDetails(face, latchSide, selected.hardware);
  if (selected.mode === "craftsman")
    return craftsmanLeafDetails(face, latchSide, selected.hardware);
  if (selected.mode === "flush")
    return flushLeafDetails(face, latchSide, selected.hardware);
  return litesLeafDetails(face, latchSide, selected.hardware);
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
  isExterior?: boolean;
  exteriorSegmentId?: string | null;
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
  const isExterior = input.isExterior ?? input.exteriorSegmentId != null;
  return solidLeafDetails(face, input.latchSide, spec, isExterior);
};
