import { Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apply, emptyPlan, resolvePlan } from "../src/house-plan.js";
import type { Operation } from "../src/modules/plan/index.js";
import { createViewer3dRuntime } from "../src/modules/viewer3d/browser-controller.js";
import {
  buildPlan3dScene,
  type Storey3dScene,
} from "../src/modules/viewer3d/index.js";

const runtimeHarness = vi.hoisted(() => ({
  frames: [] as ((time: number) => void)[],
  camera: null as import("three").PerspectiveCamera | null,
}));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class StubWebGLRenderer {
    shadowMap = {
      enabled: false,
      type: 0,
      autoUpdate: true,
      needsUpdate: false,
    };
    setPixelRatio() {}
    setSize() {}
    render(
      scene: import("three").Scene,
      camera: import("three").PerspectiveCamera,
    ) {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      runtimeHarness.camera = camera.clone();
    }
  }
  return { ...actual, WebGLRenderer: StubWebGLRenderer };
});

const fakeDomElement = () => {
  const element = {
    style: {},
    ownerDocument: { addEventListener() {}, removeEventListener() {} },
    clientWidth: 1000,
    clientHeight: 700,
    id: "",
    className: "",
    setAttribute() {},
    appendChild() {},
    addEventListener() {},
    removeEventListener() {},
    getContext(kind: string) {
      return kind === "webgl2" ? {} : null;
    },
    getRootNode() {
      return element;
    },
  };
  return element;
};

const flushFrame = (): void => {
  const frame = runtimeHarness.frames.shift();
  if (!frame) throw new Error("Expected a queued animation frame");
  frame(performance.now() + 5000);
};

const tallNarrowStorey = (): Storey3dScene => {
  const level = "ground";
  const corners = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  const walls: Operation[] = corners.flatMap((start, index) => {
    const end = corners[(index + 1) % 4];
    return end
      ? [
          {
            kind: "wall.upsert" as const,
            level,
            entity: {
              name: `wall-${index}`,
              a: start,
              b: end,
              thickness: 20,
              kind: "exterior" as const,
            },
          },
        ]
      : [];
  });
  const result = apply(emptyPlan(), 0, [
    {
      kind: "level.upsert",
      name: level,
      elevationCm: 0,
      order: 0,
      wallHeightCm: 1000,
    },
    ...walls,
  ]);
  if ("ok" in result) throw new Error(result.error.message);
  const storey = buildPlan3dScene(resolvePlan(result)).storeys[0];
  if (!storey) throw new Error("Expected a ground storey");
  return storey;
};

const expectTopCornersInsideViewport = (
  camera: import("three").PerspectiveCamera,
  storey: Storey3dScene,
): void => {
  const { min, max } = storey.framing;
  const corners = [min.x, max.x].flatMap((x) =>
    [min.z, max.z].map((z) => new Vector3(x, max.y, z)),
  );
  for (const corner of corners) {
    const projected = corner.clone().project(camera);
    expect(Math.abs(projected.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(projected.y)).toBeLessThanOrEqual(1);
  }
};

describe("3D viewer home camera", () => {
  beforeEach(() => {
    runtimeHarness.frames.length = 0;
    runtimeHarness.camera = null;
    vi.stubGlobal("document", {
      createElement: () => fakeDomElement(),
    });
    vi.stubGlobal("window", {
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      requestAnimationFrame(callback: (time: number) => void) {
        runtimeHarness.frames.push(callback);
        return runtimeHarness.frames.length;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps tall narrow walls inside the initial view and after reset", () => {
    const runtime = createViewer3dRuntime({
      container: fakeDomElement() as unknown as HTMLElement,
    });
    const storey = tallNarrowStorey();
    runtime.setStorey(storey);
    flushFrame();
    if (!runtimeHarness.camera)
      throw new Error("Expected a rendered camera snapshot");
    expectTopCornersInsideViewport(runtimeHarness.camera, storey);

    runtime.setWallMode("full");
    flushFrame();
    runtime.rotateQuarterTurn();
    flushFrame();
    runtime.resetView();
    flushFrame();
    if (!runtimeHarness.camera)
      throw new Error("Expected a rendered camera snapshot");
    expectTopCornersInsideViewport(runtimeHarness.camera, storey);
  });
});
