import type { HousePlan } from "../plan/index.js";
import type { AreaMode, RenderStyle } from "../render/index.js";

export type EntityKind =
  | "room"
  | "wall"
  | "opening"
  | "object"
  | "stair"
  | "void"
  | "site";

export type EntityHit = Readonly<{
  kind: EntityKind;
  id: string;
  name: string;
  bounds: Readonly<{
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
}>;

/** Consumer-owned project identity shape embedded in the served viewer. */
export type ProjectIdentity = Readonly<{
  slug: string;
  name: string;
  agentLabel: string;
  agentInstructions?: string;
}>;

/** Minimal sidecar shape the viewer shell renders; comments owns persistence. */
export type CommentSidecar = Readonly<{
  schemaVersion?: 1;
  planRevision?: number;
  threads: readonly unknown[];
  eventSeq: number;
  events?: readonly unknown[];
  webhook?: unknown;
}>;

/** Minimal project switcher entry embedded in the served viewer. */
export type ProjectSwitcherEntry = Readonly<{
  slug: string;
  name: string;
  agentLabel: string;
}>;

export type RenderHtmlInput = Readonly<{
  plan: HousePlan;
  sidecar: CommentSidecar;
  /** Render a single storey when set; otherwise every storey is tabbed. */
  levelName?: string;
  style: RenderStyle;
  areaMode?: AreaMode;
  served: boolean;
  /** URL prefix for preview PNG assets (`/api/assets/` when served, relative path for file://). */
  assetsBase: string;
  /** Project-scoped comments API endpoint when served (`/api/comments` by default). */
  apiBase?: string;
  /** Project-scoped versions API endpoint when served (`/api/versions` by default). */
  versionsApi?: string;
  /** Project-scoped plan view API endpoint when served (`/api/plan` by default). */
  planApi?: string;
  /** Active project identity; omitted in offline export. */
  project?: ProjectIdentity;
  /** Registered projects; absent outside registry mode. */
  projects?: readonly ProjectSwitcherEntry[];
}>;

export type RenderHtmlFileInput = RenderHtmlInput &
  Readonly<{
    outPath: string;
    sidecarPath: string;
    protectedInputs: readonly string[];
    overwrite: boolean;
  }>;

export type RenderHtmlResult = Readonly<{
  path: string;
  format: "html";
  levels: readonly string[];
  level?: string;
  sidecar: string;
  threads: number;
}>;
