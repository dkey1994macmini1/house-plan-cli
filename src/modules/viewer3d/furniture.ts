// Import the browser-safe shared primitive directly: the plan barrel re-exports
// Node-only mutation code that must not enter the shipped 3D bundle.
import { cornerSofaShape } from "../../shared/corner-sofa.js";
import { isBuiltInFurnitureKind } from "../../shared/furniture-kind.js";
import type { Object3d } from "./model.js";

export type FurnitureFinish =
  | "timber"
  | "frame"
  | "glass"
  | "linen"
  | "upholstery"
  | "accent"
  | "ceramic"
  | "stone";

export type FurniturePartSpec = Readonly<{
  finish: FurnitureFinish;
  width: number;
  height: number;
  depth: number;
  x: number;
  bottom: number;
  z: number;
}>;

type PartPlacement = Readonly<{
  finish: FurnitureFinish;
  width: number;
  height: number;
  depth: number;
  x?: number;
  bottom?: number;
  z?: number;
}>;

/** Legacy plans without an explicit object height get this sensible block height. */
export const defaultFurnitureHeightCm = 75;

const resolvedFurnitureHeightCm = (object: Object3d): number =>
  object.height !== undefined &&
  Number.isFinite(object.height) &&
  object.height > 0
    ? object.height
    : defaultFurnitureHeightCm;

const add = (parts: FurniturePartSpec[], part: PartPlacement): void => {
  const { finish, width, height, depth } = part;
  if (!(width > 0 && height > 0 && depth > 0)) return;
  parts.push({
    finish,
    width,
    height,
    depth,
    x: part.x ?? 0,
    bottom: part.bottom ?? 0,
    z: part.z ?? 0,
  });
};

const renderBlock = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  add(parts, {
    finish: "linen",
    width: object.width,
    height,
    depth: object.depth,
  });
};

const renderBed = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const frameHeight = height * 0.32;
  const mattressHeight = height * 0.42;
  const mattressTop = frameHeight + mattressHeight;
  add(parts, {
    finish: "timber",
    width,
    height: frameHeight,
    depth,
  });
  add(parts, {
    finish: "linen",
    width: width * 0.94,
    height: mattressHeight,
    depth: depth * 0.94,
    bottom: frameHeight,
  });
  add(parts, {
    finish: "timber",
    width,
    height,
    depth: depth * 0.045,
    z: -depth * 0.4775,
  });
  add(parts, {
    finish: "accent",
    width: width * 0.96,
    height: height * 0.06,
    depth: depth * 0.57,
    bottom: mattressTop,
    z: depth * 0.167,
  });
  add(parts, {
    finish: "ceramic",
    width: width * 0.65,
    height: height * 0.12,
    depth: depth * 0.23,
    bottom: mattressTop,
    z: -depth * 0.32,
  });
};

const renderSeating = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const thickness = Math.min(20, Math.min(width, depth) * 0.28);
  const baseHeight = height * 0.16;
  const seatHeight = height * 0.34;
  const seatTop = baseHeight + seatHeight;
  add(parts, {
    finish: "timber",
    width: width * 0.93,
    height: baseHeight,
    depth: depth * 0.92,
  });
  add(parts, {
    finish: "upholstery",
    width,
    height: seatHeight,
    depth,
    bottom: baseHeight,
  });
  add(parts, {
    finish: "upholstery",
    width,
    height: height - seatTop,
    depth: thickness,
    bottom: seatTop,
    z: -(depth - thickness) / 2,
  });
  const armThickness = thickness * 0.7;
  const armHeight = height * 0.25;
  for (const side of [-1, 1]) {
    add(parts, {
      finish: "upholstery",
      width: armThickness,
      height: armHeight,
      depth: depth - thickness,
      x: (side * (width - armThickness)) / 2,
      bottom: seatTop,
      z: thickness / 2,
    });
  }
};

const renderCornerSeating = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const { bandDepth, wingWidth, wingDepth, backThickness } = cornerSofaShape(
    width,
    depth,
  );
  const thickness = backThickness;
  const baseHeight = height * 0.16;
  const seatHeight = height * 0.34;
  const seatTop = baseHeight + seatHeight;
  const backHeight = height - seatTop;
  const mainRunDepth = bandDepth;
  const frontDepth = wingDepth;
  const returnWidth = wingWidth;
  const mainZ = -(depth - mainRunDepth) / 2;
  const returnZ = mainRunDepth / 2;
  const returnX = -(width - returnWidth) / 2;
  add(parts, {
    finish: "timber",
    width: width * 0.96,
    height: baseHeight,
    depth: mainRunDepth * 0.94,
    z: mainZ,
  });
  add(parts, {
    finish: "upholstery",
    width,
    height: seatHeight,
    depth: mainRunDepth,
    bottom: baseHeight,
    z: mainZ,
  });
  add(parts, {
    finish: "timber",
    width: returnWidth * 0.94,
    height: baseHeight,
    depth: frontDepth * 0.96,
    x: returnX,
    z: returnZ,
  });
  add(parts, {
    finish: "upholstery",
    width: returnWidth,
    height: seatHeight,
    depth: frontDepth,
    x: returnX,
    bottom: baseHeight,
    z: returnZ,
  });
  add(parts, {
    finish: "upholstery",
    width,
    height: backHeight,
    depth: thickness,
    bottom: seatTop,
    z: -(depth - thickness) / 2,
  });
  add(parts, {
    finish: "upholstery",
    width: thickness,
    height: backHeight,
    depth: frontDepth,
    x: -(width - thickness) / 2,
    bottom: seatTop,
    z: returnZ,
  });
};

const renderBench = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const seatThickness = height * 0.2;
  const legHeight = height - seatThickness;
  const leg = Math.min(6, width * 0.12, depth * 0.16);
  for (const x of [-width * 0.4, width * 0.4])
    for (const z of [-depth * 0.36, depth * 0.36])
      add(parts, {
        finish: "frame",
        width: leg,
        height: legHeight,
        depth: leg,
        x,
        z,
      });
  add(parts, {
    finish: "timber",
    width,
    height: seatThickness,
    depth,
    bottom: legHeight,
  });
};

const renderTable = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const topThickness = Math.min(6, height * 0.2);
  const legHeight = height - topThickness;
  const leg = Math.min(6, width * 0.16, depth * 0.16);
  for (const x of [-width * 0.39, width * 0.39])
    for (const z of [-depth * 0.36, depth * 0.36])
      add(parts, {
        finish: "frame",
        width: leg,
        height: legHeight,
        depth: leg,
        x,
        z,
      });
  add(parts, {
    finish: "timber",
    width,
    height: topThickness,
    depth,
    bottom: legHeight,
  });
};

type ChairBack = Readonly<{ axis: "x" | "z"; side: -1 | 1 }>;

type DiningChair = Readonly<{
  width: number;
  depth: number;
  backHeight: number;
  seatBottom: number;
  seatThickness: number;
  x: number;
  z: number;
  back: ChairBack;
}>;

const addDiningChair = (
  parts: FurniturePartSpec[],
  chair: DiningChair,
): void => {
  const { width, depth, backHeight, seatBottom, seatThickness, x, z, back } =
    chair;
  const leg = Math.min(4, width * 0.16, depth * 0.2);
  for (const dx of [-width * 0.36, width * 0.36])
    for (const dz of [-depth * 0.34, depth * 0.34])
      add(parts, {
        finish: "frame",
        width: leg,
        height: seatBottom,
        depth: leg,
        x: x + dx,
        z: z + dz,
      });
  add(parts, {
    finish: "upholstery",
    width,
    height: seatThickness,
    depth,
    x,
    bottom: seatBottom,
    z,
  });
  const backAlongX = back.axis === "x";
  const backThickness = (backAlongX ? width : depth) * 0.22;
  add(parts, {
    finish: "upholstery",
    width: backAlongX ? backThickness : width * 0.92,
    height: backHeight,
    depth: backAlongX ? depth * 0.92 : backThickness,
    x: backAlongX ? x + (back.side * (width - backThickness)) / 2 : x,
    bottom: seatBottom,
    z: backAlongX ? z : z + (back.side * (depth - backThickness)) / 2,
  });
};

const renderDiningSet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const tableWidth = width * 0.56;
  const tableDepth = depth * 0.76;
  const topThickness = Math.min(6, height * 0.2);
  const legHeight = height - topThickness;
  const leg = Math.min(6, tableWidth * 0.08, tableDepth * 0.12);
  for (const x of [-tableWidth * 0.42, tableWidth * 0.42])
    for (const z of [-tableDepth * 0.38, tableDepth * 0.38])
      add(parts, {
        finish: "frame",
        width: leg,
        height: legHeight,
        depth: leg,
        x,
        z,
      });
  add(parts, {
    finish: "timber",
    width: tableWidth,
    height: topThickness,
    depth: tableDepth,
    bottom: legHeight,
  });
  const chairSeatBottom = height * 0.5;
  const chairSeatThickness = height * 0.07;
  const chairBackHeight = height * 0.42;
  const sideChairWidth = width * 0.14;
  const sideChairDepth = tableDepth * 0.2;
  const sideChairGap = width * 0.02;
  for (const side of [-1, 1] as const)
    for (const row of [-0.3, 0, 0.3])
      addDiningChair(parts, {
        width: sideChairWidth,
        depth: sideChairDepth,
        backHeight: chairBackHeight,
        seatBottom: chairSeatBottom,
        seatThickness: chairSeatThickness,
        x: side * (tableWidth / 2 + sideChairGap + sideChairWidth / 2),
        z: tableDepth * row,
        back: { axis: "x", side },
      });
  const endChairWidth = tableWidth * 0.42;
  const endChairDepth = depth * 0.09;
  const endChairGap = depth * 0.02;
  for (const side of [-1, 1] as const)
    addDiningChair(parts, {
      width: endChairWidth,
      depth: endChairDepth,
      backHeight: chairBackHeight,
      seatBottom: chairSeatBottom,
      seatThickness: chairSeatThickness,
      x: 0,
      z: side * (tableDepth / 2 + endChairGap + endChairDepth / 2),
      back: { axis: "z", side },
    });
};

const addCounterBody = (
  parts: FurniturePartSpec[],
  dimensions: Readonly<{
    width: number;
    depth: number;
    bodyHeight: number;
    topThickness: number;
    worktopTop: number;
  }>,
  opening?: Readonly<{ width: number; depth: number }>,
): void => {
  const { width, depth, bodyHeight, topThickness, worktopTop } = dimensions;
  const bottom = worktopTop - topThickness;
  add(parts, {
    finish: "timber",
    width: width * 0.96,
    height: bodyHeight,
    depth: depth * 0.94,
  });
  const finish: FurnitureFinish = "ceramic";
  if (opening === undefined) {
    add(parts, {
      finish,
      width,
      height: topThickness,
      depth,
      bottom,
    });
    return;
  }
  const sideWidth = (width - opening.width) / 2;
  const endDepth = (depth - opening.depth) / 2;
  for (const side of [-1, 1]) {
    add(parts, {
      finish,
      width: sideWidth,
      height: topThickness,
      depth,
      x: (side * (width + opening.width)) / 4,
      bottom,
    });
    add(parts, {
      finish,
      width: opening.width,
      height: topThickness,
      depth: endDepth,
      bottom,
      z: (side * (depth + opening.depth)) / 4,
    });
  }
};

const addFaucet = (
  parts: FurniturePartSpec[],
  dimensions: Readonly<{
    width: number;
    depth: number;
    faucetHeight: number;
    worktopTop: number;
    openingDepth: number;
  }>,
): void => {
  const { width, depth, faucetHeight, worktopTop, openingDepth } = dimensions;
  add(parts, {
    finish: "frame",
    width: width * 0.045,
    height: faucetHeight,
    depth: depth * 0.09,
    bottom: worktopTop,
    z: -(depth + openingDepth) / 4,
  });
};

const renderSink = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
  basins: 1 | 2,
): void => {
  const { width, depth } = object;
  const faucetHeight = Math.min(12, height * 0.15);
  const worktopTop = height - faucetHeight;
  const topThickness = Math.min(5, worktopTop * 0.08);
  const bodyHeight = worktopTop - topThickness;
  const opening =
    basins === 1
      ? { width: width * 0.58, depth: depth * 0.52 }
      : { width: width * 0.74, depth: depth * 0.52 };
  addCounterBody(
    parts,
    { width, depth, bodyHeight, topThickness, worktopTop },
    opening,
  );
  const recess = Math.min(2.5, topThickness * 0.6);
  const basinTop = worktopTop - recess;
  const basinBottom = worktopTop - topThickness - 2;
  const basinHeight = basinTop - basinBottom;
  const basinDepth = opening.depth * 0.9;
  if (basins === 1) {
    add(parts, {
      finish: "stone",
      width: opening.width * 0.94,
      height: basinHeight,
      depth: basinDepth,
      bottom: basinBottom,
    });
  } else {
    for (const side of [-1, 1])
      add(parts, {
        finish: "stone",
        width: opening.width * 0.46,
        height: basinHeight,
        depth: basinDepth,
        x: side * opening.width * 0.245,
        bottom: basinBottom,
      });
  }
  addFaucet(parts, {
    width,
    depth,
    faucetHeight,
    worktopTop,
    openingDepth: opening.depth,
  });
};

const renderCooktop = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const topThickness = Math.min(5, height * 0.08);
  const plateHeight = Math.min(1.5, height * 0.03, topThickness * 0.5);
  const worktopTop = height - plateHeight;
  const bodyHeight = worktopTop - topThickness;
  addCounterBody(parts, {
    width,
    depth,
    bodyHeight,
    topThickness,
    worktopTop,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.72,
    height: plateHeight,
    depth: depth * 0.72,
    bottom: worktopTop,
  });
};

const renderDishwasher = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const topThickness = Math.min(5, height * 0.08);
  const bodyHeight = height - topThickness;
  addCounterBody(parts, {
    width,
    depth,
    bodyHeight,
    topThickness,
    worktopTop: height,
  });
  add(parts, {
    finish: "ceramic",
    width: width * 0.86,
    height: bodyHeight * 0.78,
    depth: depth * 0.04,
    bottom: bodyHeight * 0.12,
    z: depth * 0.47,
  });
};

const renderCounter = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const topThickness = Math.min(5, height * 0.08);
  const bodyHeight = height - topThickness;
  addCounterBody(parts, {
    width,
    depth,
    bodyHeight,
    topThickness,
    worktopTop: height,
  });
};

const renderShelving = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "timber",
    width: width * 0.92,
    height: height * 0.96,
    depth: depth * 0.1,
    z: -depth * 0.4,
  });
  const shelfThickness = Math.min(3, height * 0.02);
  const shelfCount = Math.max(2, Math.min(6, Math.round(height / 40)));
  for (let index = 0; index < shelfCount; index++) {
    const bottom =
      shelfCount === 1
        ? 0
        : (index * (height - shelfThickness)) / (shelfCount - 1);
    add(parts, {
      finish: "timber",
      width: width * 0.96,
      height: shelfThickness,
      depth: depth * 0.92,
      bottom,
    });
  }
};

const renderTallCabinet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
  panelFinish: FurnitureFinish,
): void => {
  const { width, depth } = object;
  const plinth = Math.min(8, height * 0.05);
  const bodyHeight = height - plinth;
  add(parts, {
    finish: "frame",
    width: width * 0.9,
    height: plinth,
    depth: depth * 0.86,
  });
  add(parts, {
    finish: "timber",
    width: width * 0.96,
    height: bodyHeight,
    depth: depth * 0.94,
    bottom: plinth,
  });
  const doorHeight = bodyHeight * 0.9;
  const doorBottom = plinth + bodyHeight * 0.05;
  for (const side of [-1, 1])
    add(parts, {
      finish: panelFinish,
      width: width * 0.44,
      height: doorHeight,
      depth: depth * 0.04,
      x: side * width * 0.235,
      bottom: doorBottom,
      z: depth * 0.47,
    });
  add(parts, {
    finish: "frame",
    width: width * 0.02,
    height: doorHeight * 0.18,
    depth: depth * 0.02,
    x: -width * 0.04,
    bottom: plinth + bodyHeight * 0.45,
    z: depth * 0.49,
  });
};

const renderFridge = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "ceramic",
    width: width * 0.94,
    height,
    depth: depth * 0.92,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.94,
    height: Math.min(2, height * 0.012),
    depth: depth * 0.02,
    bottom: height * 0.62,
    z: depth * 0.46,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.03,
    height: height * 0.22,
    depth: depth * 0.04,
    x: width * 0.34,
    bottom: height * 0.38,
    z: depth * 0.47,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.03,
    height: height * 0.16,
    depth: depth * 0.04,
    x: width * 0.34,
    bottom: height * 0.66,
    z: depth * 0.47,
  });
};

const renderLowStorage = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const plinth = Math.min(6, height * 0.08);
  const topThickness = Math.min(3, height * 0.06);
  const bodyHeight = height - plinth - topThickness;
  add(parts, {
    finish: "frame",
    width: width * 0.9,
    height: plinth,
    depth: depth * 0.84,
  });
  add(parts, {
    finish: "timber",
    width: width * 0.96,
    height: bodyHeight,
    depth: depth * 0.94,
    bottom: plinth,
  });
  add(parts, {
    finish: "ceramic",
    width,
    height: topThickness,
    depth,
    bottom: height - topThickness,
  });
  const drawerCount = Math.max(1, Math.min(3, Math.round(height / 26)));
  const gap = bodyHeight * 0.04;
  const drawerHeight =
    (bodyHeight * 0.84 - gap * (drawerCount - 1)) / drawerCount;
  for (let index = 0; index < drawerCount; index++) {
    add(parts, {
      finish: "linen",
      width: width * 0.84,
      height: drawerHeight,
      depth: depth * 0.03,
      bottom: plinth + bodyHeight * 0.08 + index * (drawerHeight + gap),
      z: depth * 0.46,
    });
  }
};

const renderBathtub = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const wallThickness = Math.min(8, width * 0.08, depth * 0.1);
  const innerWidth = width - wallThickness * 2;
  const innerDepth = depth - wallThickness * 2;
  for (const side of [-1, 1]) {
    add(parts, {
      finish: "ceramic",
      width,
      height,
      depth: wallThickness,
      z: (side * (depth - wallThickness)) / 2,
    });
    add(parts, {
      finish: "ceramic",
      width: wallThickness,
      height,
      depth: innerDepth,
      x: (side * (width - wallThickness)) / 2,
    });
  }
  add(parts, {
    finish: "stone",
    width: innerWidth * 0.98,
    height: height * 0.42,
    depth: innerDepth * 0.97,
  });
};

const renderShower = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const trayHeight = Math.min(6, height * 0.04);
  const glassHeight = height - trayHeight;
  add(parts, {
    finish: "ceramic",
    width,
    height: trayHeight,
    depth,
  });
  add(parts, {
    finish: "glass",
    width: width * 0.94,
    height: glassHeight * 0.96,
    depth: depth * 0.03,
    bottom: trayHeight,
    z: -depth * 0.45,
  });
  add(parts, {
    finish: "glass",
    width: width * 0.03,
    height: glassHeight * 0.96,
    depth: depth * 0.9,
    x: -width * 0.45,
    bottom: trayHeight,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.04,
    height: glassHeight,
    depth: depth * 0.04,
    x: width * 0.45,
    bottom: trayHeight,
    z: depth * 0.45,
  });
};

const renderToilet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "ceramic",
    width: width * 0.86,
    height,
    depth: depth * 0.32,
    z: -depth * 0.34,
  });
  add(parts, {
    finish: "ceramic",
    width: width * 0.72,
    height: height * 0.48,
    depth: depth * 0.62,
    z: depth * 0.14,
  });
};

const renderBidet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "ceramic",
    width: width * 0.8,
    height: height * 0.78,
    depth: depth * 0.78,
    z: depth * 0.06,
  });
  add(parts, {
    finish: "ceramic",
    width: width * 0.78,
    height,
    depth: depth * 0.2,
    z: -depth * 0.38,
  });
};

const renderWasher = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "ceramic",
    width: width * 0.96,
    height,
    depth: depth * 0.94,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.5,
    height: height * 0.42,
    depth: depth * 0.03,
    bottom: height * 0.22,
    z: depth * 0.47,
  });
};

const renderFireplace = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "timber",
    width: width * 0.94,
    height,
    depth: depth * 0.9,
  });
  add(parts, {
    finish: "frame",
    width: width * 0.55,
    height: height * 0.4,
    depth: depth * 0.05,
    bottom: height * 0.12,
    z: depth * 0.45,
  });
  add(parts, {
    finish: "accent",
    width: width * 0.4,
    height: height * 0.2,
    depth: depth * 0.03,
    bottom: height * 0.2,
    z: depth * 0.47,
  });
};

const renderCar = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, {
    finish: "accent",
    width: width * 0.9,
    height: height * 0.45,
    depth: depth * 0.94,
    bottom: height * 0.12,
  });
  const cabinBottom = height * 0.55;
  add(parts, {
    finish: "glass",
    width: width * 0.78,
    height: height - cabinBottom,
    depth: depth * 0.5,
    bottom: cabinBottom,
  });
};

export const furnitureParts = (
  object: Object3d,
): readonly FurniturePartSpec[] => {
  const parts: FurniturePartSpec[] = [];
  const height = resolvedFurnitureHeightCm(object);
  if (!isBuiltInFurnitureKind(object.kind)) {
    renderBlock(object, height, parts);
    return parts;
  }
  switch (object.kind) {
    case "bed_single":
    case "bed_double":
      renderBed(object, height, parts);
      break;
    case "sofa":
    case "armchair":
      renderSeating(object, height, parts);
      break;
    case "sofa_corner":
      renderCornerSeating(object, height, parts);
      break;
    case "bench":
      renderBench(object, height, parts);
      break;
    case "dining_set":
      renderDiningSet(object, height, parts);
      break;
    case "dining_table":
    case "coffee_table":
    case "desk":
      renderTable(object, height, parts);
      break;
    case "kitchen_base":
    case "kitchen_island":
      renderCounter(object, height, parts);
      break;
    case "sink":
      renderSink(object, height, parts, 1);
      break;
    case "double_sink":
      renderSink(object, height, parts, 2);
      break;
    case "cooktop":
      renderCooktop(object, height, parts);
      break;
    case "dishwasher":
      renderDishwasher(object, height, parts);
      break;
    case "wardrobe":
      renderTallCabinet(object, height, parts, "linen");
      break;
    case "pantry":
    case "tall_cabinet":
      renderTallCabinet(object, height, parts, "ceramic");
      break;
    case "shelving":
      renderShelving(object, height, parts);
      break;
    case "fridge":
      renderFridge(object, height, parts);
      break;
    case "tv_unit":
    case "sideboard":
    case "dresser":
    case "nightstand":
      renderLowStorage(object, height, parts);
      break;
    case "bathtub":
      renderBathtub(object, height, parts);
      break;
    case "shower":
      renderShower(object, height, parts);
      break;
    case "toilet":
      renderToilet(object, height, parts);
      break;
    case "bidet":
      renderBidet(object, height, parts);
      break;
    case "washer":
      renderWasher(object, height, parts);
      break;
    case "fireplace":
      renderFireplace(object, height, parts);
      break;
    case "car":
      renderCar(object, height, parts);
      break;
    default: {
      const exhaustive: never = object.kind;
      return exhaustive;
    }
  }
  return parts;
};
