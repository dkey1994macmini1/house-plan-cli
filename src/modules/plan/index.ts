export {
  type BuiltInFurnitureKind,
  builtInFurnitureKinds,
  isBuiltInFurnitureKind,
} from "../../shared/furniture-kind.js";
export {
  defaultPreviewWallHeightCm,
  OpeningConfiguration,
  type OpeningVerticalBounds,
  PlanObject,
  RoomSeed,
  SiteFeature,
  StairOccurrence,
  WallSegment,
} from "./domain-objects.js";
export {
  boundsOverlap,
  canonicalAngle,
  canonicalCentimetre,
  faceVertices,
  isGridAngle,
  isGridCentimetre,
  type OrientedRect,
  orientedRectBounds,
  orientedRectContainsBounds,
  orientedRectHorizontalChordWidth,
} from "./geometry.js";
export type {
  Annotation,
  Bounds,
  Diagnostic,
  Dimension,
  Envelope,
  Failure,
  HousePlan,
  Level,
  ObjectBox,
  Opening,
  Operation,
  PlanSite,
  Point,
  ResolvedPlan,
  ResolvedRoom,
  ResolvedStorey,
  Room,
  SiteDirection,
  SiteElement,
  SiteLocation,
  SiteVariant,
  Stair,
  Storey,
  Void,
  Wall,
  WallKind,
} from "./model.js";
export { apply } from "./mutation.js";
export { resolvePlan } from "./resolution.js";
export { emptyPlan, failure, success } from "./result.js";
export {
  type ApplyOperationList,
  decodeApplyOperations,
  decodeHousePlan,
  decodeOperations,
  ObjectClearance,
  ObjectDimension,
  ObjectRotation,
  OperationSchema,
  operationJsonSchema,
  operationKinds,
  type PresetObjectOperation,
  validateOpeningVariants,
} from "./schema.js";
export {
  type CardinalDirection,
  cardinalDirections,
  compassDirectionFor,
  defaultSiteLocation,
  defaultSiteTopAzimuthDeg,
  isValidIanaTimezone,
  normalizeTopAzimuthDeg,
  parseTopAzimuthInput,
} from "./site.js";
export type { ConnectingStairRun } from "./stair-runs.js";
export { connectingStairRuns } from "./stair-runs.js";
export type {
  PlanSurvey,
  RoomFilteredSurvey,
  RoomFilteredSurveyLevel,
  SurveyConnection,
  SurveyFace,
  SurveyLevel,
  SurveyObject,
  SurveyOpening,
  SurveyRoom,
  SurveySite,
  SurveyStair,
  SurveyVoid,
} from "./survey.js";
export { filterSurveyByRooms, surveyPlan } from "./survey.js";
export type { DerivedFace } from "./topology.js";
export {
  DerivedTopology,
  netFacePolygon,
  netPolygonAreaCm2,
  pointStrictlyInsideFace,
} from "./topology.js";
export type { TransformMode, TransformOptions } from "./transform.js";
export { transformModes, transformPlan } from "./transform.js";
export { validate } from "./validation.js";
