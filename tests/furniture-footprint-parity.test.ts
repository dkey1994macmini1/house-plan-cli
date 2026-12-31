import { describe, expect, it } from "vitest";
import { renderObjectSymbol } from "../src/modules/render/objects-layer.js";
import {
  type FurniturePartSpec,
  furnitureParts,
} from "../src/modules/viewer3d/furniture.js";
import { builtInFurnitureKinds } from "../src/shared/furniture-kind.js";

type Point = Readonly<{ x: number; z: number }>;
type Box = Readonly<{ minX: number; maxX: number; minZ: number; maxZ: number }>;

const partsFor = (
  kind: string,
  width: number,
  depth: number,
  height = 88,
): readonly FurniturePartSpec[] =>
  furnitureParts({
    name: kind,
    label: kind,
    kind,
    x: 0,
    z: 0,
    width,
    depth,
    height,
    rotation: 0,
  });

const symbolPolygon = (kind: string, width: number, depth: number): Point[] => {
  const svg = renderObjectSymbol({
    id: "obj_symbol",
    name: kind,
    label: "",
    kind,
    center: { x: 0, y: 0 },
    width,
    depth,
    rotation: 0,
  });
  const match = svg?.match(/<polygon points="([^"]+)"/);
  if (!match?.[1]) throw new Error(`expected a polygon symbol for ${kind}`);
  return match[1].split(" ").map((pair) => {
    const [x, z] = pair.split(",").map(Number);
    if (
      x === undefined ||
      z === undefined ||
      Number.isNaN(x) ||
      Number.isNaN(z)
    )
      throw new Error(`bad polygon point "${pair}"`);
    return { x, z };
  });
};

// 2D SVG y and 3D local z share the same direction (back is negative), so the
// symbol polygon and the parts union can be compared in one x/z frame.
const partBox = (part: FurniturePartSpec): Box => ({
  minX: part.x - part.width / 2,
  maxX: part.x + part.width / 2,
  minZ: part.z - part.depth / 2,
  maxZ: part.z + part.depth / 2,
});

const boxContains = (box: Box, x: number, z: number): boolean =>
  x >= box.minX - 1e-6 &&
  x <= box.maxX + 1e-6 &&
  z >= box.minZ - 1e-6 &&
  z <= box.maxZ + 1e-6;

const boxesOverlap = (a: Box, b: Box): boolean =>
  a.minX < b.maxX - 1e-6 &&
  a.maxX > b.minX + 1e-6 &&
  a.minZ < b.maxZ - 1e-6 &&
  a.maxZ > b.minZ + 1e-6;

const polygonContains = (polygon: readonly Point[], x: number, z: number) => {
  let inside = false;
  for (let index = 0; index < polygon.length; index++) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    if (!current || !next) continue;
    const spansZ = current.z > z !== next.z > z;
    if (!spansZ) continue;
    const crossingX =
      current.x +
      ((z - current.z) * (next.x - current.x)) / (next.z - current.z);
    if (x < crossingX) inside = !inside;
  }
  return inside;
};

const bounds = (boxes: readonly Box[]) => ({
  minX: Math.min(...boxes.map((box) => box.minX)),
  maxX: Math.max(...boxes.map((box) => box.maxX)),
  minZ: Math.min(...boxes.map((box) => box.minZ)),
  maxZ: Math.max(...boxes.map((box) => box.maxZ)),
});

const adjacentRanges = (
  values: readonly number[],
): readonly (readonly [number, number])[] =>
  values.slice(1).map((end, index) => [values[index] ?? end, end] as const);

describe("3D part union matches the 2D symbol footprint", () => {
  it.each([
    {
      label: "width >= depth (280 x 163)",
      width: 280,
      depth: 163,
      arm: 68.46,
    },
    {
      label: "width < depth (163 x 280)",
      width: 163,
      depth: 280,
      arm: 68.46,
    },
    { label: "square (200 x 200)", width: 200, depth: 200, arm: 84 },
  ])("sofa_corner L shape agrees for $label", ({ width, depth, arm }) => {
    const polygon = symbolPolygon("sofa_corner", width, depth);
    const boxes = partsFor("sofa_corner", width, depth).map(partBox);

    const xs = [
      ...polygon.map((p) => p.x),
      ...boxes.flatMap((b) => [b.minX, b.maxX]),
    ];
    const zs = [
      ...polygon.map((p) => p.z),
      ...boxes.flatMap((b) => [b.minZ, b.maxZ]),
    ];
    const sampleXs = [...new Set(xs)].sort((a, b) => a - b);
    const sampleZs = [...new Set(zs)].sort((a, b) => a - b);
    for (const [x0, x1] of adjacentRanges(sampleXs)) {
      for (const [z0, z1] of adjacentRanges(sampleZs)) {
        const x = (x0 + x1) / 2;
        const z = (z0 + z1) / 2;
        const inSymbol = polygonContains(polygon, x, z);
        const inParts = boxes.some((box) => boxContains(box, x, z));
        expect(inParts, `x=${x} z=${z}`).toBe(inSymbol);
      }
    }

    const union = bounds(boxes);
    expect(union.minX).toBeCloseTo(-width / 2, 6);
    expect(union.maxX).toBeCloseTo(width / 2, 6);
    expect(union.minZ).toBeCloseTo(-depth / 2, 6);
    expect(union.maxZ).toBeCloseTo(depth / 2, 6);

    const wingX = polygon.filter((p) => p.x < 0).map((p) => p.x);
    expect(Math.max(...wingX) - Math.min(...wingX)).toBeCloseTo(arm, 6);
    const bandZ = polygon.filter((p) => p.z < 0).map((p) => p.z);
    expect(Math.max(...bandZ) - Math.min(...bandZ)).toBeCloseTo(arm, 6);
  });

  it("keeps the 280 x 163 corner sofa at the reported 68.46 cm arms", () => {
    const polygon = symbolPolygon("sofa_corner", 280, 163);
    const xs = polygon.map((p) => p.x);
    const zs = polygon.map((p) => p.z);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(280, 6);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(163, 6);

    const parts = partsFor("sofa_corner", 280, 163);
    const union = bounds(parts.map(partBox));
    const wingParts = parts.filter((part) => part.x + part.width / 2 <= 0);
    const wingUnion = bounds(wingParts.map(partBox));
    expect(wingUnion.maxX - -140).toBeCloseTo(68.46, 6);
    expect(wingUnion.minZ).toBeCloseTo(-81.5 + 68.46, 6);
    expect(wingUnion.maxZ).toBeCloseTo(81.5, 6);
    expect(union.maxX).toBeCloseTo(140, 6);

    const seatTop = 44;
    const backCushions = parts.filter(
      (part) => part.finish === "upholstery" && part.bottom === seatTop,
    );
    expect(backCushions).toHaveLength(2);
    const mainBackCushion = backCushions.find((part) => part.width > 280 / 2);
    const wingBackCushion = backCushions.find(
      (part) => part !== mainBackCushion,
    );
    if (mainBackCushion === undefined || wingBackCushion === undefined)
      throw new Error("expected a main and a left-wing back cushion");

    expect(mainBackCushion.depth).toBeCloseTo(16.3, 6);
    expect(wingBackCushion.width).toBeCloseTo(16.3, 6);

    const mainCushionBox = partBox(mainBackCushion);
    const wingCushionBox = partBox(wingBackCushion);
    const bandFrontZ = -81.5 + 68.46;
    const wingEdgeX = -140 + 68.46;
    expect(mainCushionBox.minZ).toBeCloseTo(-81.5, 6);
    expect(mainCushionBox.maxZ).toBeLessThanOrEqual(bandFrontZ + 1e-6);
    expect(mainCushionBox.minX).toBeGreaterThanOrEqual(-140 - 1e-6);
    expect(mainCushionBox.maxX).toBeLessThanOrEqual(140 + 1e-6);
    expect(wingCushionBox.minX).toBeCloseTo(-140, 6);
    expect(wingCushionBox.maxX).toBeLessThanOrEqual(wingEdgeX + 1e-6);
    expect(wingCushionBox.minZ).toBeGreaterThanOrEqual(bandFrontZ - 1e-6);
    expect(wingCushionBox.maxZ).toBeLessThanOrEqual(81.5 + 1e-6);

    const seatParts = parts.filter(
      (part) => part.finish === "upholstery" && part.bottom < seatTop,
    );
    expect(seatParts).toHaveLength(2);
    const mainSeat = seatParts.find((part) => part.width > 280 / 2);
    const wingSeat = seatParts.find((part) => part !== mainSeat);
    if (mainSeat === undefined || wingSeat === undefined)
      throw new Error("expected a main and a left-wing seat");
    expect(boxesOverlap(mainCushionBox, partBox(wingSeat))).toBe(false);
    expect(boxesOverlap(wingCushionBox, partBox(mainSeat))).toBe(false);
    expect(boxesOverlap(mainCushionBox, wingCushionBox)).toBe(false);
  });
});

describe("3D furniture parts stay within the declared object envelope", () => {
  const envelopes = [
    { width: 120, depth: 80 },
    { width: 80, depth: 120 },
    { width: 280, depth: 163 },
    { width: 163, depth: 280 },
    { width: 90, depth: 97 },
    { width: 100, depth: 100 },
  ] as const;

  it("keeps every built-in kind's 3D union bbox within width x depth", () => {
    for (const kind of builtInFurnitureKinds) {
      for (const { width, depth } of envelopes) {
        const boxes = partsFor(kind, width, depth).map(partBox);
        expect(boxes.length, `${kind} ${width}x${depth}`).toBeGreaterThan(0);
        const union = bounds(boxes);
        expect(
          union.minX,
          `${kind} ${width}x${depth} minX`,
        ).toBeGreaterThanOrEqual(-width / 2 - 1e-6);
        expect(
          union.maxX,
          `${kind} ${width}x${depth} maxX`,
        ).toBeLessThanOrEqual(width / 2 + 1e-6);
        expect(
          union.minZ,
          `${kind} ${width}x${depth} minZ`,
        ).toBeGreaterThanOrEqual(-depth / 2 - 1e-6);
        expect(
          union.maxZ,
          `${kind} ${width}x${depth} maxZ`,
        ).toBeLessThanOrEqual(depth / 2 + 1e-6);
      }
    }
  });
});
