import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Diagnostic } from "../modules/plan/index.js";

/** Tagged error used in the `E` channel of CLI handlers. */
export type CommandErrorType =
  | "invalid_input"
  | "revision_conflict"
  | "not_found"
  | "internal";

export class CommandError extends Data.TaggedError("CommandError")<{
  readonly type: CommandErrorType;
  readonly message: string;
  readonly hint: string;
  readonly diagnostics?: readonly Diagnostic[];
  readonly exit: 1 | 2 | 5;
  readonly cause?: unknown;
}> {}

export const fail = (error: CommandError) => Effect.fail(error);

/** Exit-code mapping shared by every module error type. */
export const exitCodeForErrorType = (type: CommandErrorType): 1 | 2 | 5 => {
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

export type ModuleFailure = Readonly<{
  type: CommandErrorType;
  message: string;
  hint: string;
  diagnostics?: readonly Diagnostic[] | undefined;
}>;

export const commandErrorFrom = (
  error: ModuleFailure,
  cause?: unknown,
): CommandError =>
  new CommandError({
    type: error.type,
    message: error.message,
    hint: error.hint,
    ...(error.diagnostics !== undefined
      ? { diagnostics: error.diagnostics }
      : {}),
    exit: exitCodeForErrorType(error.type),
    ...(cause !== undefined ? { cause } : {}),
  });
