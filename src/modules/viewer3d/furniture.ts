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

/** Legacy plans without an explicit object height get this sensible block height. */
export const defaultFurnitureHeightCm = 75;

const resolvedFurnitureHeightCm = (object: Object3d): number =>
  object.height !== undefined &&
  Number.isFinite(object.height) &&
  object.height > 0
    ? object.height
    : defaultFurnitureHeightCm;

const add = (
  parts: FurniturePartSpec[],
  finish: FurnitureFinish,
  width: number,
  height: number,
  depth: number,
  x = 0,
  bottom = 0,
  z = 0,
): void => {
  if (!(width > 0 && height > 0 && depth > 0)) return;
  parts.push({ finish, width, height, depth, x, bottom, z });
};

const renderBlock = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  add(parts, "linen", object.width, height, object.depth);
};

const renderBed = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const longX = width >= depth;
  const length = Math.max(width, depth);
  const breadth = Math.min(width, depth);
  const bedPart = (
    finish: FurnitureFinish,
    along: number,
    partHeight: number,
    across: number,
    offset: number,
    bottom: number,
  ): void => {
    add(
      parts,
      finish,
      longX ? along : across,
      partHeight,
      longX ? across : along,
      longX ? offset : 0,
      bottom,
      longX ? 0 : offset,
    );
  };
  const frameHeight = height * 0.32;
  const mattressHeight = height * 0.42;
  const mattressTop = frameHeight + mattressHeight;
  bedPart("timber", length, frameHeight, breadth, 0, 0);
  bedPart(
    "linen",
    length * 0.94,
    mattressHeight,
    breadth * 0.94,
    0,
    frameHeight,
  );
  bedPart("timber", length * 0.045, height, breadth, -length * 0.4775, 0);
  bedPart(
    "accent",
    length * 0.57,
    height * 0.06,
    breadth * 0.96,
    length * 0.167,
    mattressTop,
  );
  bedPart(
    "ceramic",
    length * 0.23,
    height * 0.12,
    breadth * 0.65,
    -length * 0.32,
    mattressTop,
  );
};

const renderSeating = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const longX = width >= depth;
  const thickness = Math.min(20, Math.min(width, depth) * 0.28);
  const baseHeight = height * 0.16;
  const seatHeight = height * 0.34;
  const seatTop = baseHeight + seatHeight;
  add(parts, "timber", width * 0.93, baseHeight, depth * 0.92);
  add(parts, "upholstery", width, seatHeight, depth, 0, baseHeight);
  add(
    parts,
    "upholstery",
    longX ? width : thickness,
    height - seatTop,
    longX ? thickness : depth,
    longX ? 0 : (width - thickness) / 2,
    seatTop,
    longX ? -(depth - thickness) / 2 : 0,
  );
  const armThickness = thickness * 0.7;
  const armHeight = height * 0.25;
  for (const side of [-1, 1]) {
    add(
      parts,
      "upholstery",
      longX ? armThickness : width - thickness,
      armHeight,
      longX ? depth - thickness : armThickness,
      longX ? (side * (width - armThickness)) / 2 : -thickness / 2,
      seatTop,
      longX ? thickness / 2 : (side * (depth - armThickness)) / 2,
    );
  }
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
      add(parts, "frame", leg, legHeight, leg, x, 0, z);
  add(parts, "timber", width, seatThickness, depth, 0, legHeight);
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
      add(parts, "frame", leg, legHeight, leg, x, 0, z);
  add(parts, "timber", width, topThickness, depth, 0, legHeight);
};

const addBasin = (
  parts: FurniturePartSpec[],
  width: number,
  depth: number,
  height: number,
  topThickness: number,
  x: number,
): void => {
  const basinHeight = Math.min(2, topThickness * 0.5);
  add(
    parts,
    "stone",
    width,
    basinHeight,
    depth * 0.63,
    x,
    height - basinHeight,
    0,
  );
};

const addFaucet = (
  parts: FurniturePartSpec[],
  width: number,
  depth: number,
  height: number,
  topThickness: number,
  x: number,
): void => {
  const faucetHeight = Math.min(12, height * 0.15, topThickness * 3);
  add(
    parts,
    "frame",
    width * 0.045,
    faucetHeight,
    depth * 0.09,
    x,
    height - faucetHeight,
    -depth * 0.36,
  );
};

const renderCounter = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
  kind: string,
): void => {
  const { width, depth } = object;
  const topThickness = Math.min(5, height * 0.08);
  const bodyHeight = height - topThickness;
  add(parts, "timber", width * 0.96, bodyHeight, depth * 0.94);
  add(parts, "ceramic", width, topThickness, depth, 0, bodyHeight);
  if (kind === "sink") {
    addBasin(parts, width * 0.62, depth, height, topThickness, 0);
    addFaucet(parts, width, depth, height, topThickness, 0);
  }
  if (kind === "double_sink") {
    addBasin(parts, width * 0.36, depth, height, topThickness, -width * 0.23);
    addBasin(parts, width * 0.36, depth, height, topThickness, width * 0.23);
    addFaucet(parts, width, depth, height, topThickness, 0);
  }
  if (kind === "cooktop") {
    const plateHeight = Math.min(1.5, topThickness * 0.5);
    add(
      parts,
      "frame",
      width * 0.72,
      plateHeight,
      depth * 0.72,
      0,
      height - plateHeight,
      0,
    );
  }
  if (kind === "dishwasher") {
    add(
      parts,
      "ceramic",
      width * 0.86,
      bodyHeight * 0.78,
      depth * 0.04,
      0,
      bodyHeight * 0.12,
      depth * 0.47,
    );
  }
};

const renderShelving = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(
    parts,
    "timber",
    width * 0.92,
    height * 0.96,
    depth * 0.1,
    0,
    0,
    -depth * 0.4,
  );
  const shelfThickness = Math.min(3, height * 0.02);
  const shelfCount = Math.max(2, Math.min(6, Math.round(height / 40)));
  for (let index = 0; index < shelfCount; index++) {
    const bottom =
      shelfCount === 1
        ? 0
        : (index * (height - shelfThickness)) / (shelfCount - 1);
    add(
      parts,
      "timber",
      width * 0.96,
      shelfThickness,
      depth * 0.92,
      0,
      bottom,
      0,
    );
  }
};

const renderTallCabinet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
  kind: string,
): void => {
  const { width, depth } = object;
  const plinth = Math.min(8, height * 0.05);
  const bodyHeight = height - plinth;
  add(parts, "frame", width * 0.9, plinth, depth * 0.86, 0, 0, 0);
  add(parts, "timber", width * 0.96, bodyHeight, depth * 0.94, 0, plinth, 0);
  const panelFinish: FurnitureFinish =
    kind === "wardrobe" ? "linen" : "ceramic";
  const doorHeight = bodyHeight * 0.9;
  const doorBottom = plinth + bodyHeight * 0.05;
  add(
    parts,
    panelFinish,
    width * 0.44,
    doorHeight,
    depth * 0.04,
    -width * 0.235,
    doorBottom,
    depth * 0.47,
  );
  add(
    parts,
    panelFinish,
    width * 0.44,
    doorHeight,
    depth * 0.04,
    width * 0.235,
    doorBottom,
    depth * 0.47,
  );
  add(
    parts,
    "frame",
    width * 0.02,
    doorHeight * 0.18,
    depth * 0.03,
    -width * 0.04,
    plinth + bodyHeight * 0.45,
    depth * 0.49,
  );
};

const renderFridge = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, "ceramic", width * 0.94, height * 0.98, depth * 0.92);
  add(
    parts,
    "frame",
    width * 0.94,
    Math.min(2, height * 0.012),
    depth * 0.02,
    0,
    height * 0.62,
    depth * 0.46,
  );
  add(
    parts,
    "frame",
    width * 0.03,
    height * 0.22,
    depth * 0.04,
    width * 0.34,
    height * 0.38,
    depth * 0.47,
  );
  add(
    parts,
    "frame",
    width * 0.03,
    height * 0.16,
    depth * 0.04,
    width * 0.34,
    height * 0.66,
    depth * 0.47,
  );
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
  add(parts, "frame", width * 0.9, plinth, depth * 0.84);
  add(parts, "timber", width * 0.96, bodyHeight, depth * 0.94, 0, plinth);
  add(parts, "ceramic", width, topThickness, depth, 0, height - topThickness);
  const drawerCount = Math.max(1, Math.min(3, Math.round(height / 26)));
  const gap = bodyHeight * 0.04;
  const drawerHeight =
    (bodyHeight * 0.84 - gap * (drawerCount - 1)) / drawerCount;
  for (let index = 0; index < drawerCount; index++) {
    add(
      parts,
      "linen",
      width * 0.84,
      drawerHeight,
      depth * 0.03,
      0,
      plinth + bodyHeight * 0.08 + index * (drawerHeight + gap),
      depth * 0.46,
    );
  }
};

const renderStorage = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
  kind: string,
): void => {
  if (kind === "shelving") {
    renderShelving(object, height, parts);
    return;
  }
  if (kind === "fridge") {
    renderFridge(object, height, parts);
    return;
  }
  if (kind === "wardrobe" || kind === "pantry" || kind === "tall_cabinet") {
    renderTallCabinet(object, height, parts, kind);
    return;
  }
  renderLowStorage(object, height, parts);
};

const renderBathtub = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const shellHeight = height * 0.86;
  add(parts, "ceramic", width, shellHeight, depth);
  add(
    parts,
    "stone",
    width * 0.84,
    shellHeight * 0.12,
    depth * 0.78,
    0,
    shellHeight - shellHeight * 0.12,
    0,
  );
};

const renderShower = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  const trayHeight = Math.min(6, height * 0.04);
  const glassHeight = height - trayHeight;
  add(parts, "ceramic", width, trayHeight, depth);
  add(
    parts,
    "glass",
    width * 0.94,
    glassHeight * 0.96,
    depth * 0.03,
    0,
    trayHeight,
    -depth * 0.45,
  );
  add(
    parts,
    "glass",
    width * 0.03,
    glassHeight * 0.96,
    depth * 0.9,
    -width * 0.45,
    trayHeight,
    0,
  );
  add(
    parts,
    "frame",
    width * 0.04,
    glassHeight,
    depth * 0.04,
    width * 0.45,
    trayHeight,
    depth * 0.45,
  );
};

const renderToilet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(
    parts,
    "ceramic",
    width * 0.86,
    height * 0.82,
    depth * 0.32,
    0,
    0,
    -depth * 0.34,
  );
  add(
    parts,
    "ceramic",
    width * 0.72,
    height * 0.48,
    depth * 0.62,
    0,
    0,
    depth * 0.16,
  );
};

const renderBidet = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(
    parts,
    "ceramic",
    width * 0.8,
    height * 0.78,
    depth * 0.78,
    0,
    0,
    depth * 0.06,
  );
  add(
    parts,
    "ceramic",
    width * 0.78,
    height * 0.9,
    depth * 0.2,
    0,
    0,
    -depth * 0.38,
  );
};

const renderWasher = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, "ceramic", width * 0.96, height * 0.98, depth * 0.94);
  add(
    parts,
    "frame",
    width * 0.5,
    height * 0.42,
    depth * 0.03,
    0,
    height * 0.22,
    depth * 0.47,
  );
};

const renderFireplace = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(parts, "timber", width * 0.94, height * 0.78, depth * 0.9);
  add(
    parts,
    "frame",
    width * 0.55,
    height * 0.4,
    depth * 0.05,
    0,
    height * 0.12,
    depth * 0.45,
  );
  add(
    parts,
    "accent",
    width * 0.4,
    height * 0.2,
    depth * 0.03,
    0,
    height * 0.2,
    depth * 0.47,
  );
};

const renderCar = (
  object: Object3d,
  height: number,
  parts: FurniturePartSpec[],
): void => {
  const { width, depth } = object;
  add(
    parts,
    "accent",
    width * 0.9,
    height * 0.45,
    depth * 0.94,
    0,
    height * 0.12,
  );
  add(
    parts,
    "glass",
    width * 0.78,
    height * 0.36,
    depth * 0.5,
    0,
    height * 0.55,
  );
};

export const furnitureParts = (
  object: Object3d,
): readonly FurniturePartSpec[] => {
  const parts: FurniturePartSpec[] = [];
  const height = resolvedFurnitureHeightCm(object);
  switch (object.kind) {
    case "bed_single":
    case "bed_double":
      renderBed(object, height, parts);
      break;
    case "sofa":
    case "sofa_corner":
    case "armchair":
      renderSeating(object, height, parts);
      break;
    case "bench":
      renderBench(object, height, parts);
      break;
    case "dining_set":
    case "dining_table":
    case "coffee_table":
    case "desk":
      renderTable(object, height, parts);
      break;
    case "kitchen_base":
    case "kitchen_island":
    case "sink":
    case "double_sink":
    case "cooktop":
    case "dishwasher":
      renderCounter(object, height, parts, object.kind);
      break;
    case "wardrobe":
    case "pantry":
    case "tall_cabinet":
    case "shelving":
    case "fridge":
    case "tv_unit":
    case "sideboard":
    case "dresser":
    case "nightstand":
      renderStorage(object, height, parts, object.kind);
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
    default:
      renderBlock(object, height, parts);
      break;
  }
  return parts;
};
