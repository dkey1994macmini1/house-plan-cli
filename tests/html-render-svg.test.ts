import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it, vi } from "vitest";

const rasterizedSvgs = vi.hoisted(() => [] as string[]);
vi.mock(
  "../src/modules/render/raster/resvg-adapter.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/modules/render/raster/resvg-adapter.js")
      >();
    return {
      ...actual,
      renderPng: async (svg: string, width: number) => {
        rasterizedSvgs.push(svg);
        return actual.renderPng(svg, width);
      },
      renderPngViewport: async (svg: string, width: number, height: number) => {
        rasterizedSvgs.push(svg);
        return actual.renderPngViewport(svg, width, height);
      },
    };
  },
);

import { AreaDrawing } from "../src/modules/comments/area-drawing.js";
import {
  areaStrokeAttributes,
  renderAnnotatedAreaPng,
  renderAnnotatedAreaSvg,
} from "../src/modules/comments/area-note-renderer.js";
import { commentsPathsFor } from "../src/modules/comments/index.js";
import {
  commentAssetPath,
  existingAssetBytes,
  writeCommentAsset,
} from "../src/modules/comments/store.js";
import {
  apply,
  emptyPlan,
  type HousePlan,
  type Storey,
} from "../src/modules/plan/index.js";
import { ArtifactSafetyError } from "../src/modules/render/artifact-fs.js";
import {
  cropBoundsFor,
  defaultCropWidth,
  renderCropPng,
  renderCropSvg,
} from "../src/modules/render/crop-renderer.js";
import { maxPngWidth } from "../src/modules/render/render-options.js";
import { renderSvg } from "../src/modules/render/svg-renderer.js";
import { groundPlan } from "./comments-fixture.js";

const baselineStorey: Storey = {
  id: "storey-ground",
  levelId: "level-ground",
  walls: [
    {
      id: "w-s",
      name: "south",
      a: { x: 0, y: 0 },
      b: { x: 600, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-e",
      name: "east",
      a: { x: 600, y: 0 },
      b: { x: 600, y: 400 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-n",
      name: "north",
      a: { x: 600, y: 400 },
      b: { x: 0, y: 400 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-w",
      name: "west",
      a: { x: 0, y: 400 },
      b: { x: 0, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-v",
      name: "virtual-partition",
      a: { x: 300, y: 0 },
      b: { x: 300, y: 400 },
      thickness: 0,
      kind: "virtual",
    },
  ],
  rooms: [
    {
      id: "r-living",
      name: "living",
      type: "living",
      seed: { x: 150, y: 200 },
    },
  ],
  openings: [
    {
      id: "o-door",
      name: "entry",
      wall: "south",
      type: "door",
      variant: "single",
      offset: 150,
      width: 90,
      hinge: "left",
      swing: "in",
    },
  ],
  objects: [
    {
      id: "ob-sofa",
      name: "sofa",
      label: "Sofa",
      center: { x: 150, y: 180 },
      width: 220,
      depth: 90,
      rotation: 0,
    },
  ],
  stairs: [
    {
      id: "st-1",
      name: "stairs",
      run: "main",
      direction: "up",
      bounds: { x: 440, y: 40, width: 90, height: 260 },
    },
  ],
  voids: [],
  annotations: [],
  dimensions: [],
  sites: [
    {
      id: "si-1",
      name: "terrace",
      variant: "terrace",
      bounds: { x: 0, y: -120, width: 300, height: 120 },
    },
  ],
};

const tempDirectories: string[] = [];

const makeTempDirectory = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  tempDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const baselinePlan: HousePlan = {
  schemaVersion: 1,
  revision: 2,
  levels: [{ id: "level-ground", name: "ground", elevationCm: 0, order: 0 }],
  storeys: [baselineStorey],
};

const interactiveStorey: Storey = {
  id: "storey-open",
  levelId: "level-open",
  walls: [
    {
      id: "w-s",
      name: "south",
      a: { x: 0, y: 0 },
      b: { x: 600, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-e",
      name: "east",
      a: { x: 600, y: 0 },
      b: { x: 600, y: 400 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-n",
      name: "north",
      a: { x: 600, y: 400 },
      b: { x: 0, y: 400 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-w",
      name: "west",
      a: { x: 0, y: 400 },
      b: { x: 0, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-v",
      name: "virtual-line",
      a: { x: 0, y: 100 },
      b: { x: 60, y: 100 },
      thickness: 0,
      kind: "virtual",
    },
  ],
  rooms: [
    {
      id: "r-living",
      name: "living",
      type: "living",
      seed: { x: 200, y: 200 },
    },
    {
      id: "r-kitchen",
      name: "kitchen",
      type: "kitchen",
      seed: { x: 400, y: 200 },
    },
  ],
  openings: [
    {
      id: "o-door",
      name: "entry",
      wall: "south",
      type: "door",
      variant: "single",
      offset: 150,
      width: 90,
      hinge: "left",
      swing: "in",
    },
    {
      id: "o-window",
      name: "window",
      wall: "north",
      type: "window",
      variant: "fixed",
      offset: 200,
      width: 120,
    },
  ],
  objects: [
    {
      id: "ob-sofa",
      name: "sofa",
      label: "Sofa",
      center: { x: 200, y: 180 },
      width: 220,
      depth: 90,
      rotation: 0,
    },
  ],
  stairs: [
    {
      id: "st-1",
      name: "stairs",
      run: "main",
      direction: "up",
      bounds: { x: 460, y: 60, width: 90, height: 240 },
    },
  ],
  voids: [
    {
      id: "vo-1",
      name: "void",
      bounds: { x: 480, y: 80, width: 40, height: 40 },
    },
  ],
  annotations: [],
  dimensions: [],
  sites: [
    {
      id: "si-1",
      name: "terrace",
      variant: "terrace",
      bounds: { x: 0, y: -120, width: 300, height: 120 },
    },
  ],
};

const interactivePlan: HousePlan = {
  schemaVersion: 1,
  revision: 1,
  levels: [{ id: "level-open", name: "open", elevationCm: 0, order: 0 }],
  storeys: [interactiveStorey],
};

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

describe("existing SVG output invariance", () => {
  it("keeps technical SVG bytes identical to base_commit when interactive is omitted or false", () => {
    const omitted = renderSvg(
      baselinePlan,
      baselineStorey,
      "technical",
      "axis",
    );
    const explicitFalse = renderSvg(
      baselinePlan,
      baselineStorey,
      "technical",
      "axis",
      {
        interactive: false,
      },
    );
    expect(sha256(omitted)).toBe(
      "011b878cdd504fae3ef8635a1810507d91c2751b1d8ca9ac1fb277126c04c5ad",
    );
    expect(explicitFalse).toBe(omitted);
    expect(omitted).not.toContain("data-kind");
    expect(omitted).not.toContain("hit-stroke");
  });

  it("keeps presentation SVG bytes identical to base_commit when interactive is omitted or false", () => {
    const omitted = renderSvg(
      baselinePlan,
      baselineStorey,
      "presentation",
      "axis",
    );
    const explicitFalse = renderSvg(
      baselinePlan,
      baselineStorey,
      "presentation",
      "axis",
      {
        interactive: false,
      },
    );
    expect(sha256(omitted)).toBe(
      "28459986835a5bbc8c24424face4cbf426543e0e317c981a6dfd97aa14cd5bf0",
    );
    expect(explicitFalse).toBe(omitted);
    expect(omitted).not.toContain("data-kind");
    expect(omitted).not.toContain("data-room-ids");
  });
});

describe("interactive SVG mode", () => {
  it("tags every entity with data-kind/id/name/level-id and shared faces with data-room-ids", () => {
    const presentation = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
      { interactive: true },
    );
    expect(presentation).toContain('class="face-floor"');
    expect(presentation).toContain('data-kind="room"');
    expect(presentation).toContain('data-room-ids="r-living,r-kitchen"');
    expect(presentation).toContain('data-level-id="level-open"');
    expect(presentation).toContain('data-kind="wall"');
    expect(presentation).toContain('data-kind="opening"');
    expect(presentation).toContain('data-kind="object"');
    expect(presentation).toContain('data-kind="stair"');
    expect(presentation).toContain('data-kind="void"');
    expect(presentation).toContain('data-kind="site"');
    expect(presentation).toMatch(
      /data-kind="wall"[^>]*data-id="w-s"|data-id="w-s"[^>]*data-kind="wall"/,
    );
    expect(presentation).toContain('data-name="living · kitchen"');
  });

  it("wraps openings and stairs in groups and widens thin hit-strokes", () => {
    const presentation = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
      { interactive: true },
    );
    expect(presentation).toMatch(/<g class="opening" data-kind="opening"/);
    expect(presentation).toMatch(
      /<g class="stair" data-kind="stair" data-id="st-1"/,
    );
    expect(presentation).toMatch(
      /<g class="void" data-kind="void" data-id="vo-1"/,
    );
    expect(presentation).toMatch(
      /<line class="hit-stroke"[^>]*stroke-width="18"/,
    );
    expect(presentation).toContain('class="wall-virtual"');
  });

  it("emits transparent opening hit targets and door-swing sectors above site fills", () => {
    const presentation = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
      { interactive: true },
    );
    const sitesIndex = presentation.indexOf('<g id="sites">');
    expect(sitesIndex).toBeGreaterThan(-1);
    expect(sitesIndex).toBeLessThan(presentation.indexOf('<g id="openings">'));
    expect(sitesIndex).toBeLessThan(presentation.indexOf('<g id="walls">'));
    expect(sitesIndex).toBeLessThan(presentation.indexOf('<g id="objects">'));
    const openingSegments = presentation.split('<g class="opening"').slice(1);
    const segmentFor = (id: string): string =>
      openingSegments.find((segment) => segment.includes(`data-id="${id}"`)) ??
      "";
    const door = segmentFor("o-door");
    const window = segmentFor("o-window");
    expect(door).toContain(
      '<rect class="opening-hit" x="140" y="-10" width="110" height="20" fill="transparent" pointer-events="all"/>',
    );
    expect(door).toContain(
      '<path class="opening-hit" d="M150 0 L240 0 A90 90 0 0 1 150 -90 Z" fill="transparent" pointer-events="all"/>',
    );
    expect(window.match(/class="opening-hit"/g)).toHaveLength(1);
    expect(window).toContain(
      '<rect class="opening-hit" x="270" y="-410" width="140" height="20" fill="transparent" pointer-events="all"/>',
    );
  });

  it("insets the interactive North marker away from the top-right corner while non-interactive output stays unchanged", () => {
    const interactive = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
      { interactive: true },
    );
    const plain = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
    );
    const viewBoxOf = (svg: string): readonly number[] => {
      const match = svg.match(/viewBox="([^"]+)"/);
      expect(match).toBeTruthy();
      return String(match?.[1] ?? "")
        .split(/\s+/)
        .map(Number);
    };
    const northLineOf = (svg: string): readonly [number, number] => {
      const match = svg.match(
        /<g class="north"><line x1="([^"]+)" y1="([^"]+)" x2="[^"]+" y2="[^"]+"/,
      );
      expect(match).toBeTruthy();
      return [Number(match?.[1]), Number(match?.[2])];
    };
    const [interactiveX, interactiveY, interactiveWidth] =
      viewBoxOf(interactive);
    const [northInteractiveX, northInteractiveY] = northLineOf(interactive);
    expect(northInteractiveX).toBe(
      (interactiveX ?? 0) + (interactiveWidth ?? 0) - 176,
    );
    expect(northInteractiveY).toBe((interactiveY ?? 0) + 150);
    expect(northInteractiveX).toBeLessThanOrEqual(
      (interactiveX ?? 0) + (interactiveWidth ?? 0) - 176,
    );
    expect(
      interactive.match(
        /<text x="([^"]+)" y="([^"]+)" font-size="24" font-weight="bold" text-anchor="middle"[^>]*>N<\/text>/,
      ),
    ).toBeTruthy();
    const interactiveN = interactive.match(
      /<text x="[^"]+" y="([^"]+)" font-size="24" font-weight="bold" text-anchor="middle"[^>]*>N<\/text>/,
    );
    expect(Number(interactiveN?.[1])).toBe((interactiveY ?? 0) + 60);

    const [plainX, plainY, plainWidth] = viewBoxOf(plain);
    const [northPlainX, northPlainY] = northLineOf(plain);
    expect(northPlainX).toBe((plainX ?? 0) + (plainWidth ?? 0) - 120);
    expect(northPlainY).toBe((plainY ?? 0) + 200);
    expect(northInteractiveX).not.toBe(northPlainX);
  });

  it("omits the verbose header title and disclaimer in interactive mode while keeping scale bar and north marker", () => {
    const interactive = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
      { interactive: true },
    );
    expect(interactive).toContain('<g id="header"');
    expect(interactive).toContain('class="scale-bar"');
    expect(interactive).toContain('class="north"');
    expect(interactive).not.toContain("Rzut poziomu");
    expect(interactive).not.toContain("Rewizja");
    expect(interactive).not.toContain("Rysunek roboczy");
    const plain = renderSvg(
      interactivePlan,
      interactiveStorey,
      "presentation",
      "axis",
    );
    expect(plain).toContain("Rzut poziomu");
    expect(plain).toContain("Rewizja");
    expect(plain).toContain("Rysunek roboczy");
    expect(plain).toContain('class="scale-bar"');
    expect(plain).toContain('class="north"');
  });

  it("emits transparent clickable face-floor polygons in technical mode when interactive", () => {
    const technical = renderSvg(
      interactivePlan,
      interactiveStorey,
      "technical",
      "axis",
      {
        interactive: true,
      },
    );
    const roomsLayer =
      technical.split('<g id="rooms">')[1]?.split("</g>")[0] ?? "";
    expect(roomsLayer).toContain('class="face-floor"');
    expect(roomsLayer).toContain('fill="transparent"');
    expect(roomsLayer).toContain('data-room-ids="r-living,r-kitchen"');
    const plain = renderSvg(
      interactivePlan,
      interactiveStorey,
      "technical",
      "axis",
    );
    expect(plain).toContain('<g id="rooms"></g>');
  });
});

describe("deterministic cropped PNG renderer", () => {
  const plan = groundPlan();
  const storey = plan.storeys[0];
  if (!storey) throw new Error("fixture storey missing");

  it("pads the selection by 25% (min 100 cm) and clamps it to the storey extent", () => {
    const contentBounds = { x: -10, y: -10, width: 620, height: 420 };
    const padded = cropBoundsFor(contentBounds, {
      x: 100,
      y: 100,
      width: 200,
      height: 150,
    });
    expect(padded).toEqual({ x: 0, y: 0, width: 400, height: 350 });
    const clamped = cropBoundsFor(contentBounds, {
      x: 500,
      y: 300,
      width: 200,
      height: 200,
    });
    expect(clamped).toEqual({ x: 400, y: 200, width: 210, height: 210 });
  });

  it("renders a valid presentation PNG with a #1553E8 highlight box", async () => {
    const selected = { x: 100, y: 100, width: 200, height: 150 };
    const { svg, cropBoundsCm } = renderCropSvg(plan, storey, selected);
    expect(svg).toContain('class="selection-highlight"');
    expect(svg).toContain('stroke="#1553E8"');
    expect(cropBoundsCm).toEqual({ x: 0, y: 0, width: 400, height: 350 });
    expect(defaultCropWidth).toBe(1200);
    expect(defaultCropWidth).toBeLessThanOrEqual(maxPngWidth);

    const image = await renderCropPng(plan, storey.levelId, selected);
    expect(image.bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(image.width).toBe(1200);
    expect(image.height).toBeGreaterThan(0);
    expect(image.cropBoundsCm).toEqual(cropBoundsCm);
    const pngWidth = image.bytes.readUInt32BE(16);
    const pngHeight = image.bytes.readUInt32BE(20);
    expect(pngWidth).toBe(image.width);
    expect(pngHeight).toBe(image.height);
  });

  it("confines asset writes inside the comments assets directory and refuses traversal", async () => {
    const directory = await makeTempDirectory("house-plan-comment-assets-");
    const paths = commentsPathsFor(join(directory, "plan.houseplan.json"));
    expect(Either.isLeft(commentAssetPath(paths, "../plan.png"))).toBe(true);
    expect(Either.isLeft(commentAssetPath(paths, "nested/shot.png"))).toBe(
      true,
    );
    expect(Either.isLeft(commentAssetPath(paths, "shot.svg"))).toBe(true);
    expect(Either.isLeft(await existingAssetBytes(paths, "../plan.png"))).toBe(
      true,
    );
    const written = await writeCommentAsset(
      paths,
      "context-thread.png",
      Buffer.from("89504e470d0a1a0a", "hex"),
    );
    expect(written).toBe(join(paths.assetsDir, "context-thread.png"));
    const existing = await existingAssetBytes(paths, "context-thread.png");
    expect(Either.isRight(existing) && Option.isSome(existing.right)).toBe(
      true,
    );
    const missing = await existingAssetBytes(paths, "absent.png");
    expect(Either.isRight(missing) && Option.isNone(missing.right)).toBe(true);
    const colliding = {
      planPath: join(paths.assetsDir, "shot.png"),
      sidecarPath: join(directory, "plan.houseplan.json.comments.json"),
      assetsDir: paths.assetsDir,
    };
    await expect(
      writeCommentAsset(colliding, "shot.png", Buffer.from("x")),
    ).rejects.toBeInstanceOf(ArtifactSafetyError);
    const preserved = await writeCommentAsset(
      paths,
      "note-preserved-abc.png",
      Buffer.from("one"),
      { overwrite: false },
    );
    await expect(
      writeCommentAsset(paths, "note-preserved-abc.png", Buffer.from("one"), {
        overwrite: false,
      }),
    ).rejects.toMatchObject({ kind: "output-exists" });
    await expect(
      writeCommentAsset(paths, "note-preserved-abc.png", Buffer.from("two"), {
        overwrite: false,
      }),
    ).rejects.toMatchObject({ kind: "output-exists" });
    expect((await readFile(preserved)).toString()).toBe("one");
    await writeCommentAsset(
      paths,
      "note-preserved-abc.png",
      Buffer.from("two"),
    );
    expect((await readFile(preserved)).toString()).toBe("two");
  });
});

describe("annotated area note PNG renderer", () => {
  const plan = groundPlan();
  const storey = plan.storeys[0];
  if (!storey) throw new Error("fixture storey missing");
  const boundsCm = { x: 100, y: 100, width: 200, height: 150 };
  const areaDrawing = (payload: unknown): AreaDrawing => {
    const parsed = AreaDrawing.fromUnknown(payload);
    if (Either.isLeft(parsed)) throw new Error("fixture area drawing invalid");
    return parsed.right;
  };
  const drawing = areaDrawing({
    strokes: [
      {
        points: [
          { x: 120, y: 130 },
          { x: 170, y: 160 },
          { x: 220, y: 190 },
        ],
      },
    ],
  });
  const renderNotePng = async (
    ...args: Parameters<typeof renderAnnotatedAreaPng>
  ) => {
    const rendered = await renderAnnotatedAreaPng(...args);
    if (Either.isLeft(rendered)) throw new Error(rendered.left.message);
    return rendered.right;
  };

  it("renders an exact boundsCm cropped SVG with perfect-freehand stroke paths and no highlight box", () => {
    const annotated = renderAnnotatedAreaSvg(plan, storey, boundsCm, drawing);
    expect(annotated.svg).toContain('viewBox="100 -250 200 150"');
    expect(annotated.svg).not.toContain("selection-highlight");
    expect(annotated.svg).toContain('class="area-stroke"');
    expect(annotated.svg).toMatch(/<path class="area-stroke" d="M[^"]+"/);
    expect(annotated.svg).toContain('fill="#E67E22"');
    expect(annotated.svg).toContain(
      `fill-rule="${areaStrokeAttributes.fillRule}"`,
    );
    expect(annotated.svg).toContain('<g id="floors">');
    expect(annotated.svg).toContain('class="face-floor"');
    expect(annotated.svg).toContain('<g id="walls">');
    expect(annotated.svg).toContain('<g id="room-labels">');
    expect(annotated.svg).toContain(">living<");
    const empty = renderAnnotatedAreaSvg(
      plan,
      storey,
      boundsCm,
      areaDrawing({ strokes: [] }),
    );
    expect(empty.svg).toContain('viewBox="100 -250 200 150"');
    expect(empty.svg).not.toContain("area-stroke");
    expect(empty.svg).not.toContain("area-drawing");
    expect(empty.svg).toContain('<g id="floors">');
    expect(empty.svg).toContain(">living<");
  });

  it("keeps cropped plan geometry visible in annotated PNG content", async () => {
    const emptyApplied = apply(emptyPlan(), 0, [
      { kind: "level.upsert", name: "ground", elevationCm: 0, order: 0 },
    ]);
    if ("ok" in emptyApplied) throw new Error("fixture empty plan failed");
    const emptyStorey = emptyApplied.storeys[0];
    if (!emptyStorey) throw new Error("fixture empty storey missing");
    const withGeometry = await renderNotePng(
      plan,
      storey.levelId,
      boundsCm,
      areaDrawing({ strokes: [] }),
    );
    const withoutGeometry = await renderNotePng(
      emptyApplied,
      emptyStorey.levelId,
      boundsCm,
      areaDrawing({ strokes: [] }),
    );
    expect(withGeometry.bytes.equals(withoutGeometry.bytes)).toBe(false);
  });

  it("rasterizes deterministic annotated PNGs for exact bounds and clean previews when there are no strokes", async () => {
    const first = await renderNotePng(plan, storey.levelId, boundsCm, drawing);
    const second = await renderNotePng(plan, storey.levelId, boundsCm, drawing);
    expect(first.bytes.equals(second.bytes)).toBe(true);
    expect(first.bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(first.width).toBe(1200);
    expect(first.height).toBe(900);
    expect(first.bytes.readUInt32BE(16)).toBe(first.width);
    expect(first.bytes.readUInt32BE(20)).toBe(first.height);

    const clean = await renderNotePng(
      plan,
      storey.levelId,
      boundsCm,
      areaDrawing({ strokes: [] }),
    );
    expect(clean.bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(clean.bytes.equals(first.bytes)).toBe(false);
    const other = await renderNotePng(
      plan,
      storey.levelId,
      boundsCm,
      areaDrawing({
        strokes: [
          {
            points: [
              { x: 260, y: 220 },
              { x: 280, y: 230 },
            ],
          },
        ],
      }),
    );
    expect(other.bytes.equals(first.bytes)).toBe(false);
  });

  it("rejects an unknown level id instead of silently rendering another storey", async () => {
    const missing = await renderAnnotatedAreaPng(
      plan,
      "missing-level",
      boundsCm,
      drawing,
    );
    expect(Either.isLeft(missing)).toBe(true);
    if (Either.isLeft(missing)) {
      expect(missing.left.type).toBe("not_found");
      expect(missing.left.message).toContain(
        "Level id 'missing-level' no longer exists in the plan",
      );
    }
  });

  it("fits the raster width so narrow area bounds stay within the height guard", async () => {
    const narrowBounds = { x: 100, y: 0, width: 20, height: 400 };
    const image = await renderNotePng(
      plan,
      storey.levelId,
      narrowBounds,
      areaDrawing({ strokes: [] }),
    );
    expect(image.width).toBeLessThan(defaultCropWidth);
    expect(image.width).toBeGreaterThan(0);
    expect(image.height).toBeLessThanOrEqual(16384);
    expect(image.bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(image.bytes.readUInt32BE(16)).toBe(image.width);
    expect(image.bytes.readUInt32BE(20)).toBe(image.height);
  });

  it.each([
    { x: 0, y: 0, width: 600, height: 0.1 },
    { x: 0, y: 0, width: 1000, height: 0.1 },
    { x: 0, y: 0, width: 2000, height: 0.1 },
    { x: 100, y: 0, width: 0.1, height: 2000 },
  ])(
    "rasterizes extreme thin area bounds $width x $height cm without a degenerate target",
    async ({ x, y, width, height }) => {
      const thinBounds = { x, y, width, height };
      const image = await renderNotePng(
        plan,
        storey.levelId,
        thinBounds,
        areaDrawing({ strokes: [] }),
      );
      expect(image.bytes.subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a",
      );
      expect(image.width).toBeGreaterThan(0);
      expect(image.width).toBeLessThanOrEqual(8192);
      expect(image.height).toBeGreaterThanOrEqual(1);
      expect(image.height).toBeLessThanOrEqual(16384);
      expect(image.bytes.readUInt32BE(16)).toBe(image.width);
      expect(image.bytes.readUInt32BE(20)).toBe(image.height);
    },
    20000,
  );

  it.each([
    {
      bounds: { x: 100, y: 0, width: 0.1, height: 2000 },
      viewBox: "100 -2000 0.1 2000",
      size: { width: 1, height: 16384 },
    },
    {
      bounds: { x: 0, y: 0, width: 100000, height: 0.1 },
      viewBox: "0 -0.1 100000 0.1",
      size: { width: 8192, height: 1 },
    },
  ])(
    "keeps the exact boundsCm crop viewBox for extreme aspect area notes $bounds.width x $bounds.height cm",
    async ({ bounds, viewBox, size }) => {
      rasterizedSvgs.length = 0;
      const image = await renderNotePng(
        plan,
        storey.levelId,
        bounds,
        areaDrawing({ strokes: [] }),
      );
      expect(rasterizedSvgs).toHaveLength(1);
      expect(rasterizedSvgs[0]).toContain(`viewBox="${viewBox}"`);
      expect(image.width).toBe(size.width);
      expect(image.height).toBe(size.height);
      expect(image.bytes.subarray(0, 8).toString("hex")).toBe(
        "89504e470d0a1a0a",
      );
      expect(image.bytes.readUInt32BE(16)).toBe(size.width);
      expect(image.bytes.readUInt32BE(20)).toBe(size.height);
    },
    20000,
  );
});
