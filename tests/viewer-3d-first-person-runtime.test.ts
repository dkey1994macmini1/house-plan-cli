import {
  DirectionalLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Vector3,
} from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePlan } from "../src/modules/plan/index.js";
import { createViewer3dRuntime } from "../src/modules/viewer3d/browser-controller.js";
import {
  defaultPersonPosition,
  pointLiesOnStoreyFloor,
} from "../src/modules/viewer3d/first-person.js";
import {
  buildPlan3dScene,
  openingStyleSurfaceColors,
  openingStyleSurfaceRoughness,
  type Storey3dScene,
  windowGeometryForStyle,
} from "../src/modules/viewer3d/index.js";
import {
  groundOperations,
  outerWalls,
  planFromOperations,
  twoStoreyOperations,
} from "./comments-fixture.js";

const runtimeHarness = vi.hoisted(() => ({
  frames: [] as ((time: number) => void)[],
  camera: null as import("three").PerspectiveCamera | null,
  scene: null as import("three").Scene | null,
  shadowUpdates: [] as number[],
  nowMs: 0,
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
      runtimeHarness.scene = scene;
      if (this.shadowMap.needsUpdate) {
        runtimeHarness.shadowUpdates.push(runtimeHarness.nowMs);
        this.shadowMap.needsUpdate = false;
      }
    }
  }
  return { ...actual, WebGLRenderer: StubWebGLRenderer };
});

type Listener = (event: Record<string, unknown>) => void;

class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Listener[]>();
  readonly style: Record<string, unknown> = {};
  readonly ownerDocument = {
    addEventListener() {},
    removeEventListener() {},
  };
  id = "";
  className = "";
  hidden = false;
  disabled = false;
  width = 0;
  height = 0;
  clientWidth = 1000;
  clientHeight = 700;
  parentNode: FakeElement | null = null;
  private textValue = "";
  constructor(readonly tagName: string) {}
  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean);
    const write = (values: string[]) => {
      this.className = values.join(" ");
    };
    return {
      add: (name: string) => {
        const values = read();
        if (!values.includes(name)) write([...values, name]);
      },
      remove: (name: string) => {
        write(read().filter((value) => value !== name));
      },
      toggle: (name: string, force?: boolean) => {
        const values = read();
        const has = values.includes(name);
        const next = force === undefined ? !has : force;
        if (next && !has) write([...values, name]);
        if (!next && has) write(values.filter((value) => value !== name));
        return next;
      },
      contains: (name: string) => read().includes(name),
    };
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get textContent(): string {
    return this.textValue;
  }
  set textContent(value: string) {
    this.textValue = String(value);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
    if (name === "class") this.className = value;
    if (name === "id") this.id = value;
    if (name === "hidden") this.hidden = true;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
  }
  addEventListener(type: string, listener: Listener) {
    const bucket = this.listeners.get(type) ?? [];
    bucket.push(listener);
    this.listeners.set(type, bucket);
  }
  removeEventListener(type: string, listener: Listener) {
    const bucket = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      bucket.filter((entry) => entry !== listener),
    );
  }
  appendChild(child: FakeElement) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeElement) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    return child;
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    const payload = {
      preventDefault() {},
      stopPropagation() {},
      ...event,
    };
    for (const listener of this.listeners.get(type) ?? []) listener(payload);
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  getContext(kind: string) {
    return kind === "webgl2" ? {} : null;
  }
  getRootNode() {
    return this;
  }
  getBoundingClientRect() {
    if (this.className.split(/\s+/).includes("minimap-svg")) {
      return {
        left: 0,
        top: 0,
        width: 220,
        height: 147,
        right: 220,
        bottom: 147,
      };
    }
    return {
      left: 0,
      top: 0,
      width: 1000,
      height: 700,
      right: 1000,
      bottom: 700,
    };
  }
}

const findById = (node: FakeElement, id: string): FakeElement | null => {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
};

const findByClass = (
  node: FakeElement,
  className: string,
): FakeElement | null => {
  if (node.className.split(/\s+/).includes(className)) return node;
  for (const child of node.children) {
    const found = findByClass(child, className);
    if (found) return found;
  }
  return null;
};

const findAllByClass = (
  node: FakeElement,
  className: string,
): FakeElement[] => {
  const found: FakeElement[] = [];
  if (node.className.split(/\s+/).includes(className)) found.push(node);
  for (const child of node.children) {
    found.push(...findAllByClass(child, className));
  }
  return found;
};

const windowListeners = new Map<string, Listener[]>();

const dispatchWindow = (
  type: string,
  event: Record<string, unknown> = {},
): void => {
  const payload = { preventDefault() {}, stopPropagation() {}, ...event };
  for (const listener of windowListeners.get(type) ?? []) listener(payload);
};

const flushFrame = (deltaMs = 16): void => {
  const callback = runtimeHarness.frames.shift();
  if (!callback) throw new Error("Expected a queued animation frame");
  runtimeHarness.nowMs += deltaMs;
  callback(runtimeHarness.nowMs);
};

const forwardOf = (camera: import("three").PerspectiveCamera): Vector3 =>
  new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);

const setupDom = (options?: Readonly<{ reducedMotion?: boolean }>) => {
  const container = new FakeElement("div");
  container.id = "viewer-3d";
  vi.stubGlobal("document", {
    createElement: (tagName: string) => new FakeElement(tagName),
    createElementNS: (_namespace: string, tagName: string) =>
      new FakeElement(tagName),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("window", {
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: options?.reducedMotion === true,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener(type: string, listener: Listener) {
      const bucket = windowListeners.get(type) ?? [];
      bucket.push(listener);
      windowListeners.set(type, bucket);
    },
    removeEventListener(type: string, listener: Listener) {
      const bucket = windowListeners.get(type) ?? [];
      windowListeners.set(
        type,
        bucket.filter((entry) => entry !== listener),
      );
    },
    requestAnimationFrame(callback: (time: number) => void) {
      runtimeHarness.frames.push(callback);
      return runtimeHarness.frames.length;
    },
    cancelAnimationFrame() {},
  });
  return container;
};

const storeysOf = (operations: ReturnType<typeof groundOperations>) =>
  buildPlan3dScene(resolvePlan(planFromOperations(operations))).storeys;

const groundStorey = (): Storey3dScene => {
  const storey = storeysOf(groundOperations())[0];
  if (!storey) throw new Error("Expected a ground storey");
  return storey;
};

const enterAndSettle = (
  runtime: ReturnType<typeof createViewer3dRuntime>,
  point?: { x: number; z: number },
): void => {
  runtime.enterFirstPerson(point);
  flushFrame(600);
};

const wideStorey = (): Storey3dScene => {
  const operations = [
    { kind: "level.upsert" as const, name: "wide", elevationCm: 0, order: 0 },
    ...outerWalls("wide", "wide", 1000, 700),
    {
      kind: "room.upsert" as const,
      level: "wide",
      entity: {
        name: "hall",
        type: "living" as const,
        seed: { x: 500, y: 350 },
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "wide",
      entity: {
        name: "wide-entry",
        wall: "wide-south",
        type: "door" as const,
        variant: "single" as const,
        offset: 150,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
  ];
  const storey = storeysOf(operations)[0];
  if (!storey) throw new Error("Expected a wide storey");
  return storey;
};

const openingsStorey = (): Storey3dScene => {
  const operations = [
    {
      kind: "level.upsert" as const,
      name: "openings",
      elevationCm: 0,
      order: 0,
    },
    ...outerWalls("openings", "openings", 1000, 700),
    {
      kind: "room.upsert" as const,
      level: "openings",
      entity: {
        name: "hall",
        type: "living" as const,
        seed: { x: 500, y: 350 },
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "openings",
      entity: {
        name: "main-door",
        wall: "openings-south",
        type: "door" as const,
        variant: "single" as const,
        offset: 150,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "openings",
      entity: {
        name: "casement-window",
        wall: "openings-east",
        type: "window" as const,
        variant: "casement" as const,
        offset: 200,
        width: 120,
      },
    },
  ];
  const storey = storeysOf(operations)[0];
  if (!storey) throw new Error("Expected an openings storey");
  return storey;
};

const materialsStorey = (): Storey3dScene => {
  const operations = [
    {
      kind: "level.upsert" as const,
      name: "materials",
      elevationCm: 0,
      order: 0,
    },
    ...outerWalls("materials", "materials", 900, 400),
    {
      kind: "wall.upsert" as const,
      level: "materials",
      entity: {
        name: "materials-divider-a",
        a: { x: 300, y: 0 },
        b: { x: 300, y: 400 },
        thickness: 12,
        kind: "interior" as const,
      },
    },
    {
      kind: "wall.upsert" as const,
      level: "materials",
      entity: {
        name: "materials-divider-b",
        a: { x: 600, y: 0 },
        b: { x: 600, y: 400 },
        thickness: 12,
        kind: "interior" as const,
      },
    },
    {
      kind: "room.upsert" as const,
      level: "materials",
      entity: {
        name: "hall",
        type: "living",
        seed: { x: 150, y: 200 },
      },
    },
    {
      kind: "room.upsert" as const,
      level: "materials",
      entity: {
        name: "bath",
        type: "bathroom",
        seed: { x: 450, y: 200 },
      },
    },
    {
      kind: "room.upsert" as const,
      level: "materials",
      entity: {
        name: "porch",
        type: "porch",
        seed: { x: 750, y: 200 },
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "materials",
      entity: {
        name: "materials-entry",
        wall: "materials-south",
        type: "door" as const,
        variant: "single" as const,
        offset: 100,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "materials",
      entity: {
        name: "hall-bath-door",
        wall: "materials-divider-a",
        type: "door" as const,
        variant: "single" as const,
        offset: 150,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "materials",
      entity: {
        name: "bath-porch-door",
        wall: "materials-divider-b",
        type: "door" as const,
        variant: "single" as const,
        offset: 150,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
  ];
  const storey = storeysOf(operations)[0];
  if (!storey) throw new Error("Expected a materials storey");
  return storey;
};

const sceneObjectsNamed = (prefix: string): import("three").Object3D[] => {
  const found: import("three").Object3D[] = [];
  runtimeHarness.scene?.traverse((object) => {
    if (object.name.startsWith(prefix)) found.push(object);
  });
  return found;
};

const dropMarkerObject = (): import("three").Object3D | null =>
  sceneObjectsNamed("drop-marker").find(
    (object) => object.name === "drop-marker",
  ) ?? null;

const screenPointForWorld = (
  camera: import("three").PerspectiveCamera,
  point: { x: number; y: number; z: number },
): { clientX: number; clientY: number } => {
  const projected = new Vector3(point.x, point.y, point.z).project(camera);
  return {
    clientX: ((projected.x + 1) / 2) * 1000,
    clientY: ((1 - projected.y) / 2) * 700,
  };
};

const glazedDoorsStorey = (): Storey3dScene => {
  const operations = [
    { kind: "level.upsert" as const, name: "glazed", elevationCm: 0, order: 0 },
    ...outerWalls("glazed", "glazed", 1000, 700),
    {
      kind: "room.upsert" as const,
      level: "glazed",
      entity: {
        name: "hall",
        type: "living" as const,
        seed: { x: 500, y: 350 },
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "glazed",
      entity: {
        name: "glazed-single",
        wall: "glazed-south",
        type: "door" as const,
        variant: "single" as const,
        offset: 150,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
        glazed: true,
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "glazed",
      entity: {
        name: "glazed-double",
        wall: "glazed-north",
        type: "door" as const,
        variant: "double" as const,
        offset: 400,
        width: 140,
        hinge: "left" as const,
        swing: "in" as const,
        glazed: true,
      },
    },
  ];
  const storey = storeysOf(operations)[0];
  if (!storey) throw new Error("Expected a glazed doors storey");
  return storey;
};

const leafMeshes = (groups: import("three").Object3D[]): Mesh[] =>
  groups.flatMap((group) =>
    group.children.filter((child): child is Mesh => child instanceof Mesh),
  );

const patioStorey = (): Storey3dScene => {
  const operations = [
    { kind: "level.upsert" as const, name: "patio", elevationCm: 0, order: 0 },
    ...outerWalls("patio", "patio", 1000, 700),
    {
      kind: "wall.upsert" as const,
      level: "patio",
      entity: {
        name: "patio-partition",
        a: { x: 700, y: 0 },
        b: { x: 700, y: 700 },
        thickness: 12,
        kind: "interior" as const,
      },
    },
    {
      kind: "room.upsert" as const,
      level: "patio",
      entity: {
        name: "hall",
        type: "living" as const,
        seed: { x: 250, y: 350 },
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "patio",
      entity: {
        name: "patio-slider",
        wall: "patio-south",
        type: "door" as const,
        variant: "sliding" as const,
        offset: 300,
        width: 240,
        glazed: true,
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "patio",
      entity: {
        name: "exterior-solid",
        wall: "patio-west",
        type: "door" as const,
        variant: "single" as const,
        offset: 250,
        width: 100,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
    {
      kind: "opening.upsert" as const,
      level: "patio",
      entity: {
        name: "interior-solid",
        wall: "patio-partition",
        type: "door" as const,
        variant: "single" as const,
        offset: 250,
        width: 90,
        hinge: "left" as const,
        swing: "in" as const,
      },
    },
  ];
  const storey = storeysOf(operations)[0];
  if (!storey) throw new Error("Expected a patio storey");
  return storey;
};

describe("3D first-person runtime", () => {
  beforeEach(() => {
    runtimeHarness.frames.length = 0;
    runtimeHarness.camera = null;
    runtimeHarness.scene = null;
    runtimeHarness.shadowUpdates.length = 0;
    runtimeHarness.nowMs = 1000;
    windowListeners.clear();
    vi.spyOn(performance, "now").mockImplementation(() => runtimeHarness.nowMs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("glides to 168 cm eye height, forces full walls, shows the mini-map, and restores orbit view and wall mode", () => {
    const container = setupDom();
    const events: Array<{ active: boolean; wallMode: string }> = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onFirstPersonChange: (active, wallMode) =>
        events.push({ active, wallMode }),
    });
    const storey = groundStorey();
    runtime.setStorey(storey);
    flushFrame(600);
    const orbitPosition = runtimeHarness.camera?.position.clone();
    const orbitQuaternion = runtimeHarness.camera?.quaternion.clone();
    if (!orbitPosition || !orbitQuaternion)
      throw new Error("Expected an orbit camera snapshot");

    runtime.enterFirstPerson({ x: 300, z: -200 });
    expect(runtime.isFirstPerson()).toBe(true);
    expect(events).toEqual([{ active: true, wallMode: "full" }]);
    const minimap = findById(container, "viewer-3d-minimap");
    expect(minimap).not.toBeNull();
    expect(minimap?.hidden).toBe(false);
    const svg = findByClass(container, "minimap-svg");
    expect(svg).not.toBeNull();
    expect(findAllByClass(container, "minimap-room").length).toBeGreaterThan(0);
    expect(findAllByClass(container, "minimap-wall").length).toBeGreaterThan(0);
    expect(findAllByClass(container, "minimap-door").length).toBeGreaterThan(0);
    expect(findAllByClass(container, "minimap-fov")).toHaveLength(1);
    expect(findAllByClass(container, "minimap-person-pin")).toHaveLength(1);

    flushFrame(600);
    const eye = runtimeHarness.camera;
    if (!eye) throw new Error("Expected a first-person camera snapshot");
    expect(eye.position.x).toBeCloseTo(300, 4);
    expect(eye.position.y).toBeCloseTo(168, 4);
    expect(eye.position.z).toBeCloseTo(-200, 4);
    expect(eye.fov).toBeCloseTo(68, 4);
    const pin = findAllByClass(container, "minimap-person-pin")[0];
    expect(pin?.getAttribute("cx")).toBe("300");
    expect(pin?.getAttribute("cy")).toBe("-200");

    runtime.exitFirstPerson();
    expect(runtime.isFirstPerson()).toBe(false);
    expect(events).toEqual([
      { active: true, wallMode: "full" },
      { active: false, wallMode: "cutaway" },
    ]);
    expect(minimap?.hidden).toBe(true);
    flushFrame(600);
    const restored = runtimeHarness.camera;
    if (!restored) throw new Error("Expected an orbit camera snapshot");
    expect(restored.position.distanceTo(orbitPosition)).toBeLessThan(0.01);
    expect(restored.fov).toBeCloseTo(45, 4);
    const quaternionDot = Math.abs(restored.quaternion.dot(orbitQuaternion));
    expect(quaternionDot).toBeGreaterThan(0.9999);

    runtime.setWallMode("section");
    flushFrame(600);
    enterAndSettle(runtime, { x: 300, z: -200 });
    runtime.exitFirstPerson();
    expect(events.at(-1)).toEqual({ active: false, wallMode: "section" });
  });

  it("looks around with drag, clamps pitch, and walks with WASD and arrow keys", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    enterAndSettle(runtime, { x: 300, z: -200 });
    const canvas = findById(container, "viewer-3d-canvas");
    if (!canvas) throw new Error("Expected the 3D canvas");
    const beforeLook = runtimeHarness.camera;
    if (!beforeLook) throw new Error("Expected a camera snapshot");
    expect(Math.abs(forwardOf(beforeLook).x)).toBeLessThan(0.05);

    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 350,
      pointerId: 1,
      button: 0,
    });
    canvas.dispatch("pointermove", {
      clientX: 600,
      clientY: 350,
      pointerId: 1,
    });
    canvas.dispatch("pointerup", {
      clientX: 600,
      clientY: 350,
      pointerId: 1,
    });
    flushFrame(16);
    const turned = runtimeHarness.camera;
    if (!turned) throw new Error("Expected a turned camera snapshot");
    expect(forwardOf(turned).x).toBeGreaterThan(0.3);

    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 350,
      pointerId: 2,
      button: 0,
    });
    canvas.dispatch("pointermove", {
      clientX: 500,
      clientY: 5000,
      pointerId: 2,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: 5000,
      pointerId: 2,
    });
    flushFrame(16);
    const lookingDown = runtimeHarness.camera;
    if (!lookingDown) throw new Error("Expected a pitched camera snapshot");
    expect(forwardOf(lookingDown).y).toBeLessThan(-0.9);
    expect(forwardOf(lookingDown).y).toBeGreaterThanOrEqual(-1);

    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 350,
      pointerId: 3,
      button: 0,
    });
    canvas.dispatch("pointermove", {
      clientX: 500,
      clientY: -5000,
      pointerId: 3,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: -5000,
      pointerId: 3,
    });
    flushFrame(16);
    const lookingUp = runtimeHarness.camera;
    if (!lookingUp) throw new Error("Expected a pitched camera snapshot");
    expect(forwardOf(lookingUp).y).toBeGreaterThan(0.9);
    expect(forwardOf(lookingUp).y).toBeLessThanOrEqual(1);

    runtime.exitFirstPerson();
    flushFrame(600);
    enterAndSettle(runtime, { x: 300, z: -200 });
    const beforeWalk = runtimeHarness.camera?.position.clone();
    if (!beforeWalk) throw new Error("Expected a position snapshot");
    dispatchWindow("keydown", { code: "KeyW", key: "w", target: null });
    for (let index = 0; index < 6; index++) flushFrame(16);
    dispatchWindow("keyup", { code: "KeyW", key: "w", target: null });
    flushFrame(16);
    const afterForward = runtimeHarness.camera?.position.clone();
    if (!afterForward) throw new Error("Expected a position snapshot");
    expect(afterForward.z).toBeLessThan(beforeWalk.z - 5);
    expect(Math.abs(afterForward.x - beforeWalk.x)).toBeLessThan(0.5);

    const beforeStrafe = afterForward.clone();
    dispatchWindow("keydown", {
      code: "ArrowRight",
      key: "ArrowRight",
      target: null,
    });
    for (let index = 0; index < 6; index++) flushFrame(16);
    dispatchWindow("keyup", {
      code: "ArrowRight",
      key: "ArrowRight",
      target: null,
    });
    flushFrame(16);
    const afterStrafe = runtimeHarness.camera?.position.clone();
    if (!afterStrafe) throw new Error("Expected a position snapshot");
    expect(afterStrafe.x).toBeGreaterThan(beforeStrafe.x + 5);
  });

  it("glides to a clicked 3D floor point and repositions from mini-map pointer drags", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    const storey = groundStorey();
    runtime.setStorey(storey);
    flushFrame(600);
    enterAndSettle(runtime, { x: 300, z: -200 });
    const canvas = findById(container, "viewer-3d-canvas");
    if (!canvas) throw new Error("Expected the 3D canvas");
    const beforeClick = runtimeHarness.camera?.position.clone();
    if (!beforeClick) throw new Error("Expected a position snapshot");

    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 300,
      pointerId: 4,
      button: 0,
    });
    canvas.dispatch("pointermove", {
      clientX: 500,
      clientY: 450,
      pointerId: 4,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: 450,
      pointerId: 4,
    });
    flushFrame(16);

    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 500,
      pointerId: 5,
      button: 0,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: 500,
      pointerId: 5,
      button: 0,
    });
    flushFrame(200);
    const midGlide = runtimeHarness.camera;
    if (!midGlide) throw new Error("Expected a mid-glide camera snapshot");
    expect(midGlide.position.y).toBeCloseTo(168, 4);
    expect(
      pointLiesOnStoreyFloor(storey, {
        x: midGlide.position.x,
        z: midGlide.position.z,
      }),
    ).toBe(true);
    flushFrame(600);
    const afterClick = runtimeHarness.camera?.position.clone();
    if (!afterClick) throw new Error("Expected a position snapshot");
    expect(afterClick.distanceTo(beforeClick)).toBeGreaterThan(10);
    expect(afterClick.y).toBeCloseTo(168, 4);
    expect(
      pointLiesOnStoreyFloor(storey, {
        x: afterClick.x,
        z: afterClick.z,
      }),
    ).toBe(true);

    const minimap = findById(container, "viewer-3d-minimap");
    const svg = findByClass(container, "minimap-svg");
    if (!minimap || !svg) throw new Error("Expected the mini-map");
    const beforeDrag = runtimeHarness.camera?.position.clone();
    if (!beforeDrag) throw new Error("Expected a position snapshot");
    svg.dispatch("pointerdown", {
      clientX: 55,
      clientY: 36.75,
      pointerId: 7,
    });
    flushFrame(16);
    const afterMiniMapClick = runtimeHarness.camera?.position.clone();
    if (!afterMiniMapClick) throw new Error("Expected a position snapshot");
    expect(afterMiniMapClick.distanceTo(beforeDrag)).toBeGreaterThan(10);
    expect(
      pointLiesOnStoreyFloor(storey, {
        x: afterMiniMapClick.x,
        z: afterMiniMapClick.z,
      }),
    ).toBe(true);

    svg.dispatch("pointermove", {
      clientX: 165,
      clientY: 110,
      pointerId: 7,
    });
    flushFrame(16);
    const afterMiniMapDrag = runtimeHarness.camera?.position.clone();
    if (!afterMiniMapDrag) throw new Error("Expected a position snapshot");
    expect(afterMiniMapDrag.distanceTo(afterMiniMapClick)).toBeGreaterThan(10);
    svg.dispatch("pointerup", { clientX: 165, clientY: 110, pointerId: 7 });

    const exitButton = findById(container, "walk-exit");
    exitButton?.dispatch("click");
    expect(runtime.isFirstPerson()).toBe(false);
    expect(minimap.hidden).toBe(true);
  });

  it("switches storeys while walking, keeping 168 cm eye height and updating the mini-map", () => {
    const container = setupDom();
    const events: Array<{ active: boolean; wallMode: string }> = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onFirstPersonChange: (active, wallMode) =>
        events.push({ active, wallMode }),
    });
    const storeys = storeysOf(twoStoreyOperations());
    const ground = storeys[0];
    const upper = storeys[1];
    if (!ground || !upper) throw new Error("Expected two storeys");
    runtime.setStorey(ground);
    flushFrame(600);
    enterAndSettle(runtime, { x: 240, z: -200 });
    const groundPosition = runtimeHarness.camera?.position.clone();
    expect(groundPosition?.y).toBeCloseTo(168, 4);

    runtime.setStorey(upper);
    expect(runtime.isFirstPerson()).toBe(true);
    flushFrame(16);
    const upperCamera = runtimeHarness.camera;
    if (!upperCamera) throw new Error("Expected an upper camera snapshot");
    expect(upperCamera.position.y).toBeCloseTo(168, 4);
    const upperPlacement = defaultPersonPosition(upper);
    expect(upperCamera.position.x).toBeCloseTo(upperPlacement.x, 4);
    expect(upperCamera.position.z).toBeCloseTo(upperPlacement.z, 4);
    expect(events).toEqual([{ active: true, wallMode: "full" }]);
    const minimap = findById(container, "viewer-3d-minimap");
    expect(minimap?.hidden).toBe(false);
    const title = findByClass(container, "minimap-title");
    expect(title?.textContent).toContain("upper");

    dispatchWindow("keydown", { code: "Escape", key: "Escape", target: null });
    expect(runtime.isFirstPerson()).toBe(false);
    expect(events.at(-1)).toEqual({ active: false, wallMode: "cutaway" });
    flushFrame(600);
  });

  it("enters first person from a screen-space placement drag ray onto the 3D floor", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    const storey = groundStorey();
    runtime.setStorey(storey);
    flushFrame(600);
    expect(runtime.enterFirstPersonAtScreen(500, -10000)).toBe(false);
    expect(runtime.isFirstPerson()).toBe(false);
    expect(runtime.enterFirstPersonAtScreen(500, 350)).toBe(true);
    expect(runtime.isFirstPerson()).toBe(true);
    flushFrame(600);
    const camera = runtimeHarness.camera;
    if (!camera) throw new Error("Expected a camera snapshot");
    expect(camera.position.y).toBeCloseTo(168, 4);
    expect(
      pointLiesOnStoreyFloor(storey, {
        x: camera.position.x,
        z: camera.position.z,
      }),
    ).toBe(true);
  });

  it("previews the lifted 3D floor drop target at valid interior spots and hides it for voids, outside floor and outside canvas", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    const storeys = storeysOf(twoStoreyOperations());
    const upper = storeys[1];
    if (!upper) throw new Error("Expected an upper storey");
    const exterior = storeys[0];
    if (!exterior) throw new Error("Expected a ground storey");
    runtime.setStorey(upper);
    flushFrame(600);
    const orbitCamera = runtimeHarness.camera;
    if (!orbitCamera) throw new Error("Expected an orbit camera snapshot");

    const firstSpot = screenPointForWorld(orbitCamera, {
      x: 250,
      y: 0,
      z: -200,
    });
    expect(
      runtime.previewFirstPersonDropAtScreen(
        firstSpot.clientX,
        firstSpot.clientY,
      ),
    ).toBe(true);
    const marker = dropMarkerObject();
    if (!marker) throw new Error("Expected the 3D drop marker");
    expect(marker.visible).toBe(true);
    expect(marker.position.x).toBeCloseTo(250, 0);
    expect(marker.position.z).toBeCloseTo(-200, 0);
    const ring = sceneObjectsNamed("drop-marker-ring")[0];
    if (!ring) throw new Error("Expected the drop target ring");
    expect(ring.position.y).toBeGreaterThan(1);

    const secondSpot = screenPointForWorld(orbitCamera, {
      x: 180,
      y: 0,
      z: -140,
    });
    expect(
      runtime.previewFirstPersonDropAtScreen(
        secondSpot.clientX,
        secondSpot.clientY,
      ),
    ).toBe(true);
    expect(marker.visible).toBe(true);
    expect(marker.position.x).toBeCloseTo(180, 0);
    expect(marker.position.z).toBeCloseTo(-140, 0);

    const stairVoidSpot = screenPointForWorld(orbitCamera, {
      x: 530,
      y: 0,
      z: -170,
    });
    expect(
      runtime.previewFirstPersonDropAtScreen(
        stairVoidSpot.clientX,
        stairVoidSpot.clientY,
      ),
    ).toBe(false);
    expect(marker.visible).toBe(false);

    const lawnSpot = screenPointForWorld(orbitCamera, {
      x: 950,
      y: 0,
      z: -900,
    });
    expect(
      runtime.previewFirstPersonDropAtScreen(
        lawnSpot.clientX,
        lawnSpot.clientY,
      ),
    ).toBe(false);
    expect(marker.visible).toBe(false);
    expect(runtime.previewFirstPersonDropAtScreen(1001, 350)).toBe(false);
    expect(marker.visible).toBe(false);

    expect(
      runtime.previewFirstPersonDropAtScreen(
        firstSpot.clientX,
        firstSpot.clientY,
      ),
    ).toBe(true);
    expect(marker.visible).toBe(true);
    runtime.clearFirstPersonDropPreview();
    expect(marker.visible).toBe(false);

    expect(
      runtime.previewFirstPersonDropAtScreen(
        firstSpot.clientX,
        firstSpot.clientY,
      ),
    ).toBe(true);
    runtime.setStorey(exterior);
    expect(marker.visible).toBe(false);
    flushFrame(600);
    const groundCamera = runtimeHarness.camera;
    if (!groundCamera) throw new Error("Expected a ground camera snapshot");
    const groundSpot = screenPointForWorld(groundCamera, {
      x: 300,
      y: 0,
      z: -200,
    });
    expect(
      runtime.previewFirstPersonDropAtScreen(
        groundSpot.clientX,
        groundSpot.clientY,
      ),
    ).toBe(true);
    expect(marker.visible).toBe(true);
    runtime.enterFirstPerson();
    expect(marker.visible).toBe(false);
    expect(
      runtime.previewFirstPersonDropAtScreen(
        groundSpot.clientX,
        groundSpot.clientY,
      ),
    ).toBe(false);
  });

  it("enters first person at two distinct dropped interior floor points instead of the default center", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    const storey = groundStorey();
    runtime.setStorey(storey);
    flushFrame(600);
    const orbitCamera = runtimeHarness.camera;
    if (!orbitCamera) throw new Error("Expected an orbit camera snapshot");
    const defaultPoint = defaultPersonPosition(storey);
    const firstDrop = { x: 180, y: 0, z: -160 };
    const secondDrop = { x: 430, y: 0, z: -300 };
    expect(pointLiesOnStoreyFloor(storey, firstDrop)).toBe(true);
    expect(pointLiesOnStoreyFloor(storey, secondDrop)).toBe(true);

    const firstScreen = screenPointForWorld(orbitCamera, firstDrop);
    expect(
      runtime.previewFirstPersonDropAtScreen(
        firstScreen.clientX,
        firstScreen.clientY,
      ),
    ).toBe(true);
    expect(
      runtime.enterFirstPersonAtScreen(
        firstScreen.clientX,
        firstScreen.clientY,
      ),
    ).toBe(true);
    flushFrame(600);
    const firstCamera = runtimeHarness.camera;
    if (!firstCamera) throw new Error("Expected the first dropped camera");
    expect(firstCamera.position.x).toBeCloseTo(firstDrop.x, 0);
    expect(firstCamera.position.z).toBeCloseTo(firstDrop.z, 0);
    expect(firstCamera.position.y).toBeCloseTo(168, 4);
    expect(
      Math.hypot(
        firstCamera.position.x - defaultPoint.x,
        firstCamera.position.z - defaultPoint.z,
      ),
    ).toBeGreaterThan(50);

    runtime.exitFirstPerson();
    flushFrame(600);
    const secondScreen = screenPointForWorld(orbitCamera, secondDrop);
    expect(
      runtime.enterFirstPersonAtScreen(
        secondScreen.clientX,
        secondScreen.clientY,
      ),
    ).toBe(true);
    flushFrame(600);
    const secondCamera = runtimeHarness.camera;
    if (!secondCamera) throw new Error("Expected the second dropped camera");
    expect(secondCamera.position.x).toBeCloseTo(secondDrop.x, 0);
    expect(secondCamera.position.z).toBeCloseTo(secondDrop.z, 0);
    expect(
      Math.hypot(
        secondCamera.position.x - firstCamera.position.x,
        secondCamera.position.z - firstCamera.position.z,
      ),
    ).toBeGreaterThan(100);
  });

  it("cancels a drop on the lawn or a stair void without entering walk mode", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    const storeys = storeysOf(twoStoreyOperations());
    const upper = storeys[1];
    if (!upper) throw new Error("Expected an upper storey");
    runtime.setStorey(upper);
    flushFrame(600);
    const orbitCamera = runtimeHarness.camera;
    if (!orbitCamera) throw new Error("Expected an orbit camera snapshot");
    const lawn = screenPointForWorld(orbitCamera, { x: 950, y: 0, z: -900 });
    expect(runtime.enterFirstPersonAtScreen(lawn.clientX, lawn.clientY)).toBe(
      false,
    );
    const stairVoid = screenPointForWorld(orbitCamera, {
      x: 530,
      y: 0,
      z: -170,
    });
    expect(
      runtime.enterFirstPersonAtScreen(stairVoid.clientX, stairVoid.clientY),
    ).toBe(false);
    expect(runtime.isFirstPerson()).toBe(false);
  });

  it("preserves the saved orbit camera when re-entering first person during the exit animation", () => {
    const container = setupDom();
    const events: Array<{ active: boolean; wallMode: string }> = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onFirstPersonChange: (active, wallMode) =>
        events.push({ active, wallMode }),
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    const orbitPosition = runtimeHarness.camera?.position.clone();
    const orbitQuaternion = runtimeHarness.camera?.quaternion.clone();
    if (!orbitPosition || !orbitQuaternion)
      throw new Error("Expected an orbit camera snapshot");

    enterAndSettle(runtime, { x: 300, z: -200 });
    runtime.exitFirstPerson();
    flushFrame(100);
    const midExit = runtimeHarness.camera?.position.clone();
    if (!midExit) throw new Error("Expected a mid-exit camera snapshot");
    expect(midExit.distanceTo(orbitPosition)).toBeGreaterThan(10);

    enterAndSettle(runtime, { x: 240, z: -200 });
    const reentered = runtimeHarness.camera;
    if (!reentered) throw new Error("Expected a re-entered camera snapshot");
    expect(reentered.position.x).toBeCloseTo(240, 4);
    expect(reentered.position.y).toBeCloseTo(168, 4);
    expect(reentered.position.z).toBeCloseTo(-200, 4);

    runtime.exitFirstPerson();
    flushFrame(600);
    const restored = runtimeHarness.camera;
    if (!restored) throw new Error("Expected a restored camera snapshot");
    expect(restored.position.distanceTo(orbitPosition)).toBeLessThan(0.01);
    expect(restored.fov).toBeCloseTo(45, 4);
    expect(Math.abs(restored.quaternion.dot(orbitQuaternion))).toBeGreaterThan(
      0.9999,
    );
    expect(events).toEqual([
      { active: true, wallMode: "full" },
      { active: false, wallMode: "cutaway" },
      { active: true, wallMode: "full" },
      { active: false, wallMode: "cutaway" },
    ]);
  });

  it("preserves the orbit camera when re-entering from a screen placement during the exit animation", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    const orbitPosition = runtimeHarness.camera?.position.clone();
    if (!orbitPosition) throw new Error("Expected an orbit camera snapshot");

    enterAndSettle(runtime, { x: 300, z: -200 });
    const canvas = findById(container, "viewer-3d-canvas");
    if (!canvas) throw new Error("Expected the 3D canvas");
    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 300,
      pointerId: 11,
      button: 0,
    });
    canvas.dispatch("pointermove", {
      clientX: 500,
      clientY: 450,
      pointerId: 11,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: 450,
      pointerId: 11,
    });
    flushFrame(16);

    runtime.exitFirstPerson();
    expect(runtime.enterFirstPersonAtScreen(500, 500)).toBe(true);
    flushFrame(600);
    expect(runtime.isFirstPerson()).toBe(true);
    runtime.exitFirstPerson();
    flushFrame(600);
    const restored = runtimeHarness.camera;
    if (!restored) throw new Error("Expected a restored camera snapshot");
    expect(restored.position.distanceTo(orbitPosition)).toBeLessThan(0.01);
  });

  it("cancels a pending exit animation when switching storeys so the new floor keeps its own orbit view", () => {
    const container = setupDom();
    const events: Array<{ active: boolean; wallMode: string }> = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onFirstPersonChange: (active, wallMode) =>
        events.push({ active, wallMode }),
    });
    const ground = groundStorey();
    const wide = wideStorey();
    runtime.setStorey(ground);
    flushFrame(600);
    const groundOrbitPosition = runtimeHarness.camera?.position.clone();
    if (!groundOrbitPosition)
      throw new Error("Expected an orbit camera snapshot");

    enterAndSettle(runtime, { x: 300, z: -200 });
    runtime.exitFirstPerson();
    flushFrame(100);
    runtime.setStorey(wide);
    expect(runtime.isFirstPerson()).toBe(false);
    flushFrame(600);
    const wideOrbit = runtimeHarness.camera;
    if (!wideOrbit) throw new Error("Expected a wide-floor camera snapshot");
    expect(wideOrbit.fov).toBeCloseTo(45, 4);
    expect(wideOrbit.position.distanceTo(groundOrbitPosition)).toBeGreaterThan(
      300,
    );
    const wideOrbitPosition = wideOrbit.position.clone();

    enterAndSettle(runtime, { x: 500, z: -350 });
    runtime.exitFirstPerson();
    flushFrame(600);
    const restored = runtimeHarness.camera;
    if (!restored) throw new Error("Expected a restored camera snapshot");
    expect(restored.position.distanceTo(wideOrbitPosition)).toBeLessThan(0.05);
    expect(restored.position.distanceTo(groundOrbitPosition)).toBeGreaterThan(
      300,
    );
    expect(events.at(-1)).toEqual({ active: false, wallMode: "cutaway" });
  });

  it("switches storeys cleanly during an enter glide and restores orbit view on exit", () => {
    const container = setupDom();
    const events: Array<{ active: boolean; wallMode: string }> = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onFirstPersonChange: (active, wallMode) =>
        events.push({ active, wallMode }),
    });
    const ground = groundStorey();
    const wide = wideStorey();
    runtime.setStorey(ground);
    flushFrame(600);
    const groundOrbitPosition = runtimeHarness.camera?.position.clone();
    if (!groundOrbitPosition)
      throw new Error("Expected an orbit camera snapshot");

    runtime.enterFirstPerson({ x: 300, z: -200 });
    flushFrame(100);
    runtime.setStorey(wide);
    expect(runtime.isFirstPerson()).toBe(true);
    flushFrame(600);
    const walking = runtimeHarness.camera;
    if (!walking) throw new Error("Expected a walking camera snapshot");
    const widePlacement = defaultPersonPosition(wide);
    expect(walking.position.y).toBeCloseTo(168, 4);
    expect(walking.position.x).toBeCloseTo(widePlacement.x, 4);
    expect(walking.position.z).toBeCloseTo(widePlacement.z, 4);
    expect(events).toEqual([{ active: true, wallMode: "full" }]);

    runtime.exitFirstPerson();
    expect(events.at(-1)).toEqual({ active: false, wallMode: "cutaway" });
    flushFrame(600);
    const restored = runtimeHarness.camera;
    if (!restored) throw new Error("Expected a restored camera snapshot");
    expect(restored.fov).toBeCloseTo(45, 4);
    expect(restored.position.distanceTo(groundOrbitPosition)).toBeGreaterThan(
      300,
    );
  });

  it("exits cleanly even when exit is requested before the enter glide completes", () => {
    const container = setupDom();
    const events: Array<{ active: boolean; wallMode: string }> = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onFirstPersonChange: (active, wallMode) =>
        events.push({ active, wallMode }),
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    const orbitPosition = runtimeHarness.camera?.position.clone();
    if (!orbitPosition) throw new Error("Expected an orbit camera snapshot");

    runtime.enterFirstPerson();
    runtime.exitFirstPerson();
    expect(runtime.isFirstPerson()).toBe(false);
    flushFrame(600);
    const restored = runtimeHarness.camera;
    if (!restored) throw new Error("Expected a restored camera snapshot");
    expect(restored.position.distanceTo(orbitPosition)).toBeLessThan(0.01);
    expect(restored.fov).toBeCloseTo(45, 4);
    expect(events).toEqual([
      { active: true, wallMode: "full" },
      { active: false, wallMode: "cutaway" },
    ]);
  });

  it("retargets an in-progress enter glide when the mini-map moves the person", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    const orbitStart = runtimeHarness.camera?.position.clone();
    if (!orbitStart) throw new Error("Expected an orbit camera snapshot");

    runtime.enterFirstPerson({ x: 300, z: -200 });
    const svg = findByClass(container, "minimap-svg");
    if (!svg) throw new Error("Expected the mini-map");
    svg.dispatch("pointerdown", {
      clientX: 55,
      clientY: 36.75,
      pointerId: 15,
    });
    svg.dispatch("pointerup", {
      clientX: 55,
      clientY: 36.75,
      pointerId: 15,
    });
    const draggedTarget = new Vector3(145, 168, -305);
    flushFrame(240);
    const midEnter = runtimeHarness.camera?.position.clone();
    if (!midEnter) throw new Error("Expected a mid-enter camera snapshot");
    const expectedMidpoint = orbitStart.clone().lerp(draggedTarget, 0.5);
    expect(midEnter.distanceTo(expectedMidpoint)).toBeLessThan(0.05);

    flushFrame(600);
    const settled = runtimeHarness.camera;
    if (!settled) throw new Error("Expected a settled camera snapshot");
    expect(settled.position.x).toBeCloseTo(145, 4);
    expect(settled.position.y).toBeCloseTo(168, 4);
    expect(settled.position.z).toBeCloseTo(-305, 4);
  });

  it("rejects non-finite or outside-canvas screen drops even when the ray would hit the floor", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    runtime.zoomBy(0.2);
    flushFrame(16);
    expect(runtime.enterFirstPersonAtScreen(Number.NaN, 350)).toBe(false);
    expect(
      runtime.enterFirstPersonAtScreen(500, Number.POSITIVE_INFINITY),
    ).toBe(false);
    expect(runtime.enterFirstPersonAtScreen(1001, 350)).toBe(false);
    expect(runtime.enterFirstPersonAtScreen(500, 701)).toBe(false);
    expect(runtime.isFirstPerson()).toBe(false);
    expect(runtime.enterFirstPersonAtScreen(999, 350)).toBe(true);
    expect(runtime.isFirstPerson()).toBe(true);
  });

  it("keeps walking when a walk key is still held as a floor-click glide ends", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    enterAndSettle(runtime, { x: 300, z: -200 });
    const canvas = findById(container, "viewer-3d-canvas");
    if (!canvas) throw new Error("Expected the 3D canvas");
    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 300,
      pointerId: 16,
      button: 0,
    });
    canvas.dispatch("pointermove", {
      clientX: 500,
      clientY: 450,
      pointerId: 16,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: 450,
      pointerId: 16,
    });
    flushFrame(16);

    dispatchWindow("keydown", { code: "KeyW", key: "w", target: null });
    canvas.dispatch("pointerdown", {
      clientX: 500,
      clientY: 500,
      pointerId: 17,
      button: 0,
    });
    canvas.dispatch("pointerup", {
      clientX: 500,
      clientY: 500,
      pointerId: 17,
      button: 0,
    });
    flushFrame(500);
    const afterGlide = runtimeHarness.camera?.position.clone();
    if (!afterGlide) throw new Error("Expected a post-glide camera snapshot");
    flushFrame(16);
    const afterContinuedWalk = runtimeHarness.camera?.position.clone();
    if (!afterContinuedWalk)
      throw new Error("Expected a continuing-walk camera snapshot");
    expect(afterContinuedWalk.z).toBeLessThan(afterGlide.z - 1);
    expect(afterContinuedWalk.y).toBeCloseTo(168, 4);
    dispatchWindow("keyup", { code: "KeyW", key: "w", target: null });
  });

  it("does not publish a bogus zoom percentage when resizing during walk mode and refreshes it on exit", () => {
    const container = setupDom();
    const zoomChanges: number[] = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onZoomChange: (percent) => zoomChanges.push(percent),
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    enterAndSettle(runtime, { x: 300, z: -200 });
    zoomChanges.length = 0;
    dispatchWindow("resize");
    expect(zoomChanges).toEqual([]);
    runtime.exitFirstPerson();
    flushFrame(600);
    expect(zoomChanges.at(-1)).toBe(100);
  });

  it("animates doors and windows closed and open in orbit and walk modes and keeps the state across storeys", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(openingsStorey());
    flushFrame(600);
    expect(runtime.areOpeningsClosed()).toBe(false);

    const openLeaf = sceneObjectsNamed("door-leaf:")[0];
    if (!openLeaf) throw new Error("Expected a hinged door leaf group");
    expect(Math.abs(openLeaf.rotation.y)).toBeGreaterThan(0.5);
    const openPane = sceneObjectsNamed("window-pane:")[0];
    if (!openPane) throw new Error("Expected a window pane group");
    expect(Math.abs(openPane.rotation.y)).toBeGreaterThan(0.1);

    runtime.setOpeningsClosed(true);
    expect(runtime.areOpeningsClosed()).toBe(true);
    expect(runtimeHarness.frames.length).toBeGreaterThan(0);
    flushFrame(160);
    expect(runtimeHarness.frames.length).toBeGreaterThan(0);
    flushFrame(400);
    expect(runtimeHarness.frames.length).toBe(0);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);
    expect(sceneObjectsNamed("window-pane:")[0]?.rotation.y).toBeCloseTo(0, 5);

    enterAndSettle(runtime, { x: 300, z: -200 });
    expect(runtime.areOpeningsClosed()).toBe(true);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);

    runtime.setOpeningsClosed(false);
    flushFrame(500);
    expect(runtime.areOpeningsClosed()).toBe(false);
    expect(
      Math.abs(sceneObjectsNamed("door-leaf:")[0]?.rotation.y ?? 0),
    ).toBeGreaterThan(0.5);

    runtime.setOpeningsClosed(true);
    flushFrame(500);
    runtime.exitFirstPerson();
    flushFrame(600);
    runtime.setStorey(wideStorey());
    flushFrame(600);
    expect(runtime.areOpeningsClosed()).toBe(true);
    const persistedLeaves = sceneObjectsNamed("door-leaf:");
    expect(persistedLeaves).toHaveLength(1);
    expect(persistedLeaves[0]?.rotation.y).toBeCloseTo(0, 5);

    runtime.setOpeningsClosed(false);
    flushFrame(600);
    expect(
      Math.abs(sceneObjectsNamed("door-leaf:")[0]?.rotation.y ?? 0),
    ).toBeGreaterThan(0.5);
  });

  it("refreshes the shadow map on the final openings frame and immediately under prefers-reduced-motion", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(openingsStorey());
    flushFrame(600);
    runtimeHarness.shadowUpdates.length = 0;

    runtime.setOpeningsClosed(true);
    flushFrame(160);
    expect(runtimeHarness.shadowUpdates).toHaveLength(1);
    expect(runtimeHarness.frames).toHaveLength(1);
    flushFrame(400);
    expect(runtimeHarness.shadowUpdates).toHaveLength(2);
    expect(runtimeHarness.shadowUpdates.at(-1)).toBe(runtimeHarness.nowMs);
    expect(runtimeHarness.frames).toHaveLength(0);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);

    const reducedContainer = setupDom({ reducedMotion: true });
    const reducedRuntime = createViewer3dRuntime({
      container: reducedContainer as unknown as HTMLElement,
    });
    reducedRuntime.setStorey(openingsStorey());
    flushFrame(16);
    runtimeHarness.shadowUpdates.length = 0;
    reducedRuntime.setOpeningsClosed(true);
    flushFrame(16);
    expect(reducedRuntime.areOpeningsClosed()).toBe(true);
    expect(runtimeHarness.shadowUpdates).toEqual([runtimeHarness.nowMs]);
    expect(runtimeHarness.frames).toHaveLength(0);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);
  });

  it("renders glazed hinged and double leaves under grouped transforms with cutaway clipping while open and closed", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(glazedDoorsStorey());
    flushFrame(600);
    const leaves = sceneObjectsNamed("door-leaf:");
    expect(leaves).toHaveLength(3);
    for (const leaf of leaves) {
      expect(leaf.children.length).toBeGreaterThan(1);
      expect(Math.abs(leaf.rotation.y)).toBeGreaterThan(0.5);
    }
    expect(leaves.some((leaf) => leaf.name.endsWith(":leaf:left"))).toBe(true);
    expect(leaves.some((leaf) => leaf.name.endsWith(":leaf:right"))).toBe(true);

    runtime.setWallMode("section");
    flushFrame(600);
    runtime.setWallMode("cutaway");
    flushFrame(600);
    for (const leaf of leaves)
      expect(Math.abs(leaf.rotation.y)).toBeGreaterThan(0.5);
    const openMeshes = leafMeshes(leaves);
    expect(openMeshes.length).toBeGreaterThan(0);
    expect(
      openMeshes.some((mesh) => !mesh.visible || mesh.scale.y <= 22.5),
    ).toBe(true);

    runtime.setOpeningsClosed(true);
    flushFrame(500);
    for (const leaf of leaves) expect(leaf.rotation.y).toBeCloseTo(0, 5);

    runtime.setWallMode("section");
    flushFrame(600);
    runtime.setWallMode("cutaway");
    flushFrame(600);
    for (const leaf of leaves) expect(leaf.rotation.y).toBeCloseTo(0, 5);
    const closedMeshes = leafMeshes(leaves);
    expect(
      closedMeshes.some((mesh) => !mesh.visible || mesh.scale.y <= 22.5),
    ).toBe(true);
  });

  const materialColorOf = (mesh: Mesh): number =>
    (mesh.material as MeshStandardMaterial).color.getHex();

  const sceneStandardMaterials = (): MeshStandardMaterial[] => {
    const found: MeshStandardMaterial[] = [];
    runtimeHarness.scene?.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      const list = Array.isArray(object.material)
        ? object.material
        : [object.material];
      for (const material of list)
        if (
          material instanceof MeshStandardMaterial &&
          !found.includes(material)
        )
          found.push(material);
    });
    return found;
  };

  const wallTopColors = (): number[] => {
    const found = new Set<number>();
    runtimeHarness.scene?.traverse((object) => {
      if (!(object instanceof Mesh) || !Array.isArray(object.material)) return;
      const wallTop = object.material[2];
      if (wallTop instanceof MeshBasicMaterial)
        found.add(wallTop.color.getHex());
    });
    return [...found];
  };

  const expectSurfaceMaterial = (
    color: number,
    roughness: number,
    label: string,
  ): void => {
    const matches = sceneStandardMaterials().filter(
      (material) =>
        material.color.getHex() === color &&
        Math.abs(material.roughness - roughness) < 1e-6,
    );
    expect(matches.length, label).toBeGreaterThan(0);
  };

  const cameraSnapshot = (): {
    position: Vector3;
    quaternion: import("three").Quaternion;
  } => {
    const camera = runtimeHarness.camera;
    if (!camera) throw new Error("Expected a rendered camera snapshot");
    return {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
    };
  };

  const expectCameraUnchanged = (snapshot: {
    position: Vector3;
    quaternion: import("three").Quaternion;
  }): void => {
    const current = cameraSnapshot();
    expect(current.position.distanceTo(snapshot.position)).toBeLessThan(1e-6);
    expect(
      Math.abs(current.quaternion.dot(snapshot.quaternion)),
    ).toBeGreaterThan(0.999999);
  };

  it("keeps the original light wood look by default and switches styles live without resetting the camera", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(glazedDoorsStorey());
    flushFrame(600);
    const originalColor = 0xb47d4f;
    const farmhouseColor = 0xf2ede3;
    const farmhouseHardware = 0x3b342c;
    const modernBarnFrame = 0x2a2e33;
    expect(runtime.currentOpeningStyle()).toBe("original");

    const snapshot = cameraSnapshot();
    const originalMeshes = leafMeshes(sceneObjectsNamed("door-leaf:"));
    const originalFrames = originalMeshes.filter(
      (mesh) => materialColorOf(mesh) === originalColor,
    );
    expect(originalFrames.length).toBeGreaterThan(4);
    expect(
      originalMeshes.some(
        (mesh) => materialColorOf(mesh) === farmhouseHardware,
      ),
    ).toBe(false);
    for (const mesh of originalFrames) expect(mesh.castShadow).toBe(true);

    const shadowUpdatesBefore = runtimeHarness.shadowUpdates.length;
    runtime.setOpeningStyle("farmhouse");
    flushFrame(600);
    expect(runtime.currentOpeningStyle()).toBe("farmhouse");
    expectCameraUnchanged(snapshot);
    expect(runtimeHarness.shadowUpdates.length).toBeGreaterThan(
      shadowUpdatesBefore,
    );
    const farmhouseMeshes = leafMeshes(sceneObjectsNamed("door-leaf:"));
    const farmhouseFrames = farmhouseMeshes.filter(
      (mesh) => materialColorOf(mesh) === farmhouseColor,
    );
    expect(farmhouseFrames.length).toBeGreaterThan(4);
    expect(
      farmhouseMeshes.some(
        (mesh) => materialColorOf(mesh) === farmhouseHardware,
      ),
    ).toBe(true);
    for (const mesh of farmhouseFrames) expect(mesh.castShadow).toBe(true);

    runtime.setOpeningStyle("modern-barn");
    flushFrame(600);
    expectCameraUnchanged(snapshot);
    const modernBarnMeshes = leafMeshes(sceneObjectsNamed("door-leaf:"));
    expect(
      modernBarnMeshes.some(
        (mesh) => materialColorOf(mesh) === modernBarnFrame,
      ),
    ).toBe(true);

    runtime.setOpeningStyle("original");
    flushFrame(600);
    expectCameraUnchanged(snapshot);
    const restoredMeshes = leafMeshes(sceneObjectsNamed("door-leaf:"));
    expect(
      restoredMeshes.filter((mesh) => materialColorOf(mesh) === originalColor)
        .length,
    ).toBeGreaterThan(4);
    expect(
      restoredMeshes.some((mesh) => materialColorOf(mesh) === farmhouseColor),
    ).toBe(false);
  });

  it("applies cohesive natural wall, floor, stone and plinth materials per architectural style across themes", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(materialsStorey());
    flushFrame(600);

    const originalLightDefaultRoughness = 0.89;
    for (const color of [
      0xf2e9d8, 0xf7f0e2, 0xdfc298, 0xd2d6cc, 0xd9b7a3, 0xb19a75, 0xded4b9,
    ])
      expectSurfaceMaterial(
        color,
        originalLightDefaultRoughness,
        `original light ${color.toString(16)}`,
      );
    expect(wallTopColors()).toEqual([0x4a4137]);

    const snapshot = cameraSnapshot();
    for (const style of [
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ] as const) {
      runtime.setOpeningStyle(style);
      flushFrame(600);
      expectCameraUnchanged(snapshot);
      const colors = openingStyleSurfaceColors[style].light;
      const roughness = openingStyleSurfaceRoughness[style];
      expectSurfaceMaterial(colors.wall, roughness.wall, `${style} wall`);
      expectSurfaceMaterial(
        colors.timberFloor,
        roughness.timberFloor,
        `${style} timber floor`,
      );
      expectSurfaceMaterial(
        colors.stoneTile,
        roughness.stoneTile,
        `${style} stone floor`,
      );
      expectSurfaceMaterial(colors.plinth, roughness.plinth, `${style} plinth`);
      expect(wallTopColors(), `${style} wall top`).toEqual([colors.wallTop]);
    }

    runtime.setOpeningStyle("original");
    flushFrame(600);
    expectCameraUnchanged(snapshot);
    for (const color of [
      0xf2e9d8, 0xf7f0e2, 0xdfc298, 0xd2d6cc, 0xd9b7a3, 0xb19a75, 0xded4b9,
    ])
      expectSurfaceMaterial(
        color,
        originalLightDefaultRoughness,
        `restored original light ${color.toString(16)}`,
      );
    expect(wallTopColors()).toEqual([0x4a4137]);
    for (const style of [
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ] as const)
      expect(
        sceneStandardMaterials().some(
          (material) =>
            material.color.getHex() ===
            openingStyleSurfaceColors[style].light.timberFloor,
        ),
      ).toBe(false);

    runtime.setTheme("dark");
    flushFrame(16);
    for (const color of [
      0x91859a, 0xa999a6, 0x9b7557, 0x788681, 0x9a6b60, 0x494050, 0x63576a,
    ])
      expectSurfaceMaterial(
        color,
        originalLightDefaultRoughness,
        `original dark ${color.toString(16)}`,
      );
    expect(wallTopColors()).toEqual([0x342939]);

    for (const style of [
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ] as const) {
      runtime.setOpeningStyle(style);
      flushFrame(600);
      const colors = openingStyleSurfaceColors[style].dark;
      const roughness = openingStyleSurfaceRoughness[style];
      expectSurfaceMaterial(colors.wall, roughness.wall, `${style} dark wall`);
      expectSurfaceMaterial(
        colors.timberFloor,
        roughness.timberFloor,
        `${style} dark timber floor`,
      );
      expectSurfaceMaterial(
        colors.stoneTile,
        roughness.stoneTile,
        `${style} dark stone floor`,
      );
      expectSurfaceMaterial(
        colors.plinth,
        roughness.plinth,
        `${style} dark plinth`,
      );
      expect(wallTopColors(), `${style} dark wall top`).toEqual([
        colors.wallTop,
      ]);
    }

    runtime.setOpeningStyle("farmhouse");
    flushFrame(600);
    runtime.setTheme("light");
    flushFrame(16);
    const farmhouseLight = openingStyleSurfaceColors.farmhouse.light;
    const farmhouseRoughness = openingStyleSurfaceRoughness.farmhouse;
    expectSurfaceMaterial(
      farmhouseLight.wall,
      farmhouseRoughness.wall,
      "farmhouse light wall after theme toggle",
    );
    expectSurfaceMaterial(
      farmhouseLight.timberFloor,
      farmhouseRoughness.timberFloor,
      "farmhouse light timber after theme toggle",
    );
    expectSurfaceMaterial(
      farmhouseLight.plinth,
      farmhouseRoughness.plinth,
      "farmhouse light plinth after theme toggle",
    );
    expect(wallTopColors()).toEqual([farmhouseLight.wallTop]);

    runtime.setTheme("dark");
    flushFrame(16);
    const farmhouseDark = openingStyleSurfaceColors.farmhouse.dark;
    expectSurfaceMaterial(
      farmhouseDark.wall,
      farmhouseRoughness.wall,
      "farmhouse dark wall after theme toggle",
    );
    expect(wallTopColors()).toEqual([farmhouseDark.wallTop]);

    runtime.setOpeningStyle("original");
    flushFrame(600);
    expectSurfaceMaterial(
      0x91859a,
      originalLightDefaultRoughness,
      "original dark wall restored",
    );
    expectSurfaceMaterial(
      0x9b7557,
      originalLightDefaultRoughness,
      "original dark oak restored",
    );
    expect(wallTopColors()).toEqual([0x342939]);
  });

  it("preserves the openings closed state while switching opening styles", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(openingsStorey());
    flushFrame(600);
    runtime.setOpeningsClosed(true);
    flushFrame(500);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);

    runtime.setOpeningStyle("farmhouse");
    flushFrame(600);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);
    expect(runtime.areOpeningsClosed()).toBe(true);

    runtime.setOpeningsClosed(false);
    flushFrame(500);
    expect(
      Math.abs(sceneObjectsNamed("door-leaf:")[0]?.rotation.y ?? 0),
    ).toBeGreaterThan(0.5);
  });

  it("renders farmhouse exterior Craftsman and glazed doors with shadow-casting style meshes", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setOpeningStyle("farmhouse");
    const frameColor = 0xf2ede3;
    const hardwareColor = 0x3b342c;
    const exteriorOak = 0xc5a47e;

    runtime.setStorey(glazedDoorsStorey());
    flushFrame(600);
    const glazedMeshes = leafMeshes(sceneObjectsNamed("door-leaf:"));
    const glazedFrames = glazedMeshes.filter(
      (mesh) => materialColorOf(mesh) === frameColor,
    );
    expect(glazedFrames.length).toBeGreaterThan(4);
    for (const mesh of glazedFrames) expect(mesh.castShadow).toBe(true);
    expect(
      glazedMeshes.some((mesh) => materialColorOf(mesh) === hardwareColor),
    ).toBe(true);

    runtime.setStorey(openingsStorey());
    flushFrame(600);
    const solidMeshes = leafMeshes(sceneObjectsNamed("door-leaf:"));
    const solidColors = solidMeshes.map(materialColorOf);
    expect(solidColors).toContain(exteriorOak);
    expect(solidColors).toContain(hardwareColor);
    for (const mesh of solidMeshes)
      expect(mesh.castShadow).toBe(
        !(mesh.material as MeshStandardMaterial).transparent,
      );

    runtime.setOpeningsClosed(true);
    flushFrame(500);
    expect(sceneObjectsNamed("door-leaf:")[0]?.rotation.y).toBeCloseTo(0, 5);
    runtime.setOpeningsClosed(false);
    flushFrame(500);
    expect(
      Math.abs(sceneObjectsNamed("door-leaf:")[0]?.rotation.y ?? 0),
    ).toBeGreaterThan(0.5);
  });

  it("moves openable window sash muntins with the pane group when toggling openings", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setOpeningStyle("farmhouse");
    const storey = openingsStorey();
    const casement = storey.windows.find(
      (window) => window.name === "casement-window",
    );
    if (!casement) throw new Error("Expected the casement window");
    expect(casement.sashMotion).not.toBeNull();
    const styledWindow = windowGeometryForStyle(
      {
        openingBounds: casement.openingBounds,
        widthAxis: casement.widthAxis,
        widthCm: casement.widthCm,
        heightCm: casement.heightCm,
        mullionCue: casement.mullionCue,
      },
      "farmhouse",
    );
    expect(styledWindow.muntins.length).toBeGreaterThan(0);
    runtime.setStorey(storey);
    flushFrame(600);
    expect(runtime.areOpeningsClosed()).toBe(false);
    const paneGroup = sceneObjectsNamed(`window-pane:${casement.id}`)[0];
    if (!paneGroup) throw new Error("Expected the casement pane group");
    expect(Math.abs(paneGroup.rotation.y)).toBeGreaterThan(0.1);
    const frameColor = 0xf2ede3;
    const muntinMeshes = paneGroup.children.filter(
      (child): child is Mesh =>
        child instanceof Mesh && materialColorOf(child) === frameColor,
    );
    expect(muntinMeshes).toHaveLength(styledWindow.muntins.length);
    expect(paneGroup.children).toHaveLength(styledWindow.muntins.length + 1);
    for (const muntin of muntinMeshes) {
      expect(muntin.parent).toBe(paneGroup);
      expect(muntin.castShadow).toBe(true);
    }
    const worldPositions = (): Vector3[] => {
      runtimeHarness.scene?.updateMatrixWorld(true);
      return muntinMeshes.map((mesh) => mesh.getWorldPosition(new Vector3()));
    };
    const openPositions = worldPositions();
    runtime.setOpeningsClosed(true);
    flushFrame(500);
    expect(paneGroup.rotation.y).toBeCloseTo(0, 5);
    const closedPositions = worldPositions();
    const largestShift = Math.max(
      ...closedPositions.map((position, index) =>
        position.distanceTo(openPositions[index] ?? position),
      ),
    );
    expect(largestShift).toBeGreaterThan(1);
    runtime.setOpeningsClosed(false);
    flushFrame(500);
    const reopenedPositions = worldPositions();
    for (const [index, position] of reopenedPositions.entries())
      expect(
        position.distanceTo(openPositions[index] ?? position),
      ).toBeLessThan(0.01);
  });

  it("renders style-specific wide patio compositions and animates only the operable leaves", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setOpeningStyle("farmhouse");
    const storey = patioStorey();
    const patioDoor = storey.doors.find((door) => door.name === "patio-slider");
    const exteriorDoor = storey.doors.find(
      (door) => door.name === "exterior-solid",
    );
    const interiorDoor = storey.doors.find(
      (door) => door.name === "interior-solid",
    );
    if (!patioDoor || !exteriorDoor || !interiorDoor)
      throw new Error("Expected the patio fixture doors");
    const patioId = patioDoor.id;
    runtime.setStorey(storey);
    flushFrame(600);

    const fixedGroup = sceneObjectsNamed(`door-fixed:${patioId}`)[0];
    if (!fixedGroup) throw new Error("Expected fixed farmhouse patio frame");
    const fixedMeshes = fixedGroup.children.filter(
      (child): child is Mesh => child instanceof Mesh,
    );
    expect(fixedMeshes.length).toBeGreaterThan(8);
    expect(fixedMeshes.some((mesh) => materialColorOf(mesh) === 0xf2ede3)).toBe(
      true,
    );
    for (const mesh of fixedMeshes)
      expect(mesh.castShadow).toBe(
        !(mesh.material as MeshStandardMaterial).transparent,
      );

    const leftLeaf = sceneObjectsNamed(`door-leaf:${patioId}:french-left`)[0];
    const rightLeaf = sceneObjectsNamed(`door-leaf:${patioId}:french-right`)[0];
    if (!leftLeaf || !rightLeaf)
      throw new Error("Expected two farmhouse French leaves");
    expect(Math.abs(leftLeaf.rotation.y)).toBeGreaterThan(0.5);
    expect(Math.abs(rightLeaf.rotation.y)).toBeGreaterThan(0.5);
    expect(Math.sign(leftLeaf.rotation.y)).toBe(
      -Math.sign(rightLeaf.rotation.y),
    );
    runtimeHarness.scene?.updateMatrixWorld(true);
    const fixedPositionsOpen = fixedMeshes.map((mesh) =>
      mesh.getWorldPosition(new Vector3()),
    );
    runtime.setOpeningsClosed(true);
    flushFrame(500);
    expect(leftLeaf.rotation.y).toBeCloseTo(0, 5);
    expect(rightLeaf.rotation.y).toBeCloseTo(0, 5);
    runtimeHarness.scene?.updateMatrixWorld(true);
    for (const [index, mesh] of fixedMeshes.entries())
      expect(
        mesh
          .getWorldPosition(new Vector3())
          .distanceTo(fixedPositionsOpen[index] ?? new Vector3()),
      ).toBeLessThan(0.001);
    runtime.setOpeningsClosed(false);
    flushFrame(500);
    expect(Math.abs(leftLeaf.rotation.y)).toBeGreaterThan(0.5);

    runtime.setOpeningStyle("modern-barn");
    flushFrame(600);
    expect(sceneObjectsNamed(`door-fixed:${patioId}`)).toHaveLength(0);
    const modernPanels = sceneObjectsNamed(`door-leaf:${patioId}:panel-`);
    expect(modernPanels).toHaveLength(2);
    for (const panel of modernPanels)
      expect(
        Math.abs(panel.position.x) + Math.abs(panel.position.z),
      ).toBeGreaterThan(0);
    runtime.setOpeningsClosed(true);
    flushFrame(500);
    const closedPanel = modernPanels[0];
    if (!closedPanel) throw new Error("Expected a modern barn panel");
    const closedPanelPosition = closedPanel.position.clone();
    runtime.setOpeningsClosed(false);
    flushFrame(500);
    expect(
      closedPanel.position.distanceTo(closedPanelPosition),
    ).toBeGreaterThan(10);

    runtime.setOpeningStyle("japandi");
    flushFrame(600);
    expect(sceneObjectsNamed(`door-leaf:${patioId}:panel-`)).toHaveLength(3);
    expect(sceneObjectsNamed(`door-fixed:${patioId}`)).toHaveLength(0);

    runtime.setOpeningStyle("mid-century");
    flushFrame(600);
    expect(sceneObjectsNamed(`door-fixed:${patioId}`)).toHaveLength(1);
    expect(sceneObjectsNamed(`door-leaf:${patioId}:panel-`)).toHaveLength(2);

    runtime.setOpeningStyle("farmhouse");
    flushFrame(600);
    const exteriorGroup = sceneObjectsNamed(
      `door-leaf:${exteriorDoor.id}:leaf`,
    )[0];
    const interiorGroup = sceneObjectsNamed(
      `door-leaf:${interiorDoor.id}:leaf`,
    )[0];
    if (!exteriorGroup || !interiorGroup)
      throw new Error("Expected exterior and interior solid door groups");
    const exteriorColors = leafMeshes([exteriorGroup]).map(materialColorOf);
    const interiorColors = leafMeshes([interiorGroup]).map(materialColorOf);
    expect(exteriorColors).toContain(0xc5a47e);
    expect(exteriorColors).not.toContain(0xf2ede3);
    expect(interiorColors).toContain(0xf2ede3);
    expect(interiorColors).toContain(0xe8e1d3);
  });
});

describe("3D viewer sun lighting, roof shadow and compass", () => {
  it("switches Studio and Sun lighting, moves the sun and toggles the invisible roof shadow caster", () => {
    const container = setupDom();
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);

    const roof = sceneObjectsNamed("roof-shadow-caster")[0] as Mesh | undefined;
    if (!roof) throw new Error("Expected roof shadow caster mesh");
    const roofMaterial = roof.material as MeshBasicMaterial;
    expect(roofMaterial.colorWrite).toBe(false);
    expect(roofMaterial.depthWrite).toBe(false);
    expect(roof.receiveShadow).toBe(false);
    expect(roof.visible).toBe(false);
    expect(roof.castShadow).toBe(false);

    let directional: DirectionalLight | null = null;
    runtimeHarness.scene?.traverse((object) => {
      if (object instanceof DirectionalLight) directional = object;
    });
    if (!directional) throw new Error("Expected directional light");
    const sunLight = directional as DirectionalLight;
    const studioPosition = sunLight.position.clone();
    const studioIntensity = sunLight.intensity;

    runtime.setLightingMode("sun");
    runtime.setSolarLighting({
      sunDirection: { x: 0.6, y: 0.5, z: 0.2 },
      elevationDeg: 30,
    });
    flushFrame(16);
    expect(roof.visible).toBe(true);
    expect(roof.castShadow).toBe(true);
    const length = Math.hypot(0.6, 0.5, 0.2);
    const direction = sunLight.position
      .clone()
      .sub(sunLight.target.position)
      .normalize();
    expect(direction.x).toBeCloseTo(0.6 / length, 4);
    expect(direction.y).toBeCloseTo(0.5 / length, 4);
    expect(direction.z).toBeCloseTo(0.2 / length, 4);
    const dayIntensity = sunLight.intensity;
    expect(dayIntensity).toBeGreaterThan(1.5);

    runtime.setRoofShadowEnabled(false);
    flushFrame(16);
    expect(roof.visible).toBe(false);
    expect(roof.castShadow).toBe(false);

    runtime.setRoofShadowEnabled(true);
    flushFrame(16);
    expect(roof.visible).toBe(true);
    expect(roof.castShadow).toBe(true);

    runtime.setSolarLighting({
      sunDirection: { x: 0.6, y: -0.2, z: 0.2 },
      elevationDeg: -10,
    });
    flushFrame(16);
    expect(sunLight.intensity).toBeLessThan(dayIntensity);
    expect(sunLight.intensity).toBeGreaterThan(0.1);
    expect(sunLight.position.y).toBeGreaterThan(sunLight.target.position.y);

    runtime.setLightingMode("studio");
    flushFrame(16);
    expect(roof.visible).toBe(false);
    expect(roof.castShadow).toBe(false);
    expect(sunLight.intensity).toBeCloseTo(studioIntensity, 5);
    expect(sunLight.position.distanceTo(studioPosition)).toBeLessThan(1e-3);
  });

  it("publishes live compass heading from camera yaw and topAzimuthDeg", () => {
    const container = setupDom();
    const headings: number[] = [];
    const runtime = createViewer3dRuntime({
      container: container as unknown as HTMLElement,
      onCompassHeadingChange: (angle) => headings.push(angle),
    });
    runtime.setStorey(groundStorey());
    flushFrame(600);
    expect(headings.length).toBeGreaterThan(0);
    expect(headings.at(-1) ?? Number.NaN).toBeCloseTo(45, 1);

    headings.length = 0;
    runtime.setSiteOrientation(90);
    flushFrame(16);
    expect(headings.length).toBeGreaterThan(0);
    expect(headings.at(-1) ?? Number.NaN).toBeCloseTo(315, 1);
  });
});
