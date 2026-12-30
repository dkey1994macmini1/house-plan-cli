export {
  maxAreaDrawingPoints,
  maxAreaDrawingStrokes,
} from "./area-drawing-limits.js";
export {
  areaStrokeAttributes,
  areaStrokeColor,
  areaStrokeOptionsForBounds,
} from "./area-stroke.js";
export {
  buildEntityIndex,
  PlanEntityCatalog,
} from "./entity-index.js";
export { escapeJsonForScript } from "./escape.js";
export {
  type FreehandPoint,
  type FreehandStrokeOptions,
  perfectFreehandBrowserSource,
  strokeToSvgPath,
} from "./perfect-freehand.js";
export {
  type PlanLevelViewUpdate,
  type PlanViewUpdate,
  renderHtmlDocument,
  renderHtmlToFile,
  renderPlanViewUpdate,
} from "./render-html.js";
export {
  browserTransitionScript,
  transitionProposalLocally,
  transitionThreadStatusLocally,
} from "./transitions.js";
export type {
  CommentSidecar,
  EntityHit,
  EntityKind,
  ProjectIdentity,
  ProjectSwitcherEntry,
  RenderHtmlFileInput,
  RenderHtmlInput,
  RenderHtmlResult,
} from "./types.js";
