import {
  BoxGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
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
import type {
  AxisAlignedBox3d,
  CutawayState,
  Door3d,
  FloorRectangle3d,
  Storey3dScene,
  WallPiece3d,
  Window3d,
} from "./model.js";

export type Viewer3dTheme = "light" | "dark";

export type Viewer3dRuntimeOptions = Readonly<{
  container: HTMLElement;
  onZoomChange?: (zoomPercent: number) => void;
}>;

export type Viewer3dRuntime = Readonly<{
  setStorey: (storey: Storey3dScene) => void;
  setTheme: (theme: Viewer3dTheme) => void;
  setCutaway: (enabled: boolean) => void;
  zoomBy: (factor: number) => void;
  resetView: () => void;
}>;

type Viewer3dPalette = Readonly<{
  background: number;
  floor: number;
  exteriorWall: number;
  interiorWall: number;
  door: number;
  windowFrame: number;
  glass: number;
  glassOpacity: number;
  skyLight: number;
  groundLight: number;
  directionalLight: number;
}>;

const palettes: Readonly<Record<Viewer3dTheme, Viewer3dPalette>> = {
  light: {
    background: 0xf7f5f2,
    floor: 0xe8e2d8,
    exteriorWall: 0xf5f2ec,
    interiorWall: 0xe6e1d8,
    door: 0xb07a4b,
    windowFrame: 0x4b5560,
    glass: 0x8fb8d8,
    glassOpacity: 0.42,
    skyLight: 0xffffff,
    groundLight: 0xcfc8bd,
    directionalLight: 0xffffff,
  },
  dark: {
    background: 0x1b1d21,
    floor: 0x2b3038,
    exteriorWall: 0x545b66,
    interiorWall: 0x3c4148,
    door: 0x989c9f,
    windowFrame: 0x4c5055,
    glass: 0x7c9dac,
    glassOpacity: 0.5,
    skyLight: 0xdfe3ea,
    groundLight: 0x24262b,
    directionalLight: 0xd8dce4,
  },
};

type CuttableMesh = {
  segmentId: string;
  mesh: Mesh;
  xSize: number;
  zSize: number;
  centerX: number;
  centerZ: number;
  yMin: number;
  yMax: number;
};

type Viewer3dMaterials = Readonly<{
  floor: MeshStandardMaterial;
  exteriorWall: MeshStandardMaterial;
  interiorWall: MeshStandardMaterial;
  door: MeshStandardMaterial;
  windowFrame: MeshStandardMaterial;
  glass: MeshStandardMaterial;
}>;

type Viewer3dLighting = Readonly<{
  hemisphere: HemisphereLight;
  directional: DirectionalLight;
}>;

type StoreyGeometry = Readonly<{
  rebuild: (storey: Storey3dScene) => void;
  cutEntries: () => readonly CuttableMesh[];
}>;

type CutawayController = Readonly<{
  setEnabled: (enabled: boolean) => void;
  update: () => void;
  resetForStorey: () => void;
}>;

type CameraViewController = Readonly<{
  notifyZoom: (force: boolean) => void;
  resize: () => void;
  setHomeView: () => void;
  zoomBy: (factor: number) => void;
  resetView: () => void;
  handleResize: () => void;
}>;

const floorSlabThicknessCm = 4;
const fallbackFramingRadiusCm = 400;
const fallbackFramingCenter = Object.freeze({ x: 0, y: 135, z: 0 });
const cameraFovDegrees = 45;
const defaultAzimuthDegrees = 45;
const defaultElevationDegrees = 38;
// Clamp camera tilt between overhead and a low angle above the floor so orbiting never flips.
const minPolarAngleRadians = 0.03;
const maxPolarAngleRadians = (84 * Math.PI) / 180;

const finitePositive = (value: number): boolean =>
  Number.isFinite(value) && value > 0;

const framingRadiusOf = (storey: Storey3dScene | null): number => {
  const radius = storey?.framing.radiusCm;
  return radius !== undefined && finitePositive(radius)
    ? radius
    : fallbackFramingRadiusCm;
};

const framingCenterOf = (storey: Storey3dScene | null): Vector3 => {
  const center = storey?.framing.center;
  if (
    center !== undefined &&
    Number.isFinite(center.x) &&
    Number.isFinite(center.y) &&
    Number.isFinite(center.z)
  ) {
    return new Vector3(center.x, center.y, center.z);
  }
  return new Vector3(
    fallbackFramingCenter.x,
    fallbackFramingCenter.y,
    fallbackFramingCenter.z,
  );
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
  return (radiusCm / Math.sin(limitingFov / 2)) * 1.08;
};

const webGLContext = (
  canvas: HTMLCanvasElement,
): WebGL2RenderingContext | WebGLRenderingContext | null => {
  if (typeof canvas.getContext !== "function") return null;
  try {
    return canvas.getContext("webgl2") ?? canvas.getContext("webgl");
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

const createLighting = (scene: Scene): Viewer3dLighting => {
  const hemisphere = new HemisphereLight(0xffffff, 0x888888, 2.2);
  const directional = new DirectionalLight(0xffffff, 2.2);
  directional.position.set(600, 1000, 500);
  scene.add(hemisphere);
  scene.add(directional);
  return { hemisphere, directional };
};

const createMaterials = (): Viewer3dMaterials => ({
  floor: new MeshStandardMaterial({ roughness: 0.95, metalness: 0 }),
  exteriorWall: new MeshStandardMaterial({ roughness: 0.9, metalness: 0 }),
  interiorWall: new MeshStandardMaterial({ roughness: 0.9, metalness: 0 }),
  door: new MeshStandardMaterial({ roughness: 0.75, metalness: 0 }),
  windowFrame: new MeshStandardMaterial({ roughness: 0.8, metalness: 0 }),
  glass: new MeshStandardMaterial({
    roughness: 0.15,
    metalness: 0,
    transparent: true,
    opacity: 0.42,
  }),
});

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

const createStoreyGeometry = (
  storeyGroup: Group,
  unitBox: BoxGeometry,
  materials: Viewer3dMaterials,
): StoreyGeometry => {
  let cutEntries: CuttableMesh[] = [];

  const addBox = (
    bounds: AxisAlignedBox3d,
    material: MeshStandardMaterial,
    segmentId: string | null,
  ): void => {
    const width = bounds.max.x - bounds.min.x;
    const height = bounds.max.y - bounds.min.y;
    const depth = bounds.max.z - bounds.min.z;
    if (!(width > 0) || !(height > 0) || !(depth > 0)) return;
    const centerX = (bounds.min.x + bounds.max.x) / 2;
    const centerY = (bounds.min.y + bounds.max.y) / 2;
    const centerZ = (bounds.min.z + bounds.max.z) / 2;
    const mesh = new Mesh(unitBox, material);
    mesh.scale.set(width, height, depth);
    mesh.position.set(centerX, centerY, centerZ);
    storeyGroup.add(mesh);
    if (segmentId !== null)
      cutEntries.push({
        segmentId,
        mesh,
        xSize: width,
        zSize: depth,
        centerX,
        centerZ,
        yMin: bounds.min.y,
        yMax: bounds.max.y,
      });
  };

  const addFloor = (rect: FloorRectangle3d): void => {
    if (!(rect.width > 0) || !(rect.depth > 0)) return;
    const mesh = new Mesh(unitBox, materials.floor);
    mesh.scale.set(rect.width, floorSlabThicknessCm, rect.depth);
    mesh.position.set(
      rect.x + rect.width / 2,
      rect.y - floorSlabThicknessCm / 2,
      rect.z + rect.depth / 2,
    );
    storeyGroup.add(mesh);
  };

  const addWallPiece = (piece: WallPiece3d): void => {
    const material =
      piece.wallKind === "exterior"
        ? materials.exteriorWall
        : materials.interiorWall;
    addBox(piece.bounds, material, piece.exteriorSegmentId);
  };

  const addDoor = (door: Door3d): void => {
    for (const leaf of door.leaves)
      addBox(leaf.bounds, materials.door, door.exteriorSegmentId);
  };

  const addWindow = (window: Window3d): void => {
    for (const frame of window.frame)
      addBox(frame, materials.windowFrame, window.exteriorSegmentId);
    addBox(window.pane, materials.glass, window.exteriorSegmentId);
    for (const mullion of window.mullions)
      addBox(mullion, materials.windowFrame, window.exteriorSegmentId);
  };

  const clear = (): void => {
    while (storeyGroup.children.length > 0) {
      const child = storeyGroup.children[0];
      if (child === undefined) break;
      storeyGroup.remove(child);
    }
  };

  const rebuild = (storey: Storey3dScene): void => {
    clear();
    cutEntries = [];
    for (const floor of storey.floors) addFloor(floor);
    for (const piece of storey.wallPieces) addWallPiece(piece);
    for (const door of storey.doors) addDoor(door);
    for (const window of storey.windows) addWindow(window);
  };

  return { rebuild, cutEntries: () => cutEntries };
};

const createThemeController = (
  backgroundColor: Color,
  materials: Viewer3dMaterials,
  lighting: Viewer3dLighting,
  renderFrame: () => void,
): Readonly<{ setTheme: (theme: Viewer3dTheme) => void }> => {
  const applyTheme = (theme: Viewer3dTheme): void => {
    const palette = palettes[theme];
    backgroundColor.setHex(palette.background);
    materials.floor.color.setHex(palette.floor);
    materials.exteriorWall.color.setHex(palette.exteriorWall);
    materials.interiorWall.color.setHex(palette.interiorWall);
    materials.door.color.setHex(palette.door);
    materials.windowFrame.color.setHex(palette.windowFrame);
    materials.glass.color.setHex(palette.glass);
    materials.glass.opacity = palette.glassOpacity;
    lighting.hemisphere.color.setHex(palette.skyLight);
    lighting.hemisphere.groundColor.setHex(palette.groundLight);
    lighting.directional.color.setHex(palette.directionalLight);
  };

  const setTheme = (theme: Viewer3dTheme): void => {
    if (theme !== "light" && theme !== "dark") return;
    applyTheme(theme);
    renderFrame();
  };

  applyTheme("light");
  return { setTheme };
};

const setMeshCut = (entry: CuttableMesh, cut: boolean): void => {
  const top = cut
    ? Math.min(entry.yMax, exteriorCutawayStubHeightCm)
    : entry.yMax;
  const visible = top > entry.yMin;
  entry.mesh.visible = visible;
  if (!visible) return;
  const height = Math.max(0.1, top - entry.yMin);
  entry.mesh.scale.set(entry.xSize, height, entry.zSize);
  entry.mesh.position.set(
    entry.centerX,
    entry.yMin + height / 2,
    entry.centerZ,
  );
};

const createCutawayController = (
  getStorey: () => Storey3dScene | null,
  geometry: StoreyGeometry,
  camera: PerspectiveCamera,
  controls: OrbitControls,
  renderFrame: () => void,
): CutawayController => {
  let enabled = false;
  let previousState: CutawayState | null = null;
  let currentKey = "";

  const applyCutSet = (cutSegmentIds: readonly string[]): void => {
    const cut = new Set(cutSegmentIds);
    for (const entry of geometry.cutEntries())
      setMeshCut(entry, cut.has(entry.segmentId));
  };

  const update = (): void => {
    const storey = getStorey();
    if (!enabled || storey === null) return;
    const direction = {
      x: camera.position.x - controls.target.x,
      z: camera.position.z - controls.target.z,
    };
    const next = evaluateExteriorCutaway(
      storey.exteriorSegments,
      direction,
      previousState,
    );
    previousState = next;
    const key = next.cutSegmentIds.join("|");
    if (key === currentKey) return;
    currentKey = key;
    applyCutSet(next.cutSegmentIds);
  };

  const resetForStorey = (): void => {
    previousState = null;
    currentKey = "";
  };

  const setEnabled = (nextEnabled: boolean): void => {
    enabled = nextEnabled === true;
    if (!enabled) {
      previousState = null;
      currentKey = "";
      applyCutSet([]);
      renderFrame();
      return;
    }
    update();
    renderFrame();
  };

  return { setEnabled, update, resetForStorey };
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
    const radius = framingRadiusOf(storey);
    const target = framingCenterOf(storey);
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
    homeDistance = fitDistance(framingRadiusOf(getStorey()), camera.aspect);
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
  const lighting = createLighting(scene);
  const materials = createMaterials();
  const unitBox = new BoxGeometry(1, 1, 1);
  const storeyGroup = new Group();
  scene.add(storeyGroup);
  const geometry = createStoreyGeometry(storeyGroup, unitBox, materials);
  const controls = createOrbitControls(camera, canvas);
  const renderFrame = (): void => {
    renderer.render(scene, camera);
  };

  let currentStorey: Storey3dScene | null = null;
  const cutaway = createCutawayController(
    () => currentStorey,
    geometry,
    camera,
    controls,
    renderFrame,
  );
  const cameraView = createCameraViewController(
    canvas,
    container,
    renderer,
    camera,
    controls,
    () => currentStorey,
    options.onZoomChange,
    renderFrame,
  );
  const theme = createThemeController(
    backgroundColor,
    materials,
    lighting,
    renderFrame,
  );

  const handleCameraChange = (): void => {
    clampAboveFloor(camera, controls);
    cutaway.update();
    renderFrame();
    cameraView.notifyZoom(false);
  };
  controls.addEventListener("change", handleCameraChange);

  const setStorey = (storey: Storey3dScene): void => {
    currentStorey = storey;
    cutaway.resetForStorey();
    geometry.rebuild(storey);
    cameraView.setHomeView();
    cutaway.update();
  };

  window.addEventListener("resize", cameraView.handleResize);
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => cameraView.handleResize());
    observer.observe(container);
  }
  cameraView.resize();

  return {
    setStorey,
    setTheme: theme.setTheme,
    setCutaway: cutaway.setEnabled,
    zoomBy: cameraView.zoomBy,
    resetView: cameraView.resetView,
  };
};
