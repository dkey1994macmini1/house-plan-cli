import {
  Color,
  Group,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  evaluateExteriorCutaway,
  exteriorCutawayStubHeightCm,
} from "./cutaway.js";
import { createDiorama, type Viewer3dTheme } from "./diorama.js";
import type { CutawayState, Storey3dScene } from "./model.js";

export type WallMode = "cutaway" | "section" | "full";

export type Viewer3dRuntimeOptions = Readonly<{
  container: HTMLElement;
  onZoomChange?: (zoomPercent: number) => void;
}>;

export type Viewer3dRuntime = Readonly<{
  setStorey: (storey: Storey3dScene) => void;
  setTheme: (theme: Viewer3dTheme) => void;
  setWallMode: (mode: WallMode) => void;
  rotateQuarterTurn: () => void;
  zoomBy: (factor: number) => void;
  resetView: () => void;
}>;

type CameraViewController = Readonly<{
  notifyZoom: (force: boolean) => void;
  resize: () => void;
  setHomeView: () => void;
  zoomBy: (factor: number) => void;
  resetView: () => void;
  handleResize: () => void;
}>;

const fallbackFramingRadiusCm = 400;
const fallbackFramingCenter = Object.freeze({ x: 0, y: 85, z: 0 });
const cameraFovDegrees = 45;
const defaultAzimuthDegrees = 45;
const defaultElevationDegrees = 58;
// Clamp camera tilt between overhead and a low angle above the floor so orbiting never flips.
const minPolarAngleRadians = 0.03;
const maxPolarAngleRadians = (84 * Math.PI) / 180;

const finitePositive = (value: number): boolean =>
  Number.isFinite(value) && value > 0;

const framingTargetOf = (storey: Storey3dScene | null): Vector3 => {
  const center = storey?.framing.center;
  if (
    center !== undefined &&
    Number.isFinite(center.x) &&
    Number.isFinite(center.y) &&
    Number.isFinite(center.z)
  ) {
    return new Vector3(center.x, center.y * 0.2, center.z);
  }
  return new Vector3(
    fallbackFramingCenter.x,
    fallbackFramingCenter.y,
    fallbackFramingCenter.z,
  );
};

const framingCorners = (
  framing: Storey3dScene["framing"],
): readonly Vector3[] => {
  const { min, max } = framing;
  return [min.x, max.x].flatMap((x) =>
    [min.y, max.y].flatMap((y) =>
      [min.z, max.z].map((z) => new Vector3(x, y, z)),
    ),
  );
};

const framingRadiusOf = (
  storey: Storey3dScene | null,
  target: Vector3,
): number => {
  const framing = storey?.framing;
  if (framing === undefined) return fallbackFramingRadiusCm;
  const corners = framingCorners(framing);
  const cornersFinite = corners.every(
    (corner) =>
      Number.isFinite(corner.x) &&
      Number.isFinite(corner.y) &&
      Number.isFinite(corner.z),
  );
  if (!cornersFinite) return fallbackFramingRadiusCm;
  const radius = Math.max(
    ...corners.map((corner) => corner.distanceTo(target)),
  );
  return finitePositive(radius) ? radius : fallbackFramingRadiusCm;
};

const defaultViewDirection = (): Vector3 => {
  const azimuth = (defaultAzimuthDegrees * Math.PI) / 180;
  const elevation = (defaultElevationDegrees * Math.PI) / 180;
  return new Vector3(
    Math.cos(elevation) * Math.cos(azimuth),
    Math.sin(elevation),
    Math.cos(elevation) * Math.sin(azimuth),
  );
};

const fitDistance = (radiusCm: number, aspect: number): number => {
  const verticalFov = (cameraFovDegrees * Math.PI) / 180;
  const safeAspect = finitePositive(aspect) ? aspect : 1;
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * safeAspect);
  const limitingFov = Math.min(verticalFov, horizontalFov);
  return (radiusCm / Math.sin(limitingFov / 2)) * 1.1;
};

const webGLContext = (
  canvas: HTMLCanvasElement,
): WebGL2RenderingContext | WebGLRenderingContext | null => {
  if (typeof canvas.getContext !== "function") return null;
  try {
    return canvas.getContext("webgl2", { antialias: true, alpha: false });
  } catch {
    return null;
  }
};

const createCanvas = (): HTMLCanvasElement => {
  const canvas = document.createElement("canvas");
  canvas.id = "viewer-3d-canvas";
  canvas.className = "viewer-3d-canvas";
  canvas.setAttribute("aria-label", "3D plan view");
  canvas.setAttribute("role", "img");
  return canvas;
};

const createRenderer = (
  canvas: HTMLCanvasElement,
  context: WebGL2RenderingContext | WebGLRenderingContext,
): WebGLRenderer => {
  const renderer = new WebGLRenderer({ canvas, context, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  // Three.js r188 folds soft filtering into PCFShadowMap.
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  return renderer;
};

const createSceneRig = (): Readonly<{
  scene: Scene;
  backgroundColor: Color;
  camera: PerspectiveCamera;
}> => {
  const scene = new Scene();
  const backgroundColor = new Color();
  scene.background = backgroundColor;
  const camera = new PerspectiveCamera(cameraFovDegrees, 1, 1, 100000);
  return { scene, backgroundColor, camera };
};

const createOrbitControls = (
  camera: PerspectiveCamera,
  canvas: HTMLCanvasElement,
): OrbitControls => {
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.rotateSpeed = 0.8;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.8;
  controls.screenSpacePanning = true;
  controls.minPolarAngle = minPolarAngleRadians;
  controls.maxPolarAngle = maxPolarAngleRadians;
  controls.target.set(
    fallbackFramingCenter.x,
    fallbackFramingCenter.y,
    fallbackFramingCenter.z,
  );
  return controls;
};

const ease = (progress: number): number => progress ** 2 * (3 - 2 * progress);

type Motion = Readonly<{ from: number; to: number; start: number }>;

const motionProgress = (
  motion: Motion,
  time: number,
  duration: number,
): number =>
  duration === 0
    ? 1
    : Math.max(0, Math.min(1, (time - motion.start) / duration));

const interpolate = (motion: Motion, progress: number): number =>
  motion.from + (motion.to - motion.from) * ease(progress);

const wallTransitionMs = 200;
const orbitTransitionMs = 480;
const sectionHeightCm = 120;

const createWallMotion = () => {
  const limits = new Map<string | null, Motion>();
  let previous: CutawayState | null = null;

  const aim = (
    storey: Storey3dScene,
    mode: WallMode,
    offset: Vector3,
    now: number,
    duration: number,
    immediate: boolean,
  ): void => {
    previous =
      mode === "cutaway"
        ? evaluateExteriorCutaway(storey.exteriorSegments, offset, previous)
        : null;
    const facing = new Set(previous?.cutSegmentIds);
    const fullHeight = storey.framing.max.y;
    const segmentIds = [null, ...storey.exteriorSegments.map(({ id }) => id)];
    for (const id of segmentIds) {
      const current = limits.get(id);
      const target =
        mode === "section"
          ? sectionHeightCm
          : id !== null && facing.has(id)
            ? exteriorCutawayStubHeightCm
            : fullHeight;
      if (!immediate && current?.to === target) continue;
      const from =
        immediate || !current
          ? target
          : interpolate(current, motionProgress(current, now, duration));
      limits.set(id, { from, to: target, start: now });
    }
  };

  const height = (id: string | null, now: number, duration: number): number => {
    const motion = limits.get(id) ?? limits.get(null);
    return motion
      ? interpolate(motion, motionProgress(motion, now, duration))
      : Infinity;
  };

  const moving = (now: number, duration: number): boolean =>
    [...limits.values()].some(
      (motion) =>
        motion.from !== motion.to && motionProgress(motion, now, duration) < 1,
    );

  const reset = (): void => {
    previous = null;
    limits.clear();
  };

  return { aim, height, moving, reset };
};

const resizeDimension = (canvasSize: number, containerSize: number): number =>
  Math.max(1, Math.floor(canvasSize || containerSize || 0));

const createCameraViewController = (
  canvas: HTMLCanvasElement,
  container: HTMLElement,
  renderer: WebGLRenderer,
  camera: PerspectiveCamera,
  controls: OrbitControls,
  getStorey: () => Storey3dScene | null,
  onZoomChange: ((zoomPercent: number) => void) | undefined,
  renderFrame: () => void,
): CameraViewController => {
  let homeDistance = 1000;
  let lastZoomPercent = 100;

  const resize = (): void => {
    const width = resizeDimension(canvas.clientWidth, container.clientWidth);
    const height = resizeDimension(canvas.clientHeight, container.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };

  const currentDistance = (): number =>
    camera.position.distanceTo(controls.target);

  const notifyZoom = (force: boolean): void => {
    const distance = currentDistance();
    if (!Number.isFinite(distance) || distance <= 0) return;
    const percent = Math.max(1, Math.round((homeDistance / distance) * 100));
    if (!force && percent === lastZoomPercent) return;
    lastZoomPercent = percent;
    if (onZoomChange) onZoomChange(percent);
  };

  const setHomeView = (): void => {
    resize();
    const storey = getStorey();
    const target = framingTargetOf(storey);
    const radius = framingRadiusOf(storey, target);
    const distance = fitDistance(radius, camera.aspect);
    homeDistance = distance;
    controls.minDistance = Math.max(20, radius * 0.15);
    controls.maxDistance = Math.max(500, radius * 12);
    camera.position
      .copy(target)
      .add(defaultViewDirection().multiplyScalar(distance));
    controls.target.copy(target);
    controls.update();
    renderFrame();
    notifyZoom(true);
  };

  const zoomBy = (factor: number): void => {
    if (!finitePositive(factor)) return;
    const offset = camera.position.clone().sub(controls.target);
    const distance = offset.length();
    if (!finitePositive(distance)) return;
    const nextDistance = Math.min(
      controls.maxDistance,
      Math.max(controls.minDistance, distance * factor),
    );
    if (Math.abs(nextDistance - distance) < 0.001) return;
    offset.multiplyScalar(nextDistance / distance);
    camera.position.copy(controls.target).add(offset);
    controls.update();
    renderFrame();
    notifyZoom(true);
  };

  const resetView = (): void => {
    setHomeView();
  };

  const handleResize = (): void => {
    resize();
    const storey = getStorey();
    const target = framingTargetOf(storey);
    const radius = framingRadiusOf(storey, target);
    homeDistance = fitDistance(radius, camera.aspect);
    renderFrame();
    notifyZoom(true);
  };

  return { notifyZoom, resize, setHomeView, zoomBy, resetView, handleResize };
};

const clampAboveFloor = (
  camera: PerspectiveCamera,
  controls: OrbitControls,
): void => {
  if (controls.target.y < 0) controls.target.y = 0;
  if (camera.position.y < 1) camera.position.y = 1;
};

export const createViewer3dRuntime = (
  options: Viewer3dRuntimeOptions,
): Viewer3dRuntime => {
  const container = options.container;
  const canvas = createCanvas();
  const context = webGLContext(canvas);
  if (!context) throw new Error("WebGL is unavailable in this browser.");
  container.appendChild(canvas);

  const renderer = createRenderer(canvas, context);
  const { scene, backgroundColor, camera } = createSceneRig();
  const storeyGroup = new Group();
  scene.add(storeyGroup);
  const diorama = createDiorama(scene, storeyGroup, backgroundColor);
  const controls = createOrbitControls(camera, canvas);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const wallMotion = createWallMotion();
  const up = new Vector3(0, 1, 0);
  const offset = new Vector3();
  let currentStorey: Storey3dScene | null = null;
  let wallMode: WallMode = "cutaway";
  let orbit: Motion | null = null;
  let orbitAngle = 0;
  let framePending = false;
  let wallsNeedUpdate = false;

  const durationFor = (duration: number): number =>
    reducedMotion.matches ? 0 : duration;

  const refreshWallTargets = (now: number, immediate = false): void => {
    if (!currentStorey) return;
    offset.copy(camera.position).sub(controls.target);
    wallMotion.aim(
      currentStorey,
      wallMode,
      offset,
      now,
      durationFor(wallTransitionMs),
      immediate,
    );
    diorama.orientLabels(offset.z);
    wallsNeedUpdate = true;
  };

  const advanceOrbit = (time: number): void => {
    if (!orbit) return;
    const progress = motionProgress(
      orbit,
      time,
      durationFor(orbitTransitionMs),
    );
    const angle = interpolate(orbit, progress);
    offset
      .copy(camera.position)
      .sub(controls.target)
      .applyAxisAngle(up, angle - orbitAngle);
    orbitAngle = angle;
    camera.position.copy(controls.target).add(offset);
    controls.update();
    if (progress === 1) orbit = null;
  };

  const renderFrame = (time: number): void => {
    advanceOrbit(time);
    const duration = durationFor(wallTransitionMs);
    if (wallsNeedUpdate) {
      diorama.setWallHeights((id) => wallMotion.height(id, time, duration));
      renderer.shadowMap.needsUpdate = true;
      wallsNeedUpdate = wallMotion.moving(time, duration);
    }
    renderer.render(scene, camera);
    framePending = false;
    if (wallsNeedUpdate || orbit) requestFrame();
  };

  const requestFrame = (): void => {
    if (framePending) return;
    framePending = true;
    window.requestAnimationFrame(renderFrame);
  };

  const cameraView = createCameraViewController(
    canvas,
    container,
    renderer,
    camera,
    controls,
    () => currentStorey,
    options.onZoomChange,
    requestFrame,
  );
  controls.addEventListener("change", () => {
    clampAboveFloor(camera, controls);
    refreshWallTargets(performance.now());
    requestFrame();
    cameraView.notifyZoom(false);
  });
  controls.addEventListener("start", () => {
    orbit = null;
  });

  const setStorey = (storey: Storey3dScene): void => {
    orbit = null;
    currentStorey = storey;
    wallMotion.reset();
    diorama.rebuild(storey);
    cameraView.setHomeView();
    refreshWallTargets(performance.now(), true);
    requestFrame();
  };

  const setWallMode = (mode: WallMode): void => {
    if (wallMode === mode) return;
    wallMode = mode;
    refreshWallTargets(performance.now());
    requestFrame();
  };

  const rotateQuarterTurn = (): void => {
    const remaining = orbit ? orbit.to - orbitAngle : 0;
    orbitAngle = 0;
    orbit = { from: 0, to: remaining - Math.PI / 2, start: performance.now() };
    requestFrame();
  };

  window.addEventListener("resize", cameraView.handleResize);
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => cameraView.handleResize());
    observer.observe(container);
  }
  cameraView.resize();

  return {
    setStorey,
    setWallMode,
    rotateQuarterTurn,
    setTheme(theme) {
      diorama.setTheme(theme);
      requestFrame();
    },
    zoomBy: cameraView.zoomBy,
    resetView() {
      orbit = null;
      cameraView.resetView();
    },
  };
};
