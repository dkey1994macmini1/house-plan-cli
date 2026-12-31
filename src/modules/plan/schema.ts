import * as Either from "effect/Either";
import * as JSONSchema from "effect/JSONSchema";
import * as Schema from "effect/Schema";
import { OpeningConfiguration } from "./domain-objects.js";
import { isGridAngle } from "./geometry.js";
import type { HousePlan, Opening } from "./model.js";
import { isValidIanaTimezone } from "./site.js";

const isGridCentimetre = (value: number) => Number.isInteger(value * 10);

const GridCentimetre = Schema.Number.pipe(
  Schema.filter((value) =>
    isGridCentimetre(value)
      ? undefined
      : "must be a finite centimetre with at most one decimal place",
  ),
);
const PositiveGridCentimetre = GridCentimetre.pipe(Schema.greaterThan(0));
export const ObjectRotation = Schema.Number.pipe(
  Schema.greaterThanOrEqualTo(0),
  Schema.lessThan(360),
  Schema.filter((value) =>
    isGridAngle(value)
      ? undefined
      : "must be a finite angle in [0, 360) with at most one decimal place",
  ),
);
const OptionalPositiveHeightCm = Schema.optionalWith(PositiveGridCentimetre, {
  exact: true,
});
const OptionalSillHeightCm = Schema.optionalWith(
  GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
  { exact: true },
);
const IntegerOrder = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isInteger(value) ? undefined : "must be an integer",
  ),
);
const Point = Schema.Struct({ x: GridCentimetre, y: GridCentimetre });
const Bounds = Schema.Struct({
  x: GridCentimetre,
  y: GridCentimetre,
  width: GridCentimetre.pipe(Schema.greaterThan(0)),
  height: GridCentimetre.pipe(Schema.greaterThan(0)),
});
const Named = Schema.Struct({ name: Schema.String });
const TopAzimuthDeg = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isFinite(value) && value >= 0 && value < 360
      ? undefined
      : "must be a finite azimuth in [0, 360)",
  ),
);
const Latitude = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isFinite(value) && value >= -90 && value <= 90
      ? undefined
      : "must be a finite latitude in [-90, 90]",
  ),
);
const Longitude = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isFinite(value) && value >= -180 && value <= 180
      ? undefined
      : "must be a finite longitude in [-180, 180]",
  ),
);
const SiteLocationSchema = Schema.Struct({
  lat: Latitude,
  lon: Longitude,
  label: Schema.optionalWith(Schema.String.pipe(Schema.minLength(1)), {
    exact: true,
  }),
  timezone: Schema.optionalWith(
    Schema.String.pipe(
      Schema.filter((value) =>
        isValidIanaTimezone(value)
          ? undefined
          : "must be a valid IANA timezone",
      ),
    ),
    { exact: true },
  ),
});
const PlanSiteSchema = Schema.Struct({
  topAzimuthDeg: Schema.optionalWith(TopAzimuthDeg, { exact: true }),
  location: Schema.optionalWith(SiteLocationSchema, { exact: true }),
});
const SiteOrientationOperation = Schema.Struct({
  kind: Schema.Literal("site.orientation.set"),
  topAzimuthDeg: TopAzimuthDeg,
});
const SiteLocationOperation = Schema.Struct({
  kind: Schema.Literal("site.location.set"),
  lat: Latitude,
  lon: Longitude,
  label: Schema.optionalWith(Schema.String.pipe(Schema.minLength(1)), {
    exact: true,
  }),
  timezone: Schema.optionalWith(
    Schema.String.pipe(
      Schema.filter((value) =>
        isValidIanaTimezone(value)
          ? undefined
          : "must be a valid IANA timezone",
      ),
    ),
    { exact: true },
  ),
});

const LevelOperation = Schema.Struct({
  kind: Schema.Literal("level.upsert"),
  name: Schema.String.pipe(Schema.minLength(1)),
  elevationCm: GridCentimetre,
  order: IntegerOrder,
  wallHeightCm: OptionalPositiveHeightCm,
});
const WallKindSchema = Schema.Literal("exterior", "interior", "virtual");
const SiteVariantSchema = Schema.Literal(
  "terrace",
  "porch",
  "driveway",
  "eaves",
  "column",
  "entry_arrow",
);
const SiteDirectionSchema = Schema.Literal("north", "south", "east", "west");

const WallOperation = Schema.Struct({
  kind: Schema.Literal("wall.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(
    Named,
    Schema.Struct({
      a: Point,
      b: Point,
      thickness: Schema.optionalWith(
        GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
        { exact: true },
      ),
      kind: WallKindSchema,
      heightCm: OptionalPositiveHeightCm,
    }),
  ),
});
const RoomOperation = Schema.Struct({
  kind: Schema.Literal("room.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(
    Named,
    Schema.Struct({ type: Schema.String, seed: Point }),
  ),
});
const OpeningEntityFields = Schema.Struct({
  wall: Schema.String.pipe(Schema.minLength(1)),
  type: Schema.Literal("door", "window"),
  variant: Schema.String,
  offset: GridCentimetre.pipe(Schema.greaterThan(0)),
  width: GridCentimetre.pipe(Schema.greaterThan(0)),
  hinge: Schema.optionalWith(Schema.Literal("left", "right"), {
    exact: true,
  }),
  swing: Schema.optionalWith(Schema.Literal("in", "out"), { exact: true }),
  glazed: Schema.optionalWith(Schema.Boolean, { exact: true }),
  heightCm: OptionalPositiveHeightCm,
  sillHeightCm: OptionalSillHeightCm,
});
const openingRejectsWindowGlazed = (
  opening: Readonly<
    Pick<Opening, "type" | "variant" | "hinge" | "swing" | "glazed">
  > & { readonly name: string },
): string | undefined =>
  new OpeningConfiguration(opening).isWindowWithGlazedFlag
    ? `Window '${opening.name}' cannot set glazed; windows are inherently glazed`
    : undefined;
const OpeningOperation = Schema.Struct({
  kind: Schema.Literal("opening.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(Named, OpeningEntityFields).pipe(
    Schema.filter(openingRejectsWindowGlazed),
  ),
});
export const ObjectDimension = GridCentimetre.pipe(Schema.greaterThan(0));
export const ObjectClearance = Schema.Struct({
  front: GridCentimetre,
  left: GridCentimetre,
  right: GridCentimetre,
  back: GridCentimetre,
});
const ObjectPlacement = {
  ...Named.fields,
  center: Point,
  rotation: ObjectRotation,
  kind: Schema.optionalWith(Schema.String, { exact: true }),
  height: Schema.optionalWith(ObjectDimension, { exact: true }),
  clearance: Schema.optionalWith(ObjectClearance, { exact: true }),
};
const ObjectOperation = Schema.Struct({
  kind: Schema.Literal("object.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.Struct({
    ...ObjectPlacement,
    preset: Schema.optionalWith(Schema.Never, { exact: true }),
    label: Schema.String,
    width: ObjectDimension,
    depth: ObjectDimension,
  }),
});
const PresetObjectOperation = Schema.Struct({
  ...ObjectOperation.fields,
  entity: Schema.Struct({
    ...ObjectPlacement,
    preset: Schema.String.pipe(Schema.minLength(1)),
    label: Schema.optionalWith(Schema.String, { exact: true }),
    width: Schema.optionalWith(ObjectDimension, { exact: true }),
    depth: Schema.optionalWith(ObjectDimension, { exact: true }),
  }),
});
const SiteOperation = Schema.Struct({
  kind: Schema.Literal("site.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(
    Named,
    Schema.Struct({
      variant: SiteVariantSchema,
      bounds: Schema.optionalWith(Bounds, { exact: true }),
      points: Schema.optionalWith(
        Schema.Array(Point).pipe(Schema.minItems(3)),
        { exact: true },
      ),
      direction: Schema.optionalWith(SiteDirectionSchema, { exact: true }),
      label: Schema.optionalWith(Schema.String, { exact: true }),
    }),
  ),
});
const StairOperation = Schema.Struct({
  kind: Schema.Literal("stair.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(
    Named,
    Schema.Struct({
      run: Schema.String.pipe(Schema.minLength(1)),
      direction: Schema.Literal("up", "down"),
      bounds: Bounds,
    }),
  ),
});
const VoidOperation = Schema.Struct({
  kind: Schema.Literal("void.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(Named, Schema.Struct({ bounds: Bounds })),
});
const AnnotationOperation = Schema.Struct({
  kind: Schema.Literal("annotation.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(
    Named,
    Schema.Struct({ text: Schema.String, at: Point }),
  ),
});
const DimensionOperation = Schema.Struct({
  kind: Schema.Literal("dimension.upsert"),
  level: Schema.String.pipe(Schema.minLength(1)),
  entity: Schema.extend(
    Named,
    Schema.Struct({
      a: Point,
      b: Point,
      offset: GridCentimetre,
    }),
  ),
});
const ResourceRemoveOperation = Schema.Struct({
  kind: Schema.Literal(
    "wall.remove",
    "room.remove",
    "opening.remove",
    "object.remove",
    "site.remove",
    "stair.remove",
    "void.remove",
    "annotation.remove",
    "dimension.remove",
  ),
  level: Schema.String.pipe(Schema.minLength(1)),
  name: Schema.String.pipe(Schema.minLength(1)),
});
const LevelRemoveOperation = Schema.Struct({
  kind: Schema.Literal("level.remove"),
  name: Schema.String.pipe(Schema.minLength(1)),
});

export const OperationSchema = Schema.Union(
  LevelOperation,
  WallOperation,
  RoomOperation,
  OpeningOperation,
  ObjectOperation,
  SiteOperation,
  SiteOrientationOperation,
  SiteLocationOperation,
  StairOperation,
  VoidOperation,
  AnnotationOperation,
  DimensionOperation,
  ResourceRemoveOperation,
  LevelRemoveOperation,
).annotations({
  identifier: "HousePlanOperation",
  title: "HousePlan operation",
});

export const operationKinds: readonly string[] =
  OperationSchema.members.flatMap((member) => member.fields.kind.literals);

export const OperationListSchema = Schema.Array(OperationSchema).annotations({
  identifier: "HousePlanOperationList",
  title: "HousePlan operation document",
});
export type OperationList = Schema.Schema.Type<typeof OperationListSchema>;

export const decodeOperations = Schema.decodeUnknownEither(OperationListSchema);

const ApplyOperationListSchema = Schema.Array(
  Schema.Union(...OperationSchema.members, PresetObjectOperation),
).annotations({
  identifier: "HousePlanApplyOperationList",
  title: "HousePlan apply operation document",
});

export const decodeApplyOperations = Schema.decodeUnknownEither(
  ApplyOperationListSchema,
);
export type ApplyOperationList = Schema.Schema.Type<
  typeof ApplyOperationListSchema
>;
export type PresetObjectOperation = Schema.Schema.Type<
  typeof PresetObjectOperation
>;

export const validateOpeningVariants = (
  operations: ApplyOperationList,
): string | undefined => {
  for (const operation of operations) {
    if (operation.kind !== "opening.upsert") continue;
    const { type, variant, hinge, swing } = operation.entity;
    const validVariant =
      type === "door"
        ? ["single", "double", "sliding", "overhead"].includes(variant)
        : ["fixed", "casement", "tilt-turn", "sliding"].includes(variant);
    if (!validVariant)
      return `Opening '${operation.entity.name}' has unsupported ${type} variant '${variant}'`;
    const configuration = new OpeningConfiguration(operation.entity);
    if (configuration.isWindowWithGlazedFlag)
      return `Window '${operation.entity.name}' cannot set glazed; windows are inherently glazed`;
    if (configuration.requiresHingeAndSwing && (!hinge || !swing))
      return `Hinged door '${operation.entity.name}' requires hinge and swing`;
    if (configuration.forbidsHingeAndSwing && (hinge || swing))
      return `Opening '${operation.entity.name}' cannot have hinge or swing`;
  }
  return undefined;
};

export const operationJsonSchema = (): JSONSchema.JsonSchema7Root =>
  JSONSchema.make(ApplyOperationListSchema, { target: "jsonSchema7" });

const Identifier = Schema.String.pipe(Schema.minLength(1));
const PersistedNamed = Schema.Struct({ id: Identifier, name: Identifier });
const PersistedPoint = Schema.Struct({ x: GridCentimetre, y: GridCentimetre });
const PersistedBounds = Schema.Struct({
  x: GridCentimetre,
  y: GridCentimetre,
  width: GridCentimetre.pipe(Schema.greaterThan(0)),
  height: GridCentimetre.pipe(Schema.greaterThan(0)),
});
const PersistedWall = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    a: PersistedPoint,
    b: PersistedPoint,
    thickness: GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
    kind: WallKindSchema,
    heightCm: OptionalPositiveHeightCm,
  }),
);
const PersistedRoom = Schema.extend(
  PersistedNamed,
  Schema.Struct({ type: Schema.String, seed: PersistedPoint }),
);
const PersistedOpening = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    wall: Identifier,
    type: Schema.Literal("door", "window"),
    variant: Schema.String,
    offset: GridCentimetre.pipe(Schema.greaterThan(0)),
    width: GridCentimetre.pipe(Schema.greaterThan(0)),
    hinge: Schema.optionalWith(Schema.Literal("left", "right"), {
      exact: true,
    }),
    swing: Schema.optionalWith(Schema.Literal("in", "out"), { exact: true }),
    glazed: Schema.optionalWith(Schema.Boolean, { exact: true }),
    heightCm: OptionalPositiveHeightCm,
    sillHeightCm: OptionalSillHeightCm,
  }),
).pipe(Schema.filter(openingRejectsWindowGlazed));
const PersistedObject = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    label: Schema.String,
    kind: Schema.optionalWith(Schema.String, { exact: true }),
    center: PersistedPoint,
    width: GridCentimetre.pipe(Schema.greaterThan(0)),
    depth: GridCentimetre.pipe(Schema.greaterThan(0)),
    height: Schema.optionalWith(ObjectDimension, { exact: true }),
    rotation: ObjectRotation,
    clearance: Schema.optionalWith(
      Schema.Struct({
        front: GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
        left: GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
        right: GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
        back: GridCentimetre.pipe(Schema.greaterThanOrEqualTo(0)),
      }),
      { exact: true },
    ),
  }),
);
const PersistedSite = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    variant: SiteVariantSchema,
    bounds: Schema.optionalWith(PersistedBounds, { exact: true }),
    points: Schema.optionalWith(
      Schema.Array(PersistedPoint).pipe(Schema.minItems(3)),
      { exact: true },
    ),
    direction: Schema.optionalWith(SiteDirectionSchema, { exact: true }),
    label: Schema.optionalWith(Schema.String, { exact: true }),
  }),
);
const PersistedStair = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    run: Identifier,
    direction: Schema.Literal("up", "down"),
    bounds: PersistedBounds,
  }),
);
const PersistedVoid = Schema.extend(
  PersistedNamed,
  Schema.Struct({ bounds: PersistedBounds }),
);
const PersistedAnnotation = Schema.extend(
  PersistedNamed,
  Schema.Struct({ text: Schema.String, at: PersistedPoint }),
);
const PersistedDimension = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    a: PersistedPoint,
    b: PersistedPoint,
    offset: GridCentimetre,
  }),
);
const PersistedStorey = Schema.Struct({
  id: Identifier,
  levelId: Identifier,
  walls: Schema.Array(PersistedWall),
  rooms: Schema.Array(PersistedRoom),
  openings: Schema.Array(PersistedOpening),
  objects: Schema.Array(PersistedObject),
  stairs: Schema.Array(PersistedStair),
  voids: Schema.Array(PersistedVoid),
  annotations: Schema.Array(PersistedAnnotation),
  dimensions: Schema.Array(PersistedDimension),
  sites: Schema.optionalWith(Schema.Array(PersistedSite), { exact: true }),
});
const PersistedLevel = Schema.extend(
  PersistedNamed,
  Schema.Struct({
    elevationCm: GridCentimetre,
    order: IntegerOrder,
    wallHeightCm: OptionalPositiveHeightCm,
  }),
);
export const HousePlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  revision: Schema.Number.pipe(Schema.int(), Schema.greaterThanOrEqualTo(0)),
  levels: Schema.Array(PersistedLevel),
  storeys: Schema.Array(PersistedStorey),
  site: Schema.optionalWith(PlanSiteSchema, { exact: true }),
});

export const decodeHousePlan = (input: unknown): HousePlan => {
  const decoded = Schema.decodeUnknownEither(HousePlanSchema)(input);
  if (Either.isLeft(decoded)) throw new Error(String(decoded.left));
  return decoded.right as HousePlan;
};
