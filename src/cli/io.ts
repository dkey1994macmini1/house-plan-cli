import { readFile } from "node:fs/promises";
import { Options } from "@effect/cli";
import { Effect } from "effect";
import { loadPlan, savePlan } from "../modules/filesystem/index.js";
import { failure, success } from "../modules/plan/index.js";
import { CommandError } from "./errors.js";

export const writeSuccess = <T>(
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

export const writeFailureAndExit = (error: CommandError) =>
  Effect.sync(() => {
    process.stderr.write(
      `${JSON.stringify(
        failure(error.type, error.message, error.hint, error.diagnostics),
      )}\n`,
    );
    process.exitCode = error.exit;
  });

export const loadPlanFromDisk = (path: string) =>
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

export const savePlanToDisk = (
  path: string,
  plan: Parameters<typeof savePlan>[1],
) =>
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

export const operationsFile = Options.text("input");
export const readOperations = (path: string) =>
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
