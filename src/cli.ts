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
import { readFile, stat } from "node:fs/promises";
import { Command, HelpDoc, Options, ValidationError } from "@effect/cli";
import { layer as nodeFileSystemLayer } from "@effect/platform-node/NodeFileSystem";
import { layer as nodePathLayer } from "@effect/platform-node/NodePath";
import { layer as nodeTerminalLayer } from "@effect/platform-node/NodeTerminal";
import { Console, Effect, Layer, pipe } from "effect";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import { agentSkillManual } from "./cli-manual.js";
import type {
  CommentsPaths,
  CommentThreadField,
  ListedThreadView,
  ServedProject,
  VersionsServicePort,
  WatchResult,
} from "./modules/comments/index.js";
import {
  type CommentAuthor,
  type CommentEventType,
  type CommentMessage,
  type CommentProposal,
  CommentsError,
  type CommentsErrorType,
  type ResolvedThread,
} from "./modules/comments/model.js";
import {
  commentEventTypes,
  ThreadStatusSchema,
} from "./modules/comments/schema.js";
import { loadPlan, savePlan } from "./modules/filesystem/plan-file.js";
import {
  allPresetFields,
  FurnitureError,
  loadFurnitureCatalog,
  updateFurnitureCatalog,
} from "./modules/furniture/index.js";
import {
  apply,
  emptyPlan,
  failure,
  isValidIanaTimezone,
  type Operation,
  parseTopAzimuthInput,
  resolvePlan,
  success,
  surveyPlan,
  type TransformMode,
  transformModes,
  transformPlan,
  validate,
} from "./modules/plan/index.js";
import {
  type ApplyOperationList,
  decodeApplyOperations,
  operationJsonSchema,
  operationKinds,
  type PresetObjectOperation,
  validateOpeningVariants,
} from "./modules/plan/schema.js";
import type {
  AddProjectInput,
  ProjectChanges,
  ProjectEntry,
  ProjectListField,
  ProjectPathSet,
  ProjectWatcherDraft,
} from "./modules/projects/index.js";
import {
  ProjectsError,
  type ProjectsErrorType,
} from "./modules/projects/model.js";
import { ArtifactSafetyError } from "./modules/render/artifact-fs.js";
import {
  PlanValidationError,
  UnknownLevelError,
} from "./modules/render/render-errors.js";
import { parseRenderSettings } from "./modules/render/render-options.js";
import type { VersionSummaryField } from "./modules/versions/index.js";
import {
  VersionsError,
  type VersionsErrorType,
} from "./modules/versions/model.js";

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
const summaryFlag = Options.boolean("summary").pipe(Options.withDefault(false));
const roomsFlag = Options.text("rooms").pipe(Options.optional);
const includeStrokesFlag = Options.boolean("include-strokes").pipe(
  Options.withDefault(false),
);
const fullFlag = Options.boolean("full").pipe(Options.withDefault(false));

const catalogFlag = Options.text("catalog").pipe(Options.optional);

const parseRoomFilter = (
  rooms: Option.Option<string>,
): ReadonlySet<string> | undefined => {
  if (Option.isNone(rooms)) return undefined;
  const names = rooms.value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return names.length > 0 ? new Set(names) : undefined;
};

const filterSurveyByRooms = (
  survey: ReturnType<typeof surveyPlan>,
  roomNames: ReadonlySet<string> | undefined,
) => {
  if (!roomNames) return survey;
  return {
    revision: survey.revision,
    levels: survey.levels
      .map((level) => ({
        name: level.name,
        elevationCm: level.elevationCm,
        order: level.order,
        rooms: level.rooms.filter((room) => roomNames.has(room.name)),
      }))
      .filter((level) => level.rooms.length > 0),
  };
};

const summarizeDrawing = (drawing: NonNullable<CommentMessage["drawing"]>) => ({
  strokeCount: drawing.strokes.length,
  pointCount: drawing.strokes.reduce(
    (total, stroke) => total + stroke.points.length,
    0,
  ),
});

const formatCommentMessage = <T extends CommentMessage>(
  message: T,
  includeStrokes: boolean,
) => {
  if (includeStrokes || message.drawing === undefined) return message;
  return {
    ...message,
    drawing: summarizeDrawing(message.drawing),
  };
};

const formatCommentThread = <
  T extends Readonly<{ messages: readonly CommentMessage[] }>,
>(
  thread: T,
  includeStrokes: boolean,
) => ({
  ...thread,
  messages: thread.messages.map((message) =>
    formatCommentMessage(message, includeStrokes),
  ),
});

const formatListedThread = (
  thread: ListedThreadView,
  includeStrokes: boolean,
): unknown => {
  if (includeStrokes) return thread;
  const candidate = thread as Readonly<{
    messages?: readonly CommentMessage[];
  }>;
  if (!Array.isArray(candidate.messages)) return thread;
  return {
    ...thread,
    messages: candidate.messages.map((message) =>
      formatCommentMessage(message, false),
    ),
  };
};

const summarizeThread = (thread: ResolvedThread) => ({
  id: thread.id,
  status: thread.status,
  planRevision: thread.planRevision,
  messageCount: thread.messages.length,
  proposalCount: thread.proposals.length,
  updatedAt: thread.updatedAt,
});

const summarizeProposal = (proposal: CommentProposal) => ({
  id: proposal.id,
  status: proposal.status,
  baseRevision: proposal.baseRevision,
  ...(proposal.appliedRevision !== undefined
    ? { appliedRevision: proposal.appliedRevision }
    : {}),
  message: proposal.message,
  operationCount: proposal.operations.length,
  previewPaths: proposal.previewPaths,
  createdAt: proposal.createdAt,
  updatedAt: proposal.updatedAt,
});

const furnitureCommandError = (error: FurnitureError) =>
  new CommandError({
    type: error.type,
    message: error.message,
    hint: error.hint,
    exit:
      error.type === "invalid_input" ? 2 : error.type === "internal" ? 1 : 5,
    cause: error,
  });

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

const hasFurniturePreset = (
  operation: ApplyOperationList[number],
): operation is PresetObjectOperation =>
  operation.kind === "object.upsert" && operation.entity.preset !== undefined;

type PresetErgonomicsNote = Readonly<{
  preset: string;
  guidelines: readonly string[];
}>;

const materializeFurniture = Effect.fn("Furniture.materializeBatch")(function* (
  operations: ApplyOperationList,
  path: Option.Option<string>,
) {
  const concrete: Operation[] = [];
  const ergonomicsByPreset = new Map<string, readonly string[]>();
  let catalog: Awaited<ReturnType<typeof loadFurnitureCatalog>> | undefined;
  for (const operation of operations) {
    if (!hasFurniturePreset(operation)) {
      concrete.push(operation);
      continue;
    }
    catalog ??= yield* furnitureEffect(() =>
      loadFurnitureCatalog(Option.getOrUndefined(path)),
    );
    const resolved = yield* Effect.mapError(
      catalog.materializeWithPreset(operation),
      furnitureCommandError,
    );
    concrete.push(resolved.operation);
    if (
      resolved.preset.ergonomics &&
      resolved.preset.ergonomics.length > 0 &&
      !ergonomicsByPreset.has(resolved.preset.id)
    ) {
      ergonomicsByPreset.set(resolved.preset.id, resolved.preset.ergonomics);
    }
  }
  const ergonomics: readonly PresetErgonomicsNote[] = [
    ...ergonomicsByPreset.entries(),
  ].map(([preset, guidelines]) => ({ preset, guidelines }));
  return { operations: concrete, ergonomics };
});

const applyHandler = ({
  plan: planOpt,
  project,
  registry,
  input,
  expectedRevision,
  dryRun,
  summary,
  rooms,
  catalog,
}: {
  readonly plan: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly input: string;
  readonly expectedRevision: Option.Option<number>;
  readonly dryRun: boolean;
  readonly summary: boolean;
  readonly rooms: Option.Option<string>;
  readonly catalog: Option.Option<string>;
}) =>
  Effect.gen(function* () {
    const planPath = yield* resolvePlanPath({
      plan: planOpt,
      project,
      registry,
    });
    const rawOperations = yield* readOperations(input);
    const decoded = decodeApplyOperations(rawOperations);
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
    const { operations, ergonomics } = yield* materializeFurniture(
      decoded.right,
      catalog,
    );
    const result = apply(plan, expectedRevision.value, operations);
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
    const survey = filterSurveyByRooms(
      surveyPlan(result),
      parseRoomFilter(rooms),
    );
    const ergonomicsField = ergonomics.length > 0 ? { ergonomics } : {};
    const payload = summary
      ? { revision: result.revision, valid: true, survey, ...ergonomicsField }
      : { plan: result, survey, ...ergonomicsField };
    if (dryRun) {
      yield* writeSuccess("plan.dry_run", payload, plan.revision, diagnostics);
      return;
    }
    yield* savePlanToDisk(planPath, result);
    yield* writeSuccess("plan.applied", payload, result.revision, diagnostics);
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

const siteSetHandler = ({
  plan: planOpt,
  project,
  registry,
  expectedRevision,
  topAzimuth,
  lat,
  lon,
  location,
  timezone,
}: {
  readonly plan: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly expectedRevision: Option.Option<number>;
  readonly topAzimuth: Option.Option<string>;
  readonly lat: Option.Option<string>;
  readonly lon: Option.Option<string>;
  readonly location: Option.Option<string>;
  readonly timezone: Option.Option<string>;
}) =>
  Effect.gen(function* () {
    if (Option.isNone(expectedRevision)) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "site set requires --expected-revision",
          hint: "Pass the current plan revision.",
          exit: 2,
        }),
      );
      return;
    }
    const operations: Operation[] = [];
    let parsedAzimuth: number | undefined;
    if (Option.isSome(topAzimuth)) {
      parsedAzimuth = parseTopAzimuthInput(topAzimuth.value);
      if (parsedAzimuth === undefined) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --top-azimuth '${topAzimuth.value}'`,
            hint: "Pass degrees in [0, 360] or one of N, NE, E, SE, S, SW, W, NW.",
            exit: 2,
          }),
        );
        return;
      }
      operations.push({
        kind: "site.orientation.set",
        topAzimuthDeg: parsedAzimuth,
      });
    }
    const hasLat = Option.isSome(lat);
    const hasLon = Option.isSome(lon);
    if (hasLat !== hasLon) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--lat and --lon must be provided together",
          hint: "Pass both geographic coordinates in degrees.",
          exit: 2,
        }),
      );
      return;
    }
    if ((Option.isSome(location) || Option.isSome(timezone)) && !hasLat) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "--location and --timezone require --lat and --lon",
          hint: "Pass --lat LAT --lon LON together with --location/--timezone.",
          exit: 2,
        }),
      );
      return;
    }
    if (hasLat && hasLon) {
      const parsedLat =
        lat.value.trim().length === 0 ? Number.NaN : Number(lat.value);
      const parsedLon =
        lon.value.trim().length === 0 ? Number.NaN : Number(lon.value);
      if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --lat '${lat.value}'`,
            hint: "Pass a latitude in [-90, 90].",
            exit: 2,
          }),
        );
        return;
      }
      if (!Number.isFinite(parsedLon) || parsedLon < -180 || parsedLon > 180) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --lon '${lon.value}'`,
            hint: "Pass a longitude in [-180, 180].",
            exit: 2,
          }),
        );
        return;
      }
      if (Option.isSome(location) && location.value.trim().length === 0) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: "--location must be non-empty",
            hint: "Pass a non-empty location label or omit --location.",
            exit: 2,
          }),
        );
        return;
      }
      if (Option.isSome(timezone) && !isValidIanaTimezone(timezone.value)) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Invalid --timezone '${timezone.value}'`,
            hint: "Pass a valid IANA timezone such as Europe/Warsaw.",
            exit: 2,
          }),
        );
        return;
      }
      operations.push({
        kind: "site.location.set",
        lat: parsedLat,
        lon: parsedLon,
        ...(Option.isSome(location) ? { label: location.value } : {}),
        ...(Option.isSome(timezone) ? { timezone: timezone.value } : {}),
      });
    }
    if (operations.length === 0) {
      yield* fail(
        new CommandError({
          type: "invalid_input",
          message: "site set requires at least one change",
          hint: "Pass --top-azimuth and/or --lat with --lon.",
          exit: 2,
        }),
      );
      return;
    }
    const planPath = yield* resolvePlanPath({
      plan: planOpt,
      project,
      registry,
    });
    const plan = yield* loadPlanFromDisk(planPath);
    const result = apply(plan, expectedRevision.value, operations);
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
    yield* savePlanToDisk(planPath, result);
    yield* writeSuccess(
      "plan.site_updated",
      { path: planPath, plan: result, survey: surveyPlan(result) },
      result.revision,
    );
  });

const validateHandler = ({
  plan: planOpt,
  project,
  registry,
}: PlanSourceOptions) =>
  Effect.gen(function* () {
    const planPath = yield* resolvePlanPath({
      plan: planOpt,
      project,
      registry,
    });
    const plan = yield* loadPlanFromDisk(planPath);
    const diagnostics = validate(plan);
    yield* writeSuccess(
      "plan.validation",
      { valid: !diagnostics.some((d) => d.severity === "error") },
      plan.revision,
      diagnostics,
    );
  });

const reportHandler = ({
  plan: planOpt,
  project,
  registry,
}: PlanSourceOptions) =>
  Effect.gen(function* () {
    const planPath = yield* resolvePlanPath({
      plan: planOpt,
      project,
      registry,
    });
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

const surveyHandler = ({
  plan: planOpt,
  project,
  registry,
  rooms,
}: PlanSourceOptions & { readonly rooms: Option.Option<string> }) =>
  Effect.gen(function* () {
    const planPath = yield* resolvePlanPath({
      plan: planOpt,
      project,
      registry,
    });
    const plan = yield* loadPlanFromDisk(planPath);
    const diagnostics = validate(plan);
    const survey = filterSurveyByRooms(
      surveyPlan(plan),
      parseRoomFilter(rooms),
    );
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
      const commentsApi = yield* loadComments();
      const result = yield* Effect.tryPromise({
        try: () =>
          commentsApi.renderHtmlOnDisk({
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
    const renderService = yield* loadRenderService();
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
          renderService.renderAllLevelsToDirectory(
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
        renderService.renderLevelToFile(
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

type CommentsModule = typeof import("./modules/comments/index.js");

let commentsModulePromise: Promise<CommentsModule> | undefined;

const loadComments = () =>
  commentsEffect(
    () => (commentsModulePromise ??= import("./modules/comments/index.js")),
  );

type RenderServiceModule = typeof import("./modules/render/render-service.js");

let renderServiceModulePromise: Promise<RenderServiceModule> | undefined;

const loadRenderService = () =>
  Effect.tryPromise({
    try: () =>
      (renderServiceModulePromise ??= import(
        "./modules/render/render-service.js"
      )),
    catch: (cause) =>
      new CommandError({
        type: "internal",
        message: String(cause),
        hint: "Report this unexpected failure.",
        exit: 1,
        cause,
      }),
  });

const exitCodeForProjectsErrorType = (type: ProjectsErrorType): 1 | 2 | 5 => {
  switch (type) {
    case "not_found":
      return 5;
    case "internal":
      return 1;
    case "invalid_input":
      return 2;
  }
};

const commandErrorFromProjects = (cause: unknown): CommandError => {
  if (cause instanceof ProjectsError)
    return new CommandError({
      type: cause.type,
      message: cause.message,
      hint: cause.hint,
      exit: exitCodeForProjectsErrorType(cause.type),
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

const projectsEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({ try: task, catch: commandErrorFromProjects });

const exitCodeForVersionsErrorType = (type: VersionsErrorType): 1 | 2 | 5 => {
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

const commandErrorFromVersions = (cause: unknown): CommandError => {
  if (cause instanceof VersionsError)
    return new CommandError({
      type: cause.type,
      message: cause.message,
      hint: cause.hint,
      ...(cause.diagnostics !== undefined
        ? { diagnostics: cause.diagnostics }
        : {}),
      exit: exitCodeForVersionsErrorType(cause.type),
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

const versionsEffect = <A>(task: () => Promise<A>) =>
  Effect.tryPromise({ try: task, catch: commandErrorFromVersions });

type ProjectsModule = typeof import("./modules/projects/index.js");

let projectsModulePromise: Promise<ProjectsModule> | undefined;

const loadProjects = () =>
  projectsEffect(
    () => (projectsModulePromise ??= import("./modules/projects/index.js")),
  );

type VersionsModule = typeof import("./modules/versions/index.js");

let versionsModulePromise: Promise<VersionsModule> | undefined;

const loadVersions = () =>
  versionsEffect(
    () => (versionsModulePromise ??= import("./modules/versions/index.js")),
  );

const commentsFlag = Options.text("comments").pipe(Options.optional);
const registryFlag = Options.text("registry").pipe(Options.optional);
const planFlag = Options.file("plan").pipe(Options.optional);
const projectFlag = Options.text("project").pipe(Options.optional);
const projectSourceOptions = {
  plan: planFlag,
  comments: commentsFlag,
  project: projectFlag,
  registry: registryFlag,
} as const;

const planSourceOptions = {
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

type PlanSourceOptions = Readonly<{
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

const commentsPathsForSource = (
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

const resolveProjectSource = Effect.fn("Projects.resolveSource")(function* (
  input: ProjectSourceOptions,
) {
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
});

const resolvePlanPath = (input: PlanSourceOptions) =>
  resolveProjectSource({
    ...input,
    comments: Option.none(),
  }).pipe(Effect.map((resolved) => resolved.paths.planPath));

const versionsServiceForServer: VersionsServicePort = {
  list: async (paths) =>
    (await import("./modules/versions/index.js")).listVersionsOnDisk(paths),
  save: async (paths, input) =>
    (await import("./modules/versions/index.js")).saveVersionOnDisk(
      paths,
      input,
    ),
  revert: async (paths, input) =>
    (await import("./modules/versions/index.js")).revertVersionOnDisk(
      paths,
      input,
    ),
};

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
  const { waitForWatchLog } = yield* commentsEffect(
    () => import("./modules/comments/wait-log.js"),
  );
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
    commentsWaitLogCommand,
    commentsServeCommand,
    commentsWebhookCommand,
  ]),
);

const versionsSaveHandler = Effect.fn("Versions.save")(function* ({
  plan,
  comments,
  project,
  registry,
  label,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly label: Option.Option<string>;
}) {
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  const result = yield* versionsEffect(() =>
    versionsApi.saveVersionOnDisk(source.paths, {
      ...(Option.isSome(label) ? { label: label.value } : {}),
    }),
  );
  yield* writeSuccess("versions.saved", result, result.manifest.planRevision);
});

const versionsListHandler = Effect.fn("Versions.list")(function* ({
  plan,
  comments,
  project,
  registry,
  limit,
  fields,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly limit: Option.Option<number>;
  readonly fields: Option.Option<string>;
}) {
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  let selectedFields: readonly VersionSummaryField[] | undefined;
  if (Option.isSome(fields)) {
    const parsed = versionsApi.parseVersionSummaryFields(fields.value);
    if (Either.isLeft(parsed))
      return yield* fail(commandErrorFromVersions(parsed.left));
    selectedFields = parsed.right;
  }
  const result = yield* versionsEffect(() =>
    versionsApi.listVersionsView(source.paths, {
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
      ...(selectedFields !== undefined ? { fields: selectedFields } : {}),
    }),
  );
  yield* writeSuccess("versions.list", result);
});

const versionsShowHandler = Effect.fn("Versions.show")(function* ({
  plan,
  comments,
  project,
  registry,
  version,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly version: string;
}) {
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  const result = yield* versionsEffect(() =>
    versionsApi.showVersionOnDisk(source.paths, version),
  );
  yield* writeSuccess("versions.show", result);
});

const versionsRevertHandler = Effect.fn("Versions.revert")(function* ({
  plan,
  comments,
  project,
  registry,
  version,
  expectedRevision,
}: {
  readonly plan: Option.Option<string>;
  readonly comments: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly registry: Option.Option<string>;
  readonly version: string;
  readonly expectedRevision: Option.Option<number>;
}) {
  if (Option.isNone(expectedRevision)) {
    return yield* fail(
      new CommandError({
        type: "invalid_input",
        message: "versions revert requires --expected-revision",
        hint: "Pass the current live plan revision; a stale value returns revision_conflict and writes nothing.",
        exit: 2,
      }),
    );
  }
  const source = yield* resolveProjectSource({
    plan,
    comments,
    project,
    registry,
  });
  const versionsApi = yield* loadVersions();
  const result = yield* versionsEffect(() =>
    versionsApi.revertVersionOnDisk(source.paths, {
      versionId: version,
      expectedRevision: expectedRevision.value,
    }),
  );
  yield* writeSuccess("versions.reverted", result, result.toRevision);
});

const versionsSaveCommand = Command.make(
  "save",
  {
    ...projectSourceOptions,
    label: Options.text("label").pipe(Options.optional),
  },
  versionsSaveHandler,
).pipe(
  Command.withDescription(
    'Save an immutable version snapshot under <versionsDir>/<versionId>/ (plan copy, comments sidecar copy or empty sidecar, and a checksummed manifest.json) without changing live plan or sidecar bytes/revision. Use --project SLUG [--registry FILE] or --plan FILE [--comments FILE].\n\nExamples:\n  house-plan versions save --plan plan.houseplan.json --label "Before kitchen"\n  house-plan versions save --project dom --registry registry.json --label "Review baseline"',
  ),
);

const versionsListCommand = Command.make(
  "list",
  {
    ...projectSourceOptions,
    limit: Options.integer("limit").pipe(Options.optional),
    fields: Options.text("fields").pipe(Options.optional),
  },
  versionsListHandler,
).pipe(
  Command.withDescription(
    "List saved version summaries newest first. Use --limit N for bounded retrieval and --fields id,label,createdAt,planRevision for projection. Use --project SLUG [--registry FILE] or --plan FILE [--comments FILE].\n\nExamples:\n  house-plan versions list --plan plan.houseplan.json\n  house-plan versions list --project dom --registry registry.json --limit 5 --fields id,label,planRevision",
  ),
);

const versionsShowCommand = Command.make(
  "show",
  {
    ...projectSourceOptions,
    version: Options.text("version"),
  },
  versionsShowHandler,
).pipe(
  Command.withDescription(
    "Show one saved version's manifest and snapshot path; unknown version ids return not_found (exit 5). Use --project SLUG [--registry FILE] or --plan FILE [--comments FILE].\n\nExamples:\n  house-plan versions show --plan plan.houseplan.json --version VERSION_ID",
  ),
);

const versionsRevertCommand = Command.make(
  "revert",
  {
    ...projectSourceOptions,
    version: Options.text("version"),
    expectedRevision: revisionFlag,
  },
  versionsRevertHandler,
).pipe(
  Command.withDescription(
    "Explicitly restore a saved version's plan content as a new forward revision (current + 1) through the atomic plan write. Verifies snapshot checksums and plan validation, refuses stale --expected-revision (revision_conflict, exit 5) and pending/approved proposals (invalid_input, exit 2) without writing, keeps the live comments sidecar/threads/events byte-for-byte untouched, and writes a version.reverted audit note under <versionsDir>/reverts/.\n\nExamples:\n  house-plan versions revert --plan plan.houseplan.json --version VERSION_ID --expected-revision 3",
  ),
);

const versionsCommand = Command.make("versions").pipe(
  Command.withDescription(
    "Save, list, show and explicitly revert immutable project version snapshots. Snapshots live under <versionsDir>/<versionId>/ (default <plan>.versions) with manifest.json, plan.houseplan.json and comments.json; reverts restore plan content as current revision + 1 and record a version.reverted audit note in the version store without touching the comments sidecar.",
  ),
  Command.withSubcommands([
    versionsSaveCommand,
    versionsListCommand,
    versionsShowCommand,
    versionsRevertCommand,
  ]),
);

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

const projectsCommand = Command.make("projects").pipe(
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

const cliVersion = "0.16.0";

const furnitureListCommand = Command.make(
  "list",
  {
    catalog: catalogFlag,
    search: Options.text("search").pipe(Options.withDefault("")),
    limit: Options.integer("limit").pipe(Options.withDefault(100)),
    fields: Options.text("fields").pipe(Options.withDefault(allPresetFields)),
  },
  Effect.fn("Furniture.list")(function* ({ catalog, search, limit, fields }) {
    const loaded = yield* furnitureEffect(() =>
      loadFurnitureCatalog(Option.getOrUndefined(catalog)),
    );
    const presets = yield* Effect.mapError(
      loaded.list(search, limit, fields),
      furnitureCommandError,
    );
    yield* writeSuccess("furniture.list", { presets });
  }),
).pipe(
  Command.withDescription(
    "List resolved presets by ID. Search ID, kind and label, limit results (default 100), and project comma-separated fields.\n\nExamples:\n  house-plan furniture list --search kitchen --limit 5 --fields id,width,depth",
  ),
);

const furnitureShowCommand = Command.make(
  "show",
  { catalog: catalogFlag, id: Options.text("id") },
  Effect.fn("Furniture.show")(function* ({ catalog, id }) {
    const loaded = yield* furnitureEffect(() =>
      loadFurnitureCatalog(Option.getOrUndefined(catalog)),
    );
    const preset = yield* Effect.mapError(
      loaded.show(id),
      furnitureCommandError,
    );
    yield* writeSuccess("furniture.show", preset);
  }),
).pipe(
  Command.withDescription(
    "Show one resolved preset.\n\nExamples:\n  house-plan furniture show --id bed.140x200",
  ),
);

const furnitureAddCommand = Command.make(
  "add",
  {
    catalog: catalogFlag,
    id: Options.text("id"),
    extends: Options.text("extends").pipe(Options.optional),
    kind: Options.text("kind").pipe(Options.optional),
    label: Options.text("label").pipe(Options.optional),
    width: Options.float("width").pipe(Options.optional),
    depth: Options.float("depth").pipe(Options.optional),
    height: Options.float("height").pipe(Options.optional),
  },
  Effect.fn("Furniture.add")(function* ({
    catalog,
    id,
    extends: parent,
    kind,
    label,
    width,
    depth,
    height,
  }) {
    if (Option.isNone(parent)) {
      const missing = [
        Option.isNone(label) ? "--label" : undefined,
        Option.isNone(width) ? "--width" : undefined,
        Option.isNone(depth) ? "--depth" : undefined,
        Option.isNone(height) ? "--height" : undefined,
      ].filter((flag): flag is string => flag !== undefined);
      if (missing.length > 0) {
        yield* fail(
          new CommandError({
            type: "invalid_input",
            message: `Standalone preset '${id}' requires ${missing.join(", ")}`,
            hint: "Supply --label, --width, --depth and --height in centimetres, or inherit omitted fields with --extends.",
            exit: 2,
          }),
        );
        return;
      }
    }
    const updated = yield* furnitureEffect(() =>
      updateFurnitureCatalog(Option.getOrUndefined(catalog), (current) =>
        current.add({
          id,
          ...(Option.isSome(parent) ? { extends: parent.value } : {}),
          ...(Option.isSome(kind) ? { kind: kind.value } : {}),
          ...(Option.isSome(label) ? { label: label.value } : {}),
          ...(Option.isSome(width) ? { width: width.value } : {}),
          ...(Option.isSome(depth) ? { depth: depth.value } : {}),
          ...(Option.isSome(height) ? { height: height.value } : {}),
        }),
      ),
    );
    const preset = yield* Effect.mapError(
      updated.show(id),
      furnitureCommandError,
    );
    yield* writeSuccess("furniture.added", preset);
  }),
).pipe(
  Command.withDescription(
    'Add a custom preset. A standalone preset (without --extends) requires --label, --width, --depth and --height in centimetres; with --extends omitted fields inherit from the parent.\n\nExamples:\n  house-plan furniture add --id guest-sofa --extends sofa --width 190.5 --height 88 --catalog furniture.json\n  house-plan furniture add --id storage-box --label "Storage box" --width 60 --depth 40 --height 40 --catalog furniture.json',
  ),
);

const furnitureRemoveCommand = Command.make(
  "remove",
  { catalog: catalogFlag, id: Options.text("id") },
  Effect.fn("Furniture.remove")(function* ({ catalog, id }) {
    yield* furnitureEffect(() =>
      updateFurnitureCatalog(Option.getOrUndefined(catalog), (current) =>
        current.remove(id),
      ),
    );
    yield* writeSuccess("furniture.removed", { id });
  }),
).pipe(
  Command.withDescription(
    "Remove a custom preset by ID. Presets with dependents and built-ins are protected.\n\nExamples:\n  house-plan furniture remove --id guest-sofa --catalog furniture.json",
  ),
);

const furnitureCommand = Command.make("furniture").pipe(
  Command.withDescription(
    "Browse built-in and custom furniture presets. The custom catalog defaults to ~/.local/share/house-plan/furniture.json.",
  ),
  Command.withSubcommands([
    furnitureListCommand,
    furnitureShowCommand,
    furnitureAddCommand,
    furnitureRemoveCommand,
  ]),
);

const commandsHandler = () =>
  writeSuccess("commands", {
    version: cliVersion,
    operations: operationKinds,
    commands: [
      "init --out FILE",
      "apply --plan FILE --input FILE --expected-revision N [--dry-run] [--summary] [--rooms LIST] [--catalog FILE]",
      "apply --project SLUG [--registry FILE] --input FILE --expected-revision N [--dry-run] [--summary] [--rooms LIST] [--catalog FILE]",
      "furniture list [--catalog FILE] [--search TEXT] [--limit N] [--fields LIST]",
      "furniture show --id ID [--catalog FILE]",
      "furniture add --id ID [--extends PARENT_ID] [--kind KIND] [--label TEXT] [--width N] [--depth N] [--height N] [--catalog FILE]",
      "furniture remove --id ID [--catalog FILE]",
      "transform --plan FILE --expected-revision N --mode reflect-x|reflect-y|reflect-diagonal|rotate-90|rotate-180|rotate-270|translate [--dx X] [--dy Y] [--out FILE] [--dry-run]",
      "site set --plan FILE --expected-revision N [--top-azimuth DEG|N|NE|E|SE|S|SW|W|NW] [--lat DEG --lon DEG] [--location TEXT] [--timezone IANA]",
      "validate --plan FILE",
      "validate --project SLUG [--registry FILE]",
      "render --plan FILE --level LEVEL --out FILE [--style technical|presentation] [--format svg|png|html] [--area-mode axis|net] [--width N] [--visualize-out FILE] [--comments FILE] [--allow-invalid] [--overwrite]",
      "render --plan FILE --all-levels --out-dir DIR [--style technical|presentation] [--format svg|png] [--area-mode axis|net] [--width N] [--allow-invalid] [--overwrite]",
      "render --plan FILE --format html --out FILE [--level LEVEL] [--style technical|presentation] [--area-mode axis|net] [--comments FILE] [--allow-invalid] [--overwrite]",
      "comments list --plan FILE [--comments FILE] [--status open|waiting_approval|resolved] [--limit N] [--fields LIST] [--include-strokes]",
      "comments context --plan FILE --thread ID [--no-render] [--comments FILE] [--include-strokes] [--full]",
      "comments reply --plan FILE --thread ID --message TEXT [--attach FILE.png] [--author agent|owner] [--comments FILE] [--include-strokes] [--full]",
      "comments propose --plan FILE --thread ID --input FILE --expected-revision N --message TEXT [--comments FILE] [--include-strokes] [--full]",
      "comments approve --plan FILE --thread ID [--proposal ID] [--comments FILE] [--include-strokes] [--full]",
      "comments reject --plan FILE --thread ID [--proposal ID] [--comments FILE] [--include-strokes] [--full]",
      "comments apply-proposal --plan FILE --thread ID [--proposal ID] --expected-revision N [--comments FILE] [--include-strokes] [--full]",
      "comments resolve --plan FILE --thread ID [--author agent|owner] [--comments FILE] [--include-strokes] [--full]",
      "comments reopen --plan FILE --thread ID [--author agent|owner] [--comments FILE] [--include-strokes] [--full]",
      "comments import --plan FILE --input FILE [--comments FILE] [--include-strokes]",
      "comments watch --plan FILE --since N [--timeout-ms N] [--once] [--types LIST] [--comments FILE]",
      "comments watch --plan FILE --since N --register-port PORT [--types LIST] [--comments FILE]",
      "comments wait-log --log FILE --cursor-file FILE [--author LABEL]",
      "comments serve --plan FILE [--port N] [--comments FILE]",
      "comments serve --registry FILE [--port N]",
      "comments webhook set --plan FILE --url URL [--allow-remote] [--comments FILE]",
      "comments webhook show --plan FILE [--comments FILE]",
      "comments webhook clear --plan FILE [--comments FILE]",
      "comments list --project SLUG [--registry FILE] [--status open|waiting_approval|resolved] [--limit N] [--fields LIST] [--include-strokes]",
      "comments context --project SLUG --thread ID [--no-render] [--registry FILE] [--include-strokes] [--full]",
      "comments reply --project SLUG --thread ID --message TEXT [--attach FILE.png] [--author agent|owner] [--registry FILE] [--include-strokes] [--full]",
      "comments propose --project SLUG --thread ID --input FILE --expected-revision N --message TEXT [--registry FILE] [--include-strokes] [--full]",
      "comments approve --project SLUG --thread ID [--proposal ID] [--registry FILE] [--include-strokes] [--full]",
      "comments reject --project SLUG --thread ID [--proposal ID] [--registry FILE] [--include-strokes] [--full]",
      "comments apply-proposal --project SLUG --thread ID [--proposal ID] --expected-revision N [--registry FILE] [--include-strokes] [--full]",
      "comments resolve --project SLUG --thread ID [--author agent|owner] [--registry FILE] [--include-strokes] [--full]",
      "comments reopen --project SLUG --thread ID [--author agent|owner] [--registry FILE] [--include-strokes] [--full]",
      "comments import --project SLUG --input FILE [--registry FILE] [--include-strokes]",
      "comments watch --project SLUG --since N [--timeout-ms N] [--once] [--types LIST] [--registry FILE]",
      "comments watch --project SLUG --since N --register-port PORT [--types LIST] [--registry FILE]",
      "comments serve --project SLUG [--port N] [--registry FILE]",
      "comments webhook set --project SLUG --url URL [--allow-remote] [--registry FILE]",
      "comments webhook show --project SLUG [--registry FILE]",
      "comments webhook clear --project SLUG [--registry FILE]",
      "projects add --slug SLUG --name NAME --plan FILE [--comments FILE] [--versions-dir DIR] [--agent-label LABEL] [--agent-instructions TEXT] [--register-port PORT] [--cursor-path FILE] [--webhook-url URL] [--allow-remote] [--registry FILE]",
      "projects list [--registry FILE] [--limit N] [--fields LIST]",
      "projects show --slug SLUG [--registry FILE]",
      "projects set --slug SLUG [--name NAME] [--plan FILE] [--comments FILE] [--versions-dir DIR] [--agent-label LABEL] [--agent-instructions TEXT] [--register-port PORT] [--cursor-path FILE] [--webhook-url URL] [--allow-remote] [--registry FILE]",
      "projects remove --slug SLUG [--registry FILE]",
      "projects use --slug SLUG [--registry FILE]",
      "versions save --project SLUG [--registry FILE] [--label TEXT]",
      "versions save --plan FILE [--comments FILE] [--label TEXT]",
      "versions list --project SLUG [--registry FILE] [--limit N] [--fields LIST]",
      "versions list --plan FILE [--comments FILE] [--limit N] [--fields LIST]",
      "versions show --project SLUG --version ID [--registry FILE]",
      "versions show --plan FILE --version ID [--comments FILE]",
      "versions revert --project SLUG --version ID --expected-revision N [--registry FILE]",
      "versions revert --plan FILE --version ID --expected-revision N [--comments FILE]",
      "report --plan FILE",
      "report --project SLUG [--registry FILE]",
      "survey --plan FILE",
      "survey --plan FILE [--rooms LIST]",
      "survey --project SLUG [--registry FILE] [--rooms LIST]",
      "commands",
      "schema",
      "--skill",
    ],
    exitCodes: {
      "0": "success",
      "1": "internal error",
      "2": "invalid input or plan has validation errors",
      "5": "revision conflict or unknown preset, project, level, thread, proposal, version or asset",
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
  Command.withDescription(
    "Create an empty HousePlan JSON file at --out (refuses to overwrite an existing file).\n\nExamples:\n  house-plan init --out plan.houseplan.json",
  ),
);

const applyCommand = Command.make(
  "apply",
  {
    ...planSourceOptions,
    input: operationsFile,
    expectedRevision: revisionFlag,
    dryRun: dryRunFlag,
    summary: summaryFlag,
    rooms: roomsFlag,
    catalog: catalogFlag,
  },
  applyHandler,
).pipe(
  Command.withDescription(
    "Apply a JSON operation array to a plan (transactional; requires --expected-revision). Accepts --plan FILE or --project SLUG [--registry FILE]. Use --dry-run to preview without writing, --summary to omit the full plan from stdout, --rooms LIST to filter the returned survey to specific room names, and --catalog FILE for an alternate furniture catalog.\n\nExamples:\n  house-plan apply --plan plan.houseplan.json --input ops.json --expected-revision 0 --dry-run --summary\n  house-plan apply --project dom --input ops.json --expected-revision 0",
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
    "Transform all storeys of a plan (reflect-x, reflect-y, reflect-diagonal, rotate-90, rotate-180, rotate-270, translate) while preserving door swings, object rotations and net areas.\n\nExamples:\n  house-plan transform --plan plan.houseplan.json --expected-revision 1 --mode reflect-x --dry-run",
  ),
);

const siteSetCommand = Command.make(
  "set",
  {
    ...planSourceOptions,
    expectedRevision: revisionFlag,
    topAzimuth: Options.text("top-azimuth").pipe(Options.optional),
    lat: Options.text("lat").pipe(Options.optional),
    lon: Options.text("lon").pipe(Options.optional),
    location: Options.text("location").pipe(Options.optional),
    timezone: Options.text("timezone").pipe(Options.optional),
  },
  siteSetHandler,
).pipe(
  Command.withDescription(
    "Set plan orientation (--top-azimuth degrees in [0, 360] or N/NE/E/SE/S/SW/W/NW) and/or site geographic location (--lat/--lon with optional --location label and --timezone IANA) transactionally with --expected-revision. Accepts --plan FILE or --project SLUG [--registry FILE].\n\nExamples:\n  house-plan site set --plan plan.houseplan.json --expected-revision 1 --top-azimuth SE\n  house-plan site set --plan plan.houseplan.json --expected-revision 2 --lat 52.2297 --lon 21.0122 --location Warsaw --timezone Europe/Warsaw",
  ),
);

const siteCommand = Command.make("site").pipe(
  Command.withDescription(
    "Configure plan-level site settings: top-of-plan orientation (topAzimuthDeg) and geographic location for solar lighting.",
  ),
  Command.withSubcommands([siteSetCommand]),
);

const validateCommand = Command.make(
  "validate",
  { ...planSourceOptions },
  validateHandler,
).pipe(
  Command.withDescription(
    "Validate a plan; print diagnostics and a valid flag. Accepts --plan FILE or --project SLUG [--registry FILE].\n\nExamples:\n  house-plan validate --plan plan.houseplan.json\n  house-plan validate --project dom",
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
    "Render a single level (--level + --out), all levels (--all-levels + --out-dir), or an interactive HTML viewer (--format html --out FILE [--level LEVEL] [--comments FILE]). Style: --style technical|presentation (default technical, presentation for html). Format: --format svg|png|html (default svg); PNG accepts --width in pixels (default 2400, max 8192). Area mode: --area-mode axis|net (default axis). Existing outputs need --overwrite; protected inputs are never overwritten.\n\nExamples:\n  house-plan render --plan plan.houseplan.json --level ground --style presentation --format png --width 2400 --out out.png\n  house-plan render --plan plan.houseplan.json --format html --out viewer.html",
  ),
);

const reportCommand = Command.make(
  "report",
  { ...planSourceOptions },
  reportHandler,
).pipe(
  Command.withDescription(
    "Print the resolved plan plus diagnostics. Accepts --plan FILE or --project SLUG [--registry FILE]. Prefer survey for a compact spatial reading.\n\nExamples:\n  house-plan report --plan plan.houseplan.json\n  house-plan report --project dom",
  ),
);

const surveyCommand = Command.make(
  "survey",
  {
    ...planSourceOptions,
    rooms: roomsFlag,
  },
  surveyHandler,
).pipe(
  Command.withDescription(
    "Print a compact spatial reading: rooms, unique areas, openings, and connections. Accepts --plan FILE or --project SLUG [--registry FILE], and optional --rooms r1,r2 to return only matching rooms.\n\nExamples:\n  house-plan survey --plan plan.houseplan.json\n  house-plan survey --project dom --rooms kitchen,living",
  ),
);

const commandsCommand = Command.make("commands", {}, commandsHandler).pipe(
  Command.withDescription(
    "List command grammar and exit-code semantics.\n\nExamples:\n  house-plan commands",
  ),
);

const schemaCommand = Command.make("schema", {}, schemaHandler).pipe(
  Command.withDescription(
    "Emit the JSON Schema for HousePlan operations.\n\nExamples:\n  house-plan schema",
  ),
);

const housePlanCommand = Command.make("house-plan").pipe(
  Command.withDescription(
    "Deterministic 2D house-plan geometry and validation CLI for LLM agents. Agent? Run: house-plan --skill",
  ),
  Command.withSubcommands([
    initCommand,
    applyCommand,
    furnitureCommand,
    transformCommand,
    siteCommand,
    validateCommand,
    renderCommand,
    commentsCommand,
    projectsCommand,
    versionsCommand,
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

const rawArgs = process.argv.slice(2);
const isRootHelp =
  rawArgs.length === 0 ||
  (rawArgs.length === 1 && (rawArgs[0] === "--help" || rawArgs[0] === "-h"));

if (rawArgs.length === 1 && rawArgs[0] === "--skill") {
  process.stdout.write(agentSkillManual);
} else {
  const cliProgram = Console.consoleWith((console) =>
    pipe(
      cli([
        process.argv[0] ?? "node",
        process.argv[1] ?? "house-plan",
        ...rawArgs,
      ]),
      // @effect/cli prints ValidationError prose before failing. The adapter owns
      // stderr so every failure is emitted exactly once as a JSON envelope.
      Console.withConsole({ ...console, error: () => Effect.void }),
      Effect.tap(() =>
        isRootHelp
          ? Effect.sync(() => {
              process.stdout.write("\nAgent? Run: house-plan --skill\n");
            })
          : Effect.void,
      ),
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
    nodeFileSystemLayer,
    nodeTerminalLayer,
    nodePathLayer,
  );

  Effect.runPromise(cliProgram.pipe(Effect.provide(mainLayer)));
}
