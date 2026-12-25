#!/usr/bin/env node
/**
 * `house-plan` command-line process.
 *
 * The CLI surface is built with `@effect/cli`. Each command is an
 * `Effect.gen` program with strongly typed errors; argument parsing,
 * help, JSON Schema output, and exit-code mapping are typed at the
 * boundary. Domain operations live in `src/modules/*` as pure FP
 * functions; Effect enters only here at the entry point.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Command, HelpDoc, Options, ValidationError } from "@effect/cli";
import { NodeFileSystem, NodePath, NodeTerminal } from "@effect/platform-node";
import { Console, Effect, Layer, pipe } from "effect";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import {
  applyProposalOnDisk,
  approveCommentOnDisk,
  type CommentAuthor,
  type CommentEventType,
  CommentsError,
  type CommentsErrorType,
  type CommentThreadField,
  changeThreadStatusOnDisk,
  clearWebhookOnDisk,
  commentEventTypes,
  commentsPathsFor,
  contextCommentOnDisk,
  importCommentsOnDisk,
  listComments,
  listCommentsView,
  parseCommentThreadFields,
  proposeCommentOnDisk,
  rejectCommentOnDisk,
  renderHtmlOnDisk,
  replyToCommentOnDisk,
  setWebhookOnDisk,
  showWebhookOnDisk,
  startCommentsServer,
  WatcherRegistration,
  watchComments,
  watcherHeartbeatIntervalMs,
} from "./modules/comments/index.js";
import { loadPlan, savePlan } from "./modules/filesystem/plan-file.js";
import {
  apply,
  emptyPlan,
  failure,
  resolvePlan,
  success,
  surveyPlan,
  type TransformMode,
  transformModes,
  transformPlan,
  validate,
} from "./modules/plan/index.js";
import {
  decodeOperations,
  operationJsonSchema,
  operationKinds,
  validateOpeningVariants,
} from "./modules/plan/schema.js";
import { ArtifactSafetyError } from "./modules/render/artifact-fs.js";
import { parseRenderSettings } from "./modules/render/render-options.js";
import {
  PlanValidationError,
  renderAllLevelsToDirectory,
  renderLevelToFile,
  UnknownLevelError,
} from "./modules/render/render-service.js";

/** Tagged error used in the `E` channel of CLI handlers. */
class CommandError extends Data.TaggedError("CommandError")<{
  readonly type:
    | "invalid_input"
    | "revision_conflict"
    | "not_found"
    | "internal";
  readonly message: string;
  readonly hint: string;
  readonly diagnostics?: Parameters<typeof failure>[3];
  readonly exit: 1 | 2 | 5;
  readonly cause?: unknown;
}> {}

const fail = (error: CommandError) => Effect.fail(error);

const writeSuccess = <T>(
  type: string,
  data: T,
  revision?: number,
  diagnostics?: Parameters<typeof success>[3],
): Effect.Effect<void, never, never> =>
  Effect.sync(() => {
    process.stdout.write(
      `${JSON.stringify(success(type, data, revision, diagnostics))}\n`,
    );
  });

const writeFailureAndExit = (error: CommandError) =>
  Effect.sync(() => {
    process.stderr.write(
      `${JSON.stringify(
        failure(error.type, error.message, error.hint, error.diagnostics),
      )}\n`,
    );
    process.exitCode = error.exit;
  });

const loadPlanFromDisk = (path: string) =>
  Effect.tryPromise({
    try: () => loadPlan(path),
    catch: (cause) =>
      new CommandError({
        type: "invalid_input",
        message: `Cannot read plan at '${path}': ${String(cause)}`,
        hint: "Provide a readable HousePlan JSON file path.",
        exit: 2,
      }),
  });

const savePlanToDisk = (path: string, plan: Parameters<typeof savePlan>[1]) =>
  Effect.tryPromise({
    try: () => savePlan(path, plan),
    catch: (cause) =>
      new CommandError({
        type: "internal",
        message: `Cannot write plan at '${path}': ${String(cause)}`,
        hint: "Check filesystem permissions.",
        exit: 1,
        cause,
      }),
  });

const initHandler = ({ out }: { readonly out: string }) =>
  Effect.gen(function* () {
    if (existsSync(out)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: `Refusing to overwrite existing plan '${out}'`,
          hint: "Choose a new path or modify the existing plan with apply.",
          exit: 2,
        }),
      );
      return;
    }
    yield* savePlanToDisk(out, emptyPlan());
    yield* writeSuccess("plan.initialized", { path: out }, 0);
  });

const operationsFile = Options.text("input");
const readOperations = (path: string) =>
  Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => readFile(path, "utf8"),
      catch: (cause) =>
        new CommandError({
          type: "invalid_input",
          message: `Cannot read operation document '${path}'`,
          hint: `Provide a readable JSON file: ${String(cause)}`,
          exit: 2,
        }),
    });
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (cause) =>
        new CommandError({
          type: "invalid_input",
          message: "Operation document is not valid JSON",
          hint: `Pass a JSON array of HousePlan operations: ${String(cause)}`,
          exit: 2,
        }),
    });
  });
const revisionFlag = Options.integer("expected-revision").pipe(
  Options.optional,
);
const dryRunFlag = Options.boolean("dry-run").pipe(Options.withDefault(false));

const applyHandler = ({
  plan: planPath,
  input,
  expectedRevision,
  dryRun,
}: {
  readonly plan: string;
  readonly input: string;
  readonly expectedRevision: Option.Option<number>;
  readonly dryRun: boolean;
}) =>
  Effect.gen(function* () {
    const rawOperations = yield* readOperations(input);
    const decoded = decodeOperations(rawOperations);
    if (decoded._tag === "Left") {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: `Operation document does not match the HousePlan schema: ${decoded.left}`,
          hint: "Pass a JSON array of HousePlan operations.",
          exit: 2,
        }),
      );
      return;
    }
    const openingVariantError = validateOpeningVariants(decoded.right);
    if (openingVariantError) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: openingVariantError,
          hint: "Use a supported opening variant and matching hinge/swing fields.",
          exit: 2,
        }),
      );
      return;
    }
    if (Option.isNone(expectedRevision)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "apply requires --expected-revision",
          hint: "Pass the current plan revision.",
          exit: 2,
        }),
      );
      return;
    }
    const plan = yield* loadPlanFromDisk(planPath);
    const result = apply(plan, expectedRevision.value, decoded.right);
    if ("ok" in result) {
      const exitCode: 1 | 2 | 5 =
        result.error.type === "revision_conflict" ||
        result.error.type === "not_found"
          ? 5
          : result.error.type === "internal"
            ? 1
            : 2;
      yield* fail(
        new CommandError({
          type: result.error.type,
          message: result.error.message,
          hint: result.error.hint,
          ...(result.error.diagnostics !== undefined
            ? { diagnostics: result.error.diagnostics }
            : {}),
          exit: exitCode,
        }),
      );
      return;
    }
    const diagnostics = validate(result);
    const hasErrors = diagnostics.some((d) => d.severity === "error");
    if (hasErrors) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "Mutation would violate plan invariants",
          hint: "Fix diagnostics and retry; no changes were written.",
          diagnostics,
          exit: 2,
        }),
      );
      return;
    }
    if (dryRun) {
      yield* writeSuccess(
        "plan.dry_run",
        { plan: result, survey: surveyPlan(result) },
        plan.revision,
        diagnostics,
      );
      return;
    }
    yield* savePlanToDisk(planPath, result);
    yield* writeSuccess(
      "plan.applied",
      { plan: result, survey: surveyPlan(result) },
      result.revision,
      diagnostics,
    );
  });

const transformHandler = ({
  plan: planPath,
  expectedRevision,
  mode,
  dx,
  dy,
  out,
  dryRun,
}: {
  readonly plan: string;
  readonly expectedRevision: Option.Option<number>;
  readonly mode: string;
  readonly dx: Option.Option<string>;
  readonly dy: Option.Option<string>;
  readonly out: Option.Option<string>;
  readonly dryRun: boolean;
}) =>
  Effect.gen(function* () {
    if (!transformModes.includes(mode as TransformMode)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: `Unknown transform mode '${mode}'`,
          hint: `Pass --mode with one of: ${transformModes.join(", ")}.`,
          exit: 2,
        }),
      );
      return;
    }
    if (Option.isNone(expectedRevision)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "transform requires --expected-revision",
          hint: "Pass the current plan revision.",
          exit: 2,
        }),
      );
      return;
    }
    const parsedDx = Option.isSome(dx) ? Number(dx.value) : 0;
    const parsedDy = Option.isSome(dy) ? Number(dy.value) : 0;
    if (!Number.isFinite(parsedDx) || !Number.isFinite(parsedDy)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--dx and --dy must be finite centimetre numbers",
          hint: "Pass numeric values in centimetres (e.g. --dx 100 --dy -50).",
          exit: 2,
        }),
      );
      return;
    }
    const plan = yield* loadPlanFromDisk(planPath);
    const result = transformPlan(plan, expectedRevision.value, {
      mode: mode as TransformMode,
      dx: parsedDx,
      dy: parsedDy,
    });
    if ("ok" in result) {
      const exitCode: 1 | 2 | 5 =
        result.error.type === "revision_conflict"
          ? 5
          : result.error.type === "internal"
            ? 1
            : 2;
      yield* fail(
        new CommandError({
          type: result.error.type,
          message: result.error.message,
          hint: result.error.hint,
          ...(result.error.diagnostics !== undefined
            ? { diagnostics: result.error.diagnostics }
            : {}),
          exit: exitCode,
        }),
      );
      return;
    }
    const diagnostics = validate(result);
    if (dryRun) {
      yield* writeSuccess(
        "plan.dry_run",
        { plan: result, survey: surveyPlan(result) },
        plan.revision,
        diagnostics,
      );
      return;
    }
    const targetPath = Option.isSome(out) ? out.value : planPath;
    if (Option.isSome(out) && existsSync(targetPath)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: `Refusing to overwrite existing file '${targetPath}'`,
          hint: "Omit --out to update --plan in place, or pass a new --out path.",
          exit: 2,
        }),
      );
      return;
    }
    yield* savePlanToDisk(targetPath, result);
    yield* writeSuccess(
      "plan.transformed",
      { path: targetPath, plan: result, survey: surveyPlan(result) },
      result.revision,
      diagnostics,
    );
  });

const validateHandler = ({ plan: planPath }: { readonly plan: string }) =>
  Effect.gen(function* () {
    const plan = yield* loadPlanFromDisk(planPath);
    const diagnostics = validate(plan);
    yield* writeSuccess(
      "plan.validation",
      { valid: !diagnostics.some((d) => d.severity === "error") },
      plan.revision,
      diagnostics,
    );
  });

const reportHandler = ({ plan: planPath }: { readonly plan: string }) =>
  Effect.gen(function* () {
    const plan = yield* loadPlanFromDisk(planPath);
    const diagnostics = validate(plan);
    yield* writeSuccess(
      "plan.report",
      {
        plan: resolvePlan(plan),
        valid: !diagnostics.some((d) => d.severity === "error"),
      },
      plan.revision,
      diagnostics,
    );
  });

const surveyHandler = ({ plan: planPath }: { readonly plan: string }) =>
  Effect.gen(function* () {
    const plan = yield* loadPlanFromDisk(planPath);
    const diagnostics = validate(plan);
    const survey = surveyPlan(plan);
    yield* writeSuccess(
      "plan.survey",
      {
        revision: survey.revision,
        valid: !diagnostics.some(
          (diagnostic) => diagnostic.severity === "error",
        ),
        levels: survey.levels,
      },
      plan.revision,
      diagnostics,
    );
  });

const renderHandler = ({
  plan: planPath,
  level,
  out,
  allLevels,
  outDir,
  allowInvalid,
  style,
  format,
  areaMode,
  width,
  overwrite,
  visualizeOut,
  comments,
}: {
  readonly plan: string;
  readonly level: Option.Option<string>;
  readonly out: Option.Option<string>;
  readonly allLevels: boolean;
  readonly outDir: Option.Option<string>;
  readonly allowInvalid: boolean;
  readonly style: Option.Option<string>;
  readonly format: string;
  readonly areaMode: string;
  readonly width: Option.Option<number>;
  readonly overwrite: boolean;
  readonly visualizeOut: Option.Option<string>;
  readonly comments: Option.Option<string>;
}) =>
  Effect.gen(function* () {
    const parseFailure = parseRenderSettings({
      ...(Option.isSome(style) ? { style: style.value } : {}),
      ...(format === "svg" ? {} : { format }),
      ...(areaMode === "axis" ? {} : { areaMode }),
      ...(Option.isSome(width) ? { width: width.value } : {}),
      allLevels,
      visualizeOut: Option.isSome(visualizeOut),
      outProvided: Option.isSome(out),
      commentsProvided: Option.isSome(comments),
    });
    if (!parseFailure.ok) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: parseFailure.rejection.message,
          hint: parseFailure.rejection.hint,
          exit: 2,
        }),
      );
      return;
    }
    // Artifact safety: the source plan (and any other inputs of this command)
    // can never be overwritten by an export — direct, symlink or hardlink
    // alias alike (handoff §4.1).
    const protectedInputs = [planPath];
    const safetyError = (cause: ArtifactSafetyError): CommandError =>
      new CommandError({
        type: "invalid_input",
        message: cause.rejection.message,
        hint: cause.rejection.hint,
        exit: 2,
        cause,
      });
    const settings = parseFailure.settings;
    if (settings.format === "html") {
      const result = yield* Effect.tryPromise({
        try: () =>
          renderHtmlOnDisk({
            planPath,
            ...(Option.isSome(comments)
              ? { commentsFlag: comments.value }
              : {}),
            ...(Option.isSome(level) ? { levelName: level.value } : {}),
            style: settings.style,
            areaMode: settings.areaMode ?? "axis",
            outPath: Option.getOrUndefined(out),
            allowInvalid,
            overwrite,
          }),
        catch: commandErrorFromComments,
      });
      yield* writeSuccess(
        "plan.rendered",
        result.rendered,
        result.planRevision,
        result.diagnostics,
      );
      return;
    }
    const plan = yield* loadPlanFromDisk(planPath);
    const diagnostics = allowInvalid ? validate(plan) : undefined;
    if (allLevels) {
      if (Option.isNone(outDir)) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: "render --all-levels requires --out-dir",
            hint: "Pass --out-dir with a directory path.",
            exit: 2,
          }),
        );
        return;
      }
      const files = yield* Effect.tryPromise({
        try: () =>
          renderAllLevelsToDirectory(
            plan,
            outDir.value,
            allowInvalid,
            parseFailure.settings,
            overwrite,
          ),
        catch: (cause) =>
          cause instanceof ArtifactSafetyError
            ? safetyError(cause)
            : cause instanceof PlanValidationError
              ? new CommandError({
                  type: "invalid_input",
                  message: "Plan has validation errors",
                  hint: "Fix diagnostics and retry.",
                  diagnostics: cause.diagnostics,
                  exit: 2,
                  cause,
                })
              : new CommandError({
                  type: "internal",
                  message: String(cause),
                  hint: "Check render output path and permissions.",
                  exit: 1,
                  cause,
                }),
      });
      yield* writeSuccess(
        "plan.rendered_all_levels",
        { directory: outDir.value, files },
        plan.revision,
        diagnostics,
      );
      return;
    }
    if (Option.isNone(level) || Option.isNone(out)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "render requires --level LEVEL and --out FILE",
          hint: "Pass --level and --out together, or --all-levels with --out-dir.",
          exit: 2,
        }),
      );
      return;
    }
    const rendered = yield* Effect.tryPromise({
      try: () =>
        renderLevelToFile(
          plan,
          level.value,
          out.value,
          allowInvalid,
          parseFailure.settings,
          protectedInputs,
          overwrite,
          Option.getOrUndefined(visualizeOut),
        ),
      catch: (cause) =>
        cause instanceof ArtifactSafetyError
          ? safetyError(cause)
          : cause instanceof PlanValidationError
            ? new CommandError({
                type: "invalid_input",
                message: "Plan has validation errors",
                hint: "Fix diagnostics and retry.",
                diagnostics: cause.diagnostics,
                exit: 2,
                cause,
              })
            : cause instanceof UnknownLevelError
              ? new CommandError({
                  type: "not_found",
                  message: cause.message,
                  hint: "Create the level or fix the argument.",
                  exit: 5,
                  cause,
                })
              : (cause as { kind?: string }).kind === "render-configuration"
                ? new CommandError({
                    type: "invalid_input",
                    message: String((cause as Error).message),
                    hint: "Adjust --format/--width so the derived raster fits memory bounds.",
                    exit: 2,
                    cause,
                  })
                : new CommandError({
                    type: "internal",
                    message: String(cause),
                    hint: "Check render output path and permissions.",
                    exit: 1,
                    cause,
                  }),
    });
    yield* writeSuccess("plan.rendered", rendered, plan.revision, diagnostics);
  });

const commentsFlag = Options.text("comments").pipe(Options.optional);

const isCommentAuthor = (value: string): value is CommentAuthor =>
  value === "owner" || value === "agent";

const isCommentEventType = (value: string): value is CommentEventType =>
  (commentEventTypes as readonly string[]).includes(value);

const exitCodeForCommentsErrorType = (type: CommentsErrorType): 1 | 2 | 5 => {
  switch (type) {
    case "revision_conflict":
    case "not_found":
      return 5;
    case "internal":
      return 1;
    case "invalid_input":
      return 2;
  }
};

const commandErrorFromComments = (cause: unknown): CommandError => {
  if (cause instanceof CommentsError) {
    return new CommandError({
      type: cause.type,
      message: cause.message,
      hint: cause.hint,
      ...(cause.diagnostics !== undefined
        ? { diagnostics: cause.diagnostics }
        : {}),
      exit: exitCodeForCommentsErrorType(cause.type),
      cause,
    });
  }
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
  return new CommandError({
    type: "internal",
    message: String(cause),
    hint: "Check paths, permissions and retry.",
    exit: 1,
    cause,
  });
};

const commentsEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({ try: task, catch: commandErrorFromComments });

const pathsOf = (plan: string, comments: Option.Option<string>) =>
  commentsPathsFor(plan, Option.getOrUndefined(comments));

const commentsListHandler = Effect.fn("Comments.list")(function* ({
  plan,
  comments,
  limit,
  fields,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly limit: Option.Option<number>;
  readonly fields: Option.Option<string>;
}) {
  const paths = pathsOf(plan, comments);
  let selectedFields: readonly CommentThreadField[] | undefined;
  if (Option.isSome(fields)) {
    const parsed = parseCommentThreadFields(fields.value);
    if (Either.isLeft(parsed))
      return yield* fail(commandErrorFromComments(parsed.left));
    selectedFields = parsed.right;
  }
  const listed = yield* commentsEffect(() =>
    listCommentsView(paths, {
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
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
      threads: listed.threads,
    },
    listed.plan.revision,
  );
});

const commentsContextHandler = Effect.fn("Comments.context")(function* ({
  plan,
  comments,
  thread,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly thread: string;
}) {
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    contextCommentOnDisk(paths, { threadId: thread }),
  );
  yield* writeSuccess("comments.context", result);
});

const commentsReplyHandler = Effect.fn("Comments.reply")(function* ({
  plan,
  comments,
  thread,
  message,
  author,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly thread: string;
  readonly message: string;
  readonly author: string;
}) {
  if (!isCommentAuthor(author)) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message: `Unknown comment author '${author}'`,
        hint: "Pass --author owner or --author agent.",
        exit: 2,
      }),
    );
  }
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    replyToCommentOnDisk(paths, {
      threadId: thread,
      text: message,
      author,
    }),
  );
  yield* writeSuccess("comments.replied", result);
});

const commentsProposeHandler = Effect.fn("Comments.propose")(function* ({
  plan,
  comments,
  thread,
  input,
  expectedRevision,
  message,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly thread: string;
  readonly input: string;
  readonly expectedRevision: Option.Option<number>;
  readonly message: string;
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
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    proposeCommentOnDisk(paths, {
      threadId: thread,
      rawOperations,
      expectedRevision: expectedRevision.value,
      message,
    }),
  );
  yield* writeSuccess("comments.proposed", result);
});

const commentsApproveHandler = Effect.fn("Comments.approve")(function* ({
  plan,
  comments,
  thread,
  proposal,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly thread: string;
  readonly proposal: Option.Option<string>;
}) {
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    approveCommentOnDisk(paths, {
      threadId: thread,
      ...(Option.isSome(proposal) ? { proposalId: proposal.value } : {}),
      actor: "owner",
    }),
  );
  yield* writeSuccess("comments.approved", result);
});

const commentsRejectHandler = Effect.fn("Comments.reject")(function* ({
  plan,
  comments,
  thread,
  proposal,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly thread: string;
  readonly proposal: Option.Option<string>;
}) {
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    rejectCommentOnDisk(paths, {
      threadId: thread,
      ...(Option.isSome(proposal) ? { proposalId: proposal.value } : {}),
      actor: "owner",
    }),
  );
  yield* writeSuccess("comments.rejected", result);
});

const commentsApplyProposalHandler = Effect.fn("Comments.applyProposal")(
  function* ({
    plan,
    comments,
    thread,
    proposal,
    expectedRevision,
  }: {
    readonly plan: string;
    readonly comments: Option.Option<string>;
    readonly thread: string;
    readonly proposal: Option.Option<string>;
    readonly expectedRevision: Option.Option<number>;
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
    const paths = pathsOf(plan, comments);
    const result = yield* commentsEffect(() =>
      applyProposalOnDisk(paths, {
        threadId: thread,
        ...(Option.isSome(proposal) ? { proposalId: proposal.value } : {}),
        expectedRevision: expectedRevision.value,
      }),
    );
    yield* writeSuccess(
      "comments.proposal_applied",
      {
        planRevision: result.planRevision,
        thread: result.thread,
        proposal: result.proposal,
        event: result.event,
        webhookDelivery: result.webhookDelivery,
      },
      result.planRevision,
    );
  },
);

const commentsStatusHandler = (action: "resolve" | "reopen") =>
  Effect.fn("Comments.status")(function* ({
    plan,
    comments,
    thread,
  }: {
    readonly plan: string;
    readonly comments: Option.Option<string>;
    readonly thread: string;
  }) {
    const paths = pathsOf(plan, comments);
    const result = yield* commentsEffect(() =>
      changeThreadStatusOnDisk(paths, {
        threadId: thread,
        action,
        actor: "owner",
      }),
    );
    yield* writeSuccess(
      action === "resolve" ? "comments.resolved" : "comments.reopened",
      result,
    );
  });

const commentsImportHandler = Effect.fn("Comments.import")(function* ({
  plan,
  comments,
  input,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly input: string;
}) {
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    importCommentsOnDisk(paths, input),
  );
  yield* writeSuccess("comments.imported", result);
});

const writeWatchEvent = (result: Awaited<ReturnType<typeof watchComments>>) =>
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
  since,
  timeoutMs,
  once,
  types,
  registerPort,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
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
  const paths = pathsOf(plan, comments);
  const selectedTypes = parsedTypes?.length ? { types: parsedTypes } : {};
  if (Option.isSome(registerPort)) {
    const port = registerPort.value;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const registration = yield* Effect.acquireRelease(
          Effect.sync(() => new WatcherRegistration(paths, port)),
          (watcher) => Effect.sync(() => watcher.close()),
        );
        let cursor = since;
        while (true) {
          const result = yield* commentsEffect(() =>
            watchComments(paths, {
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
          }
          yield* Effect.sleep(watcherHeartbeatIntervalMs);
        }
      }),
    );
  }
  const result = yield* commentsEffect(() =>
    watchComments(paths, {
      since,
      timeoutMs: pollTimeoutMs,
      once,
      ...selectedTypes,
    }),
  );
  yield* writeSuccess("comments.watch", result);
});

const commentsServeHandler = Effect.fn("Comments.serve")(function* ({
  plan,
  comments,
  port,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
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
  const runServer = Effect.gen(function* () {
    const paths = pathsOf(plan, comments);
    const listed = yield* commentsEffect(() => listComments(paths));
    const server = yield* Effect.acquireRelease(
      commentsEffect(() => startCommentsServer({ paths, port })),
      (running) => Effect.promise(() => running.close()),
    );
    yield* writeSuccess(
      "comments.serve",
      {
        url: server.url,
        host: server.host,
        port: server.port,
        plan: paths.planPath,
        sidecar: paths.sidecarPath,
        assetsDir: paths.assetsDir,
      },
      listed.plan.revision,
    );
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
  return yield* Effect.scoped(runServer);
});

const commentsWebhookSetHandler = Effect.fn("Comments.webhookSet")(function* ({
  plan,
  comments,
  url,
  allowRemote,
}: {
  readonly plan: string;
  readonly comments: Option.Option<string>;
  readonly url: string;
  readonly allowRemote: boolean;
}) {
  const paths = pathsOf(plan, comments);
  const result = yield* commentsEffect(() =>
    setWebhookOnDisk(paths, { url, allowRemote }),
  );
  yield* writeSuccess("comments.webhook_set", result, result.planRevision);
});

const commentsWebhookShowHandler = Effect.fn("Comments.webhookShow")(
  function* ({
    plan,
    comments,
  }: {
    readonly plan: string;
    readonly comments: Option.Option<string>;
  }) {
    const paths = pathsOf(plan, comments);
    const result = yield* commentsEffect(() => showWebhookOnDisk(paths));
    yield* writeSuccess("comments.webhook_show", result, result.planRevision);
  },
);

const commentsWebhookClearHandler = Effect.fn("Comments.webhookClear")(
  function* ({
    plan,
    comments,
  }: {
    readonly plan: string;
    readonly comments: Option.Option<string>;
  }) {
    const paths = pathsOf(plan, comments);
    const result = yield* commentsEffect(() => clearWebhookOnDisk(paths));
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
    plan: Options.file("plan"),
    comments: commentsFlag,
    limit: Options.integer("limit").pipe(Options.optional),
    fields: Options.text("fields").pipe(Options.optional),
  },
  commentsListHandler,
).pipe(
  Command.withDescription(
    "List comment threads with live-resolved Names and orphan flags. Use --limit N for bounded retrieval and --fields id,status,target for projection.\n\nExamples:\n  house-plan comments list --plan plan.houseplan.json\n  house-plan comments list --plan plan.houseplan.json --limit 5 --fields id,status,target",
  ),
);

const commentsContextCommand = Command.make(
  "context",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
  },
  commentsContextHandler,
).pipe(
  Command.withDescription(
    "Render a cropped presentation PNG for an area or item thread and return its elements, messages and PNG path. Use comments list for plan-wide threads (context exits 2).\n\nExamples:\n  house-plan comments context --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsReplyCommand = Command.make(
  "reply",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
    message: Options.text("message"),
    author: Options.text("author").pipe(Options.withDefault("agent")),
  },
  commentsReplyHandler,
).pipe(
  Command.withDescription(
    'Append a reply to a comment thread (--author agent|owner, default agent).\n\nExamples:\n  house-plan comments reply --plan plan.houseplan.json --thread THREAD_ID --message "Please widen the door"',
  ),
);

const commentsProposeCommand = Command.make(
  "propose",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
    input: operationsFile,
    expectedRevision: revisionFlag,
    message: Options.text("message"),
  },
  commentsProposeHandler,
).pipe(
  Command.withDescription(
    'Dry-run an operations document on a thread without mutating the plan; renders after-change preview PNGs and stores a pending proposal.\n\nExamples:\n  house-plan comments propose --plan plan.houseplan.json --thread THREAD_ID --input ops.json --expected-revision 3 --message "Widen the door"',
  ),
);

const commentsApproveCommand = Command.make(
  "approve",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
    proposal: Options.text("proposal").pipe(Options.optional),
  },
  commentsApproveHandler,
).pipe(
  Command.withDescription(
    "Approve the latest (or --proposal) pending proposal on a thread. Duplicate approve is idempotent.\n\nExamples:\n  house-plan comments approve --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsRejectCommand = Command.make(
  "reject",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
    proposal: Options.text("proposal").pipe(Options.optional),
  },
  commentsRejectHandler,
).pipe(
  Command.withDescription(
    "Reject the latest (or --proposal) pending proposal on a thread. Duplicate reject is idempotent.\n\nExamples:\n  house-plan comments reject --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsApplyProposalCommand = Command.make(
  "apply-proposal",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
    proposal: Options.text("proposal").pipe(Options.optional),
    expectedRevision: revisionFlag,
  },
  commentsApplyProposalHandler,
).pipe(
  Command.withDescription(
    "Apply an approved proposal to the plan atomically (requires --expected-revision matching the plan and proposal baseRevision).\n\nExamples:\n  house-plan comments apply-proposal --plan plan.houseplan.json --thread THREAD_ID --expected-revision 3",
  ),
);

const commentsResolveCommand = Command.make(
  "resolve",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
  },
  commentsStatusHandler("resolve"),
).pipe(
  Command.withDescription(
    "Mark a comment thread resolved.\n\nExamples:\n  house-plan comments resolve --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsReopenCommand = Command.make(
  "reopen",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    thread: Options.text("thread"),
  },
  commentsStatusHandler("reopen"),
).pipe(
  Command.withDescription(
    "Reopen a resolved comment thread.\n\nExamples:\n  house-plan comments reopen --plan plan.houseplan.json --thread THREAD_ID",
  ),
);

const commentsImportCommand = Command.make(
  "import",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    input: Options.file("input"),
  },
  commentsImportHandler,
).pipe(
  Command.withDescription(
    "Merge exported browser comment JSON into the sidecar idempotently (no duplicate message IDs).\n\nExamples:\n  house-plan comments import --plan plan.houseplan.json --input comments.json",
  ),
);

const commentsWatchCommand = Command.make(
  "watch",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    since: Options.integer("since"),
    timeoutMs: Options.integer("timeout-ms").pipe(Options.optional),
    once: Options.boolean("once").pipe(Options.withDefault(false)),
    types: Options.text("types").pipe(Options.optional),
    registerPort: Options.integer("register-port").pipe(Options.optional),
  },
  commentsWatchHandler,
).pipe(
  Command.withDescription(
    "Wait for comment/reply/proposal/approval events with seq > --since; exits immediately when events exist, on --timeout-ms, or with --once. Use --register-port PORT for a continuous loopback watcher that emits event batches as JSON Lines.\n\nExamples:\n  house-plan comments watch --plan plan.houseplan.json --since 0 --once\n  house-plan comments watch --plan plan.houseplan.json --since 0 --register-port 7331",
  ),
);

const commentsServeCommand = Command.make(
  "serve",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    port: Options.integer("port").pipe(Options.withDefault(0)),
  },
  commentsServeHandler,
).pipe(
  Command.withDescription(
    "Start a 127.0.0.1-only loopback server for the interactive HTML viewer, auto-saving browser comments to the sidecar.\n\nExamples:\n  house-plan comments serve --plan plan.houseplan.json --port 0",
  ),
);

const commentsWebhookSetCommand = Command.make(
  "set",
  {
    plan: Options.file("plan"),
    comments: commentsFlag,
    url: Options.text("url"),
    allowRemote: Options.boolean("allow-remote").pipe(
      Options.withDefault(false),
    ),
  },
  commentsWebhookSetHandler,
).pipe(
  Command.withDescription(
    "Register a webhook URL for comment events (http/https; loopback-only unless --allow-remote).\n\nExamples:\n  house-plan comments webhook set --plan plan.houseplan.json --url http://127.0.0.1:8787/hook",
  ),
);

const commentsWebhookShowCommand = Command.make(
  "show",
  { plan: Options.file("plan"), comments: commentsFlag },
  commentsWebhookShowHandler,
).pipe(
  Command.withDescription(
    "Show the registered comment webhook.\n\nExamples:\n  house-plan comments webhook show --plan plan.houseplan.json",
  ),
);

const commentsWebhookClearCommand = Command.make(
  "clear",
  { plan: Options.file("plan"), comments: commentsFlag },
  commentsWebhookClearHandler,
).pipe(
  Command.withDescription(
    "Clear the registered comment webhook.\n\nExamples:\n  house-plan comments webhook clear --plan plan.houseplan.json",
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

const commentsCommand = Command.make("comments").pipe(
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
    commentsServeCommand,
    commentsWebhookCommand,
  ]),
);

const cliVersion = "0.1.0";

const commandsHandler = () =>
  writeSuccess("commands", {
    version: cliVersion,
    operations: operationKinds,
    commands: [
      "init --out FILE",
      "apply --plan FILE --input FILE --expected-revision N [--dry-run]",
      "transform --plan FILE --expected-revision N --mode reflect-x|reflect-y|reflect-diagonal|rotate-90|rotate-180|rotate-270|translate [--dx X] [--dy Y] [--out FILE] [--dry-run]",
      "validate --plan FILE",
      "render --plan FILE --level LEVEL --out FILE [--style technical|presentation] [--format svg|png|html] [--area-mode axis|net] [--width N] [--visualize-out FILE] [--comments FILE] [--allow-invalid] [--overwrite]",
      "render --plan FILE --all-levels --out-dir DIR [--style technical|presentation] [--format svg|png] [--area-mode axis|net] [--width N] [--allow-invalid] [--overwrite]",
      "render --plan FILE --format html --out FILE [--level LEVEL] [--style technical|presentation] [--area-mode axis|net] [--comments FILE] [--allow-invalid] [--overwrite]",
      "comments list --plan FILE [--comments FILE] [--limit N] [--fields LIST]",
      "comments context --plan FILE --thread ID [--comments FILE]",
      "comments reply --plan FILE --thread ID --message TEXT [--author agent|owner] [--comments FILE]",
      "comments propose --plan FILE --thread ID --input FILE --expected-revision N --message TEXT [--comments FILE]",
      "comments approve --plan FILE --thread ID [--proposal ID] [--comments FILE]",
      "comments reject --plan FILE --thread ID [--proposal ID] [--comments FILE]",
      "comments apply-proposal --plan FILE --thread ID [--proposal ID] --expected-revision N [--comments FILE]",
      "comments resolve --plan FILE --thread ID [--comments FILE]",
      "comments reopen --plan FILE --thread ID [--comments FILE]",
      "comments import --plan FILE --input FILE [--comments FILE]",
      "comments watch --plan FILE --since N [--timeout-ms N] [--once] [--types LIST] [--comments FILE]",
      "comments watch --plan FILE --since N --register-port PORT [--types LIST] [--comments FILE]",
      "comments serve --plan FILE [--port N] [--comments FILE]",
      "comments webhook set --plan FILE --url URL [--allow-remote] [--comments FILE]",
      "comments webhook show --plan FILE [--comments FILE]",
      "comments webhook clear --plan FILE [--comments FILE]",
      "report --plan FILE",
      "survey --plan FILE",
      "commands",
      "schema",
    ],
    exitCodes: {
      "0": "success",
      "1": "internal error",
      "2": "invalid input or plan has validation errors",
      "5": "revision conflict or unknown level, thread, proposal or asset",
    },
  });

const schemaHandler = () =>
  Effect.gen(function* () {
    const value = operationJsonSchema();
    yield* Effect.sync(() => {
      process.stdout.write(`${JSON.stringify(success("schema", value))}\n`);
    });
  });

const initCommand = Command.make(
  "init",
  { out: Options.text("out") },
  initHandler,
).pipe(
  Command.withDescription("Create an empty HousePlan JSON file at --out."),
);

const applyCommand = Command.make(
  "apply",
  {
    plan: Options.file("plan"),
    input: operationsFile,
    expectedRevision: revisionFlag,
    dryRun: dryRunFlag,
  },
  applyHandler,
).pipe(
  Command.withDescription(
    "Apply a JSON operation document to a plan (transactional; requires --expected-revision).",
  ),
);

const transformCommand = Command.make(
  "transform",
  {
    plan: Options.file("plan"),
    expectedRevision: revisionFlag,
    mode: Options.text("mode"),
    dx: Options.text("dx").pipe(Options.optional),
    dy: Options.text("dy").pipe(Options.optional),
    out: Options.text("out").pipe(Options.optional),
    dryRun: dryRunFlag,
  },
  transformHandler,
).pipe(
  Command.withDescription(
    "Transform all storeys of a plan (reflect-x, reflect-y, reflect-diagonal, rotate-90, rotate-180, rotate-270, translate) while preserving door swings, object rotations and net areas.",
  ),
);

const validateCommand = Command.make(
  "validate",
  { plan: Options.file("plan") },
  validateHandler,
).pipe(
  Command.withDescription(
    "Validate a plan; print diagnostics and a valid flag.",
  ),
);

const renderCommand = Command.make(
  "render",
  {
    plan: Options.file("plan"),
    level: Options.text("level").pipe(Options.optional),
    out: Options.text("out").pipe(Options.optional),
    allLevels: Options.boolean("all-levels").pipe(Options.withDefault(false)),
    outDir: Options.text("out-dir").pipe(Options.optional),
    allowInvalid: Options.boolean("allow-invalid").pipe(
      Options.withDefault(false),
    ),
    overwrite: Options.boolean("overwrite").pipe(Options.withDefault(false)),
    style: Options.text("style").pipe(Options.optional),
    format: Options.text("format").pipe(Options.withDefault("svg")),
    areaMode: Options.text("area-mode").pipe(Options.withDefault("axis")),
    width: Options.integer("width").pipe(Options.optional),
    visualizeOut: Options.text("visualize-out").pipe(Options.optional),
    comments: Options.text("comments").pipe(Options.optional),
  },
  renderHandler,
).pipe(
  Command.withDescription(
    "Render a single level (--level + --out) or all levels to a directory (--all-levels + --out-dir). Style: --style technical|presentation (default technical). Format: --format svg|png (default svg); PNG accepts --width in pixels (default 2400, max 8192). Area mode: --area-mode axis|net (default axis). Optional --visualize-out writes a normalized 0,0 viewBox SVG fragment for inline chat display. Existing outputs need --overwrite; the source plan and inputs are never overwritten.",
  ),
);

const reportCommand = Command.make(
  "report",
  { plan: Options.file("plan") },
  reportHandler,
).pipe(
  Command.withDescription(
    "Print the resolved plan plus diagnostics. Prefer survey for a compact spatial reading.",
  ),
);

const surveyCommand = Command.make(
  "survey",
  { plan: Options.file("plan") },
  surveyHandler,
).pipe(
  Command.withDescription(
    "Print a compact spatial reading: rooms, unique areas, openings, and connections.",
  ),
);

const commandsCommand = Command.make("commands", {}, commandsHandler).pipe(
  Command.withDescription("List command grammar and exit-code semantics."),
);

const schemaCommand = Command.make("schema", {}, schemaHandler).pipe(
  Command.withDescription("Emit the JSON Schema for HousePlan operations."),
);

const housePlanCommand = Command.make("house-plan").pipe(
  Command.withDescription(
    "Deterministic 2D house-plan geometry and validation CLI for LLM agents.",
  ),
  Command.withSubcommands([
    initCommand,
    applyCommand,
    transformCommand,
    validateCommand,
    renderCommand,
    commentsCommand,
    reportCommand,
    surveyCommand,
    commandsCommand,
    schemaCommand,
  ]),
);

const cli = Command.run(housePlanCommand, {
  name: "house-plan",
  version: cliVersion,
});

const cliProgram = Console.consoleWith((console) =>
  pipe(
    cli([
      process.argv[0] ?? "node",
      process.argv[1] ?? "house-plan",
      ...process.argv.slice(2),
    ]),
    // @effect/cli prints ValidationError prose before failing. The adapter owns
    // stderr so every failure is emitted exactly once as a JSON envelope.
    Console.withConsole({ ...console, error: () => Effect.void }),
    Effect.catchAllCause((cause) =>
      Option.match(Cause.failureOption(cause), {
        onSome: (error) =>
          error instanceof CommandError
            ? writeFailureAndExit(error)
            : writeFailureAndExit(
                new CommandError({
                  type: "invalid_input",
                  message: ValidationError.isValidationError(error)
                    ? HelpDoc.toAnsiText(error.error).trim()
                    : String(error),
                  hint: "Run house-plan --help for valid arguments and flags.",
                  exit: 2,
                }),
              ),
        onNone: () =>
          writeFailureAndExit(
            new CommandError({
              type: "internal",
              message: String(cause),
              hint: "Report this unexpected failure.",
              exit: 1,
              cause,
            }),
          ),
      }),
    ),
  ),
);

const mainLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeTerminal.layer,
  NodePath.layer,
);

Effect.runPromise(cliProgram.pipe(Effect.provide(mainLayer)));
