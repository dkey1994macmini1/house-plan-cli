import * as Schema from "effect/Schema";

export const manifestFileName = "manifest.json";
export const snapshotPlanFileName = "plan.houseplan.json";
export const snapshotCommentsFileName = "comments.json";
export const revertAuditNoteType = "version.reverted";
export const maxVersionIdLength = 128;

export const versionIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

const SafeIdentifier = Schema.String.pipe(
  Schema.minLength(1),
  Schema.maxLength(maxVersionIdLength),
  Schema.pattern(versionIdPattern),
  Schema.filter((value) =>
    value.includes("..") ? "must not contain '..'" : undefined,
  ),
);

const SnapshotFileName = Schema.String.pipe(
  Schema.minLength(1),
  Schema.maxLength(255),
  Schema.pattern(/^[A-Za-z0-9._-]+$/u),
  Schema.filter((value) =>
    value === "." || value === ".." ? "must be a file name" : undefined,
  ),
);

const Sha256Hex = Schema.String.pipe(Schema.pattern(/^[0-9a-f]{64}$/u));
const NonNegativeInteger = Schema.Number.pipe(
  Schema.int(),
  Schema.greaterThanOrEqualTo(0),
);
const NonEmptyText = Schema.String.pipe(Schema.minLength(1));

export const VersionManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: SafeIdentifier,
  label: Schema.optionalWith(NonEmptyText, { exact: true }),
  createdAt: NonEmptyText,
  planRevision: NonNegativeInteger,
  planFile: SnapshotFileName,
  commentsFile: SnapshotFileName,
  checksums: Schema.Struct({
    plan: Sha256Hex,
    comments: Sha256Hex,
  }),
});
export interface VersionManifest
  extends Schema.Schema.Type<typeof VersionManifestSchema> {}

export const VersionAuditNoteSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: SafeIdentifier,
  type: Schema.Literal("version.reverted"),
  versionId: SafeIdentifier,
  fromRevision: NonNegativeInteger,
  toRevision: NonNegativeInteger,
  createdAt: NonEmptyText,
  planSha256: Sha256Hex,
});
export interface VersionAuditNote
  extends Schema.Schema.Type<typeof VersionAuditNoteSchema> {}

export const decodeVersionManifest = Schema.decodeUnknownEither(
  VersionManifestSchema,
);
export const decodeVersionAuditNote = Schema.decodeUnknownEither(
  VersionAuditNoteSchema,
);
