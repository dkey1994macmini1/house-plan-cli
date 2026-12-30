export { viewer3dBundleSource } from "./bundle.js";
export {
  evaluateExteriorCutaway,
  exteriorCutawayStubHeightCm,
} from "./cutaway.js";
export {
  defaultFurnitureHeightCm,
  type FurnitureFinish,
  type FurniturePartSpec,
  furnitureParts,
} from "./furniture.js";
export type {
  AxisAlignedBox3d,
  CutawayState,
  Door3d,
  DoorLeaf3d,
  ExteriorWallSegment3d,
  FloorRectangle3d,
  HorizontalDirection,
  HorizontalPoint,
  MullionCue,
  Plan3dScene,
  SceneFraming3d,
  Storey3dScene,
  Vec3,
  WallPiece3d,
  WallPieceRole,
  Window3d,
} from "./model.js";
export { buildPlan3dScene } from "./scene.js";
