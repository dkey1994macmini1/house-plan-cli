import { Command, Options } from "@effect/cli";
import { Effect, Either, Option } from "effect";
import type {
  AddProjectInput,
  ProjectChanges,
  ProjectListField,
  ProjectWatcherDraft,
} from "../modules/projects/index.js";
import { CommandError, fail } from "./errors.js";
import { commentsFlag, registryFlag } from "./flags.js";
import { writeSuccess } from "./io.js";
import {
  commandErrorFromProjects,
  loadProjects,
  projectsEffect,
} from "./modules.js";

const watcherDraftFromOptions = (input: {
  readonly registerPort: Option.Option<number>;
  readonly cursorPath: Option.Option<string>;
  readonly webhookUrl: Option.Option<string>;
  readonly allowRemote: boolean;
}): ProjectWatcherDraft | CommandError => {
  if (Option.isNone(input.webhookUrl) && input.allowRemote)
    return new CommandError({
      type: "invalid_input",
      message: "--allow-remote requires --webhook-url",
      hint: "Pass --webhook-url URL together with --allow-remote.",
      exit: 2,
    });
  return {
    ...(Option.isSome(input.registerPort)
      ? { registerPort: input.registerPort.value }
      : {}),
    ...(Option.isSome(input.cursorPath)
      ? { cursorPath: input.cursorPath.value }
      : {}),
    ...(Option.isSome(input.webhookUrl)
      ? {
          webhook: {
            url: input.webhookUrl.value,
            allowRemote: input.allowRemote,
          },
        }
      : {}),
  };
};

const projectsAddHandler = Effect.fn("Projects.add")(function* ({
  slug,
  name,
  plan,
  comments,
  versionsDir,
  agentLabel,
  agentInstructions,
  registerPort,
  cursorPath,
  webhookUrl,
  allowRemote,
  registry,
}: {
  readonly slug: string;
  readonly name: string;
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly versionsDir: Option.Option<string>;
  readonly agentLabel: string;
  readonly agentInstructions: Option.Option<string>;
  readonly registerPort: Option.Option<number>;
  readonly cursorPath: Option.Option<string>;
  readonly webhookUrl: Option.Option<string>;
  readonly allowRemote: boolean;
  readonly registry: Option.Option<string>;
}) {
  const watcher = watcherDraftFromOptions({
    registerPort,
    cursorPath,
    webhookUrl,
    allowRemote,
  });
  if (watcher instanceof CommandError) return yield* fail(watcher);
  const input: AddProjectInput = {
    slug,
    name,
    planPath: plan,
    ...(Option.isSome(comments) ? { commentsPath: comments.value } : {}),
    ...(Option.isSome(versionsDir) ? { versionsDir: versionsDir.value } : {}),
    agent: {
      label: agentLabel,
      ...(Option.isSome(agentInstructions)
        ? { instructions: agentInstructions.value }
        : {}),
    },
    watcher,
  };
  const projectsApi = yield* loadProjects();
  const result = yield* projectsEffect(() =>
    projectsApi.addProjectOnDisk(Option.getOrUndefined(registry), input),
  );
  yield* writeSuccess("projects.added", result);
});

const projectsListHandler = Effect.fn("Projects.list")(function* ({
  registry,
  limit,
  fields,
}: {
  readonly registry: Option.Option<string>;
  readonly limit: Option.Option<number>;
  readonly fields: Option.Option<string>;
}) {
  const projectsApi = yield* loadProjects();
  let selectedFields: readonly ProjectListField[] | undefined;
  if (Option.isSome(fields)) {
    const parsed = projectsApi.parseProjectListFields(fields.value);
    if (Either.isLeft(parsed))
      return yield* fail(commandErrorFromProjects(parsed.left));
    selectedFields = parsed.right;
  }
  const result = yield* projectsEffect(() =>
    projectsApi.listProjectsView(Option.getOrUndefined(registry), {
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
      ...(selectedFields !== undefined ? { fields: selectedFields } : {}),
    }),
  );
  yield* writeSuccess("projects.list", result);
});

const projectsShowHandler = Effect.fn("Projects.show")(function* ({
  slug,
  registry,
}: {
  readonly slug: string;
  readonly registry: Option.Option<string>;
}) {
  const projectsApi = yield* loadProjects();
  const result = yield* projectsEffect(() =>
    projectsApi.showProjectOnDisk(Option.getOrUndefined(registry), slug),
  );
  yield* writeSuccess("projects.show", result);
});

const projectsSetHandler = Effect.fn("Projects.set")(function* ({
  slug,
  name,
  plan,
  comments,
  versionsDir,
  agentLabel,
  agentInstructions,
  registerPort,
  cursorPath,
  webhookUrl,
  allowRemote,
  registry,
}: {
  readonly slug: string;
  readonly name: Option.Option<string>;
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly versionsDir: Option.Option<string>;
  readonly agentLabel: Option.Option<string>;
  readonly agentInstructions: Option.Option<string>;
  readonly registerPort: Option.Option<number>;
  readonly cursorPath: Option.Option<string>;
  readonly webhookUrl: Option.Option<string>;
  readonly allowRemote: boolean;
  readonly registry: Option.Option<string>;
}) {
  const watcher = watcherDraftFromOptions({
    registerPort,
    cursorPath,
    webhookUrl,
    allowRemote,
  });
  if (watcher instanceof CommandError) return yield* fail(watcher);
  const changes: ProjectChanges = {
    ...(Option.isSome(name) ? { name: name.value } : {}),
    ...(Option.isSome(plan) ? { planPath: plan.value } : {}),
    ...(Option.isSome(comments) ? { commentsPath: comments.value } : {}),
    ...(Option.isSome(versionsDir) ? { versionsDir: versionsDir.value } : {}),
    ...(Option.isSome(agentLabel) ? { agentLabel: agentLabel.value } : {}),
    ...(Option.isSome(agentInstructions)
      ? { agentInstructions: agentInstructions.value }
      : {}),
    ...(watcher.registerPort !== undefined
      ? { registerPort: watcher.registerPort }
      : {}),
    ...(watcher.cursorPath !== undefined
      ? { cursorPath: watcher.cursorPath }
      : {}),
    ...(watcher.webhook !== undefined ? { webhook: watcher.webhook } : {}),
  };
  const projectsApi = yield* loadProjects();
  const result = yield* projectsEffect(() =>
    projectsApi.setProjectOnDisk(
      Option.getOrUndefined(registry),
      slug,
      changes,
    ),
  );
  yield* writeSuccess("projects.updated", result);
});

const projectsRemoveHandler = Effect.fn("Projects.remove")(function* ({
  slug,
  registry,
}: {
  readonly slug: string;
  readonly registry: Option.Option<string>;
}) {
  const projectsApi = yield* loadProjects();
  const result = yield* projectsEffect(() =>
    projectsApi.removeProjectOnDisk(Option.getOrUndefined(registry), slug),
  );
  yield* writeSuccess("projects.removed", result);
});

const projectsUseHandler = Effect.fn("Projects.use")(function* ({
  slug,
  registry,
}: {
  readonly slug: string;
  readonly registry: Option.Option<string>;
}) {
  const projectsApi = yield* loadProjects();
  const result = yield* projectsEffect(() =>
    projectsApi.useProjectOnDisk(Option.getOrUndefined(registry), slug),
  );
  yield* writeSuccess("projects.used", result);
});

const projectsAddCommand = Command.make(
  "add",
  {
    slug: Options.text("slug"),
    name: Options.text("name"),
    plan: Options.text("plan"),
    comments: commentsFlag,
    versionsDir: Options.text("versions-dir").pipe(Options.optional),
    agentLabel: Options.text("agent-label").pipe(Options.withDefault("agent")),
    agentInstructions: Options.text("agent-instructions").pipe(
      Options.optional,
    ),
    registerPort: Options.integer("register-port").pipe(Options.optional),
    cursorPath: Options.text("cursor-path").pipe(Options.optional),
    webhookUrl: Options.text("webhook-url").pipe(Options.optional),
    allowRemote: Options.boolean("allow-remote").pipe(
      Options.withDefault(false),
    ),
    registry: registryFlag,
  },
  projectsAddHandler,
).pipe(
  Command.withDescription(
    "Register a project in the explicit JSON registry (default ~/.local/share/house-plan/registry.json). Stores absolute paths, attached-agent label/instructions and watcher settings without moving or rewriting plan, sidecar or version files.\n\nExamples:\n  house-plan projects add --slug dom --name Dom --plan plan.houseplan.json --agent-label Claude --registry registry.json\n  house-plan projects add --slug dom --name Dom --plan plan.houseplan.json --register-port 7331 --webhook-url http://127.0.0.1:8787/hook",
  ),
);

const projectsListCommand = Command.make(
  "list",
  {
    registry: registryFlag,
    limit: Options.integer("limit").pipe(Options.optional),
    fields: Options.text("fields").pipe(Options.optional),
  },
  projectsListHandler,
).pipe(
  Command.withDescription(
    "List registered projects with resolved plan, sidecar, assets and versions paths, active project and per-project agent/watcher settings. Use --limit N for bounded retrieval and --fields slug,name,paths for projection.\n\nExamples:\n  house-plan projects list --registry registry.json\n  house-plan projects list --registry registry.json --limit 5 --fields slug,name,paths",
  ),
);

const projectsShowCommand = Command.make(
  "show",
  { slug: Options.text("slug"), registry: registryFlag },
  projectsShowHandler,
).pipe(
  Command.withDescription(
    "Show one registered project and its resolved project path set.\n\nExamples:\n  house-plan projects show --slug dom --registry registry.json",
  ),
);

const projectsSetCommand = Command.make(
  "set",
  {
    slug: Options.text("slug"),
    name: Options.text("name").pipe(Options.optional),
    plan: Options.text("plan").pipe(Options.optional),
    comments: Options.text("comments").pipe(Options.optional),
    versionsDir: Options.text("versions-dir").pipe(Options.optional),
    agentLabel: Options.text("agent-label").pipe(Options.optional),
    agentInstructions: Options.text("agent-instructions").pipe(
      Options.optional,
    ),
    registerPort: Options.integer("register-port").pipe(Options.optional),
    cursorPath: Options.text("cursor-path").pipe(Options.optional),
    webhookUrl: Options.text("webhook-url").pipe(Options.optional),
    allowRemote: Options.boolean("allow-remote").pipe(
      Options.withDefault(false),
    ),
    registry: registryFlag,
  },
  projectsSetHandler,
).pipe(
  Command.withDescription(
    'Update a registered project\'s name, paths, attached-agent label/instructions or watcher settings (register port, cursor path, loopback-restricted webhook).\n\nExamples:\n  house-plan projects set --slug dom --agent-label Codex --agent-instructions "Use metric units" --registry registry.json\n  house-plan projects set --slug dom --register-port 7332 --webhook-url http://127.0.0.1:8787/hook --registry registry.json',
  ),
);

const projectsRemoveCommand = Command.make(
  "remove",
  { slug: Options.text("slug"), registry: registryFlag },
  projectsRemoveHandler,
).pipe(
  Command.withDescription(
    "Remove a project registry entry. Deletes only the registry entry and never plan, sidecar or version files.\n\nExamples:\n  house-plan projects remove --slug dom --registry registry.json",
  ),
);

const projectsUseCommand = Command.make(
  "use",
  { slug: Options.text("slug"), registry: registryFlag },
  projectsUseHandler,
).pipe(
  Command.withDescription(
    "Set the registry active project.\n\nExamples:\n  house-plan projects use --slug dom --registry registry.json",
  ),
);

export const projectsCommand = Command.make("projects").pipe(
  Command.withDescription(
    "Manage the explicit JSON project registry: add, list, show, set, remove and activate projects with per-project attached-agent and watcher settings.",
  ),
  Command.withSubcommands([
    projectsAddCommand,
    projectsListCommand,
    projectsShowCommand,
    projectsSetCommand,
    projectsRemoveCommand,
    projectsUseCommand,
  ]),
);
