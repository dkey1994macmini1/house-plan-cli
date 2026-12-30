import * as Schema from "effect/Schema";
import { ObjectClearance, ObjectDimension } from "../plan/schema.js";

const PresetId = Schema.String.pipe(
  Schema.filter((id) => id.trim().length > 0 || "must be a nonblank preset ID"),
);
const Clearance = ObjectClearance.pipe(
  Schema.filter(
    (clearance) =>
      Object.values(clearance).every((side) => side >= 0) ||
      "clearance sides must be nonnegative",
  ),
);
const ErgonomicGuideline = Schema.String.pipe(
  Schema.filter(
    (line) =>
      line.trim().length > 0 || "ergonomic guideline must be a nonblank string",
  ),
);

const PresetDefinition = Schema.Struct({
  id: PresetId,
  extends: Schema.optionalWith(PresetId, { exact: true }),
  kind: Schema.optionalWith(Schema.String, { exact: true }),
  label: Schema.optionalWith(Schema.String, { exact: true }),
  width: Schema.optionalWith(ObjectDimension, { exact: true }),
  depth: Schema.optionalWith(ObjectDimension, { exact: true }),
  height: Schema.optionalWith(ObjectDimension, { exact: true }),
  clearance: Schema.optionalWith(Clearance, { exact: true }),
  ergonomics: Schema.optionalWith(Schema.Array(ErgonomicGuideline), {
    exact: true,
  }),
});

export type PresetDefinition = typeof PresetDefinition.Type;
export const CatalogDocument = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  presets: Schema.Array(PresetDefinition),
});
export type CatalogDocument = typeof CatalogDocument.Type;

export type PresetDefaults = Readonly<{
  width: number;
  depth: number;
  height: number;
  label: string;
  kind?: string;
  clearance?: typeof Clearance.Type;
  ergonomics?: readonly string[];
}>;

export type ResolvedPreset = PresetDefaults &
  Readonly<{ id: string; extends?: string; source: "built-in" | "custom" }>;
