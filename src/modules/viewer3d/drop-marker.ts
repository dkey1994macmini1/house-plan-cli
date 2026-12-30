import {
  CircleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  type Scene,
  SphereGeometry,
} from "three";
import type { HorizontalPoint } from "./model.js";

/** Lifts the marker off the slab so it never z-fights with the floor top. */
export const dropMarkerLiftCm = 1.5;

const markerColors = {
  light: { accent: 0xb77355 },
  dark: { accent: 0xd99570 },
} as const;

export type DropMarkerTheme = keyof typeof markerColors;

export type DropMarker = Readonly<{
  show: (point: HorizontalPoint) => void;
  hide: () => void;
  setTheme: (theme: DropMarkerTheme) => void;
  isVisible: () => boolean;
}>;

const markerMaterial = (): MeshBasicMaterial =>
  new MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });

const placedMesh = <T extends Mesh>(
  parent: Group,
  name: string,
  mesh: T,
  y: number,
  renderOrder: number,
): T => {
  mesh.name = name;
  mesh.position.y = y;
  mesh.renderOrder = renderOrder;
  parent.add(mesh);
  return mesh;
};

/** Ground ring around the exact floor point where the person will land. */
const addGroundTarget = (group: Group, material: MeshBasicMaterial): void => {
  const ring = new Mesh(new RingGeometry(16, 22, 40), material);
  ring.rotation.x = -Math.PI / 2;
  placedMesh(group, "drop-marker-ring", ring, dropMarkerLiftCm, 3);

  const dot = new Mesh(new CircleGeometry(4.5, 28), material);
  dot.rotation.x = -Math.PI / 2;
  placedMesh(group, "drop-marker-dot", dot, dropMarkerLiftCm, 4);
};

/** Miniature standing pegman silhouette anchored above the target ring. */
const addPegmanPin = (group: Group, material: MeshBasicMaterial): void => {
  const pin = new Group();
  pin.name = "drop-marker-pin";
  pin.position.y = dropMarkerLiftCm;
  group.add(pin);

  const head = new Mesh(new SphereGeometry(4.2, 18, 12), material);
  placedMesh(pin, "drop-marker-head", head, 33, 5);

  const torso = new Mesh(new CylinderGeometry(3.2, 3.8, 13, 16), material);
  placedMesh(pin, "drop-marker-torso", torso, 23, 5);

  const legGeometry = new CylinderGeometry(1.35, 1.35, 11, 12);
  for (const side of [-1, 1]) {
    const leg = new Mesh(legGeometry, material);
    leg.rotation.z = side * 0.12;
    placedMesh(
      pin,
      `drop-marker-leg-${side < 0 ? "left" : "right"}`,
      leg,
      10,
      5,
    );
    leg.position.x = side * 2.4;
  }
};

export const createDropMarker = (scene: Scene): DropMarker => {
  const group = new Group();
  group.name = "drop-marker";
  group.visible = false;
  scene.add(group);

  const material = markerMaterial();
  material.side = DoubleSide;
  material.opacity = 0.92;
  material.color.setHex(markerColors.light.accent);

  addGroundTarget(group, material);
  addPegmanPin(group, material);

  return {
    show(point) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) {
        group.visible = false;
        return;
      }
      group.position.set(point.x, 0, point.z);
      group.visible = true;
    },
    hide() {
      group.visible = false;
    },
    setTheme(theme) {
      material.color.setHex(markerColors[theme].accent);
    },
    isVisible: () => group.visible,
  };
};
