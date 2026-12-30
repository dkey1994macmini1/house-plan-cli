import {
  BoxGeometry,
  CanvasTexture,
  type Color,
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
import type {
  AxisAlignedBox3d,
  DoorLeaf3d,
  FloorFinish,
  Object3d,
  RoomLabel3d,
  Stair3d,
  Storey3dScene,
} from "./model.js";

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

const createMaterials = (): ReadonlyMap<Finish, MeshStandardMaterial> => {
  const wood = floorPattern(true);
  const tile = floorPattern(false);
  return new Map(
    finishes.map((finish) => [
      finish,
      new MeshStandardMaterial({
        roughness: finish === "glass" ? 0.28 : 0.89,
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

const positionSun = (
  sun: DirectionalLight,
  framing: Storey3dScene["framing"],
): void => {
  const { center, radiusCm } = framing;
  const radius = Math.max(100, radiusCm);
  sun.target.position.set(center.x, 0, center.z);
  sun.position
    .copy(sun.target.position)
    .addScaledVector(sunDirection, radius * 2.6);
  const extent = radius * 1.38;
  const camera = sun.shadow.camera;
  camera.left = camera.bottom = -extent;
  camera.right = camera.top = extent;
  camera.near = radius * 0.4;
  camera.far = radius * 5;
  camera.updateProjectionMatrix();
};

const sunDirection = new Vector3(0.52, 0.78, 0.46).normalize();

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

type FurniturePart = (
  finish: Finish,
  width: number,
  height: number,
  depth: number,
  x: number,
  bottom: number,
  z: number,
) => void;

type FurnitureRenderer = (object: Object3d, part: FurniturePart) => void;

const furnitureName = (object: Object3d): string =>
  [object.kind, object.label, object.name].join(" ");

const renderBed: FurnitureRenderer = (object, part) => {
  const { width, depth } = object;
  const longX = width >= depth;
  const length = Math.max(width, depth);
  const breadth = Math.min(width, depth);
  const bedPart = (
    finish: Finish,
    along: number,
    height: number,
    across: number,
    offset: number,
    bottom: number,
  ): void => {
    part(
      finish,
      longX ? along : across,
      height,
      longX ? across : along,
      longX ? offset : 0,
      bottom,
      longX ? 0 : offset,
    );
  };
  bedPart("timber", length, 29, breadth, 0, 0);
  bedPart("linen", length * 0.94, 15, breadth * 0.94, 0, 29);
  bedPart("timber", length * 0.045, 65, breadth, -length * 0.4775, 0);
  bedPart("accent", length * 0.57, 4, breadth * 0.96, length * 0.167, 44);
  bedPart("ceramic", length * 0.23, 8, breadth * 0.65, -length * 0.32, 44);
};

const renderSofa: FurnitureRenderer = (object, part) => {
  const { width, depth } = object;
  const longX = width >= depth;
  const thickness = Math.min(20, Math.min(width, depth) * 0.28);
  part("timber", width * 0.93, 14, depth * 0.92, 0, 0, 0);
  part("upholstery", width, 29, depth, 0, 14, 0);
  part(
    "upholstery",
    longX ? width : thickness,
    41,
    longX ? thickness : depth,
    longX ? 0 : (width - thickness) / 2,
    43,
    longX ? -(depth - thickness) / 2 : 0,
  );
  for (const side of [-1, 1]) {
    part(
      "upholstery",
      longX ? thickness * 0.7 : width - thickness,
      20,
      longX ? depth - thickness : thickness * 0.7,
      longX ? (side * (width - thickness * 0.7)) / 2 : -thickness / 2,
      43,
      longX ? thickness / 2 : (side * (depth - thickness * 0.7)) / 2,
    );
  }
};

const renderTable: FurnitureRenderer = (object, part) => {
  const { width, depth } = object;
  const top = /\bcoffee\b/i.test(furnitureName(object)) ? 41 : 75;
  const leg = Math.min(6, width * 0.16, depth * 0.16);
  for (const x of [-width * 0.39, width * 0.39])
    for (const z of [-depth * 0.36, depth * 0.36])
      part("frame", leg, top - 5, leg, x, 0, z);
  part("timber", width, 5, depth, 0, top - 5, 0);
};

const renderCabinet: FurnitureRenderer = (object, part) => {
  const { width, depth } = object;
  part("timber", width * 0.96, 86, depth * 0.94, 0, 0, 0);
  part("ceramic", width, 4, depth, 0, 86, 0);
  if (/\bsink\b/i.test(furnitureName(object))) {
    part("upholstery", width * 0.62, 1, depth * 0.63, 0, 90, 0);
    part("frame", width * 0.045, 12, depth * 0.09, 0, 90, -depth * 0.36);
  }
};

const renderFurnitureFixture: FurnitureRenderer = (object, part) => {
  const fixture = /\b(toilet|wc|bath|shower)\b/i.test(furnitureName(object));
  part(
    fixture ? "ceramic" : "timber",
    object.width,
    fixture ? 52 : 64,
    object.depth,
    0,
    0,
    0,
  );
};

const furnitureRendererFor = (name: string): FurnitureRenderer => {
  if (/\bbed\b/i.test(name)) return renderBed;
  if (/\b(sofa|couch|bench)\b/i.test(name)) return renderSofa;
  if (/\b(desk|table)\b/i.test(name)) return renderTable;
  if (/\b(counter|sink|cabinet|hob|island)\b/i.test(name)) return renderCabinet;
  return renderFurnitureFixture;
};

const furnish = (group: Group, object: Object3d, box: Box): void => {
  const item = new Group();
  item.position.set(object.x, 0, object.z);
  item.rotation.y = (object.rotation * Math.PI) / 180;
  group.add(item);
  const part: FurniturePart = (finish, width, height, depth, x, bottom, z) => {
    box(item, finish, width, height, depth, x, bottom + height / 2, z, true);
  };
  furnitureRendererFor(furnitureName(object))(object, part);
};

const stairTreads = (group: Group, stair: Stair3d, box: Box): void => {
  const alongX = stair.width >= stair.depth;
  const run = alongX ? stair.width : stair.depth;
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
      alongX ? tread : stair.width,
      rise + 4,
      alongX ? stair.depth : tread,
      stair.x + (alongX ? offset : stair.width / 2),
      top - (rise + 4) / 2,
      stair.z + (alongX ? stair.depth / 2 : stair.depth - offset),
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

export const createDiorama = (
  scene: Scene,
  group: Group,
  background: Color,
) => {
  const lighting = createLighting(scene);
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
  let palette: Palette = palettes.light;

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

  const cutBox = (
    bounds: AxisAlignedBox3d,
    finish: Finish,
    segmentId: string | null,
    wall = false,
  ): void => {
    const { min, max } = bounds;
    const width = max.x - min.x;
    const height = max.y - min.y;
    const depth = max.z - min.z;
    if (width <= 0 || height <= 0 || depth <= 0) return;
    const mesh = box(
      group,
      finish,
      width,
      height,
      depth,
      (min.x + max.x) / 2,
      (min.y + max.y) / 2,
      (min.z + max.z) / 2,
      finish !== "glass",
    );
    if (wall && !Array.isArray(mesh.material)) {
      const side = mesh.material;
      mesh.material = [side, side, cap, side, side, side];
    }
    cuts.push({ mesh, segmentId, min: min.y, max: max.y });
  };

  const addDoorLeaf = (leaf: DoorLeaf3d, segmentId: string | null): void => {
    if (leaf.kind === "overhead") {
      for (const panel of leaf.panels) cutBox(panel, "timber", segmentId);
      for (const member of leaf.frame) cutBox(member, "timber", segmentId);
      for (const pane of leaf.glass) cutBox(pane, "glass", segmentId);
      return;
    }
    if (leaf.glazed) {
      for (const member of leaf.frame) cutBox(member, "timber", segmentId);
      for (const pane of leaf.glass) cutBox(pane, "glass", segmentId);
      return;
    }
    cutBox(leaf.bounds, "timber", segmentId);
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

  const rebuild = (storey: Storey3dScene): void => {
    group.clear();
    cuts.length = 0;
    for (const surface of surfaces.splice(0)) surface.dispose();
    for (const { texture, mesh } of labels.splice(0)) {
      texture.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    if (!storey.hasGeometry) return;
    positionSun(lighting.sun, storey.framing);
    addBase(storey);
    addFloors(storey.floors);
    for (const wall of storey.wallPieces)
      cutBox(wall.bounds, wall.wallKind, wall.exteriorSegmentId, true);
    for (const door of storey.doors)
      for (const leaf of door.leaves) addDoorLeaf(leaf, door.exteriorSegmentId);
    for (const window of storey.windows) {
      for (const frame of [...window.frame, ...window.mullions])
        cutBox(frame, "frame", window.exteriorSegmentId);
      cutBox(window.pane, "glass", window.exteriorSegmentId);
    }
    for (const object of storey.objects) furnish(group, object, box);
    for (const stair of storey.stairs) stairTreads(group, stair, box);
    for (const room of storey.roomLabels) {
      const label = createLabel(room, palette);
      labels.push(label);
      group.add(label.mesh);
    }
  };

  const setTheme = (theme: Viewer3dTheme): void => {
    palette = palettes[theme];
    background.setHex(palette.background);
    for (const [finish, material] of materials)
      material.color.setHex(palette[finish]);
    cap.color.setHex(palette.cap);
    ink.color.setHex(palette.ink);
    ink.opacity = palette.inkOpacity;
    lighting.sky.color.setHex(palette.sky);
    lighting.sky.groundColor.setHex(palette.ground);
    lighting.sky.intensity = palette.ambient;
    lighting.sun.color.setHex(palette.sun);
    lighting.sun.intensity = palette.sunlight;
    for (const label of labels) drawLabel(label, palette);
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

  setTheme("light");
  return { rebuild, setTheme, setWallHeights, orientLabels };
};
