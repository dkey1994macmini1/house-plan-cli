import { Effect } from "effect";
import {
  CommentsError,
  type VersionsServicePort,
} from "../modules/comments/index.js";
import { ArtifactSafetyError } from "../modules/filesystem/index.js";
import { FurnitureError } from "../modules/furniture/index.js";
import { ProjectsError } from "../modules/projects/index.js";
import { UnknownLevelError } from "../modules/render/index.js";
import { VersionsError } from "../modules/versions/index.js";
import { CommandError, commandErrorFrom } from "./errors.js";

const commandErrorFromComments = (cause: unknown): CommandError => {
  if (cause instanceof CommentsError) return commandErrorFrom(cause, cause);
  if (cause instanceof ArtifactSafetyError)
    return new CommandError({
      type: "invalid_input",
      message: cause.rejection.message,
      hint: cause.rejection.hint,
      exit: 2,
      cause,
    });
  if (cause instanceof UnknownLevelError)
    return new CommandError({
      type: "not_found",
      message: cause.message,
      hint: "Create the level or fix the argument.",
      exit: 5,
      cause,
    });
  return commandErrorFrom(
    {
      type: "internal",
      message: String(cause),
      hint: "Check paths, permissions and retry.",
    },
    cause,
  );
};

const commentsEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({ try: task, catch: commandErrorFromComments });

type CommentsModule = typeof import("../modules/comments/index.js");

let commentsModulePromise: Promise<CommentsModule> | undefined;

const loadComments = () =>
  commentsEffect(
    () => (commentsModulePromise ??= import("../modules/comments/index.js")),
  );

type RenderServiceModule = typeof import("../modules/render/index.js");

let renderServiceModulePromise: Promise<RenderServiceModule> | undefined;

const loadRenderService = () =>
  Effect.tryPromise({
    try: () =>
      (renderServiceModulePromise ??= import("../modules/render/index.js")),
    catch: (cause) =>
      new CommandError({
        type: "internal",
        message: String(cause),
        hint: "Report this unexpected failure.",
        exit: 1,
        cause,
      }),
  });

const furnitureCommandError = (error: FurnitureError): CommandError =>
  commandErrorFrom(error, error);

const furnitureEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({
    try: task,
    catch: (cause) =>
      cause instanceof FurnitureError
        ? furnitureCommandError(cause)
        : new CommandError({
            type: "internal",
            message: "Unexpected furniture catalog failure",
            hint: "Report this unexpected failure.",
            exit: 1,
            cause,
          }),
  });

const commandErrorFromProjects = (cause: unknown): CommandError => {
  if (cause instanceof ProjectsError) return commandErrorFrom(cause, cause);
  return commandErrorFrom(
    {
      type: "internal",
      message: String(cause),
      hint: "Check paths, permissions and retry.",
    },
    cause,
  );
};

const projectsEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({ try: task, catch: commandErrorFromProjects });

type ProjectsModule = typeof import("../modules/projects/index.js");

let projectsModulePromise: Promise<ProjectsModule> | undefined;

const loadProjects = () =>
  projectsEffect(
    () => (projectsModulePromise ??= import("../modules/projects/index.js")),
  );

const commandErrorFromVersions = (cause: unknown): CommandError => {
  if (cause instanceof VersionsError) return commandErrorFrom(cause, cause);
  return commandErrorFrom(
    {
      type: "internal",
      message: String(cause),
      hint: "Check paths, permissions and retry.",
    },
    cause,
  );
};

const versionsEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({ try: task, catch: commandErrorFromVersions });

type VersionsModule = typeof import("../modules/versions/index.js");

let versionsModulePromise: Promise<VersionsModule> | undefined;

const loadVersions = () =>
  versionsEffect(
    () => (versionsModulePromise ??= import("../modules/versions/index.js")),
  );

const versionsServiceForServer: VersionsServicePort = {
  list: async (paths) =>
    (await import("../modules/versions/index.js")).listVersionsOnDisk(paths),
  save: async (paths, input) =>
    (await import("../modules/versions/index.js")).saveVersionOnDisk(
      paths,
      input,
    ),
  revert: async (paths, input) =>
    (await import("../modules/versions/index.js")).revertVersionOnDisk(
      paths,
      input,
    ),
};

export {
  commandErrorFromComments,
  commandErrorFromProjects,
  commandErrorFromVersions,
  commentsEffect,
  furnitureCommandError,
  furnitureEffect,
  loadComments,
  loadProjects,
  loadRenderService,
  loadVersions,
  projectsEffect,
  versionsEffect,
  versionsServiceForServer,
};
