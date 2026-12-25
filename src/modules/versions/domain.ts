import { createHash, randomUUID } from "node:crypto";
import * as Either from "effect/Either";
import { decodeHousePlan, type HousePlan, validate } from "../plan/index.js";
import {
  unwrapVersions,
  type VersionContext,
  type VersionSummary,
  type VersionsResult,
  versionsFailure,
  versionsSuccess,
} from "./model.js";
import {
  decodeVersionAuditNote,
  decodeVersionManifest,
  maxVersionIdLength,
  type VersionAuditNote,
  type VersionManifest,
  versionIdPattern,
} from "./schema.js";

const sha256Hex = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

const randomToken = (): string => randomUUID().replace(/-/gu, "").slice(0, 8);

/** Safe, filename-friendly version identifier owned by the version domain. */
export class VersionId {
  private constructor(readonly value: string) {}

  static fromTimestamp(createdAt: string, token: string): VersionId {
    return new VersionId(`${createdAt.replace(/[-:.]/gu, "")}-${token}`);
  }

  static parse(raw: string): VersionsResult<VersionId> {
    const safe =
      raw.length > 0 &&
      raw.length <= maxVersionIdLength &&
      versionIdPattern.test(raw) &&
      !raw.includes("..");
    if (!safe)
      return versionsFailure(
        "invalid_input",
        `Invalid version id '${raw}'`,
        "Pass a filename-safe version id from `house-plan versions list`, such as 20260101T000000000Z-a1b2c3d4.",
      );
    return versionsSuccess(new VersionId(raw));
  }
}

/** Non-empty version label; an omitted label stays undefined. */
export class VersionLabel {
  private constructor(readonly value: string) {}

  static parse(
    raw: string | undefined,
  ): VersionsResult<VersionLabel | undefined> {
    if (raw === undefined) return versionsSuccess(undefined);
    if (raw.trim().length === 0)
      return versionsFailure(
        "invalid_input",
        "Version label must not be empty",
        "Pass a non-empty --label TEXT, or omit --label.",
      );
    return versionsSuccess(new VersionLabel(raw));
  }
}

export const randomVersionContext = (): VersionContext => ({
  now: () => new Date().toISOString(),
  newVersionId: (createdAt) =>
    VersionId.fromTimestamp(createdAt, randomToken()).value,
  newRevertId: (createdAt) =>
    VersionId.fromTimestamp(createdAt, randomToken()).value,
});

/**
 * Verified immutable version snapshot: owns manifest construction, snapshot
 * checksum/revision validation and forward-revert plan restoration.
 */
export class VersionSnapshot {
  private constructor(
    readonly manifest: VersionManifest,
    private readonly plan: HousePlan,
  ) {}

  static manifestFor(input: {
    readonly id: string;
    readonly label?: string;
    readonly createdAt: string;
    readonly planRevision: number;
    readonly planFile: string;
    readonly commentsFile: string;
    readonly planBytes: Uint8Array;
    readonly commentsBytes: Uint8Array;
  }): VersionsResult<VersionManifest> {
    const decoded = decodeVersionManifest({
      schemaVersion: 1,
      id: input.id,
      ...(input.label !== undefined ? { label: input.label } : {}),
      createdAt: input.createdAt,
      planRevision: input.planRevision,
      planFile: input.planFile,
      commentsFile: input.commentsFile,
      checksums: {
        plan: sha256Hex(input.planBytes),
        comments: sha256Hex(input.commentsBytes),
      },
    });
    if (Either.isLeft(decoded))
      return versionsFailure(
        "internal",
        `Cannot build a valid version manifest: ${String(decoded.left)}`,
        "Report this unexpected version manifest failure.",
        undefined,
        decoded.left,
      );
    return versionsSuccess(decoded.right);
  }

  static verify(input: {
    readonly versionId: string;
    readonly manifest: VersionManifest;
    readonly planBytes: Uint8Array;
    readonly commentsBytes: Uint8Array;
  }): VersionsResult<VersionSnapshot> {
    const checksumFailure = VersionSnapshot.validateChecksums(
      input.versionId,
      input.manifest,
      input.planBytes,
      input.commentsBytes,
    );
    if (Either.isLeft(checksumFailure))
      return Either.left(checksumFailure.left);
    const decodedPlan = VersionSnapshot.decodeValidPlan({
      subject: `Version '${input.versionId}' snapshot plan`,
      bytes: input.planBytes,
      invalidHint:
        "The snapshot is corrupt; save a new version and do not revert to this one.",
      expectedRevision: input.manifest.planRevision,
    });
    if (Either.isLeft(decodedPlan)) return Either.left(decodedPlan.left);
    return versionsSuccess(
      new VersionSnapshot(input.manifest, decodedPlan.right),
    );
  }

  /**
   * Decode HousePlan JSON bytes and reject validation errors, naming the
   * source in error text so live plans and snapshots share one behavior.
   */
  static decodeValidPlan(input: {
    readonly subject: string;
    readonly bytes: Uint8Array;
    readonly invalidHint: string;
    readonly validationHint?: string;
    readonly expectedRevision?: number;
  }): VersionsResult<HousePlan> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(input.bytes).toString("utf8"));
    } catch (cause) {
      return versionsFailure(
        "invalid_input",
        `${input.subject} is not valid JSON: ${String(cause)}`,
        input.invalidHint,
        undefined,
        cause,
      );
    }
    let plan: HousePlan;
    try {
      plan = decodeHousePlan(parsed);
    } catch (cause) {
      return versionsFailure(
        "invalid_input",
        `${input.subject} does not match the HousePlan schema: ${String(cause)}`,
        input.invalidHint,
        undefined,
        cause,
      );
    }
    if (
      input.expectedRevision !== undefined &&
      plan.revision !== input.expectedRevision
    )
      return versionsFailure(
        "invalid_input",
        `${input.subject} revision ${plan.revision} does not match its manifest revision ${input.expectedRevision}`,
        input.invalidHint,
      );
    const diagnostics = validate(plan);
    if (diagnostics.some((diagnostic) => diagnostic.severity === "error"))
      return versionsFailure(
        "invalid_input",
        `${input.subject} has validation errors`,
        input.validationHint ?? input.invalidHint,
        diagnostics,
      );
    return versionsSuccess(plan);
  }

  static summaryOf(manifest: VersionManifest): VersionSummary {
    return {
      id: manifest.id,
      ...(manifest.label !== undefined ? { label: manifest.label } : {}),
      createdAt: manifest.createdAt,
      planRevision: manifest.planRevision,
    };
  }

  static serializePlanBytes(plan: HousePlan): Uint8Array {
    return Buffer.from(`${JSON.stringify(plan, null, 2)}\n`, "utf8");
  }

  static checksum(bytes: Uint8Array | string): string {
    return sha256Hex(bytes);
  }

  forwardPlanFrom(currentRevision: number): HousePlan {
    return { ...this.plan, revision: currentRevision + 1 };
  }

  auditNoteForRevert(input: {
    readonly context: VersionContext;
    readonly fromRevision: number;
    readonly toRevision: number;
    readonly planSha256: string;
  }): VersionAuditNote {
    const createdAt = input.context.now();
    const id = input.context.newRevertId(createdAt);
    return unwrapVersions(
      VersionSnapshot.auditNote({
        id,
        versionId: this.manifest.id,
        fromRevision: input.fromRevision,
        toRevision: input.toRevision,
        createdAt,
        planSha256: input.planSha256,
      }),
    );
  }

  private static validateChecksums(
    versionId: string,
    manifest: VersionManifest,
    planBytes: Uint8Array,
    commentsBytes: Uint8Array,
  ): VersionsResult<void> {
    if (sha256Hex(planBytes) !== manifest.checksums.plan)
      return versionsFailure(
        "invalid_input",
        `Version '${versionId}' snapshot plan checksum mismatch for '${manifest.planFile}'`,
        "The snapshot was tampered with or is corrupt; no plan or sidecar changes were made. Save a new version instead.",
      );
    if (sha256Hex(commentsBytes) !== manifest.checksums.comments)
      return versionsFailure(
        "invalid_input",
        `Version '${versionId}' snapshot comments checksum mismatch for '${manifest.commentsFile}'`,
        "The snapshot was tampered with or is corrupt; no plan or sidecar changes were made. Save a new version instead.",
      );
    return versionsSuccess(undefined);
  }

  private static auditNote(input: {
    readonly id: string;
    readonly versionId: string;
    readonly fromRevision: number;
    readonly toRevision: number;
    readonly createdAt: string;
    readonly planSha256: string;
  }): VersionsResult<VersionAuditNote> {
    const decoded = decodeVersionAuditNote({
      schemaVersion: 1,
      id: input.id,
      type: "version.reverted",
      versionId: input.versionId,
      fromRevision: input.fromRevision,
      toRevision: input.toRevision,
      createdAt: input.createdAt,
      planSha256: input.planSha256,
    });
    if (Either.isLeft(decoded))
      return versionsFailure(
        "internal",
        `Cannot build a valid version.reverted audit note: ${String(decoded.left)}`,
        "Report this unexpected version audit note failure.",
        undefined,
        decoded.left,
      );
    return versionsSuccess(decoded.right);
  }
}

/** Saved version summaries ordered newest first. */
export class VersionHistory {
  private constructor(
    private readonly orderedSummaries: readonly VersionSummary[],
  ) {}

  static newestFirst(summaries: readonly VersionSummary[]): VersionHistory {
    const ordered = [...summaries].sort((left, right) => {
      const byTime = descending(left.createdAt, right.createdAt);
      return byTime === 0 ? descending(left.id, right.id) : byTime;
    });
    return new VersionHistory(ordered);
  }

  get entries(): readonly VersionSummary[] {
    return this.orderedSummaries;
  }
}

const descending = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? 1 : -1;
};
