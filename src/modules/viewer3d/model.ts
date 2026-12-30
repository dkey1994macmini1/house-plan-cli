/** Public 3D scene data shapes. All lengths are centimetres in world space (Y-up, X = plan x, Z = -plan y). */

export type WallMode = "cutaway" | "section" | "full";

export type Vec3 = Readonly<{ x: number; y: number; z: number }>;
export type HorizontalPoint = Readonly<{ x: number; z: number }>;
export type HorizontalDirection = Readonly<{ x: number; z: number }>;

export type AxisAlignedBox3d = Readonly<{
  min: Vec3;
  max: Vec3;
}>;

export type WallPieceRole = "wall_span" | "lintel" | "sill";

export type WallPiece3d = Readonly<{
  id: string;
  wallId: string;
  wallName: string;
  wallKind: "exterior" | "interior";
  role: WallPieceRole;
  /** Exterior cutaway segment id when this piece belongs to an exterior wall, otherwise null. */
  exteriorSegmentId: string | null;
  bounds: AxisAlignedBox3d;
}>;

/** Which end of a leaf face can carry latch hardware; null for overhead leaves. */
export type LeafLatchSide = "min" | "max" | "center";

export type DoorLeafGeometry3d = Readonly<{
  bounds: AxisAlignedBox3d;
  widthAxis: "x" | "z";
  latchSide: LeafLatchSide | null;
  /** Horizontal wood panel segments for overhead doors; empty for solid leaves. */
  panels: readonly AxisAlignedBox3d[];
  /** Wooden perimeter frame and mullion bars for glazed leaves; empty for solid leaves. */
  frame: readonly AxisAlignedBox3d[];
  /** Translucent glass panes, including overhead top-panel lites; empty for solid leaves. */
  glass: readonly AxisAlignedBox3d[];
}>;

export type DoorLeaf3d = Readonly<{
  id: string;
  kind: "hinged" | "sliding" | "overhead";
  glazed: boolean;
  hingeSide: "left" | "right" | null;
  hinge: HorizontalPoint | null;
  openEnd: HorizontalPoint | null;
  /** Closed-position endpoint for hinged leaves; null for sliding and overhead leaves. */
  closedEnd: HorizontalPoint | null;
  /** Latch side on the open leaf face; null for overhead leaves. */
  latchSide: LeafLatchSide | null;
  /** Horizontal axis the open leaf spans along in world space. */
  widthAxis: "x" | "z";
  /** Open-pose geometry (the default scene derivation). */
  bounds: AxisAlignedBox3d;
  thicknessCm: number;
  /** Horizontal wood panel segments for overhead doors; empty for solid leaves. */
  panels: readonly AxisAlignedBox3d[];
  /** Wooden perimeter frame and mullion bars for glazed leaves; empty for solid leaves. */
  frame: readonly AxisAlignedBox3d[];
  /** Translucent glass panes, including overhead top-panel lites; empty for solid leaves. */
  glass: readonly AxisAlignedBox3d[];
  /** Closed-pose geometry flush inside the door opening. */
  closed: DoorLeafGeometry3d;
}>;

export type Door3d = Readonly<{
  /** Opening id. */
  id: string;
  name: string;
  wallId: string;
  wallName: string;
  variant: string;
  glazed: boolean;
  exteriorSegmentId: string | null;
  offsetCm: number;
  widthCm: number;
  sillHeightCm: number;
  heightCm: number;
  topHeightCm: number;
  authored: boolean;
  clamped: boolean;
  openingBounds: AxisAlignedBox3d;
  leaves: readonly DoorLeaf3d[];
}>;

export type MullionCue = "none" | "vertical" | "horizontal";

export type WindowSashMotion3d = Readonly<{
  /** Hinge pivot for swinging sashes, or closed reference point for sliding/tilting panes. */
  pivot: HorizontalPoint;
  /** Rotation about the vertical axis at `pivot` when the sash is fully open. */
  openRotationYRadians: number;
  /** Translation applied to the sash when fully open, in world centimetres. */
  openTranslation: Vec3;
}>;

export type Window3d = Readonly<{
  /** Opening id. */
  id: string;
  name: string;
  wallId: string;
  wallName: string;
  variant: string;
  exteriorSegmentId: string | null;
  offsetCm: number;
  widthCm: number;
  sillHeightCm: number;
  heightCm: number;
  topHeightCm: number;
  authored: boolean;
  clamped: boolean;
  mullionCue: MullionCue;
  /** Horizontal axis the window opening spans along in world space. */
  widthAxis: "x" | "z";
  openingBounds: AxisAlignedBox3d;
  /** Wooden perimeter casing including the sill ledge. */
  frame: readonly AxisAlignedBox3d[];
  pane: AxisAlignedBox3d;
  /** Vertical or horizontal mullion bars for the default appearance. */
  mullions: readonly AxisAlignedBox3d[];
  /** Openable sash motion; null for fixed windows whose glazing never moves. */
  sashMotion: WindowSashMotion3d | null;
}>;

export type FloorFinish = "oak" | "stone" | "terracotta";

export type RoomLabel3d = Readonly<{
  name: string;
  areaM2: number;
  x: number;
  z: number;
  width: number;
}>;

export type Object3d = Readonly<{
  name: string;
  label: string;
  kind?: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  height?: number;
  rotation: number;
}>;

export type Stair3d = Readonly<{
  x: number;
  z: number;
  width: number;
  depth: number;
  direction: "up" | "down";
  riseCm: number;
}>;

export type FloorRectangle3d = Readonly<{
  id: string;
  /** Minimum world X of the rectangle (cm). */
  x: number;
  /** Minimum world Z of the rectangle (cm). */
  z: number;
  width: number;
  depth: number;
  y: number;
  finish: FloorFinish;
}>;

export type ExteriorWallSegment3d = Readonly<{
  id: string;
  wallId: string;
  wallName: string;
  start: HorizontalPoint;
  end: HorizontalPoint;
  /** Unit horizontal vector pointing from the storey interior toward the outside. */
  outwardNormal: HorizontalDirection;
}>;

export type SceneFraming3d = Readonly<{
  min: Vec3;
  max: Vec3;
  center: Vec3;
  radiusCm: number;
}>;

export type CutawayState = Readonly<{
  cutSegmentIds: readonly string[];
  stubHeightCm: number;
}>;

export type RoofShadowPanel3d = Readonly<{
  x: number;
  z: number;
  width: number;
  depth: number;
  y: number;
}>;

export type SiteOrientation3d = Readonly<{
  topAzimuthDeg: number;
  isExplicit: boolean;
}>;

export type SiteLocation3d = Readonly<{
  lat: number;
  lon: number;
  label: string | null;
  /** IANA zone, or null when an explicit custom location has no timezone. */
  timezone: string | null;
  isDefault: boolean;
}>;

export type Storey3dScene = Readonly<{
  storeyId: string;
  levelId: string;
  levelName: string;
  elevationCm: number;
  wallPieces: readonly WallPiece3d[];
  doors: readonly Door3d[];
  windows: readonly Window3d[];
  floors: readonly FloorRectangle3d[];
  roomLabels: readonly RoomLabel3d[];
  objects: readonly Object3d[];
  stairs: readonly Stair3d[];
  hasVoids: boolean;
  exteriorSegments: readonly ExteriorWallSegment3d[];
  framing: SceneFraming3d;
  roofShadow: readonly RoofShadowPanel3d[];
  hasGeometry: boolean;
  emptyNotice: string | null;
}>;

export type Plan3dScene = Readonly<{
  units: "cm";
  siteOrientation: SiteOrientation3d;
  siteLocation: SiteLocation3d;
  storeys: readonly Storey3dScene[];
}>;
