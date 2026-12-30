import type { OperationList } from "./schema.js";

export type Point = Readonly<{ x: number; y: number }>;
export type Bounds = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;
export type Severity = "error" | "warning";
export type Named = Readonly<{ id: string; name: string }>;

export type Diagnostic = Readonly<{
  code: string;
  severity: Severity;
  message: string;
  location?: Readonly<Record<string, string>>;
  measured?: Readonly<{ value: number; unit: "cm"; limit?: number }>;
  suggestion?: string;
}>;

export type WallKind = "exterior" | "interior" | "virtual";

export type Wall = Named &
  Readonly<{
    a: Point;
    b: Point;
    thickness: number;
    kind: WallKind;
    heightCm?: number;
  }>;
export type Room = Named & Readonly<{ type: string; seed: Point }>;
export type Opening = Named &
  Readonly<{
    wall: string;
    type: "door" | "window";
    variant: string;
    offset: number;
    width: number;
    hinge?: "left" | "right";
    swing?: "in" | "out";
    glazed?: boolean;
    heightCm?: number;
    sillHeightCm?: number;
  }>;
export type ObjectBox = Named &
  Readonly<{
    label: string;
    kind?: string;
    center: Point;
    width: number;
    depth: number;
    height?: number;
    rotation: 0 | 90 | 180 | 270;
    clearance?: Readonly<{
      front: number;
      left: number;
      right: number;
      back: number;
    }>;
  }>;
export type SiteVariant =
  | "terrace"
  | "porch"
  | "driveway"
  | "eaves"
  | "column"
  | "entry_arrow";
export type SiteDirection = "north" | "south" | "east" | "west";
export type SiteElement = Named &
  Readonly<{
    variant: SiteVariant;
    bounds?: Bounds;
    points?: readonly Point[];
    direction?: SiteDirection;
    label?: string;
  }>;
export type Stair = Named &
  Readonly<{ run: string; direction: "up" | "down"; bounds: Bounds }>;
export type Void = Named & Readonly<{ bounds: Bounds }>;
export type Annotation = Named & Readonly<{ text: string; at: Point }>;
export type Dimension = Named &
  Readonly<{ a: Point; b: Point; offset: number }>;

export type Storey = Readonly<{
  id: string;
  levelId: string;
  walls: readonly Wall[];
  rooms: readonly Room[];
  openings: readonly Opening[];
  objects: readonly ObjectBox[];
  stairs: readonly Stair[];
  voids: readonly Void[];
  annotations: readonly Annotation[];
  dimensions: readonly Dimension[];
  sites?: readonly SiteElement[];
}>;
export type Level = Named &
  Readonly<{ elevationCm: number; order: number; wallHeightCm?: number }>;
export type SiteLocation = Readonly<{
  lat: number;
  lon: number;
  label?: string;
  timezone?: string;
}>;
export type PlanSite = Readonly<{
  topAzimuthDeg?: number;
  location?: SiteLocation;
}>;
export type HousePlan = Readonly<{
  schemaVersion: 1;
  revision: number;
  levels: readonly Level[];
  storeys: readonly Storey[];
  site?: PlanSite;
}>;
export type ResolvedRoom = Room &
  Readonly<{
    bounds: Bounds;
    areaCm2: number;
    netBounds: Bounds;
    netAreaCm2: number;
    perimeterCm: number;
    face: readonly Point[];
    netFace: readonly Point[];
  }>;
export type ResolvedStorey = Omit<Storey, "rooms"> &
  Readonly<{ rooms: readonly ResolvedRoom[]; bounds: Bounds }>;
export type ResolvedPlan = Omit<HousePlan, "storeys"> &
  Readonly<{ storeys: readonly ResolvedStorey[] }>;
export type Operation = OperationList[number];
export type Envelope<T> = Readonly<{
  ok: true;
  type: string;
  schemaVersion: 1;
  data: T;
  meta: Readonly<{ revision?: number; diagnostics?: readonly Diagnostic[] }>;
}>;
export type Failure = Readonly<{
  ok: false;
  schemaVersion: 1;
  error: Readonly<{
    type: "invalid_input" | "revision_conflict" | "not_found" | "internal";
    message: string;
    hint: string;
    diagnostics?: readonly Diagnostic[];
  }>;
}>;
export type FailureType =
  | "invalid_input"
  | "revision_conflict"
  | "not_found"
  | "internal";
