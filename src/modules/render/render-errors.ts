import type { Diagnostic } from "../plan/model.js";

export class PlanValidationError extends Error {
  constructor(readonly diagnostics: readonly Diagnostic[]) {
    super(JSON.stringify(diagnostics));
    this.name = "PlanValidationError";
  }
}

export class UnknownLevelError extends Error {
  constructor(readonly level: string) {
    super(`Unknown level '${level}'`);
    this.name = "UnknownLevelError";
  }
}
