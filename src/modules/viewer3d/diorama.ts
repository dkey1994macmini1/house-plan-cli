import {
  BoxGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  EdgesGeometry,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  type Scene,
  ShadowMaterial,
  SRGBColorSpace,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { createDropMarker } from "./drop-marker.js";
import { furnitureParts } from "./furniture.js";
import { horizontalAngleFromY, objectRotationYRadians } from "./geometry.js";
import type {
  AxisAlignedBox3d,
  DoorLeaf3d,
  DoorLeafGeometry3d,
  FloorFinish,
  HorizontalPoint,
  Object3d,
  RoomLabel3d,
  Stair3d,
  Storey3dScene,
  Vec3,
} from "./model.js";
import {
  defaultOpeningStyle,
  leafGeometryForStyle,
  type OpeningStyle,
  openingStyleColorsFor,
  openingStyleSurfaceColorsFor,
  openingStyleSurfaceRoughness,
  patioDoorCompositionForStyle,
  windowGeometryForStyle,
} from "./opening-styles.js";

export type Viewer3dTheme = "light" | "dark";

const palettes = {
  light: {
    background: 0xf4efe4,
    mat: 0xded4b9,
    base: 0xb19a75,
    oak: 0xdfc298,
    stone: 0xd2d6cc,
    terracotta: 0xd9b7a3,
    exterior: 0xf2e9d8,
    interior: 0xf7f0e2,
    cap: 0x4a4137,
    timber: 0xb47d4f,
    frame: 0x8f5e38,
    windowFrame: 0x8f5e38,
    doorGlazedFrame: 0xb47d4f,
    doorSolidFrame: 0xb47d4f,
    doorPanel: 0xb47d4f,
    doorExteriorFrame: 0xb47d4f,
    doorExteriorPanel: 0xb47d4f,
    hardware: 0x3b342c,
    glass: 0xb8dce0,
    linen: 0xe9d9be,
    upholstery: 0x9ca98a,
    accent: 0xb77355,
    ceramic: 0xdce3da,
    ink: 0x4f4439,
    inkOpacity: 0.24,
    label: "#302219",
    halo: "#fff2de",
    sky: 0xdedfff,
    ground: 0xb49b88,
    sun: 0xffe6c6,
    ambient: 1.85,
    sunlight: 2.55,
  },
  dark: {
    background: 0x1d222b,
    mat: 0x63576a,
    base: 0x494050,
    oak: 0x9b7557,
    stone: 0x788681,
    terracotta: 0x9a6b60,
    exterior: 0x91859a,
    interior: 0xa999a6,
    cap: 0x342939,
    timber: 0xb47e4c,
    frame: 0xb68552,
    windowFrame: 0xb68552,
    doorGlazedFrame: 0xb47e4c,
    doorSolidFrame: 0xb47e4c,
    doorPanel: 0xb47e4c,
    doorExteriorFrame: 0xb47e4c,
    doorExteriorPanel: 0xb47e4c,
    hardware: 0x2b2622,
    glass: 0x8fbec7,
    linen: 0xceab8d,
    upholstery: 0x798573,
    accent: 0xb26b51,
    ceramic: 0xb2c2bf,
    ink: 0x211c2b,
    inkOpacity: 0.34,
    label: "#fff1d8",
    halo: "#403027",
    sky: 0xbdc7ee,
    ground: 0xa98576,
    sun: 0xffc583,
    ambient: 1.95,
    sunlight: 2.5,
  },
} as const;

type Palette = (typeof palettes)[Viewer3dTheme];
type Finish =
  | FloorFinish
  | "mat"
  | "base"
  | "exterior"
  | "interior"
  | "timber"
  | "frame"
  | "windowFrame"
  | "doorGlazedFrame"
  | "doorSolidFrame"
  | "doorPanel"
  | "doorExteriorFrame"
  | "doorExteriorPanel"
  | "hardware"
  | "glass"
  | "linen"
  | "upholstery"
  | "accent"
  | "ceramic";

const finishes: readonly Finish[] = [
  "oak",
  "stone",
  "terracotta",
  "mat",
  "base",
  "exterior",
  "interior",
  "timber",
  "frame",
  "windowFrame",
  "doorGlazedFrame",
  "doorSolidFrame",
  "doorPanel",
  "doorExteriorFrame",
  "doorExteriorPanel",
  "hardware",
  "glass",
  "linen",
  "upholstery",
  "accent",
  "ceramic",
];

const woodRepeatCm = 208;
const tileRepeatCm = 160;

const floorPattern = (wood: boolean): CanvasTexture => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#fffdf9";
    ctx.fillRect(0, 0, 256, 256);
    const rows = wood ? 8 : 4;
    const stride = 256 / rows;
    for (let row = 0; row < rows; row++) {
      const y = row * stride;
      const seam = wood ? (31 + row * 73) % 256 : 128;
      ctx.fillStyle = row % 3 === 1 ? "#36291e0a" : "#7a665308";
      ctx.fillRect(0, y, 256, stride);
      ctx.fillStyle = "#513a2422";
      ctx.fillRect(0, y, 256, 1.2);
      ctx.fillRect(0, y, 1, stride);
      ctx.fillRect(seam, y, 1, stride);
      if (wood) {
        ctx.fillStyle = "#8b634411";
        for (let grain = 0; grain < 7; grain++) {
          const start = (grain * 43 + row * 53) % 228;
          ctx.fillRect(
            start,
            y + 4 + grain * 4,
            17 + (((row + grain) * 13) % 34),
            0.7,
          );
        }
      } else {
        ctx.fillRect(64, y, 1, stride);
        ctx.fillRect(192, y, 1, stride);
      }
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
};

const defaultMaterialRoughness = (finish: Finish): number =>
  finish === "glass" ? 0.28 : finish === "hardware" ? 0.42 : 0.89;

const createMaterials = (): ReadonlyMap<Finish, MeshStandardMaterial> => {
  const wood = floorPattern(true);
  const tile = floorPattern(false);
  return new Map(
    finishes.map((finish) => [
      finish,
      new MeshStandardMaterial({
        roughness: defaultMaterialRoughness(finish),
        metalness: finish === "hardware" ? 0.35 : 0,
        transparent: finish === "glass",
        opacity: finish === "glass" ? 0.44 : 1,
        depthWrite: finish !== "glass",
        map:
          finish === "oak"
            ? wood
            : finish === "stone" || finish === "terracotta"
              ? tile
              : null,
      }),
    ]),
  );
};

type Lighting = Readonly<{ sky: HemisphereLight; sun: DirectionalLight }>;

const createLighting = (scene: Scene): Lighting => {
  const sky = new HemisphereLight();
  const sun = new DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 4.0;
  sun.shadow.normalBias = 0.85;
  sun.shadow.bias = -0.00015;
  scene.add(sky, sun, sun.target);
  return { sky, sun };
};

const positionSunAlong = (
  sun: DirectionalLight,
  framing: Storey3dScene["framing"],
  direction: Vector3,
): void => {
  const { center, radiusCm } = framing;
  const radius = Math.max(100, radiusCm);
  sun.target.position.set(center.x, 0, center.z);
  sun.position
    .copy(sun.target.position)
    .addScaledVector(direction, radius * 2.6);
  const extent = radius * 1.38;
  const camera = sun.shadow.camera;
  camera.left = camera.bottom = -extent;
  camera.right = camera.top = extent;
  camera.near = radius * 0.4;
  camera.far = radius * 5;
  camera.updateProjectionMatrix();
};

const studioSunDirection = new Vector3(0.52, 0.78, 0.46).normalize();

export type DioramaLightingMode = "studio" | "sun";

type LightKeyframe = Readonly<{
  sunColor: number;
  sunIntensity: number;
  skyColor: number;
  groundColor: number;
  ambient: number;
}>;

const nightLight: LightKeyframe = {
  sunColor: 0x9fb6d9,
  sunIntensity: 0.5,
  skyColor: 0x7387ab,
  groundColor: 0x5f5966,
  ambient: 1.2,
};
const lowSunLight: LightKeyframe = {
  sunColor: 0xffb067,
  sunIntensity: 1.6,
  skyColor: 0xf2c9a6,
  groundColor: 0x9a8c82,
  ambient: 1.3,
};
const midSunLight: LightKeyframe = {
  sunColor: 0xffd9a3,
  sunIntensity: 2.15,
  skyColor: 0xe3d7c8,
  groundColor: 0xaca090,
  ambient: 1.55,
};
const daySunLight: LightKeyframe = {
  sunColor: 0xfff4e2,
  sunIntensity: 2.6,
  skyColor: 0xd7e6ff,
  groundColor: 0xb8a590,
  ambient: 1.8,
};

const clampUnit = (value: number): number => Math.max(0, Math.min(1, value));

const blendLight = (
  from: LightKeyframe,
  to: LightKeyframe,
  amount: number,
): LightKeyframe => {
  const t = clampUnit(amount);
  const mixColor = (left: number, right: number): number =>
    new Color(left).lerp(new Color(right), t).getHex();
  return {
    sunColor: mixColor(from.sunColor, to.sunColor),
    sunIntensity: from.sunIntensity + (to.sunIntensity - from.sunIntensity) * t,
    skyColor: mixColor(from.skyColor, to.skyColor),
    groundColor: mixColor(from.groundColor, to.groundColor),
    ambient: from.ambient + (to.ambient - from.ambient) * t,
  };
};

/** Smooth sun lighting keyframes for a given solar elevation in degrees. */
const lightKeyframeForElevation = (elevationDeg: number): LightKeyframe => {
  if (elevationDeg < 0)
    return blendLight(nightLight, lowSunLight, (elevationDeg + 12) / 12);
  if (elevationDeg < 10)
    return blendLight(lowSunLight, midSunLight, elevationDeg / 10);
  if (elevationDeg < 22)
    return blendLight(midSunLight, daySunLight, (elevationDeg - 10) / 12);
  return daySunLight;
};

type Label = Readonly<{
  mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  canvas: HTMLCanvasElement;
  texture: CanvasTexture;
  name: string;
  area: string;
}>;

const drawLabel = (
  { canvas, texture, name, area }: Label,
  palette: Palette,
): void => {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = palette.halo;
  ctx.fillStyle = palette.label;
  ctx.lineWidth = 9;
  ctx.lineJoin = "round";
  ctx.font = "600 148px system-ui, sans-serif";
  ctx.strokeText(name, 384, 88, 736);
  ctx.fillText(name, 384, 88, 736);
  ctx.font = "500 100px system-ui, sans-serif";
  ctx.strokeText(area, 384, 213, 736);
  ctx.fillText(area, 384, 213, 736);
  texture.needsUpdate = true;
};

const createLabel = (label: RoomLabel3d, palette: Palette): Label => {
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 276;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  const mesh = new Mesh(
    new PlaneGeometry(label.width, label.width * 0.36),
    new MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(label.x, 0.28, label.z);
  const name = label.name.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  const entry = {
    canvas,
    texture,
    mesh,
    name,
    area: `${label.areaM2.toFixed(1)} m²`,
  };
  drawLabel(entry, palette);
  return entry;
};

type Box = (
  parent: Group,
  finish: Finish,
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
  outlined?: boolean,
) => Mesh;

const furnish = (group: Group, object: Object3d, box: Box): void => {
  const item = new Group();
  item.position.set(object.x, 0, object.z);
  item.rotation.y = objectRotationYRadians(object.rotation);
  group.add(item);
  for (const part of furnitureParts(object)) {
    box(
      item,
      part.finish,
      part.width,
      part.height,
      part.depth,
      part.x,
      part.bottom + part.height / 2,
      part.z,
      true,
    );
  }
};

const stairTreads = (group: Group, stair: Stair3d, box: Box): void => {
  // Plan stairs carry no authored run axis; 2D draws every stair with treads
  // stacked along plan Y and "up" toward +Y, so 3D runs them along -Z.
  const run = stair.depth;
  const count = Math.max(2, Math.min(22, Math.round(stair.riseCm / 17)));
  const tread = run / count;
  const rise = stair.riseCm / count;
  for (let i = 0; i < count; i++) {
    const offset = (i + 0.5) * tread;
    const up = stair.direction === "up";
    const top = up ? (i + 1) * rise : -(count - 1 - i) * rise;
    box(
      group,
      i === count - 1 ? "frame" : "timber",
      stair.width,
      rise + 4,
      tread,
      stair.x + stair.width / 2,
      top - (rise + 4) / 2,
      stair.z + stair.depth - offset,
      true,
    );
  }
};

type CutEntry = Readonly<{
  mesh: Mesh;
  segmentId: string | null;
  min: number;
  max: number;
}>;

type OpeningAnimator = Readonly<{
  apply: (closedProgress: number) => void;
}>;

type OpeningMotion = Readonly<{
  from: number;
  to: number;
  start: number;
  duration: number;
}>;

const zeroOrigin: HorizontalPoint = { x: 0, z: 0 };

const centeredHorizontal = (bounds: AxisAlignedBox3d): HorizontalPoint => ({
  x: (bounds.min.x + bounds.max.x) / 2,
  z: (bounds.min.z + bounds.max.z) / 2,
});

export const createDiorama = (
  scene: Scene,
  group: Group,
  background: Color,
) => {
  const lighting = createLighting(scene);
  const dropMarker = createDropMarker(scene);
  const materials = createMaterials();
  const unitBox = new BoxGeometry();
  const edges = new EdgesGeometry(unitBox, 25);
  const ink = new LineBasicMaterial({ transparent: true, depthWrite: false });
  const cap = new MeshBasicMaterial();
  const surfaces: { dispose: () => void }[] = [];
  const labels: Label[] = [];
  const cuts: CutEntry[] = [];
  const shadow = new ShadowMaterial({ color: 0x513a37, opacity: 0.18 });
  const shadowPlane = new PlaneGeometry(1, 1);
  const roofShadowMaterial = new MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
  });
  let roofShadowMesh: Mesh | null = null;
  let palette: Palette = palettes.light;
  let currentTheme: Viewer3dTheme = "light";
  let currentOpeningStyle: OpeningStyle = defaultOpeningStyle;
  let currentStorey: Storey3dScene | null = null;
  let currentFraming: Storey3dScene["framing"] | null = null;
  let lightingMode: DioramaLightingMode = "studio";
  let solarDirection: Vec3 = { x: 0.2, y: 0.9, z: 0.35 };
  let solarElevationDeg = 45;
  let roofShadowEnabled = true;
  let openingsClosed = false;
  let openingsProgress = 0;
  let openingsMotion: OpeningMotion | null = null;
  const openingAnimators: OpeningAnimator[] = [];

  const box: Box = (
    parent,
    finish,
    width,
    height,
    depth,
    x,
    y,
    z,
    outlined = false,
  ) => {
    const material = materials.get(finish);
    const mesh = new Mesh(unitBox, material);
    mesh.scale.set(width, height, depth);
    mesh.position.set(x, y, z);
    mesh.castShadow = finish !== "glass";
    mesh.receiveShadow = finish !== "glass";
    parent.add(mesh);
    if (outlined) mesh.add(new LineSegments(edges, ink));
    return mesh;
  };

  const cutBoxIn = (
    parent: Group,
    bounds: AxisAlignedBox3d,
    finish: Finish,
    segmentId: string | null,
    origin: HorizontalPoint,
    wall = false,
  ): void => {
    const { min, max } = bounds;
    const width = max.x - min.x;
    const height = max.y - min.y;
    const depth = max.z - min.z;
    if (width <= 0 || height <= 0 || depth <= 0) return;
    const mesh = box(
      parent,
      finish,
      width,
      height,
      depth,
      (min.x + max.x) / 2 - origin.x,
      (min.y + max.y) / 2,
      (min.z + max.z) / 2 - origin.z,
      finish !== "glass",
    );
    if (wall && !Array.isArray(mesh.material)) {
      const side = mesh.material;
      mesh.material = [side, side, cap, side, side, side];
    }
    cuts.push({ mesh, segmentId, min: min.y, max: max.y });
  };

  const cutBox = (
    bounds: AxisAlignedBox3d,
    finish: Finish,
    segmentId: string | null,
    wall = false,
  ): void => {
    cutBoxIn(group, bounds, finish, segmentId, zeroOrigin, wall);
  };

  const addStyledLeafBoxes = (
    parent: Group,
    styled: Readonly<{
      panels: readonly AxisAlignedBox3d[];
      frame: readonly AxisAlignedBox3d[];
      glass: readonly AxisAlignedBox3d[];
      hardware: readonly AxisAlignedBox3d[];
    }>,
    baseBounds: AxisAlignedBox3d,
    origin: HorizontalPoint,
    segmentId: string | null,
    glazed: boolean,
    exterior: boolean,
  ): void => {
    if (glazed) {
      for (const member of styled.frame)
        cutBoxIn(parent, member, "doorGlazedFrame", segmentId, origin);
      for (const pane of styled.glass)
        cutBoxIn(parent, pane, "glass", segmentId, origin);
      for (const hardware of styled.hardware)
        cutBoxIn(parent, hardware, "hardware", segmentId, origin);
      return;
    }
    const frameFinish: Finish = exterior
      ? "doorExteriorFrame"
      : "doorSolidFrame";
    const panelFinish: Finish = exterior ? "doorExteriorPanel" : "doorPanel";
    if (styled.glass.length > 0) {
      if (styled.panels.length > 0)
        cutBoxIn(parent, baseBounds, panelFinish, segmentId, origin);
      for (const member of styled.frame)
        cutBoxIn(parent, member, frameFinish, segmentId, origin);
      for (const pane of styled.glass)
        cutBoxIn(parent, pane, "glass", segmentId, origin);
      for (const panel of styled.panels)
        cutBoxIn(parent, panel, panelFinish, segmentId, origin);
      for (const hardware of styled.hardware)
        cutBoxIn(parent, hardware, "hardware", segmentId, origin);
      return;
    }
    cutBoxIn(parent, baseBounds, panelFinish, segmentId, origin);
    for (const member of styled.frame)
      cutBoxIn(parent, member, frameFinish, segmentId, origin);
    for (const panel of styled.panels)
      cutBoxIn(parent, panel, panelFinish, segmentId, origin);
    for (const hardware of styled.hardware)
      cutBoxIn(parent, hardware, "hardware", segmentId, origin);
  };

  const addLeafPoseBoxes = (
    parent: Group,
    leaf: DoorLeaf3d,
    geometry: DoorLeafGeometry3d,
    origin: HorizontalPoint,
    segmentId: string | null,
  ): void => {
    const exterior = segmentId !== null;
    const styled = leafGeometryForStyle(
      {
        kind: leaf.kind,
        glazed: leaf.glazed,
        bounds: geometry.bounds,
        widthAxis: geometry.widthAxis,
        latchSide: geometry.latchSide,
        isExterior: exterior,
        exteriorSegmentId: segmentId,
      },
      currentOpeningStyle,
    );
    if (leaf.kind === "overhead") {
      for (const panel of styled.panels)
        cutBoxIn(parent, panel, "doorPanel", segmentId, origin);
      for (const member of styled.frame)
        cutBoxIn(parent, member, "doorGlazedFrame", segmentId, origin);
      for (const pane of styled.glass)
        cutBoxIn(parent, pane, "glass", segmentId, origin);
      return;
    }
    addStyledLeafBoxes(
      parent,
      styled,
      geometry.bounds,
      origin,
      segmentId,
      leaf.glazed,
      exterior,
    );
  };

  const addDoorLeaf = (leaf: DoorLeaf3d, segmentId: string | null): void => {
    const leafGroup = new Group();
    leafGroup.name = `door-leaf:${leaf.id}`;
    group.add(leafGroup);
    if (
      leaf.kind === "hinged" &&
      leaf.hinge !== null &&
      leaf.closedEnd !== null &&
      leaf.openEnd !== null
    ) {
      const pivot = leaf.hinge;
      const closedEnd = leaf.closedEnd;
      const openEnd = leaf.openEnd;
      leafGroup.position.set(pivot.x, 0, pivot.z);
      addLeafPoseBoxes(leafGroup, leaf, leaf.closed, pivot, segmentId);
      const openAngle = horizontalAngleFromY(
        { x: closedEnd.x - pivot.x, z: closedEnd.z - pivot.z },
        { x: openEnd.x - pivot.x, z: openEnd.z - pivot.z },
      );
      openingAnimators.push({
        apply(progress) {
          leafGroup.rotation.y = openAngle * (1 - progress);
        },
      });
      return;
    }
    const closedOrigin = centeredHorizontal(leaf.closed.bounds);
    const openOrigin = centeredHorizontal(leaf.bounds);
    leafGroup.position.set(closedOrigin.x, 0, closedOrigin.z);
    addLeafPoseBoxes(leafGroup, leaf, leaf.closed, closedOrigin, segmentId);
    const translateX = openOrigin.x - closedOrigin.x;
    const translateZ = openOrigin.z - closedOrigin.z;
    if (translateX === 0 && translateZ === 0) return;
    openingAnimators.push({
      apply(progress) {
        const openness = 1 - progress;
        leafGroup.position.set(
          closedOrigin.x + translateX * openness,
          0,
          closedOrigin.z + translateZ * openness,
        );
      },
    });
  };

  const addPatioDoor = (
    door: Storey3dScene["doors"][number],
    composition: NonNullable<ReturnType<typeof patioDoorCompositionForStyle>>,
  ): void => {
    const segmentId = door.exteriorSegmentId;
    const hasFixedGeometry =
      composition.fixedFrame.length > 0 ||
      composition.fixedGlass.length > 0 ||
      composition.fixedPanels.length > 0;
    if (hasFixedGeometry) {
      const fixedGroup = new Group();
      fixedGroup.name = `door-fixed:${door.id}`;
      group.add(fixedGroup);
      for (const member of composition.fixedFrame)
        cutBoxIn(fixedGroup, member, "doorGlazedFrame", segmentId, zeroOrigin);
      for (const pane of composition.fixedGlass)
        cutBoxIn(fixedGroup, pane, "glass", segmentId, zeroOrigin);
      for (const panel of composition.fixedPanels)
        cutBoxIn(fixedGroup, panel, "doorGlazedFrame", segmentId, zeroOrigin);
    }
    for (const leaf of composition.leaves) {
      const leafGroup = new Group();
      leafGroup.name = `door-leaf:${door.id}:${leaf.id}`;
      group.add(leafGroup);
      if (leaf.movement.kind === "hinge") {
        const pivot = leaf.movement.pivot;
        leafGroup.position.set(pivot.x, 0, pivot.z);
        addStyledLeafBoxes(
          leafGroup,
          leaf.geometry,
          leaf.bounds,
          pivot,
          segmentId,
          true,
          false,
        );
        const openRotationY = leaf.movement.openRotationY;
        openingAnimators.push({
          apply(progress) {
            leafGroup.rotation.y = openRotationY * (1 - progress);
          },
        });
        continue;
      }
      const closedOrigin = centeredHorizontal(leaf.bounds);
      leafGroup.position.set(closedOrigin.x, 0, closedOrigin.z);
      addStyledLeafBoxes(
        leafGroup,
        leaf.geometry,
        leaf.bounds,
        closedOrigin,
        segmentId,
        true,
        false,
      );
      const move = leaf.movement.openTranslation;
      if (move.x === 0 && move.z === 0) continue;
      openingAnimators.push({
        apply(progress) {
          const openness = 1 - progress;
          leafGroup.position.set(
            closedOrigin.x + move.x * openness,
            0,
            closedOrigin.z + move.z * openness,
          );
        },
      });
    }
  };

  const widthAxisForBounds = (bounds: AxisAlignedBox3d): "x" | "z" =>
    bounds.max.x - bounds.min.x >= bounds.max.z - bounds.min.z ? "x" : "z";

  const applyOpeningsProgress = (progress: number): void => {
    for (const animator of openingAnimators) animator.apply(progress);
  };

  const surfaceGeometry = (
    floor: Storey3dScene["floors"][number],
  ): BoxGeometry => {
    const geometry = new BoxGeometry(floor.width, 4, floor.depth);
    geometry.translate(
      floor.x + floor.width / 2,
      floor.y - 2,
      floor.z + floor.depth / 2,
    );
    const repeat = floor.finish === "oak" ? woodRepeatCm : tileRepeatCm;
    const positions = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    if (!positions || !uv) return geometry;
    for (let i = 0; i < positions.count; i++)
      uv.setXY(i, positions.getX(i) / repeat, positions.getZ(i) / repeat);
    return geometry;
  };

  const addFloors = (floors: Storey3dScene["floors"]): void => {
    for (const finish of ["oak", "stone", "terracotta"] as const) {
      const tiles = floors
        .filter((floor) => floor.finish === finish)
        .map(surfaceGeometry);
      if (tiles.length === 0) continue;
      const combined = mergeGeometries(tiles);
      for (const tile of tiles) tile.dispose();
      if (!combined) continue;
      const floor = new Mesh(combined, materials.get(finish));
      floor.receiveShadow = true;
      surfaces.push(combined);
      group.add(floor);
    }
  };

  const addBase = (storey: Storey3dScene): void => {
    const { min, max, center, radiusCm } = storey.framing;
    const width = max.x - min.x + 82;
    const depth = max.z - min.z + 82;
    if (!storey.hasVoids) {
      box(group, "base", width - 8, 16, depth - 8, center.x, -21, center.z);
      box(group, "mat", width, 8, depth, center.x, -9, center.z, true);
    }
    const contactShadow = new Mesh(shadowPlane, shadow);
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.scale.setScalar(radiusCm * 5);
    contactShadow.position.set(center.x, -29, center.z);
    contactShadow.receiveShadow = true;
    group.add(contactShadow);
  };

  const roofShadowIsActive = (): boolean =>
    lightingMode === "sun" && roofShadowEnabled;

  const updateRoofShadowVisibility = (): void => {
    if (!roofShadowMesh) return;
    const active = roofShadowIsActive();
    roofShadowMesh.visible = active;
    roofShadowMesh.castShadow = active;
  };

  const lightingDirectionForCurrentMode = (): Vector3 => {
    if (lightingMode === "studio") return studioSunDirection;
    const vector = new Vector3(
      solarDirection.x,
      solarDirection.y,
      solarDirection.z,
    );
    if (vector.lengthSq() < 1e-6)
      return new Vector3(0.2, 0.9, 0.35).normalize();
    vector.normalize();
    const horizontalLength = Math.hypot(vector.x, vector.z);
    const horizontalX =
      horizontalLength > 1e-6 ? vector.x / horizontalLength : 0.2;
    const horizontalZ =
      horizontalLength > 1e-6 ? vector.z / horizontalLength : 0.35;
    if (solarElevationDeg < 0) {
      // Moonlight/twilight direction: keep the same azimuth, gently above the horizon.
      return new Vector3(horizontalX, 0.75, horizontalZ).normalize();
    }
    if (vector.y < 0.14)
      return new Vector3(horizontalX, 0.14, horizontalZ).normalize();
    return vector;
  };

  const applySunBackground = (elevationDeg: number): void => {
    const base = new Color(palette.background);
    const dayTint = new Color(currentTheme === "dark" ? 0x2b3648 : 0xe6eef7);
    const lowTint = new Color(currentTheme === "dark" ? 0x3a2e2a : 0xf7dfc4);
    const nightTint = new Color(currentTheme === "dark" ? 0x111622 : 0x2c3548);
    const dayAmount = currentTheme === "dark" ? 0.4 : 0.5;
    const lowAmount = currentTheme === "dark" ? 0.45 : 0.55;
    const nightAmount = currentTheme === "dark" ? 0.6 : 0.55;
    if (elevationDeg < 0) {
      const t = clampUnit((elevationDeg + 12) / 12);
      const nightColor = base.clone().lerp(nightTint, nightAmount);
      const lowColor = base.clone().lerp(lowTint, lowAmount);
      background.copy(nightColor).lerp(lowColor, t);
      return;
    }
    const lowColor = base.clone().lerp(lowTint, lowAmount);
    const dayColor = base.clone().lerp(dayTint, dayAmount);
    if (elevationDeg < 10) {
      background.copy(lowColor).lerp(dayColor, elevationDeg / 10);
      return;
    }
    background
      .copy(lowColor)
      .lerp(dayColor, clampUnit((elevationDeg - 10) / 12));
  };

  const applyLighting = (): void => {
    if (lightingMode === "studio") {
      background.setHex(palette.background);
      lighting.sky.color.setHex(palette.sky);
      lighting.sky.groundColor.setHex(palette.ground);
      lighting.sky.intensity = palette.ambient;
      lighting.sun.color.setHex(palette.sun);
      lighting.sun.intensity = palette.sunlight;
    } else {
      const keyframe = lightKeyframeForElevation(solarElevationDeg);
      const themeBoost = currentTheme === "dark" ? 0.15 : 0;
      lighting.sky.color.setHex(keyframe.skyColor);
      lighting.sky.groundColor.setHex(keyframe.groundColor);
      lighting.sky.intensity = keyframe.ambient + themeBoost;
      lighting.sun.color.setHex(keyframe.sunColor);
      lighting.sun.intensity = keyframe.sunIntensity;
      applySunBackground(solarElevationDeg);
    }
    if (currentFraming)
      positionSunAlong(
        lighting.sun,
        currentFraming,
        lightingDirectionForCurrentMode(),
      );
    updateRoofShadowVisibility();
  };

  const applyOpeningStyleColors = (): void => {
    if (currentOpeningStyle === "original") {
      materials.get("windowFrame")?.color.setHex(palette.frame);
      materials.get("doorGlazedFrame")?.color.setHex(palette.timber);
      materials.get("doorSolidFrame")?.color.setHex(palette.timber);
      materials.get("doorPanel")?.color.setHex(palette.timber);
      materials.get("doorExteriorFrame")?.color.setHex(palette.timber);
      materials.get("doorExteriorPanel")?.color.setHex(palette.timber);
      materials.get("hardware")?.color.setHex(palette.hardware);
      return;
    }
    const colors = openingStyleColorsFor(currentOpeningStyle, currentTheme);
    materials.get("windowFrame")?.color.setHex(colors.windowFrame);
    materials.get("doorGlazedFrame")?.color.setHex(colors.doorGlazedFrame);
    materials.get("doorSolidFrame")?.color.setHex(colors.doorSolidFrame);
    materials.get("doorPanel")?.color.setHex(colors.doorPanel);
    materials.get("doorExteriorFrame")?.color.setHex(colors.doorExteriorFrame);
    materials.get("doorExteriorPanel")?.color.setHex(colors.doorExteriorPanel);
    materials.get("hardware")?.color.setHex(colors.hardware);
  };

  const applySurfacePalette = (): void => {
    if (currentOpeningStyle === "original") return;
    const colors = openingStyleSurfaceColorsFor(
      currentOpeningStyle,
      currentTheme,
    );
    const roughness = openingStyleSurfaceRoughness[currentOpeningStyle];
    const apply = (
      finish: Finish,
      color: number,
      materialRoughness: number,
    ): void => {
      const material = materials.get(finish);
      if (!material) return;
      material.color.setHex(color);
      material.roughness = materialRoughness;
    };
    apply("exterior", colors.wall, roughness.wall);
    apply("interior", colors.wall, roughness.wall);
    apply("oak", colors.timberFloor, roughness.timberFloor);
    apply("stone", colors.stoneTile, roughness.stoneTile);
    apply("terracotta", colors.stoneTile, roughness.stoneTile);
    apply("base", colors.plinth, roughness.plinth);
    apply("mat", colors.plinth, roughness.plinth);
    cap.color.setHex(colors.wallTop);
  };

  const applyThemeMaterials = (): void => {
    for (const [finish, material] of materials) {
      material.color.setHex(palette[finish]);
      material.roughness = defaultMaterialRoughness(finish);
    }
    cap.color.setHex(palette.cap);
    applyOpeningStyleColors();
    applySurfacePalette();
  };

  const rebuild = (storey: Storey3dScene, preserveOpenings = false): void => {
    const savedProgress = openingsProgress;
    const savedMotion = openingsMotion;
    currentStorey = storey;
    dropMarker.hide();
    group.clear();
    if (roofShadowMesh) {
      roofShadowMesh.geometry.dispose();
      roofShadowMesh = null;
    }
    cuts.length = 0;
    openingAnimators.length = 0;
    if (!preserveOpenings) openingsMotion = null;
    for (const surface of surfaces.splice(0)) surface.dispose();
    for (const { texture, mesh } of labels.splice(0)) {
      texture.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    if (!storey.hasGeometry) {
      currentFraming = storey.framing;
      applyLighting();
      return;
    }
    currentFraming = storey.framing;
    addBase(storey);
    addFloors(storey.floors);
    for (const wall of storey.wallPieces)
      cutBox(wall.bounds, wall.wallKind, wall.exteriorSegmentId, true);
    for (const door of storey.doors) {
      const composition = door.glazed
        ? patioDoorCompositionForStyle(
            {
              openingBounds: door.openingBounds,
              widthAxis: widthAxisForBounds(door.openingBounds),
              widthCm: door.widthCm,
              heightCm: door.heightCm,
              variant: door.variant,
            },
            currentOpeningStyle,
          )
        : null;
      if (composition) {
        addPatioDoor(door, composition);
        continue;
      }
      for (const leaf of door.leaves) addDoorLeaf(leaf, door.exteriorSegmentId);
    }
    for (const window of storey.windows) {
      const styled = windowGeometryForStyle(
        {
          openingBounds: window.openingBounds,
          widthAxis: window.widthAxis,
          widthCm: window.widthCm,
          heightCm: window.heightCm,
          mullionCue: window.mullionCue,
        },
        currentOpeningStyle,
      );
      for (const member of [
        ...styled.frame,
        ...styled.mullions,
        ...styled.transoms,
      ])
        cutBox(member, "windowFrame", window.exteriorSegmentId);
      const motion = window.sashMotion;
      if (!motion) {
        for (const member of styled.muntins)
          cutBox(member, "windowFrame", window.exteriorSegmentId);
        cutBox(styled.pane, "glass", window.exteriorSegmentId);
        continue;
      }
      const paneGroup = new Group();
      paneGroup.name = `window-pane:${window.id}`;
      group.add(paneGroup);
      const pivot = motion.pivot;
      paneGroup.position.set(pivot.x, 0, pivot.z);
      cutBoxIn(
        paneGroup,
        styled.pane,
        "glass",
        window.exteriorSegmentId,
        pivot,
      );
      for (const muntin of styled.muntins)
        cutBoxIn(
          paneGroup,
          muntin,
          "windowFrame",
          window.exteriorSegmentId,
          pivot,
        );
      openingAnimators.push({
        apply(progress) {
          const openness = 1 - progress;
          paneGroup.rotation.y = motion.openRotationYRadians * openness;
          paneGroup.position.set(
            pivot.x + motion.openTranslation.x * openness,
            0,
            pivot.z + motion.openTranslation.z * openness,
          );
        },
      });
    }
    for (const object of storey.objects) furnish(group, object, box);
    for (const stair of storey.stairs) stairTreads(group, stair, box);
    for (const room of storey.roomLabels) {
      const label = createLabel(room, palette);
      labels.push(label);
      group.add(label.mesh);
    }
    const roofPanels = storey.roofShadow ?? [];
    if (roofPanels.length > 0) {
      const geometries = roofPanels.map((panel) => {
        const geometry = new BoxGeometry(panel.width, 2, panel.depth);
        geometry.translate(
          panel.x + panel.width / 2,
          panel.y,
          panel.z + panel.depth / 2,
        );
        return geometry;
      });
      const merged = mergeGeometries(geometries);
      for (const geometry of geometries) geometry.dispose();
      if (merged) {
        roofShadowMesh = new Mesh(merged, roofShadowMaterial);
        roofShadowMesh.name = "roof-shadow-caster";
        roofShadowMesh.receiveShadow = false;
        group.add(roofShadowMesh);
      }
    }
    if (preserveOpenings) {
      openingsProgress = savedProgress;
      openingsMotion = savedMotion;
    } else {
      openingsProgress = openingsClosed ? 1 : 0;
    }
    applyOpeningsProgress(openingsProgress);
    applyLighting();
  };

  const setTheme = (theme: Viewer3dTheme): void => {
    currentTheme = theme;
    palette = palettes[theme];
    dropMarker.setTheme(theme);
    applyThemeMaterials();
    ink.color.setHex(palette.ink);
    ink.opacity = palette.inkOpacity;
    applyLighting();
    for (const label of labels) drawLabel(label, palette);
  };

  const setOpeningStyle = (style: OpeningStyle): void => {
    if (style === currentOpeningStyle) return;
    currentOpeningStyle = style;
    applyThemeMaterials();
    if (currentStorey) rebuild(currentStorey, true);
  };

  const setWallHeights = (
    heightFor: (segmentId: string | null) => number,
  ): void => {
    for (const { mesh, segmentId, min, max } of cuts) {
      const height = Math.min(max, heightFor(segmentId)) - min;
      mesh.visible = height > 0;
      if (!mesh.visible) continue;
      mesh.scale.y = height;
      mesh.position.y = min + height / 2;
    }
  };

  const orientLabels = (cameraZ: number): void => {
    const angle = cameraZ >= 0 ? 0 : Math.PI;
    for (const label of labels) label.mesh.rotation.z = angle;
  };

  const setOpeningsClosed = (
    closed: boolean,
    now: number,
    duration: number,
  ): void => {
    openingsClosed = closed;
    const target = closed ? 1 : 0;
    if (openingsMotion?.to === target) return;
    if (openingsProgress === target) {
      openingsMotion = null;
      return;
    }
    openingsMotion = {
      from: openingsProgress,
      to: target,
      start: now,
      duration,
    };
  };

  const advanceOpenings = (
    now: number,
  ): Readonly<{ changed: boolean; animating: boolean }> => {
    const motion = openingsMotion;
    if (!motion) return { changed: false, animating: false };
    const elapsed =
      motion.duration <= 0
        ? 1
        : Math.max(0, Math.min(1, (now - motion.start) / motion.duration));
    const eased = elapsed * elapsed * (3 - 2 * elapsed);
    const nextProgress =
      elapsed >= 1
        ? motion.to
        : motion.from + (motion.to - motion.from) * eased;
    if (elapsed >= 1) openingsMotion = null;
    const animating = openingsMotion !== null;
    if (nextProgress === openingsProgress) return { changed: false, animating };
    openingsProgress = nextProgress;
    applyOpeningsProgress(openingsProgress);
    return { changed: true, animating };
  };

  setTheme("light");
  return {
    rebuild,
    setTheme,
    setOpeningStyle,
    setWallHeights,
    orientLabels,
    setOpeningsClosed,
    advanceOpenings,
    setLightingMode: (mode: DioramaLightingMode): void => {
      lightingMode = mode;
      applyLighting();
    },
    setSolarLighting: (input: {
      readonly sunDirection: Vec3;
      readonly elevationDeg: number;
    }): void => {
      solarDirection = input.sunDirection;
      solarElevationDeg = input.elevationDeg;
      if (lightingMode === "sun") applyLighting();
    },
    setRoofShadowEnabled: (enabled: boolean): void => {
      roofShadowEnabled = enabled;
      updateRoofShadowVisibility();
    },
    isRoofShadowEnabled: (): boolean => roofShadowEnabled,
    setDropPreview: (point: HorizontalPoint | null): void => {
      if (point === null) dropMarker.hide();
      else dropMarker.show(point);
    },
  };
};
