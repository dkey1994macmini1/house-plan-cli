import { describe, expect, it } from "vitest";
import { builtInPresets } from "../src/modules/furniture/built-ins.js";
import {
  builtInFurnitureKinds,
  isBuiltInFurnitureKind,
} from "../src/modules/plan/index.js";
import { furnitureParts } from "../src/modules/viewer3d/index.js";

const objectFor = (kind: string) => ({
  name: kind,
  label: kind,
  kind,
  x: 0,
  z: 0,
  width: 120,
  depth: 60,
  height: 75,
  rotation: 0 as const,
});

describe("canonical built-in furniture kinds", () => {
  it("covers all 32 built-in preset kinds with the canonical union and type guard", () => {
    expect(builtInFurnitureKinds).toHaveLength(32);
    expect(new Set(builtInFurnitureKinds).size).toBe(32);
    const presetKinds = new Set<string>(
      builtInPresets.map((preset) => preset.kind),
    );
    expect([...presetKinds].sort()).toEqual([...builtInFurnitureKinds].sort());
    for (const kind of builtInFurnitureKinds) {
      expect(presetKinds.has(kind), kind).toBe(true);
      expect(isBuiltInFurnitureKind(kind), kind).toBe(true);
    }
    for (const preset of builtInPresets) {
      expect(isBuiltInFurnitureKind(preset.kind), preset.id).toBe(true);
    }
    expect(isBuiltInFurnitureKind("custom_widget")).toBe(false);
    expect(isBuiltInFurnitureKind(undefined)).toBe(false);
  });

  it("handles every BuiltInFurnitureKind exhaustively in 3D without the unknown-kind fallback", () => {
    const unknown = furnitureParts(objectFor("custom_widget"));
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.finish).toBe("linen");
    for (const kind of builtInFurnitureKinds) {
      const parts = furnitureParts(objectFor(kind));
      expect(parts.length, kind).toBeGreaterThan(0);
      expect(parts, kind).not.toEqual(unknown);
    }
  });
});
