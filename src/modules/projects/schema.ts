import { isAbsolute } from "node:path";
import * as Schema from "effect/Schema";
import { WebhookConfigSchema } from "../comments/schema.js";

export const projectSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
export const maxProjectSlugLength = 64;

export const ProjectSlugSchema = Schema.String.pipe(
  Schema.minLength(1),
  Schema.maxLength(maxProjectSlugLength),
  Schema.pattern(projectSlugPattern),
  Schema.brand("ProjectSlug"),
);
export type ProjectSlug = typeof ProjectSlugSchema.Type;

const NonEmptyTextSchema = Schema.String.pipe(
  Schema.minLength(1),
  Schema.filter((value) =>
    value.trim().length > 0 ? undefined : "must not be empty",
  ),
);

const AbsolutePathSchema = Schema.String.pipe(
  Schema.minLength(1),
  Schema.filter((value) =>
    isAbsolute(value) ? undefined : "must be an absolute path",
  ),
);

export const RegisterPortSchema = Schema.Number.pipe(
  Schema.int(),
  Schema.between(1, 65535),
);

export const AttachedAgentConfigSchema = Schema.Struct({
  label: NonEmptyTextSchema,
  instructions: Schema.optionalWith(Schema.String, { exact: true }),
});
export interface AttachedAgentConfig
  extends Schema.Schema.Type<typeof AttachedAgentConfigSchema> {}

export const ProjectWatcherConfigSchema = Schema.Struct({
  registerPort: Schema.optionalWith(RegisterPortSchema, { exact: true }),
  cursorPath: Schema.optionalWith(AbsolutePathSchema, { exact: true }),
  webhook: Schema.optionalWith(WebhookConfigSchema, { exact: true }),
});
export interface ProjectWatcherConfig
  extends Schema.Schema.Type<typeof ProjectWatcherConfigSchema> {}

export const ProjectEntrySchema = Schema.Struct({
  slug: ProjectSlugSchema,
  name: NonEmptyTextSchema,
  planPath: AbsolutePathSchema,
  commentsPath: Schema.optionalWith(AbsolutePathSchema, { exact: true }),
  versionsDir: Schema.optionalWith(AbsolutePathSchema, { exact: true }),
  agent: AttachedAgentConfigSchema,
  watcher: ProjectWatcherConfigSchema,
});
export interface ProjectEntry
  extends Schema.Schema.Type<typeof ProjectEntrySchema> {}

export const ProjectRegistrySchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  activeProject: Schema.optionalWith(ProjectSlugSchema, { exact: true }),
  projects: Schema.Array(ProjectEntrySchema),
});
export interface ProjectRegistry
  extends Schema.Schema.Type<typeof ProjectRegistrySchema> {}

export const decodeProjectEntry =
  Schema.decodeUnknownEither(ProjectEntrySchema);
export const decodeProjectRegistry = Schema.decodeUnknownEither(
  ProjectRegistrySchema,
);
