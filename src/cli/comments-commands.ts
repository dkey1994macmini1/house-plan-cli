import { stat } from "node:fs/promises";
import { Command, Options } from "@effect/cli";
import { Deferred, Effect, Either, Option } from "effect";
import {
  type CommentAuthor,
  type CommentEventType,
  type CommentThreadField,
  commentEventTypes,
  formatCommentMessage,
  formatCommentThread,
  formatListedThread,
  type ServedProject,
  summarizeProposal,
  summarizeThread,
  ThreadStatusSchema,
  type WatchResult,
} from "../modules/comments/index.js";
import { success } from "../modules/plan/index.js";
import { CommandError, fail } from "./errors.js";
import { fullFlag, includeStrokesFlag, revisionFlag } from "./flags.js";
import { operationsFile, readOperations, writeSuccess } from "./io.js";
import {
  commandErrorFromComments,
  commentsEffect,
  loadComments,
  loadProjects,
  projectsEffect,
  versionsServiceForServer,
} from "./modules.js";
import { projectSourceOptions, resolveProjectSource } from "./sources.js";

const isCommentAuthor = (value: string): value is CommentAuthor =>
  value === "owner" || value === "agent";

const isCommentEventType = (value: string): value is CommentEventType =>
  (commentEventTypes as readonly string[]).includes(value);

const commentsListHandler = Effect.fn("Comments.list")(function* ({
  plan,
  comments,
  project,
  registry,
  limit,
  status,
  fields,
  includeStrokes,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly limit: Option.Option<number>;
  readonly status: Option.Option<typeof ThreadStatusSchema.Type>;
  readonly fields: Option.Option<string>;
  readonly includeStrokes: boolean;
}) {
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  let selectedFields: readonly CommentThreadField[] | undefined;
  if (Option.isSome(fields)) {
    const parsed = commentsApi.parseCommentThreadFields(fields.value);
    if (Either.isLeft(parsed))
      return yield* fail(commandErrorFromComments(parsed.left));
    selectedFields = parsed.right;
  }
  const listed = yield* commentsEffect(() =>
    commentsApi.listCommentsView(paths, {
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
      ...(Option.isSome(status) ? { status: status.value } : {}),
      ...(selectedFields !== undefined ? { fields: selectedFields } : {}),
    }),
  );
  yield* writeSuccess(
    "comments.list",
    {
      planRevision: listed.plan.revision,
      eventSeq: listed.sidecar.eventSeq,
      sidecar: paths.sidecarPath,
      webhook: listed.sidecar.webhook ?? null,
      threads: listed.threads.map((thread) =>
        formatListedThread(thread, includeStrokes),
      ),
    },
    listed.plan.revision,
  );
});

const commentsContextHandler = Effect.fn("Comments.context")(function* ({
  plan,
  comments,
  project,
  registry,
  thread,
  noRender,
  includeStrokes,
  full,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly thread: string;
  readonly noRender: boolean;
  readonly includeStrokes: boolean;
  readonly full: boolean;
}) {
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.contextCommentOnDisk(paths, { threadId: thread, noRender }),
  );
  const formattedMessages = result.messages.map((message) =>
    formatCommentMessage(message, includeStrokes),
  );
  const payload = full
    ? {
        ...result,
        messages: formattedMessages,
        thread: formatCommentThread(result.thread, includeStrokes),
      }
    : {
        threadId: result.threadId,
        levelId: result.levelId,
        pngPath: result.pngPath,
        pngFile: result.pngFile,
        pngWidth: result.pngWidth,
        pngHeight: result.pngHeight,
        boundsCm: result.boundsCm,
        cropBoundsCm: result.cropBoundsCm,
        elements: result.elements,
        currentElements: result.currentElements,
        messages: formattedMessages,
        proposals: result.thread.proposals.map(summarizeProposal),
        thread: summarizeThread(result.thread),
        ...(result.annotatedPngPath !== undefined
          ? { annotatedPngPath: result.annotatedPngPath }
          : {}),
        ...(result.annotatedPngFile !== undefined
          ? { annotatedPngFile: result.annotatedPngFile }
          : {}),
      };
  yield* writeSuccess("comments.context", payload);
});

const invalidCommentAuthor = (author: string) =>
  new CommandError({
    type: "invalid_input",
    message: `Unknown comment author '${author}'`,
    hint: "Pass --author owner or --author agent.",
    exit: 2,
  });

const commentsReplyHandler = Effect.fn("Comments.reply")(function* ({
  plan,
  comments,
  project,
  registry,
  thread,
  message,
  author,
  attach,
  includeStrokes,
  full,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly thread: string;
  readonly message: string;
  readonly author: string;
  readonly attach: Option.Option<string>;
  readonly includeStrokes: boolean;
  readonly full: boolean;
}) {
  if (!isCommentAuthor(author)) {
    return yield* fail(invalidCommentAuthor(author));
  }
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.replyToCommentOnDisk(paths, {
      threadId: thread,
      text: message,
      author,
      ...(Option.isSome(attach) ? { attachmentPath: attach.value } : {}),
    }),
  );
  const latestMessage = result.thread.messages.at(-1);
  const payload = full
    ? {
        ...result,
        thread: formatCommentThread(result.thread, includeStrokes),
      }
    : {
        thread: summarizeThread(result.thread),
        ...(latestMessage !== undefined
          ? { message: formatCommentMessage(latestMessage, includeStrokes) }
          : {}),
        event: result.event,
        webhookDelivery: result.webhookDelivery,
      };
  yield* writeSuccess("comments.replied", payload);
});

const commentsProposeHandler = Effect.fn("Comments.propose")(function* ({
  plan,
  comments,
  project,
  registry,
  thread,
  input,
  expectedRevision,
  message,
  includeStrokes,
  full,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly thread: string;
  readonly input: string;
  readonly expectedRevision: Option.Option<number>;
  readonly message: string;
  readonly includeStrokes: boolean;
  readonly full: boolean;
}) {
  if (Option.isNone(expectedRevision)) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message: "comments propose requires --expected-revision",
        hint: "Pass the current plan revision; proposals are tied to the revision they were prepared against.",
        exit: 2,
      }),
    );
  }
  const rawOperations = yield* readOperations(input);
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.proposeCommentOnDisk(paths, {
      threadId: thread,
      rawOperations,
      expectedRevision: expectedRevision.value,
      message,
    }),
  );
  const payload = full
    ? {
        ...result,
        thread: formatCommentThread(result.thread, includeStrokes),
      }
    : {
        thread: summarizeThread(result.thread),
        proposal: summarizeProposal(result.proposal),
        previewPaths: result.previewPaths,
        previewFiles: result.previewFiles,
        afterPlanRevision: result.afterPlanRevision,
        event: result.event,
        webhookDelivery: result.webhookDelivery,
      };
  yield* writeSuccess("comments.proposed", payload);
});

const commentsApproveHandler = Effect.fn("Comments.approve")(function* ({
  plan,
  comments,
  project,
  registry,
  thread,
  proposal,
  includeStrokes,
  full,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly thread: string;
  readonly proposal: Option.Option<string>;
  readonly includeStrokes: boolean;
  readonly full: boolean;
}) {
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.approveCommentOnDisk(paths, {
      threadId: thread,
      ...(Option.isSome(proposal) ? { proposalId: proposal.value } : {}),
      actor: "owner",
    }),
  );
  const payload = full
    ? {
        ...result,
        thread: formatCommentThread(result.thread, includeStrokes),
      }
    : {
        thread: summarizeThread(result.thread),
        proposal: summarizeProposal(result.proposal),
        idempotent: result.idempotent,
        webhookDelivery: result.webhookDelivery,
      };
  yield* writeSuccess("comments.approved", payload);
});

const commentsRejectHandler = Effect.fn("Comments.reject")(function* ({
  plan,
  comments,
  project,
  registry,
  thread,
  proposal,
  includeStrokes,
  full,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly thread: string;
  readonly proposal: Option.Option<string>;
  readonly includeStrokes: boolean;
  readonly full: boolean;
}) {
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.rejectCommentOnDisk(paths, {
      threadId: thread,
      ...(Option.isSome(proposal) ? { proposalId: proposal.value } : {}),
      actor: "owner",
    }),
  );
  const payload = full
    ? {
        ...result,
        thread: formatCommentThread(result.thread, includeStrokes),
      }
    : {
        thread: summarizeThread(result.thread),
        proposal: summarizeProposal(result.proposal),
        idempotent: result.idempotent,
        webhookDelivery: result.webhookDelivery,
      };
  yield* writeSuccess("comments.rejected", payload);
});

const commentsApplyProposalHandler = Effect.fn("Comments.applyProposal")(
  function* ({
    plan,
    comments,
    project,
    registry,
    thread,
    proposal,
    expectedRevision,
    includeStrokes,
    full,
  }: {
    readonly plan: Option.Option<string>;
    readonly comments: Option.Option<string>;
    readonly project: Option.Option<string>;
    readonly registry: Option.Option<string>;
    readonly thread: string;
    readonly proposal: Option.Option<string>;
    readonly expectedRevision: Option.Option<number>;
    readonly includeStrokes: boolean;
    readonly full: boolean;
  }) {
    if (Option.isNone(expectedRevision)) {
      return yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "comments apply-proposal requires --expected-revision",
          hint: "Pass the current plan revision.",
          exit: 2,
        }),
      );
    }
    const { commentsPaths: paths } = yield* resolveProjectSource({
      plan,
      comments,
      project,
      registry,
    });
    const commentsApi = yield* loadComments();
    const result = yield* commentsEffect(() =>
      commentsApi.applyProposalOnDisk(paths, {
        threadId: thread,
        ...(Option.isSome(proposal) ? { proposalId: proposal.value } : {}),
        expectedRevision: expectedRevision.value,
      }),
    );
    const payload = full
      ? {
          planRevision: result.planRevision,
          thread: formatCommentThread(result.thread, includeStrokes),
          proposal: result.proposal,
          event: result.event,
          webhookDelivery: result.webhookDelivery,
        }
      : {
          planRevision: result.planRevision,
          thread: summarizeThread(result.thread),
          proposal: summarizeProposal(result.proposal),
          event: result.event,
          webhookDelivery: result.webhookDelivery,
        };
    yield* writeSuccess(
      "comments.proposal_applied",
      payload,
      result.planRevision,
    );
  },
);

const commentsStatusHandler = (action: "resolve" | "reopen") =>
  Effect.fn("Comments.status")(function* ({
    plan,
    comments,
    project,
    registry,
    thread,
    author,
    includeStrokes,
    full,
  }: {
    readonly plan: Option.Option<string>;
    readonly comments: Option.Option<string>;
    readonly project: Option.Option<string>;
    readonly registry: Option.Option<string>;
    readonly thread: string;
    readonly author: string;
    readonly includeStrokes: boolean;
    readonly full: boolean;
  }) {
    if (!isCommentAuthor(author)) {
      return yield* fail(invalidCommentAuthor(author));
    }
    const { commentsPaths: paths } = yield* resolveProjectSource({
      plan,
      comments,
      project,
      registry,
    });
    const commentsApi = yield* loadComments();
    const result = yield* commentsEffect(() =>
      commentsApi.changeThreadStatusOnDisk(paths, {
        threadId: thread,
        action,
        actor: author,
      }),
    );
    const payload = full
      ? {
          ...result,
          thread: formatCommentThread(result.thread, includeStrokes),
        }
      : {
          thread: summarizeThread(result.thread),
          idempotent: result.idempotent,
          webhookDelivery: result.webhookDelivery,
        };
    yield* writeSuccess(
      action === "resolve" ? "comments.resolved" : "comments.reopened",
      payload,
    );
  });

const commentsImportHandler = Effect.fn("Comments.import")(function* ({
  plan,
  comments,
  project,
  registry,
  input,
  includeStrokes,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly input: string;
  readonly includeStrokes: boolean;
}) {
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.importCommentsOnDisk(paths, input),
  );
  yield* writeSuccess("comments.imported", {
    ...result,
    threads: result.threads.map((thread) =>
      formatCommentThread(thread, includeStrokes),
    ),
  });
});

const writeWatchEvent = (result: WatchResult) =>
  commentsEffect(
    () =>
      new Promise<void>((resolve, reject) => {
        process.stdout.write(
          `${JSON.stringify(success("comments.watch", result))}\n`,
          (error) => (error ? reject(error) : resolve()),
        );
      }),
  );

const commentsWatchHandler = Effect.fn("Comments.watch")(function* ({
  plan,
  comments,
  project,
  registry,
  since,
  timeoutMs,
  once,
  types,
  registerPort,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly since: number;
  readonly timeoutMs: Option.Option<number>;
  readonly once: boolean;
  readonly types: Option.Option<string>;
  readonly registerPort: Option.Option<number>;
}) {
  const pollTimeoutMs = Option.getOrElse(timeoutMs, () => 30000);
  if (since < 0 || pollTimeoutMs < 0) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message: "--since and --timeout-ms must be non-negative integers",
        hint: "Pass --since 0 and a positive --timeout-ms.",
        exit: 2,
      }),
    );
  }
  if (
    Option.isSome(registerPort) &&
    (registerPort.value < 1 ||
      registerPort.value > 65535 ||
      once ||
      Option.isSome(timeoutMs))
  ) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message:
          "Registered watch requires a port from 1 to 65535 and runs continuously",
        hint: "Pass --register-port PORT without --once or --timeout-ms.",
        exit: 2,
      }),
    );
  }
  let parsedTypes: CommentEventType[] | undefined;
  if (Option.isSome(types)) {
    const requested = types.value
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    const unknown = requested.filter((value) => !isCommentEventType(value));
    if (unknown.length > 0) {
      return yield* fail(
        new CommandError({
          type: "invalid_input",
          message: `Unknown comment event type '${unknown.join(", ")}'`,
          hint: `Pass --types with a comma-separated subset of: ${commentEventTypes.join(", ")}.`,
          exit: 2,
        }),
      );
    }
    parsedTypes = requested.filter(isCommentEventType);
  }
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const paths = source.commentsPaths;
  const commentsApi = yield* loadComments();
  const selectedTypes = parsedTypes?.length ? { types: parsedTypes } : {};
  if (Option.isSome(registerPort)) {
    const port = registerPort.value;
    const sourceSlug = source.project?.slug;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const registration = yield* Effect.acquireRelease(
          Effect.sync(() =>
            sourceSlug === undefined
              ? new commentsApi.WatcherRegistration(paths, port)
              : new commentsApi.WatcherRegistration(paths, port, {
                  projectSlug: sourceSlug,
                }),
          ),
          (watcher) => Effect.sync(() => watcher.close()),
        );
        let cursor = since;
        while (true) {
          const result = yield* commentsEffect(() =>
            commentsApi.watchComments(paths, {
              since: cursor,
              once: true,
              ...selectedTypes,
            }),
          );
          yield* Effect.tryPromise({
            try: (signal) => registration.heartbeat(signal),
            catch: commandErrorFromComments,
          });
          if (!result.timedOut) {
            yield* writeWatchEvent(result);
            cursor = result.cursor;
            yield* Effect.tryPromise({
              try: (signal) => registration.reportDelivered(cursor, signal),
              catch: commandErrorFromComments,
            });
          }
          yield* Effect.sleep(commentsApi.watcherHeartbeatIntervalMs);
        }
      }),
    );
  }
  const result = yield* commentsEffect(() =>
    commentsApi.watchComments(paths, {
      since,
      timeoutMs: pollTimeoutMs,
      once,
      ...selectedTypes,
    }),
  );
  yield* writeSuccess("comments.watch", result);
});

const commentsWaitLogHandler = Effect.fn("Comments.waitLog")(function* ({
  log,
  cursorFile,
  author,
}: {
  readonly log: string;
  readonly cursorFile: string;
  readonly author: string;
}) {
  const { waitForWatchLog } = yield* loadComments();
  const result = yield* Effect.tryPromise({
    try: (signal) => waitForWatchLog({ log, cursorFile, author, signal }),
    catch: commandErrorFromComments,
  });
  yield* writeSuccess("comments.wait_log", result);
});

const commentsServeHandler = Effect.fn("Comments.serve")(function* ({
  plan,
  comments,
  project,
  registry,
  port,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly port: number;
}) {
  if (port < 0 || port > 65535) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message: `--port ${port} is outside the valid range`,
        hint: "Pass --port 0 for an ephemeral loopback port, or 1-65535.",
        exit: 2,
      }),
    );
  }
  const commentsApi = yield* loadComments();
  const waitForShutdown = Effect.gen(function* () {
    const shutdown = yield* Deferred.make<void>();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const stop = () => Deferred.unsafeDone(shutdown, Effect.void);
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        return () => {
          process.off("SIGINT", stop);
          process.off("SIGTERM", stop);
        };
      }),
      (removeListeners) => Effect.sync(removeListeners),
    );
    yield* Deferred.await(shutdown);
  });
  const runServer = Effect.gen(function* () {
    const registryMode =
      Option.isSome(registry) && Option.isNone(project) && Option.isNone(plan);
    if (registryMode) {
      if (Option.isSome(comments))
        return yield* fail(
          new CommandError({
            type: "invalid_input",
            message: "--comments can only be used with --plan",
            hint: "Use comments serve --registry FILE [--port N], or legacy --plan FILE [--comments FILE].",
            exit: 2,
          }),
        );
      const projectsApi = yield* loadProjects();
      const registryPath = Option.getOrElse(registry, () =>
        projectsApi.defaultRegistryPath(),
      );
      const loaded = yield* projectsEffect(() =>
        projectsApi.loadRegistry(registryPath),
      );
      if (loaded.projects.length === 0)
        return yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `The project registry '${registryPath}' has no projects to serve`,
            hint: "Add a project with `house-plan projects add --registry FILE ...` before starting comments serve --registry.",
            exit: 2,
          }),
        );
      const toServedProjects = (
        entries: typeof loaded.projects,
      ): readonly ServedProject[] =>
        entries.map((entry) => ({
          ...projectsApi.projectIdentityFor(entry),
          paths: projectsApi.projectPathSetFor(entry),
          ...(entry.watcher.webhook !== undefined
            ? { webhookFallback: entry.watcher.webhook }
            : {}),
        }));
      const servedProjects = toServedProjects(loaded.projects);
      let lastRegistryMtimeMs = yield* Effect.tryPromise({
        try: async () => (await stat(registryPath)).mtimeMs,
        catch: () =>
          new CommandError({
            type: "internal",
            message: `Cannot stat project registry '${registryPath}'`,
            hint: "Check filesystem permissions on the registry file.",
            exit: 1,
          }),
      });
      const reloadRegistry = async () => {
        const nextMtimeMs = (await stat(registryPath)).mtimeMs;
        if (nextMtimeMs === lastRegistryMtimeMs) return null;
        const fresh = await projectsApi.loadRegistry(registryPath);
        lastRegistryMtimeMs = nextMtimeMs;
        return {
          projects: toServedProjects(fresh.projects),
          ...(fresh.activeProject !== undefined
            ? { activeProject: fresh.activeProject }
            : {}),
        };
      };
      const server = yield* Effect.acquireRelease(
        commentsEffect(() =>
          commentsApi.startCommentsServer({
            projects: servedProjects,
            ...(loaded.activeProject !== undefined
              ? { activeProject: loaded.activeProject }
              : {}),
            reloadRegistry,
            versions: versionsServiceForServer,
            port,
          }),
        ),
        (running) => Effect.promise(() => running.close()),
      );
      yield* writeSuccess("comments.serve", {
        mode: "registry",
        url: server.url,
        host: server.host,
        port: server.port,
        registry: registryPath,
        activeProject: loaded.activeProject ?? null,
        projects: loaded.projects.map(projectsApi.projectViewFor),
      });
      yield* waitForShutdown;
      return;
    }
    const source = yield* resolveProjectSource({
      plan,
      comments,
      project,
      registry,
    });
    const paths = source.commentsPaths;
    const listed = yield* commentsEffect(() => commentsApi.listComments(paths));
    const projectsApi = yield* loadProjects();
    const projectIdentity =
      source.project === undefined
        ? undefined
        : projectsApi.projectIdentityFor(source.project);
    const server = yield* Effect.acquireRelease(
      commentsEffect(() =>
        commentsApi.startCommentsServer({
          paths,
          versionsDir: source.paths.versionsDir,
          ...(projectIdentity !== undefined
            ? { project: projectIdentity }
            : {}),
          versions: versionsServiceForServer,
          port,
        }),
      ),
      (running) => Effect.promise(() => running.close()),
    );
    yield* writeSuccess(
      "comments.serve",
      {
        url: server.url,
        host: server.host,
        port: server.port,
        plan: source.paths.planPath,
        sidecar: source.paths.sidecarPath,
        assetsDir: source.paths.assetsDir,
      },
      listed.plan.revision,
    );
    yield* waitForShutdown;
  });
  return yield* Effect.scoped(runServer);
});

const commentsWebhookSetHandler = Effect.fn("Comments.webhookSet")(function* ({
  plan,
  comments,
  project,
  registry,
  url,
  allowRemote,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly url: string;
  readonly allowRemote: boolean;
}) {
  const { commentsPaths: paths } = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const commentsApi = yield* loadComments();
  const result = yield* commentsEffect(() =>
    commentsApi.setWebhookOnDisk(paths, { url, allowRemote }),
  );
  yield* writeSuccess("comments.webhook_set", result, result.planRevision);
});

const commentsWebhookShowHandler = Effect.fn("Comments.webhookShow")(
  function* ({
    plan,
    comments,
    project,
    registry,
  }: {
    readonly plan: Option.Option<string>;
    readonly comments: Option.Option<string>;
    readonly project: Option.Option<string>;
    readonly registry: Option.Option<string>;
  }) {
    const { commentsPaths: paths } = yield* resolveProjectSource({
      plan,
      comments,
      project,
      registry,
    });
    const commentsApi = yield* loadComments();
    const result = yield* commentsEffect(() =>
      commentsApi.showWebhookOnDisk(paths),
    );
    yield* writeSuccess("comments.webhook_show", result, result.planRevision);
  },
);

const commentsWebhookClearHandler = Effect.fn("Comments.webhookClear")(
  function* ({
    plan,
    comments,
    project,
    registry,
  }: {
    readonly plan: Option.Option<string>;
    readonly comments: Option.Option<string>;
    readonly project: Option.Option<string>;
    readonly registry: Option.Option<string>;
  }) {
    const { commentsPaths: paths } = yield* resolveProjectSource({
      plan,
      comments,
      project,
      registry,
    });
    const commentsApi = yield* loadComments();
    const result = yield* commentsEffect(() =>
      commentsApi.clearWebhookOnDisk(paths),
    );
    yield* writeSuccess(
      "comments.webhook_cleared",
      result,
      result.planRevision,
    );
  },
);

const commentsListCommand = Command.make(
  "list",
  {
    ...projectSourceOptions,
    limit: Options.integer("limit").pipe(Options.optional),
    status: Options.choice("status", ThreadStatusSchema.literals).pipe(
      Options.optional,
    ),
    fields: Options.text("fields").pipe(Options.optional),
    includeStrokes: includeStrokesFlag,
  },
  commentsListHandler,
).pipe(
  Command.withDescription(
    "List comment threads with live-resolved Names and orphan flags. Use --status open|waiting_approval|resolved to filter before --limit, --fields id,status for a compact projection, and --include-strokes to include raw drawing stroke coordinates. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments list --plan plan.houseplan.json\n  house-plan comments list --plan plan.houseplan.json --status open --limit 5 --fields id,status",
  ),
);

const commentsContextCommand = Command.make(
  "context",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    noRender: Options.boolean("no-render").pipe(Options.withDefault(false)),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsContextHandler,
).pipe(
  Command.withDescription(
    "Render a cropped presentation PNG for an area or item thread and return its elements, messages and PNG path (pass --full for full thread payload, --include-strokes for raw drawing coordinates). Pass --no-render to read a thread without writing PNGs, including plan-wide threads. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments context --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsReplyCommand = Command.make(
  "reply",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    attach: Options.file("attach").pipe(Options.optional),
    message: Options.text("message"),
    author: Options.text("author").pipe(Options.withDefault("agent")),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsReplyHandler,
).pipe(
  Command.withDescription(
    'Append a reply to a comment thread (--author agent|owner, default agent). Use --attach FILE.png to add one PNG to an area thread. Returns a compact thread summary by default (pass --full for full thread). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments reply --plan plan.houseplan.json --thread THREAD_ID --message "Please widen the door"',
  ),
);

const commentsProposeCommand = Command.make(
  "propose",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    input: operationsFile,
    expectedRevision: revisionFlag,
    message: Options.text("message"),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsProposeHandler,
).pipe(
  Command.withDescription(
    'Dry-run an operations document on a thread without mutating the plan; renders after-change preview PNGs and stores a pending proposal. Returns a compact summary by default (pass --full for full thread and operations). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments propose --plan plan.houseplan.json --thread THREAD_ID --input ops.json --expected-revision 3 --message "Widen the door"',
  ),
);

const commentsApproveCommand = Command.make(
  "approve",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    proposal: Options.text("proposal").pipe(Options.optional),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsApproveHandler,
).pipe(
  Command.withDescription(
    "Approve the latest (or --proposal) pending proposal on a thread. Duplicate approve is idempotent. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments approve --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsRejectCommand = Command.make(
  "reject",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    proposal: Options.text("proposal").pipe(Options.optional),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsRejectHandler,
).pipe(
  Command.withDescription(
    "Reject the latest (or --proposal) pending proposal on a thread. Duplicate reject is idempotent. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments reject --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsApplyProposalCommand = Command.make(
  "apply-proposal",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    proposal: Options.text("proposal").pipe(Options.optional),
    expectedRevision: revisionFlag,
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsApplyProposalHandler,
).pipe(
  Command.withDescription(
    "Apply an approved proposal to the plan atomically (requires --expected-revision matching the plan and proposal baseRevision). Returns a compact summary by default (pass --full for full thread and operations). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments apply-proposal --plan plan.houseplan.json --thread THREAD_ID --expected-revision 3",
  ),
);

const commentsResolveCommand = Command.make(
  "resolve",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    author: Options.text("author").pipe(Options.withDefault("owner")),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsStatusHandler("resolve"),
).pipe(
  Command.withDescription(
    "Mark a comment thread resolved (--author agent|owner, default owner). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments resolve --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsReopenCommand = Command.make(
  "reopen",
  {
    ...projectSourceOptions,
    thread: Options.text("thread"),
    author: Options.text("author").pipe(Options.withDefault("owner")),
    includeStrokes: includeStrokesFlag,
    full: fullFlag,
  },
  commentsStatusHandler("reopen"),
).pipe(
  Command.withDescription(
    "Reopen a resolved comment thread (--author agent|owner, default owner). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments reopen --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsImportCommand = Command.make(
  "import",
  {
    ...projectSourceOptions,
    input: Options.file("input"),
    includeStrokes: includeStrokesFlag,
  },
  commentsImportHandler,
).pipe(
  Command.withDescription(
    "Merge exported browser comment JSON into the sidecar idempotently (no duplicate message IDs). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments import --plan plan.houseplan.json --input comments.json",
  ),
);

const commentsWatchCommand = Command.make(
  "watch",
  {
    ...projectSourceOptions,
    since: Options.integer("since"),
    timeoutMs: Options.integer("timeout-ms").pipe(Options.optional),
    once: Options.boolean("once").pipe(Options.withDefault(false)),
    types: Options.text("types").pipe(Options.optional),
    registerPort: Options.integer("register-port").pipe(Options.optional),
  },
  commentsWatchHandler,
).pipe(
  Command.withDescription(
    "Wait for comment/reply/proposal/approval events with seq > --since; exits immediately when events exist, on --timeout-ms, or with --once. Use --register-port PORT for a continuous loopback watcher that emits event batches as JSON Lines and retries transient loopback request failures. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments watch --plan plan.houseplan.json --since 0 --once\n  house-plan comments watch --plan plan.houseplan.json --since 0 --register-port 7331",
  ),
);

const commentsWaitLogCommand = Command.make(
  "wait-log",
  {
    log: Options.text("log"),
    cursorFile: Options.text("cursor-file"),
    author: Options.text("author").pipe(Options.withDefault("agent")),
  },
  commentsWaitLogHandler,
).pipe(
  Command.withDescription(
    "Wait in the foreground for a non-author event or a truncated batch in a registered watcher's append-only JSONL log. Initialize --cursor-file with the starting cursor. The waiter advances it past agent-only batches. After handling the returned batches, write data.maxCursor to the cursor file before waiting again. Run one waiter per cursor file.\n\nExample:\n  house-plan comments wait-log --log watch.jsonl --cursor-file cursor --author agent",
  ),
);

const commentsServeCommand = Command.make(
  "serve",
  {
    ...projectSourceOptions,
    port: Options.integer("port").pipe(Options.withDefault(0)),
  },
  commentsServeHandler,
).pipe(
  Command.withDescription(
    "Start a 127.0.0.1-only loopback server for the interactive HTML viewer, auto-saving browser comments to the sidecar. Use --project SLUG [--registry FILE] for one registered project, --registry FILE to serve every registered project, or legacy --plan FILE [--comments FILE]. Registry mode serves / (redirects to active or first project), /p/<slug>/ viewer pages with a title-capsule project switcher and top-left Plan Versions popover, and /api/projects/<slug>/comments|versions|assets|watcher project-scoped APIs (GET/POST versions lists, saves and explicitly reverts snapshots through the project runtime); an empty registry exits 2, an unknown slug returns 404 not_found, non-loopback Host/cross-origin Origin return 403 on project routes, asset/version allowlists and paths are confined per project, no webhook URL is embedded, and watcher scope/slug mismatches are rejected per project. Single-plan --plan/--project keeps legacy routes, a non-switching title and /api/versions with the same top-left Plan Versions popover.\n\nExamples:\n  house-plan comments serve --plan plan.houseplan.json --port 0\n  house-plan comments serve --registry registry.json --port 0",
  ),
);

const commentsWebhookSetCommand = Command.make(
  "set",
  {
    ...projectSourceOptions,
    url: Options.text("url"),
    allowRemote: Options.boolean("allow-remote").pipe(
      Options.withDefault(false),
    ),
  },
  commentsWebhookSetHandler,
).pipe(
  Command.withDescription(
    "Register a webhook URL for comment events (http/https; loopback-only unless --allow-remote). Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments webhook set --plan plan.houseplan.json --url http://127.0.0.1:8787/hook",
  ),
);

const commentsWebhookShowCommand = Command.make(
  "show",
  { ...projectSourceOptions },
  commentsWebhookShowHandler,
).pipe(
  Command.withDescription(
    "Show the registered comment webhook. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments webhook show --plan plan.houseplan.json",
  ),
);

const commentsWebhookClearCommand = Command.make(
  "clear",
  { ...projectSourceOptions },
  commentsWebhookClearHandler,
).pipe(
  Command.withDescription(
    "Clear the registered comment webhook. Use --project SLUG [--registry FILE] instead of --plan FILE [--comments FILE].\n\nExamples:\n  house-plan comments webhook clear --plan plan.houseplan.json",
  ),
);

const commentsWebhookCommand = Command.make("webhook").pipe(
  Command.withDescription("Manage the comment event webhook registration."),
  Command.withSubcommands([
    commentsWebhookSetCommand,
    commentsWebhookShowCommand,
    commentsWebhookClearCommand,
  ]),
);

export const commentsCommand = Command.make("comments").pipe(
  Command.withDescription(
    "Comment sidecar workflow: list threads, render PNG context, reply, propose/approve/reject/apply changes, import browser exports, watch events, serve the loopback viewer and manage webhooks.",
  ),
  Command.withSubcommands([
    commentsListCommand,
    commentsContextCommand,
    commentsReplyCommand,
    commentsProposeCommand,
    commentsApproveCommand,
    commentsRejectCommand,
    commentsApplyProposalCommand,
    commentsResolveCommand,
    commentsReopenCommand,
    commentsImportCommand,
    commentsWatchCommand,
    commentsWaitLogCommand,
    commentsServeCommand,
    commentsWebhookCommand,
  ]),
);
