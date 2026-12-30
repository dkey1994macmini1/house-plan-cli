import { Effect, Option } from "effect";
import type { CommentsPaths } from "../modules/comments/index.js";
import type {
  ProjectEntry,
  ProjectPathSet,
} from "../modules/projects/index.js";
import { CommandError, fail } from "./errors.js";
import { commentsFlag, planFlag, projectFlag, registryFlag } from "./flags.js";
import { loadProjects, projectsEffect } from "./modules.js";

export const projectSourceOptions = {
  plan: planFlag,
  comments: commentsFlag,
  project: projectFlag,
  registry: registryFlag,
} as const;

export const planSourceOptions = {
  plan: planFlag,
  project: projectFlag,
  registry: registryFlag,
} as const;

type ProjectSourceOptions = Readonly<{
  plan: Option.Option<string>;
  comments: Option.Option<string>;
  project: Option.Option<string>;
  registry: Option.Option<string>;
}>;

export type PlanSourceOptions = Readonly<{
  plan: Option.Option<string>;
  project: Option.Option<string>;
  registry: Option.Option<string>;
}>;

type ResolvedCommandProject = Readonly<{
  paths: ProjectPathSet;
  commentsPaths: CommentsPaths;
  project?: ProjectEntry;
  registryPath?: string;
}>;

export const commentsPathsForSource = (
  paths: ProjectPathSet,
  project?: ProjectEntry,
): CommentsPaths => ({
  planPath: paths.planPath,
  sidecarPath: paths.sidecarPath,
  assetsDir: paths.assetsDir,
  ...(project?.watcher.webhook !== undefined
    ? { webhookFallback: project.watcher.webhook }
    : {}),
});

export const resolveProjectSource = Effect.fn("Projects.resolveSource")(
  function* (input: ProjectSourceOptions) {
    const projectsApi = yield* loadProjects();
    if (Option.isSome(input.project) && Option.isSome(input.plan))
      return yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--project and --plan are mutually exclusive",
          hint: "Pass either --project SLUG [--registry FILE] or --plan FILE [--comments FILE], not both.",
          exit: 2,
        }),
      );
    if (Option.isSome(input.plan)) {
      if (Option.isSome(input.registry))
        return yield* fail(
          new CommandError({
            type: "invalid_input",
            message: "--registry can only be used with --project",
            hint: "Use --project SLUG --registry FILE, or legacy --plan FILE [--comments FILE].",
            exit: 2,
          }),
        );
      const paths = projectsApi.planPathSet(
        input.plan.value,
        Option.getOrUndefined(input.comments),
      );
      return {
        paths,
        commentsPaths: commentsPathsForSource(paths),
      } satisfies ResolvedCommandProject;
    }
    if (Option.isNone(input.project))
      return yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "A project source is required",
          hint: "Pass either --project SLUG [--registry FILE] or legacy --plan FILE [--comments FILE].",
          exit: 2,
        }),
      );
    const projectSlug = input.project.value;
    if (Option.isSome(input.comments))
      return yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--comments can only be used with --plan",
          hint: "Use --project SLUG [--registry FILE], or legacy --plan FILE [--comments FILE].",
          exit: 2,
        }),
      );
    const registryPath = Option.getOrElse(input.registry, () =>
      projectsApi.defaultRegistryPath(),
    );
    const resolved = yield* projectsEffect(() =>
      projectsApi.resolveProjectPathSetOnDisk(registryPath, projectSlug),
    );
    return {
      paths: resolved.paths,
      commentsPaths: commentsPathsForSource(resolved.paths, resolved.project),
      project: resolved.project,
      registryPath: resolved.registryPath,
    } satisfies ResolvedCommandProject;
  },
);

export const resolvePlanPath = (input: PlanSourceOptions) =>
  resolveProjectSource({
    ...input,
    comments: Option.none(),
  }).pipe(Effect.map((resolved) => resolved.paths.planPath));
