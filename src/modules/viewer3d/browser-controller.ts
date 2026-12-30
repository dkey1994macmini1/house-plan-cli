import {
  Color,
  Euler,
  Group,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  evaluateExteriorCutaway,
  exteriorCutawayStubHeightCm,
} from "./cutaway.js";
import {
  createDiorama,
  type DioramaLightingMode,
  type Viewer3dTheme,
} from "./diorama.js";
import {
  defaultPersonPosition,
  type FirstPersonPose,
  FirstPersonWalker,
  FirstPersonWallModeMemory,
  firstPersonCameraFovDegrees,
  firstPersonEyeHeightCm,
  firstPersonGlidePoint,
  firstPersonLookSensitivity,
  floorPointFromRay,
  interiorFloorPoint,
  isFirstPersonWalkKey,
  lookYawToward,
  pointLiesOnStoreyFloor,
  walkInputFromKeys,
} from "./first-person.js";
import {
  createFirstPersonOverlay,
  type FirstPersonOverlay,
} from "./first-person-overlay.js";
import type {
  CutawayState,
  HorizontalPoint,
  Storey3dScene,
  Vec3,
  WallMode,
} from "./model.js";
import { defaultOpeningStyle, type OpeningStyle } from "./opening-styles.js";

export { normalizeOpeningStyle } from "./opening-styles.js";
export {
  computeSolarDaySummary,
  computeSolarPosition,
  isValidSolarDate,
  resolveTimezoneOffsetMinutes,
  solarDirectionVector3,
} from "./solar.js";

export type { OpeningStyle, WallMode };

export type Viewer3dRuntimeOptions = Readonly<{
  container: HTMLElement;
  onZoomChange?: (zoomPercent: number) => void;
  onFirstPersonChange?: (active: boolean, wallMode: WallMode) => void;
  onCompassHeadingChange?: (northRotationDeg: number) => void;
}>;

export type Viewer3dRuntime = Readonly<{
  setStorey: (storey: Storey3dScene) => void;
  setTheme: (theme: Viewer3dTheme) => void;
  setWallMode: (mode: WallMode) => void;
  rotateQuarterTurn: () => void;
  zoomBy: (factor: number) => void;
  resetView: () => void;
  enterFirstPerson: (point?: HorizontalPoint) => void;
  enterFirstPersonAtScreen: (clientX: number, clientY: number) => boolean;
  previewFirstPersonDropAtScreen: (clientX: number, clientY: number) => boolean;
  clearFirstPersonDropPreview: () => void;
  exitFirstPerson: () => void;
  isFirstPerson: () => boolean;
  setOpeningsClosed: (closed: boolean) => void;
  areOpeningsClosed: () => boolean;
  setOpeningStyle: (style: OpeningStyle) => void;
  currentOpeningStyle: () => OpeningStyle;
  setLightingMode: (mode: DioramaLightingMode) => void;
  setSolarLighting: (input: {
    readonly sunDirection: Vec3;
    readonly elevationDeg: number;
  }) => void;
  setRoofShadowEnabled: (enabled: boolean) => void;
  setSiteOrientation: (topAzimuthDeg: number) => void;
}>;

type CameraViewController = Readonly<{
  notifyZoom: (force: boolean) => void;
  resize: () => void;
  setHomeView: (render?: boolean) => void;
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

type OrbitViewState = Readonly<{
  position: Vector3;
  quaternion: Quaternion;
  target: Vector3;
}>;

type CameraTransition = Readonly<{
  kind: "enter" | "exit";
  start: number;
  duration: number;
  fromPosition: Vector3;
  toPosition: Vector3;
  fromQuaternion: Quaternion;
  toQuaternion: Quaternion;
  fromFov: number;
  toFov: number;
}>;

type PersonGlide = Readonly<{
  from: HorizontalPoint;
  to: HorizontalPoint;
  start: number;
  duration: number;
}>;

type LookDrag = {
  pointerId: number | null;
  lastX: number;
  lastY: number;
  startX: number;
  startY: number;
  moved: boolean;
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const linearProgress = (
  start: number,
  duration: number,
  time: number,
): number =>
  duration === 0 ? 1 : Math.max(0, Math.min(1, (time - start) / duration));

const firstPersonQuaternionFor = (pose: FirstPersonPose): Quaternion =>
  new Quaternion().setFromEuler(new Euler(pose.pitch, pose.yaw, 0, "YXZ"));

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!target) return false;
  const element = target as { tagName?: string; isContentEditable?: boolean };
  const tag =
    typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    element.isContentEditable === true
  );
};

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
const personGlideMs = 420;
const openingsTransitionMs = 320;
const lookClickSlopPx = 6;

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
  isFirstPersonView: () => boolean,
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
    if (isFirstPersonView()) return;
    const distance = currentDistance();
    if (!Number.isFinite(distance) || distance <= 0) return;
    const percent = Math.max(1, Math.round((homeDistance / distance) * 100));
    if (!force && percent === lastZoomPercent) return;
    lastZoomPercent = percent;
    if (onZoomChange) onZoomChange(percent);
  };

  const setHomeView = (render = true): void => {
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
    if (!render) return;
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
  const raycaster = new Raycaster();
  const pointerNdc = new Vector2();
  let currentStorey: Storey3dScene | null = null;
  let wallMode: WallMode = "cutaway";
  let orbit: Motion | null = null;
  let orbitAngle = 0;
  let framePending = false;
  let wallsNeedUpdate = false;
  let firstPerson = false;
  let walker: FirstPersonWalker | null = null;
  let walkerOverlay: FirstPersonOverlay | null = null;
  let firstPersonTransition: CameraTransition | null = null;
  let personGlide: PersonGlide | null = null;
  let orbitView: OrbitViewState | null = null;
  let lastFirstPersonFrame = 0;
  let lookDrag: LookDrag | null = null;
  let dropPreviewShown = false;
  let openingsClosed = false;
  let openingStyle: OpeningStyle = defaultOpeningStyle;
  let refreshOrbitZoomReadout = (): void => {};
  let topAzimuthDeg = 0;
  let lastCompassHeadingDeg = Number.NaN;
  const compassForward = new Vector3();
  const compassRight = new Vector3();
  const walkerWallModes = new FirstPersonWallModeMemory();
  const pressedWalkKeys = new Set<string>();

  const isFirstPersonView = (): boolean =>
    firstPerson || firstPersonTransition !== null;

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

  const captureOrbitView = (): OrbitViewState => ({
    position: camera.position.clone(),
    quaternion: camera.quaternion.clone(),
    target: controls.target.clone(),
  });

  const abandonPendingTransition = (): void => {
    if (!firstPersonTransition) return;
    firstPersonTransition = null;
    personGlide = null;
    lookDrag = null;
    pressedWalkKeys.clear();
    camera.fov = cameraFovDegrees;
    camera.updateProjectionMatrix();
    controls.enabled = true;
  };

  const applyFirstPersonPose = (): void => {
    if (!walker) return;
    const pose = walker.pose;
    camera.position.set(pose.x, firstPersonEyeHeightCm, pose.z);
    camera.rotation.set(pose.pitch, pose.yaw, 0, "YXZ");
    if (camera.fov !== firstPersonCameraFovDegrees) {
      camera.fov = firstPersonCameraFovDegrees;
      camera.updateProjectionMatrix();
    }
    walkerOverlay?.updatePose(pose);
  };

  const finishExitTransition = (time: number): void => {
    if (orbitView) {
      camera.position.copy(orbitView.position);
      camera.quaternion.copy(orbitView.quaternion);
      controls.target.copy(orbitView.target);
    }
    camera.fov = cameraFovDegrees;
    camera.updateProjectionMatrix();
    controls.enabled = true;
    controls.update();
    refreshWallTargets(time);
    lastFirstPersonFrame = 0;
    refreshOrbitZoomReadout();
  };

  const advanceFirstPerson = (time: number): boolean => {
    if (firstPersonTransition) {
      const transition = firstPersonTransition;
      const progress = linearProgress(
        transition.start,
        transition.duration,
        time,
      );
      const eased = ease(progress);
      camera.position.lerpVectors(
        transition.fromPosition,
        transition.toPosition,
        eased,
      );
      camera.quaternion.slerpQuaternions(
        transition.fromQuaternion,
        transition.toQuaternion,
        eased,
      );
      const fov =
        transition.fromFov + (transition.toFov - transition.fromFov) * eased;
      if (Math.abs(camera.fov - fov) > 0.0001) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      if (progress >= 1) {
        firstPersonTransition = null;
        if (transition.kind === "enter") {
          applyFirstPersonPose();
          lastFirstPersonFrame = time;
        } else {
          finishExitTransition(time);
        }
      }
      return true;
    }
    if (!firstPerson || !walker) return false;
    const deltaSeconds =
      lastFirstPersonFrame > 0
        ? Math.min(0.1, Math.max(0, (time - lastFirstPersonFrame) / 1000))
        : 0;
    lastFirstPersonFrame = time;
    let moving = false;
    if (personGlide) {
      const glide = personGlide;
      const progress = linearProgress(glide.start, glide.duration, time);
      const eased = ease(progress);
      walker.moveTo(
        currentStorey
          ? firstPersonGlidePoint(glide.from, glide.to, eased, currentStorey)
          : {
              x: glide.from.x + (glide.to.x - glide.from.x) * eased,
              z: glide.from.z + (glide.to.z - glide.from.z) * eased,
            },
      );
      if (progress >= 1) personGlide = null;
      else moving = true;
    }
    if (!personGlide) {
      const input = walkInputFromKeys(pressedWalkKeys);
      if (input.forward !== 0 || input.strafe !== 0) {
        walker.walk(input, deltaSeconds);
        if (currentStorey) {
          walker.moveTo(interiorFloorPoint(currentStorey, walker.position));
        }
        moving = true;
      }
    }
    applyFirstPersonPose();
    if (!moving) lastFirstPersonFrame = 0;
    return moving;
  };

  const updateCompassHeading = (): void => {
    if (!options.onCompassHeadingChange) return;
    camera.getWorldDirection(compassForward);
    compassForward.y = 0;
    if (compassForward.lengthSq() < 1e-6) return;
    compassForward.normalize();
    compassRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    compassRight.y = 0;
    if (compassRight.lengthSq() < 1e-6) {
      compassRight.set(-compassForward.z, 0, compassForward.x);
    }
    compassRight.normalize();
    const topRadians = (topAzimuthDeg * Math.PI) / 180;
    const northX = -Math.sin(topRadians);
    const northZ = -Math.cos(topRadians);
    const rightDot = northX * compassRight.x + northZ * compassRight.z;
    const upDot = northX * compassForward.x + northZ * compassForward.z;
    if (Math.abs(rightDot) < 1e-9 && Math.abs(upDot) < 1e-9) return;
    let angle = (Math.atan2(rightDot, upDot) * 180) / Math.PI;
    angle = ((angle % 360) + 360) % 360;
    if (
      !Number.isFinite(lastCompassHeadingDeg) ||
      Math.abs(angle - lastCompassHeadingDeg) > 0.1
    ) {
      lastCompassHeadingDeg = angle;
      options.onCompassHeadingChange?.(angle);
    }
  };

  const renderFrame = (time?: number): void => {
    const now =
      typeof time === "number" && Number.isFinite(time)
        ? time
        : performance.now();
    advanceOrbit(now);
    const firstPersonAnimating = advanceFirstPerson(now);
    const openings = diorama.advanceOpenings(now);
    const duration = durationFor(wallTransitionMs);
    const wallsChanged = wallsNeedUpdate;
    if (wallsChanged) {
      diorama.setWallHeights((id) => wallMotion.height(id, now, duration));
      wallsNeedUpdate = wallMotion.moving(now, duration);
    }
    if (wallsChanged || openings.changed) renderer.shadowMap.needsUpdate = true;
    updateCompassHeading();
    renderer.render(scene, camera);
    framePending = false;
    if (wallsNeedUpdate || orbit || firstPersonAnimating || openings.animating)
      requestFrame();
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
    isFirstPersonView,
    options.onZoomChange,
    requestFrame,
  );
  refreshOrbitZoomReadout = (): void => {
    cameraView.notifyZoom(true);
  };
  controls.addEventListener("change", () => {
    clampAboveFloor(camera, controls);
    refreshWallTargets(performance.now());
    requestFrame();
    cameraView.notifyZoom(false);
  });
  controls.addEventListener("start", () => {
    orbit = null;
  });

  const ensureOverlay = (): FirstPersonOverlay => {
    if (walkerOverlay) return walkerOverlay;
    walkerOverlay = createFirstPersonOverlay({
      container,
      onPositionChange(point) {
        if (!firstPerson || !walker || !currentStorey) return;
        walker.moveTo(interiorFloorPoint(currentStorey, point));
        personGlide = null;
        const pose = walker.pose;
        if (firstPersonTransition?.kind === "enter") {
          firstPersonTransition = {
            ...firstPersonTransition,
            toPosition: new Vector3(pose.x, firstPersonEyeHeightCm, pose.z),
            toQuaternion: firstPersonQuaternionFor(pose),
          };
          walkerOverlay?.updatePose(pose);
        } else {
          applyFirstPersonPose();
        }
        requestFrame();
      },
      onExit() {
        exitFirstPerson();
      },
    });
    return walkerOverlay;
  };

  const floorPointAtScreen = (
    clientX: number,
    clientY: number,
  ): HorizontalPoint | null => {
    if (!currentStorey) return null;
    if (!isFiniteNumber(clientX) || !isFiniteNumber(clientY)) return null;
    const rect =
      typeof canvas.getBoundingClientRect === "function"
        ? canvas.getBoundingClientRect()
        : null;
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    const right = rect.left + rect.width;
    const bottom = rect.top + rect.height;
    if (
      clientX < rect.left ||
      clientX > right ||
      clientY < rect.top ||
      clientY > bottom
    )
      return null;
    pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointerNdc, camera);
    const point = floorPointFromRay(
      raycaster.ray.origin,
      raycaster.ray.direction,
      0,
    );
    if (!point || !pointLiesOnStoreyFloor(currentStorey, point)) return null;
    return point;
  };

  const hideDropPreview = (): void => {
    if (!dropPreviewShown) return;
    dropPreviewShown = false;
    diorama.setDropPreview(null);
    requestFrame();
  };

  const previewFirstPersonDropAtScreen = (
    clientX: number,
    clientY: number,
  ): boolean => {
    if (isFirstPersonView() || !currentStorey) {
      hideDropPreview();
      return false;
    }
    const point = floorPointAtScreen(clientX, clientY);
    if (!point) {
      hideDropPreview();
      return false;
    }
    dropPreviewShown = true;
    diorama.setDropPreview(point);
    requestFrame();
    return true;
  };

  const clearFirstPersonDropPreview = (): void => {
    hideDropPreview();
  };

  function enterFirstPerson(point?: HorizontalPoint): void {
    if (firstPerson || !currentStorey) return;
    hideDropPreview();
    const storey = currentStorey;
    const placement = interiorFloorPoint(
      storey,
      point ?? defaultPersonPosition(storey),
    );
    const exitInProgress = firstPersonTransition?.kind === "exit";
    if (!exitInProgress || orbitView === null) {
      orbitView = captureOrbitView();
    }
    firstPerson = true;
    controls.enabled = false;
    orbit = null;
    personGlide = null;
    lookDrag = null;
    pressedWalkKeys.clear();
    walker = FirstPersonWalker.at(
      placement,
      lookYawToward(placement, {
        x: storey.framing.center.x,
        z: storey.framing.center.z,
      }),
    );
    const forcedWallMode = walkerWallModes.enter(wallMode);
    if (wallMode !== forcedWallMode) {
      wallMode = forcedWallMode;
      refreshWallTargets(performance.now());
    }
    const overlay = ensureOverlay();
    overlay.show(storey, walker.pose);
    const pose = walker.pose;
    firstPersonTransition = {
      kind: "enter",
      start: performance.now(),
      duration: durationFor(orbitTransitionMs),
      fromPosition: camera.position.clone(),
      toPosition: new Vector3(pose.x, firstPersonEyeHeightCm, pose.z),
      fromQuaternion: camera.quaternion.clone(),
      toQuaternion: firstPersonQuaternionFor(pose),
      fromFov: camera.fov,
      toFov: firstPersonCameraFovDegrees,
    };
    requestFrame();
    options.onFirstPersonChange?.(true, wallMode);
  }

  function exitFirstPerson(): void {
    if (!firstPerson) return;
    firstPerson = false;
    pressedWalkKeys.clear();
    personGlide = null;
    lookDrag = null;
    const restoredWallMode = walkerWallModes.exit();
    if (wallMode !== restoredWallMode) {
      wallMode = restoredWallMode;
      refreshWallTargets(performance.now());
    }
    walkerOverlay?.hide();
    const targetView = orbitView ?? captureOrbitView();
    firstPersonTransition = {
      kind: "exit",
      start: performance.now(),
      duration: durationFor(orbitTransitionMs),
      fromPosition: camera.position.clone(),
      toPosition: targetView.position.clone(),
      fromQuaternion: camera.quaternion.clone(),
      toQuaternion: targetView.quaternion.clone(),
      fromFov: camera.fov,
      toFov: cameraFovDegrees,
    };
    requestFrame();
    options.onFirstPersonChange?.(false, wallMode);
  }

  const enterFirstPersonAtScreen = (
    clientX: number,
    clientY: number,
  ): boolean => {
    if (firstPerson) return false;
    const point = floorPointAtScreen(clientX, clientY);
    if (!point) return false;
    enterFirstPerson(point);
    return true;
  };

  const setStorey = (storey: Storey3dScene): void => {
    orbit = null;
    dropPreviewShown = false;
    diorama.setDropPreview(null);
    currentStorey = storey;
    wallMotion.reset();
    diorama.rebuild(storey);
    if (firstPerson) {
      cameraView.setHomeView(false);
      orbitView = captureOrbitView();
      const placement = defaultPersonPosition(storey);
      walker = FirstPersonWalker.at(
        placement,
        lookYawToward(placement, {
          x: storey.framing.center.x,
          z: storey.framing.center.z,
        }),
      );
      firstPersonTransition = null;
      personGlide = null;
      lookDrag = null;
      pressedWalkKeys.clear();
      ensureOverlay().show(storey, walker.pose);
      applyFirstPersonPose();
      lastFirstPersonFrame = 0;
      refreshWallTargets(performance.now(), true);
      requestFrame();
      return;
    }
    if (firstPersonTransition) {
      abandonPendingTransition();
    }
    orbitView = null;
    cameraView.setHomeView();
    refreshWallTargets(performance.now(), true);
    requestFrame();
  };

  const setWallMode = (mode: WallMode): void => {
    if (firstPerson) return;
    if (wallMode === mode) return;
    wallMode = mode;
    refreshWallTargets(performance.now());
    requestFrame();
  };

  const rotateQuarterTurn = (): void => {
    if (firstPerson || firstPersonTransition) return;
    const remaining = orbit ? orbit.to - orbitAngle : 0;
    orbitAngle = 0;
    orbit = { from: 0, to: remaining - Math.PI / 2, start: performance.now() };
    requestFrame();
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (!firstPerson || firstPersonTransition || !walker) return;
    const pointerEvent = event as PointerEvent;
    if (typeof pointerEvent.button === "number" && pointerEvent.button !== 0)
      return;
    const clientX = isFiniteNumber(pointerEvent.clientX)
      ? pointerEvent.clientX
      : 0;
    const clientY = isFiniteNumber(pointerEvent.clientY)
      ? pointerEvent.clientY
      : 0;
    lookDrag = {
      pointerId: isFiniteNumber(pointerEvent.pointerId)
        ? pointerEvent.pointerId
        : null,
      lastX: clientX,
      lastY: clientY,
      startX: clientX,
      startY: clientY,
      moved: false,
    };
    personGlide = null;
    if (
      lookDrag.pointerId !== null &&
      typeof canvas.setPointerCapture === "function"
    ) {
      try {
        canvas.setPointerCapture(lookDrag.pointerId);
      } catch {
        // Pointer capture is an optional browser enhancement.
      }
    }
    if (typeof pointerEvent.preventDefault === "function")
      pointerEvent.preventDefault();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!firstPerson || !walker || !lookDrag) return;
    const pointerEvent = event as PointerEvent;
    if (
      lookDrag.pointerId !== null &&
      isFiniteNumber(pointerEvent.pointerId) &&
      pointerEvent.pointerId !== lookDrag.pointerId
    )
      return;
    const clientX = isFiniteNumber(pointerEvent.clientX)
      ? pointerEvent.clientX
      : lookDrag.lastX;
    const clientY = isFiniteNumber(pointerEvent.clientY)
      ? pointerEvent.clientY
      : lookDrag.lastY;
    const deltaX = clientX - lookDrag.lastX;
    const deltaY = clientY - lookDrag.lastY;
    lookDrag.lastX = clientX;
    lookDrag.lastY = clientY;
    if (
      Math.hypot(clientX - lookDrag.startX, clientY - lookDrag.startY) >
      lookClickSlopPx
    ) {
      lookDrag.moved = true;
    }
    walker.lookBy(
      -deltaX * firstPersonLookSensitivity,
      -deltaY * firstPersonLookSensitivity,
    );
    applyFirstPersonPose();
    requestFrame();
  });

  const endLookDrag = (event: Event, allowFloorClick: boolean): void => {
    if (!lookDrag) return;
    const pointerEvent = event as PointerEvent;
    if (
      lookDrag.pointerId !== null &&
      isFiniteNumber(pointerEvent.pointerId) &&
      pointerEvent.pointerId !== lookDrag.pointerId
    )
      return;
    const drag = lookDrag;
    lookDrag = null;
    if (
      drag.pointerId !== null &&
      typeof canvas.releasePointerCapture === "function"
    ) {
      try {
        canvas.releasePointerCapture(drag.pointerId);
      } catch {
        // Pointer capture may already be released.
      }
    }
    if (!allowFloorClick || drag.moved || !walker) return;
    const clientX = isFiniteNumber(pointerEvent.clientX)
      ? pointerEvent.clientX
      : drag.lastX;
    const clientY = isFiniteNumber(pointerEvent.clientY)
      ? pointerEvent.clientY
      : drag.lastY;
    const point = floorPointAtScreen(clientX, clientY);
    if (!point) return;
    personGlide = {
      from: walker.position,
      to: point,
      start: performance.now(),
      duration: durationFor(personGlideMs),
    };
    requestFrame();
  };
  canvas.addEventListener("pointerup", (event) => endLookDrag(event, true));
  canvas.addEventListener("pointercancel", (event) =>
    endLookDrag(event, false),
  );

  window.addEventListener("keydown", (event) => {
    if (!firstPerson) return;
    const keyboardEvent = event as KeyboardEvent;
    if (isEditableTarget(keyboardEvent.target)) return;
    if (keyboardEvent.key === "Escape" || keyboardEvent.code === "Escape") {
      if (typeof keyboardEvent.preventDefault === "function")
        keyboardEvent.preventDefault();
      exitFirstPerson();
      return;
    }
    if (!isFirstPersonWalkKey(keyboardEvent.code)) return;
    if (typeof keyboardEvent.preventDefault === "function")
      keyboardEvent.preventDefault();
    if (pressedWalkKeys.has(keyboardEvent.code)) return;
    pressedWalkKeys.add(keyboardEvent.code);
    personGlide = null;
    if (!firstPersonTransition) requestFrame();
  });
  window.addEventListener("keyup", (event) => {
    const keyboardEvent = event as KeyboardEvent;
    if (!isFirstPersonWalkKey(keyboardEvent.code)) return;
    if (pressedWalkKeys.delete(keyboardEvent.code) && firstPerson) {
      requestFrame();
    }
  });
  window.addEventListener("blur", () => {
    pressedWalkKeys.clear();
  });

  window.addEventListener("resize", cameraView.handleResize);
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => cameraView.handleResize());
    observer.observe(container);
  }
  cameraView.resize();

  const setOpeningsClosed = (closed: boolean): void => {
    openingsClosed = closed;
    diorama.setOpeningsClosed(
      closed,
      performance.now(),
      durationFor(openingsTransitionMs),
    );
    requestFrame();
  };

  const setOpeningStyle = (style: OpeningStyle): void => {
    if (style === openingStyle) return;
    openingStyle = style;
    diorama.setOpeningStyle(style);
    renderer.shadowMap.needsUpdate = true;
    requestFrame();
  };

  return {
    setStorey,
    setWallMode,
    rotateQuarterTurn,
    enterFirstPerson,
    enterFirstPersonAtScreen,
    previewFirstPersonDropAtScreen,
    clearFirstPersonDropPreview,
    exitFirstPerson,
    isFirstPerson: () => firstPerson,
    setOpeningsClosed,
    areOpeningsClosed: () => openingsClosed,
    setOpeningStyle,
    currentOpeningStyle: () => openingStyle,
    setLightingMode(mode) {
      diorama.setLightingMode(mode);
      renderer.shadowMap.needsUpdate = true;
      requestFrame();
    },
    setSolarLighting(input) {
      diorama.setSolarLighting(input);
      renderer.shadowMap.needsUpdate = true;
      requestFrame();
    },
    setRoofShadowEnabled(enabled) {
      diorama.setRoofShadowEnabled(enabled);
      renderer.shadowMap.needsUpdate = true;
      requestFrame();
    },
    setSiteOrientation(degrees) {
      if (!Number.isFinite(degrees)) return;
      topAzimuthDeg = degrees;
      lastCompassHeadingDeg = Number.NaN;
      requestFrame();
    },
    setTheme(theme) {
      diorama.setTheme(theme);
      requestFrame();
    },
    zoomBy(factor) {
      if (firstPerson || firstPersonTransition) return;
      cameraView.zoomBy(factor);
    },
    resetView() {
      if (firstPerson || firstPersonTransition) return;
      orbit = null;
      cameraView.resetView();
    },
  };
};
