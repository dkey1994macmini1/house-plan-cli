import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Either from "effect/Either";
import { describe, expect, it } from "vitest";
import { builtInPresets } from "../src/modules/furniture/built-ins.js";
import { FurnitureCatalog } from "../src/modules/furniture/domain.js";
import {
  loadFurnitureCatalog,
  updateFurnitureCatalog,
} from "../src/modules/furniture/index.js";

describe("built-in furniture catalog audit", () => {
  it("gives every built-in preset a valid IKEA-based height and a clean kind", () => {
    expect(builtInPresets.length).toBeGreaterThan(50);
    for (const preset of builtInPresets) {
      expect(Number.isFinite(preset.height)).toBe(true);
      expect(Number.isInteger(preset.height * 10)).toBe(true);
      expect(preset.height).toBeGreaterThan(0);
      expect(preset.height).toBeLessThanOrEqual(250);
      expect(preset.kind).toBeDefined();
      expect(preset.kind?.trim().length).toBeGreaterThan(0);
    }
    const kinds = new Set<string>(builtInPresets.map((preset) => preset.kind));
    expect(kinds.has("cabinet")).toBe(false);
    expect(kinds).toContain("kitchen_base");
    expect(kinds).toContain("pantry");
    expect(kinds).toContain("wardrobe");
    expect(kinds).toContain("shelving");
    expect(kinds).toContain("bench");
    expect(kinds).not.toContain("gym");
  });

  it("distinguishes tall storage and seating silhouettes by kind and realistic height", () => {
    const byId = new Map(builtInPresets.map((preset) => [preset.id, preset]));
    expect(byId.get("wardrobe")).toMatchObject({
      kind: "wardrobe",
      height: 236,
    });
    expect(byId.get("kitchen.tall.60")).toMatchObject({
      kind: "pantry",
      height: 220,
    });
    expect(byId.get("bathroom_tall.40x35")).toMatchObject({
      kind: "tall_cabinet",
      height: 190,
    });
    expect(byId.get("bookshelf.80x28")).toMatchObject({
      kind: "shelving",
      height: 202,
    });
    expect(byId.get("kitchen.base.60")).toMatchObject({
      kind: "kitchen_base",
      height: 90,
    });
    expect(byId.get("kitchen.corner.128")).toMatchObject({
      kind: "kitchen_base",
      height: 90,
    });
    expect(byId.get("kitchen_island")).toMatchObject({
      kind: "kitchen_island",
      height: 90,
    });
    expect(byId.get("entry_bench")).toMatchObject({
      kind: "bench",
      height: 45,
    });
    expect(byId.get("sofa")).toMatchObject({ kind: "sofa", height: 88 });
    expect(byId.get("bed.140x200")).toMatchObject({
      kind: "bed_double",
      height: 100,
    });
    expect(byId.get("fridge")).toMatchObject({ kind: "fridge", height: 186 });
    expect(byId.get("shower")).toMatchObject({ kind: "shower", height: 200 });
    expect(byId.get("bathtub")).toMatchObject({ kind: "bathtub", height: 58 });
    expect(byId.get("toilet")).toMatchObject({ kind: "toilet", height: 78 });
    expect(byId.get("washer")).toMatchObject({ kind: "washer", height: 85 });
  });
});

describe("furniture preset inheritance", () => {
  it("resolves forward references across custom definitions and built-in presets", () => {
    const clearance = { front: 30, back: 0, left: 10, right: 0 };
    const catalog = Either.getOrThrow(
      FurnitureCatalog.decode({
        schemaVersion: 1,
        presets: [
          { id: "guest", extends: "deep", label: "" },
          {
            id: "deep",
            extends: "kitchen.corner.128",
            depth: 70,
            clearance,
          },
        ],
      }),
    );

    expect(Either.getOrThrow(catalog.show("guest"))).toEqual({
      id: "guest",
      extends: "deep",
      kind: "kitchen_base",
      label: "",
      width: 127.5,
      depth: 70,
      height: 90,
      clearance,
      ergonomics: [
        "Leave 90-105 cm work aisle in front of base cabinets (120 cm in galley kitchens or opposite an island).",
        "Allow a ~5 cm filler strip where doors or drawers meet a perpendicular wall.",
      ],
      source: "custom",
    });
    expect(Either.getOrThrow(catalog.show("kitchen.corner.128"))).toMatchObject(
      {
        width: 127.5,
        depth: 67.5,
        source: "built-in",
      },
    );
  });

  it("exposes ergonomic built-in presets and allows overriding ergonomics via extends", () => {
    const catalog = Either.getOrThrow(
      FurnitureCatalog.decode({
        schemaVersion: 1,
        presets: [
          {
            id: "compact-wc",
            extends: "toilet",
            ergonomics: ["Tight guest WC: >= 55 cm clear in front."],
          },
        ],
      }),
    );

    const toilet = Either.getOrThrow(catalog.show("toilet"));
    expect(toilet.ergonomics?.length).toBeGreaterThan(0);
    expect(Either.getOrThrow(catalog.show("fridge"))).toMatchObject({
      width: 60,
      depth: 65,
      kind: "fridge",
      source: "built-in",
    });
    expect(Either.getOrThrow(catalog.show("cooktop"))).toMatchObject({
      kind: "cooktop",
    });
    expect(Either.getOrThrow(catalog.show("dishwasher"))).toMatchObject({
      kind: "dishwasher",
    });
    expect(Either.getOrThrow(catalog.show("washer"))).toMatchObject({
      kind: "washer",
    });
    expect(Either.getOrThrow(catalog.show("compact-wc")).ergonomics).toEqual([
      "Tight guest WC: >= 55 cm clear in front.",
    ]);
    expect(Either.getOrThrow(catalog.show("bed.80x200"))).toMatchObject({
      width: 95,
      depth: 209,
      kind: "bed_single",
    });
    expect(Either.getOrThrow(catalog.show("bed.120x200"))).toMatchObject({
      width: 135,
      depth: 209,
      kind: "bed_single",
    });
    expect(Either.getOrThrow(catalog.show("bathtub.150x70"))).toMatchObject({
      width: 150,
      depth: 70,
      kind: "bathtub",
    });
    expect(Either.getOrThrow(catalog.show("bathtub.160x70"))).toMatchObject({
      width: 160,
      depth: 70,
      kind: "bathtub",
    });
    expect(Either.getOrThrow(catalog.show("bathtub.180x80"))).toMatchObject({
      width: 180,
      depth: 80,
      kind: "bathtub",
    });
    expect(Either.getOrThrow(catalog.show("shower.80x80"))).toMatchObject({
      width: 80,
      depth: 80,
      kind: "shower",
    });
    expect(Either.getOrThrow(catalog.show("shower.120x90"))).toMatchObject({
      width: 120,
      depth: 90,
      kind: "shower",
    });
    expect(Either.getOrThrow(catalog.show("sink.45x35"))).toMatchObject({
      width: 45,
      depth: 35,
      kind: "sink",
    });
    expect(Either.getOrThrow(catalog.show("kitchen_sink.60"))).toMatchObject({
      width: 60,
      depth: 60,
      kind: "sink",
    });
  });

  it.each([
    {
      presets: [
        { id: "a", extends: "b" },
        { id: "b", extends: "a" },
      ],
      message: "a -> b -> a",
    },
    { presets: [{ id: "a", extends: "a" }], message: "a -> a" },
    {
      presets: [{ id: "a", extends: "missing" }],
      message: "unknown preset 'missing'",
    },
    {
      presets: [{ id: "bed_single", width: 90, depth: 200 }],
      message: "Duplicate preset ID",
    },
    {
      presets: [
        { id: "a", extends: "sink" },
        { id: "a", extends: "desk" },
      ],
      message: "Duplicate preset ID",
    },
    {
      presets: [{ id: "a", width: 80 }],
      message: "requires width, depth and height",
    },
    {
      presets: [{ id: "a", width: 80, depth: 60 }],
      message: "requires width, depth and height",
    },
    {
      presets: [{ id: "a", width: 80, depth: 60, height: 0 }],
      message: "Expected a positive number",
    },
    {
      presets: [{ id: "a", width: 80, depth: 60, height: 71.25 }],
      message: "one decimal place",
    },
    {
      presets: [{ id: "a", extends: "sink", width: 0 }],
      message: "Expected a positive number",
    },
    {
      presets: [{ id: "a", extends: "sink", depth: 50.55 }],
      message: "one decimal place",
    },
    {
      presets: [
        {
          id: "a",
          extends: "sink",
          clearance: { front: -1, back: 0, left: 0, right: 0 },
        },
      ],
      message: "nonnegative",
    },
    {
      presets: [{ id: "a", extends: "sink", ergonomics: ["   "] }],
      message: "nonblank",
    },
  ])("rejects invalid definitions with '$message'", ({ presets, message }) => {
    const catalog = FurnitureCatalog.decode({ schemaVersion: 1, presets });
    expect(catalog._tag).toBe("Left");
    if (Either.isLeft(catalog)) expect(catalog.left.message).toContain(message);
  });

  it("points standalone custom presets missing height to the catalog file", () => {
    const catalog = FurnitureCatalog.decode({
      schemaVersion: 1,
      presets: [{ id: "legacy", label: "Legacy", width: 80, depth: 60 }],
    });
    expect(catalog._tag).toBe("Left");
    if (Either.isLeft(catalog)) {
      expect(catalog.left.hint).toContain("height");
      expect(catalog.left.hint).toContain("furniture.json");
    }
  });
});

describe("furniture catalog store", () => {
  it("protects the published document from overlapping writers and rejected updates", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "house-plan-catalog-store-"),
    );
    const path = join(directory, "furniture.json");
    const lock = `${path}.lock`;
    try {
      await updateFurnitureCatalog(path, (catalog) =>
        catalog.add({ id: "existing", extends: "desk" }),
      );
      const original = await readFile(path, "utf8");
      await mkdir(lock);
      await expect(
        updateFurnitureCatalog(path, (catalog) =>
          catalog.add({ id: "concurrent", extends: "desk" }),
        ),
      ).rejects.toMatchObject({ type: "revision_conflict" });
      expect(await readFile(path, "utf8")).toBe(original);
      await rm(lock, { recursive: true });

      await expect(
        updateFurnitureCatalog(path, (catalog) =>
          catalog.add({ id: "invalid", extends: "missing" }),
        ),
      ).rejects.toMatchObject({ type: "invalid_input" });
      expect(await readFile(path, "utf8")).toBe(original);
      expect(await readdir(directory)).toEqual(["furniture.json"]);

      await updateFurnitureCatalog(path, (catalog) =>
        catalog.add({ id: "new", width: 60, depth: 35, height: 80 }),
      );
      const loaded = await loadFurnitureCatalog(path);
      expect(Either.getOrThrow(loaded.show("new"))).toMatchObject({
        label: "new",
        width: 60,
        depth: 35,
        height: 80,
      });
      expect(Either.getOrThrow(loaded.show("existing"))).toMatchObject({
        kind: "desk",
      });
      expect(await readdir(directory)).toEqual(["furniture.json"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
