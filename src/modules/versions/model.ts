import * as Either from "effect/Either";
import type { Diagnostic } from "../plan/index.js";
import type { VersionAuditNote, VersionManifest } from "./schema.js";

export type { VersionAuditNote, VersionManifest } from "./schema.js";

export type VersionsErrorType =
  | "invalid_input"
  | "revision_conflict"
  | "not_found"
  | "internal";

export class VersionsError extends Error {
  constructor(
    readonly type: VersionsErrorType,
    message: string,
    readonly hint: string,
    readonly diagnostics?: readonly Diagnostic[],
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "VersionsError";
  }
}

export type VersionsResult<T> = Either.Either<T, VersionsError>;

export const versionsSuccess = <T>(value: T): VersionsResult<T> =>
  Either.right(value);

export const versionsFailure = <T = never>(
  type: VersionsErrorType,
  message: string,
  hint: string,
  diagnostics?: readonly Diagnostic[],
  cause?: unknown,
): VersionsResult<T> =>
  Either.left(new VersionsError(type, message, hint, diagnostics, cause));

export const unwrapVersions = <T>(result: VersionsResult<T>): T => {
  if (Either.isLeft(result)) throw result.left;
  return result.right;
};

/** Injectable clock and identity so version tests stay deterministic. */
export type VersionContext = Readonly<{
  now: () => string;
  newVersionId: (createdAt: string) => string;
  newRevertId: (createdAt: string) => string;
}>;

export type VersionSummary = Readonly<{
  id: string;
  label?: string;
  createdAt: string;
  planRevision: number;
}>;

export type VersionDetails = Readonly<{
  id: string;
  versionsDir: string;
  versionDir: string;
  manifestPath: string;
  manifest: VersionManifest;
}>;

export type SaveVersionInput = Readonly<{
  label?: string;
}>;

export type SaveVersionResult = VersionDetails;

export type ListVersionsResult = Readonly<{
  versionsDir: string;
  versions: readonly VersionSummary[];
}>;

export type ShowVersionResult = VersionDetails;

export type RevertVersionInput = Readonly<{
  versionId: string;
  expectedRevision: number;
}>;

export type RevertVersionResult = Readonly<{
  versionId: string;
  fromRevision: number;
  toRevision: number;
  planRevision: number;
  planPath: string;
  versionDir: string;
  auditNote: VersionAuditNote;
  auditNotePath: string;
}>;
