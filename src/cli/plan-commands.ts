import { existsSync } from "node:fs";
import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import {
  apply,
  decodeApplyOperations,
  emptyPlan,
  filterSurveyByRooms,
  operationJsonSchema,
  operationKinds,
  resolvePlan,
  success,
  surveyPlan,
  type TransformMode,
  transformModes,
  transformPlan,
  validate,
  validateOpeningVariants,
} from "../modules/plan/index.js";
import { CommandError, commandErrorFrom, fail } from "./errors.js";
import {
  catalogFlag,
  dryRunFlag,
  revisionFlag,
  roomsFlag,
  summaryFlag,
} from "./flags.js";
import { materializeFurniture } from "./furniture-commands.js";
import {
  loadPlanFromDisk,
  operationsFile,
  readOperations,
  savePlanToDisk,
  writeSuccess,
} from "./io.js";
import {
  type PlanSourceOptions,
  planSourceOptions,
  resolvePlanPath,
} from "./sources.js";
import { cliVersion } from "./version.js";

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
      yield* fail(commandErrorFrom(result.error));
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
      yield* fail(commandErrorFrom(result.error));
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

export const initCommand = Command.make(
  "init",
  { out: Options.text("out") },
  initHandler,
).pipe(
  Command.withDescription(
    "Create an empty HousePlan JSON file at --out (refuses to overwrite an existing file).\n\nExamples:\n  house-plan init --out plan.houseplan.json",
  ),
);

export const applyCommand = Command.make(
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

export const transformCommand = Command.make(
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

export const validateCommand = Command.make(
  "validate",
  { ...planSourceOptions },
  validateHandler,
).pipe(
  Command.withDescription(
    "Validate a plan; print diagnostics and a valid flag. Accepts --plan FILE or --project SLUG [--registry FILE].\n\nExamples:\n  house-plan validate --plan plan.houseplan.json\n  house-plan validate --project dom",
  ),
);

export const reportCommand = Command.make(
  "report",
  { ...planSourceOptions },
  reportHandler,
).pipe(
  Command.withDescription(
    "Print the resolved plan plus diagnostics. Accepts --plan FILE or --project SLUG [--registry FILE]. Prefer survey for a compact spatial reading.\n\nExamples:\n  house-plan report --plan plan.houseplan.json\n  house-plan report --project dom",
  ),
);

export const surveyCommand = Command.make(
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

export const commandsCommand = Command.make(
  "commands",
  {},
  commandsHandler,
).pipe(
  Command.withDescription(
    "List command grammar and exit-code semantics.\n\nExamples:\n  house-plan commands",
  ),
);

export const schemaCommand = Command.make("schema", {}, schemaHandler).pipe(
  Command.withDescription(
    "Emit the JSON Schema for HousePlan operations.\n\nExamples:\n  house-plan schema",
  ),
);
