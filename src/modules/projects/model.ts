import * as Either from "effect/Either";
import type {
  AttachedAgentConfig,
  ProjectEntry,
  ProjectRegistry,
  ProjectSlug,
  ProjectWatcherConfig,
} from "./schema.js";

export type {
  AttachedAgentConfig,
  ProjectEntry,
  ProjectRegistry,
  ProjectSlug,
  ProjectWatcherConfig,
};

export type ProjectsErrorType = "invalid_input" | "not_found" | "internal";

export class ProjectsError extends Error {
  constructor(
    readonly type: ProjectsErrorType,
    message: string,
    readonly hint: string,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ProjectsError";
  }
}

export type ProjectsResult<T> = Either.Either<T, ProjectsError>;

export const projectsSuccess = <T>(value: T): ProjectsResult<T> =>
  Either.right(value);

export const projectsFailure = <T = never>(
  type: ProjectsErrorType,
  message: string,
  hint: string,
  cause?: unknown,
): ProjectsResult<T> =>
  Either.left(new ProjectsError(type, message, hint, cause));

export const unwrapProjects = <T>(result: ProjectsResult<T>): T => {
  if (Either.isLeft(result)) throw result.left;
  return result.right;
};

export type ProjectPathSet = Readonly<{
  planPath: string;
  sidecarPath: string;
  assetsDir: string;
  versionsDir: string;
}>;

export type ProjectIdentity = Readonly<{
  slug: string;
  name: string;
  agentLabel: string;
  agentInstructions?: string;
}>;

export type ProjectView = ProjectEntry &
  Readonly<{
    paths: ProjectPathSet;
  }>;

export type ProjectAgentDraft = Readonly<{
  label: string;
  instructions?: string;
}>;

export type ProjectWebhookDraft = Readonly<{
  url: string;
  allowRemote: boolean;
}>;

export type ProjectWatcherDraft = Readonly<{
  registerPort?: number;
  cursorPath?: string;
  webhook?: ProjectWebhookDraft;
}>;

export type AddProjectInput = Readonly<{
  slug: string;
  name: string;
  planPath: string;
  commentsPath?: string;
  versionsDir?: string;
  agent: ProjectAgentDraft;
  watcher?: ProjectWatcherDraft;
}>;

export type ProjectChanges = Readonly<{
  name?: string;
  planPath?: string;
  commentsPath?: string;
  versionsDir?: string;
  agentLabel?: string;
  agentInstructions?: string;
  registerPort?: number;
  cursorPath?: string;
  webhook?: ProjectWebhookDraft;
}>;

export type RegistryListing = Readonly<{
  registryPath: string;
  activeProject: ProjectSlug | null;
  projects: readonly ProjectView[];
}>;

export type RegistryProjectResult = Readonly<{
  registryPath: string;
  activeProject: ProjectSlug | null;
  project: ProjectView;
}>;

export type RegistryRemovalResult = Readonly<{
  registryPath: string;
  activeProject: ProjectSlug | null;
  removed: ProjectView;
}>;

export type ResolvedProjectSource = Readonly<{
  registryPath: string;
  project: ProjectEntry;
  paths: ProjectPathSet;
}>;
