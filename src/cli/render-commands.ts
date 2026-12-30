import { Command, Options } from "@effect/cli";
import { Effect, Option } from "effect";
import { ArtifactSafetyError } from "../modules/filesystem/index.js";
import { validate } from "../modules/plan/index.js";
import {
  PlanValidationError,
  parseRenderSettings,
  UnknownLevelError,
} from "../modules/render/index.js";
import { CommandError, fail } from "./errors.js";
import { loadPlanFromDisk, writeSuccess } from "./io.js";
import {
  commandErrorFromComments,
  loadComments,
  loadRenderService,
} from "./modules.js";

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

export const renderCommand = Command.make(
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
