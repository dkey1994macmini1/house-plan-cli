import { resolve } from "node:path";
import { CommentsError, emptySidecar } from "../comments/model.js";
import { loadPlan, savePlan } from "../filesystem/plan-file.js";
import type { HousePlan } from "../plan/index.js";
import type { ProjectPathSet } from "../projects/index.js";
import {
  randomVersionContext,
  VersionHistory,
  VersionId,
  VersionLabel,
  VersionSnapshot,
} from "./domain.js";
import {
  type ListVersionsResult,
  type RevertVersionInput,
  type RevertVersionResult,
  type SaveVersionInput,
  type SaveVersionResult,
  type ShowVersionResult,
  unwrapVersions,
  type VersionContext,
  type VersionSummary,
  VersionsError,
  type VersionsResult,
  versionsFailure,
  versionsSuccess,
} from "./model.js";
import {
  snapshotCommentsFileName,
  snapshotPlanFileName,
  type VersionAuditNote,
} from "./schema.js";
import {
  listVersionDirectoryNames,
  loadVersionManifest,
  manifestPathFor,
  readPlanBytes,
  readSidecarBytesOrFallback,
  readSnapshotFiles,
  versionDirectoryPath,
  writeRevertAuditNote,
  writeSnapshotDirectory,
} from "./store.js";

const commentsPathsOf = (paths: ProjectPathSet) => ({
  planPath: paths.planPath,
  sidecarPath: paths.sidecarPath,
  assetsDir: paths.assetsDir,
});

export const saveVersionOnDisk = async (
  paths: ProjectPathSet,
  input: SaveVersionInput = {},
  context: VersionContext = randomVersionContext(),
): Promise<SaveVersionResult> => {
  const label = unwrapVersions(VersionLabel.parse(input.label));
  const planBytes = await readPlanBytes(paths.planPath);
  const plan = unwrapVersions(
    VersionSnapshot.decodeValidPlan({
      subject: `Plan at '${paths.planPath}'`,
      bytes: planBytes,
      invalidHint: "Provide a readable HousePlan JSON file path.",
      validationHint:
        "Fix diagnostics with `house-plan validate`/`house-plan apply` before saving a version.",
    }),
  );
  const commentsBytes = await readSidecarBytesOrFallback(
    paths.sidecarPath,
    () =>
      Buffer.from(
        `${JSON.stringify(emptySidecar(plan.revision), null, 2)}\n`,
        "utf8",
      ),
  );
  const createdAt = context.now();
  const id = unwrapVersions(VersionId.parse(context.newVersionId(createdAt)));
  const manifest = unwrapVersions(
    VersionSnapshot.manifestFor({
      id: id.value,
      ...(label !== undefined ? { label: label.value } : {}),
      createdAt,
      planRevision: plan.revision,
      planFile: snapshotPlanFileName,
      commentsFile: snapshotCommentsFileName,
      planBytes,
      commentsBytes,
    }),
  );
  const { versionDir, manifestPath } = await writeSnapshotDirectory({
    versionsDir: paths.versionsDir,
    versionId: id.value,
    manifest,
    planBytes,
    commentsBytes,
  });
  return {
    id: id.value,
    versionsDir: resolve(paths.versionsDir),
    versionDir,
    manifestPath,
    manifest,
  };
};

export const listVersionsOnDisk = async (
  paths: ProjectPathSet,
): Promise<ListVersionsResult> => {
  const versionsDir = resolve(paths.versionsDir);
  const names = await listVersionDirectoryNames(versionsDir);
  const summaries: VersionSummary[] = [];
  for (const name of names) {
    const manifest = await loadVersionManifest(versionsDir, name);
    summaries.push(VersionSnapshot.summaryOf(manifest));
  }
  return {
    versionsDir,
    versions: VersionHistory.newestFirst(summaries).entries,
  };
};

export const versionSummaryFieldNames = [
  "id",
  "label",
  "createdAt",
  "planRevision",
] as const;

export type VersionSummaryField = (typeof versionSummaryFieldNames)[number];

const isVersionSummaryField = (value: string): value is VersionSummaryField =>
  (versionSummaryFieldNames as readonly string[]).includes(value);

export const parseVersionSummaryFields = (
  raw: string,
): VersionsResult<readonly VersionSummaryField[]> => {
  const requested = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const unknown = requested.filter((value) => !isVersionSummaryField(value));
  if (unknown.length > 0)
    return versionsFailure(
      "invalid_input",
      `Unknown version field '${unknown.join(", ")}'`,
      `Pass --fields with a comma-separated subset of: ${versionSummaryFieldNames.join(", ")}.`,
    );
  return versionsSuccess(requested.filter(isVersionSummaryField));
};

export type ListVersionsOptions = Readonly<{
  limit?: number;
  fields?: readonly VersionSummaryField[];
}>;

export type ListedVersionView =
  | VersionSummary
  | Readonly<Record<string, unknown>>;

export type VersionsListView = Readonly<{
  versionsDir: string;
  versions: readonly ListedVersionView[];
}>;

const assertValidVersionsLimit = (limit: number | undefined): void => {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
    throw new VersionsError(
      "invalid_input",
      "--limit must be a non-negative integer",
      "Pass --limit N where N is zero or greater.",
    );
};

const versionSummaryProjection = (
  summary: VersionSummary,
  fields: readonly VersionSummaryField[] | undefined,
): ListedVersionView => {
  if (fields === undefined) return summary;
  const projected: Record<string, unknown> = {};
  for (const field of fields) projected[field] = summary[field];
  return projected;
};

export const listVersionsView = async (
  paths: ProjectPathSet,
  options: ListVersionsOptions = {},
): Promise<VersionsListView> => {
  assertValidVersionsLimit(options.limit);
  const listing = await listVersionsOnDisk(paths);
  const selected =
    options.limit === undefined
      ? listing.versions
      : listing.versions.slice(0, options.limit);
  return {
    versionsDir: listing.versionsDir,
    versions: selected.map((summary) =>
      versionSummaryProjection(summary, options.fields),
    ),
  };
};

export const showVersionOnDisk = async (
  paths: ProjectPathSet,
  versionIdInput: string,
): Promise<ShowVersionResult> => {
  const versionId = unwrapVersions(VersionId.parse(versionIdInput)).value;
  const versionsDir = resolve(paths.versionsDir);
  const manifest = await loadVersionManifest(versionsDir, versionId);
  return {
    id: versionId,
    versionsDir,
    versionDir: versionDirectoryPath(versionsDir, versionId),
    manifestPath: manifestPathFor(versionsDir, versionId),
    manifest,
  };
};

const loadCurrentPlan = async (planPath: string): Promise<HousePlan> => {
  try {
    return await loadPlan(planPath);
  } catch (cause) {
    throw new VersionsError(
      "invalid_input",
      `Cannot read plan at '${planPath}': ${String(cause)}`,
      "Provide a readable HousePlan JSON file path.",
      undefined,
      cause,
    );
  }
};

const assertExpectedRevision = (
  currentRevision: number,
  expectedRevision: number,
): void => {
  if (expectedRevision !== currentRevision)
    throw new VersionsError(
      "revision_conflict",
      `Expected revision ${expectedRevision}; plan is ${currentRevision}`,
      "Read the plan again and retry `versions revert` with its current revision.",
    );
};

const assertNoPendingOrApprovedProposals = async (
  paths: ProjectPathSet,
): Promise<void> => {
  let guard: Awaited<
    ReturnType<
      typeof import("../comments/service.js").pendingOrApprovedProposalGuard
    >
  >;
  try {
    const { pendingOrApprovedProposalGuard } = await import(
      "../comments/service.js"
    );
    guard = await pendingOrApprovedProposalGuard(commentsPathsOf(paths));
  } catch (cause) {
    if (cause instanceof CommentsError)
      throw new VersionsError(
        cause.type,
        cause.message,
        cause.hint,
        cause.diagnostics,
        cause,
      );
    throw new VersionsError(
      "internal",
      `Cannot ask the comments pending/approved proposal guard: ${String(cause)}`,
      "Fix the comments sidecar or paths and retry; no plan or sidecar changes were made.",
      undefined,
      cause,
    );
  }
  if (guard.pendingOrApproved.length === 0) return;
  const blocking = guard.pendingOrApproved
    .map(
      (finding) =>
        `${finding.status} proposal '${finding.proposalId}' on thread '${finding.threadId}'`,
    )
    .join("; ");
  throw new VersionsError(
    "invalid_input",
    `Cannot revert while pending or approved proposals exist: ${blocking}`,
    "Apply, reject or supersede every pending/approved proposal before reverting (inspect them with `house-plan comments list`); no plan or sidecar changes were made.",
  );
};

const writeRestoredPlan = async (
  planPath: string,
  plan: HousePlan,
): Promise<void> => {
  try {
    await savePlan(planPath, plan);
  } catch (cause) {
    throw new VersionsError(
      "internal",
      `Cannot write plan at '${planPath}': ${String(cause)}`,
      "Check filesystem permissions and free space; no plan, sidecar or version changes were committed.",
      undefined,
      cause,
    );
  }
};

const writeAuditNoteOrRecover = async (
  versionsDir: string,
  auditNote: VersionAuditNote,
  input: {
    readonly versionId: string;
    readonly fromRevision: number;
    readonly toRevision: number;
    readonly versionDir: string;
  },
): Promise<string> => {
  try {
    return await writeRevertAuditNote(versionsDir, auditNote);
  } catch (cause) {
    throw new VersionsError(
      "internal",
      `Plan was restored to version '${input.versionId}' at revision ${input.toRevision}, but the version.reverted audit note could not be written: ${String(cause)}`,
      `Recovery: the plan is already at revision ${input.toRevision} with the restored content from version '${input.versionId}' (from revision ${input.fromRevision}); the comments sidecar is unchanged. Do not repeat revert with --expected-revision ${input.fromRevision}. Fix the versions directory permissions or free space, then record the version.reverted audit note for version '${input.versionId}' from revision ${input.fromRevision} to revision ${input.toRevision} manually.`,
      undefined,
      cause,
    );
  }
};

export const revertVersionOnDisk = async (
  paths: ProjectPathSet,
  input: RevertVersionInput,
  context: VersionContext = randomVersionContext(),
): Promise<RevertVersionResult> => {
  const versionId = unwrapVersions(VersionId.parse(input.versionId)).value;
  const versionsDir = resolve(paths.versionsDir);
  const manifest = await loadVersionManifest(versionsDir, versionId);
  const { versionDir, planBytes, commentsBytes } = await readSnapshotFiles(
    versionsDir,
    versionId,
    manifest,
  );
  const snapshot = unwrapVersions(
    VersionSnapshot.verify({
      versionId,
      manifest,
      planBytes,
      commentsBytes,
    }),
  );
  const currentPlan = await loadCurrentPlan(paths.planPath);
  assertExpectedRevision(currentPlan.revision, input.expectedRevision);
  await assertNoPendingOrApprovedProposals(paths);
  const fromRevision = currentPlan.revision;
  const nextPlan = snapshot.forwardPlanFrom(fromRevision);
  const planSha256 = VersionSnapshot.checksum(
    VersionSnapshot.serializePlanBytes(nextPlan),
  );
  const auditNote = snapshot.auditNoteForRevert({
    context,
    fromRevision,
    toRevision: nextPlan.revision,
    planSha256,
  });
  await writeRestoredPlan(paths.planPath, nextPlan);
  const auditNotePath = await writeAuditNoteOrRecover(versionsDir, auditNote, {
    versionId,
    fromRevision,
    toRevision: nextPlan.revision,
    versionDir,
  });
  return {
    versionId,
    fromRevision,
    toRevision: nextPlan.revision,
    planRevision: nextPlan.revision,
    planPath: resolve(paths.planPath),
    versionDir,
    auditNote,
    auditNotePath,
  };
};
