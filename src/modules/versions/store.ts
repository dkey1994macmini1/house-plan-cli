import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Either from "effect/Either";
import { ArtifactSafetyError, confinedJoin } from "../render/artifact-fs.js";
import { VersionsError } from "./model.js";
import {
  decodeVersionManifest,
  manifestFileName,
  type VersionAuditNote,
  type VersionManifest,
} from "./schema.js";

const isMissingFile = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  (cause as { code?: string }).code === "ENOENT";

export const versionDirectoryPath = (
  versionsDir: string,
  versionId: string,
): string => {
  try {
    return confinedJoin(resolve(versionsDir), versionId);
  } catch (cause) {
    if (cause instanceof ArtifactSafetyError)
      throw new VersionsError(
        "invalid_input",
        cause.rejection.message,
        cause.rejection.hint,
        undefined,
        cause,
      );
    throw cause;
  }
};

export const manifestPathFor = (
  versionsDir: string,
  versionId: string,
): string => {
  const directory = versionDirectoryPath(versionsDir, versionId);
  try {
    return confinedJoin(directory, manifestFileName);
  } catch (cause) {
    throw new VersionsError(
      "invalid_input",
      `Cannot resolve manifest path for version '${versionId}'`,
      "Use a filename-safe version id from `house-plan versions list`.",
      undefined,
      cause,
    );
  }
};

const snapshotFilePath = (
  versionDir: string,
  fileName: string,
  versionId: string,
): string => {
  try {
    return confinedJoin(versionDir, fileName);
  } catch (cause) {
    throw new VersionsError(
      "invalid_input",
      `Version '${versionId}' snapshot file name '${fileName}' escapes its snapshot directory`,
      "The snapshot manifest is corrupt; save a new version and do not revert to this one.",
      undefined,
      cause,
    );
  }
};

export const readPlanBytes = async (planPath: string): Promise<Uint8Array> => {
  try {
    return await readFile(planPath);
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

export const readSidecarBytesOrFallback = async (
  sidecarPath: string,
  emptySidecarBytes: () => Uint8Array,
): Promise<Uint8Array> => {
  try {
    return await readFile(sidecarPath);
  } catch (cause) {
    if (isMissingFile(cause)) return emptySidecarBytes();
    throw new VersionsError(
      "invalid_input",
      `Cannot read comments sidecar '${sidecarPath}': ${String(cause)}`,
      "Check the comments sidecar path and filesystem permissions.",
      undefined,
      cause,
    );
  }
};

export const writeSnapshotDirectory = async (input: {
  readonly versionsDir: string;
  readonly versionId: string;
  readonly manifest: VersionManifest;
  readonly planBytes: Uint8Array;
  readonly commentsBytes: Uint8Array;
}): Promise<Readonly<{ versionDir: string; manifestPath: string }>> => {
  const root = resolve(input.versionsDir);
  const versionDir = versionDirectoryPath(root, input.versionId);
  const manifestPath = snapshotFilePath(
    versionDir,
    manifestFileName,
    input.versionId,
  );
  try {
    await mkdir(root, { recursive: true });
    const existing = await stat(versionDir).catch((cause: unknown) => {
      if (isMissingFile(cause)) return undefined;
      throw cause;
    });
    if (existing !== undefined)
      throw new VersionsError(
        "internal",
        `Version '${input.versionId}' already exists at '${versionDir}'`,
        "Retry saving to generate a fresh unique version id.",
      );
    const staging = join(root, `.staging-${input.versionId}-${randomUUID()}`);
    await mkdir(staging);
    try {
      await writeFile(
        snapshotFilePath(staging, input.manifest.planFile, input.versionId),
        input.planBytes,
      );
      await writeFile(
        snapshotFilePath(staging, input.manifest.commentsFile, input.versionId),
        input.commentsBytes,
      );
      await writeFile(
        snapshotFilePath(staging, manifestFileName, input.versionId),
        `${JSON.stringify(input.manifest, null, 2)}\n`,
        "utf8",
      );
      await rename(staging, versionDir);
    } catch (cause) {
      await rm(staging, { recursive: true, force: true }).catch(
        () => undefined,
      );
      throw cause;
    }
    return { versionDir, manifestPath };
  } catch (cause) {
    if (cause instanceof VersionsError) throw cause;
    throw new VersionsError(
      "internal",
      `Cannot write version snapshot '${versionDir}': ${String(cause)}`,
      "Check filesystem permissions and free space, then retry.",
      undefined,
      cause,
    );
  }
};

export const ensureVersionDirectory = async (
  versionsDir: string,
  versionId: string,
): Promise<string> => {
  const directory = versionDirectoryPath(versionsDir, versionId);
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(directory);
  } catch (cause) {
    if (isMissingFile(cause))
      throw new VersionsError(
        "not_found",
        `Unknown version '${versionId}'`,
        "Run `house-plan versions list` with the same --project/--plan source to inspect saved version ids.",
        undefined,
        cause,
      );
    throw new VersionsError(
      "invalid_input",
      `Cannot access version directory '${directory}': ${String(cause)}`,
      "Check the versions directory path and permissions.",
      undefined,
      cause,
    );
  }
  if (!info.isDirectory())
    throw new VersionsError(
      "not_found",
      `Unknown version '${versionId}'`,
      "Run `house-plan versions list` with the same --project/--plan source to inspect saved version ids.",
    );
  return directory;
};

export const loadVersionManifest = async (
  versionsDir: string,
  versionId: string,
): Promise<VersionManifest> => {
  const directory = await ensureVersionDirectory(versionsDir, versionId);
  const manifestPath = snapshotFilePath(directory, manifestFileName, versionId);
  let text: string;
  try {
    text = await readFile(manifestPath, "utf8");
  } catch (cause) {
    throw new VersionsError(
      "invalid_input",
      `Version '${versionId}' is missing its manifest at '${manifestPath}'`,
      "The snapshot is corrupt or incomplete; save a new version and do not revert to this one.",
      undefined,
      cause,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new VersionsError(
      "invalid_input",
      `Version '${versionId}' manifest is not valid JSON: ${String(cause)}`,
      "The snapshot is corrupt; save a new version and do not revert to this one.",
      undefined,
      cause,
    );
  }
  const decoded = decodeVersionManifest(parsed);
  if (Either.isLeft(decoded))
    throw new VersionsError(
      "invalid_input",
      `Version '${versionId}' manifest does not match the version manifest schema: ${String(decoded.left)}`,
      "The snapshot is corrupt; save a new version and do not revert to this one.",
      undefined,
      decoded.left,
    );
  if (decoded.right.id !== versionId)
    throw new VersionsError(
      "invalid_input",
      `Version directory '${versionId}' contains manifest for version '${decoded.right.id}'`,
      "The snapshot store is corrupt; do not revert to this version.",
    );
  return decoded.right;
};

export const readSnapshotFiles = async (
  versionsDir: string,
  versionId: string,
  manifest: VersionManifest,
): Promise<
  Readonly<{
    versionDir: string;
    planBytes: Uint8Array;
    commentsBytes: Uint8Array;
  }>
> => {
  const versionDir = await ensureVersionDirectory(versionsDir, versionId);
  const readSnapshotFile = async (
    fileName: string,
    label: string,
  ): Promise<Uint8Array> => {
    const path = snapshotFilePath(versionDir, fileName, versionId);
    try {
      return await readFile(path);
    } catch (cause) {
      throw new VersionsError(
        "invalid_input",
        `Version '${versionId}' snapshot ${label} file '${fileName}' is missing or unreadable`,
        "The snapshot is corrupt or incomplete; save a new version and do not revert to this one.",
        undefined,
        cause,
      );
    }
  };
  const planBytes = await readSnapshotFile(manifest.planFile, "plan");
  const commentsBytes = await readSnapshotFile(
    manifest.commentsFile,
    "comments",
  );
  return { versionDir, planBytes, commentsBytes };
};

export const listVersionDirectoryNames = async (
  versionsDir: string,
): Promise<readonly string[]> => {
  const root = resolve(versionsDir);
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (cause) {
    if (isMissingFile(cause)) return [];
    throw new VersionsError(
      "internal",
      `Cannot read versions directory '${root}': ${String(cause)}`,
      "Check the versions directory path and permissions.",
      undefined,
      cause,
    );
  }
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name !== "reverts" &&
        !entry.name.startsWith("."),
    )
    .map((entry) => entry.name);
};

export const writeRevertAuditNote = async (
  versionsDir: string,
  auditNote: VersionAuditNote,
): Promise<string> => {
  const root = resolve(versionsDir);
  const revertsDir = confinedJoin(root, "reverts");
  const target = confinedJoin(revertsDir, `${auditNote.id}.json`);
  await mkdir(revertsDir, { recursive: true });
  const temporarySibling = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(
    temporarySibling,
    `${JSON.stringify(auditNote, null, 2)}\n`,
    "utf8",
  );
  try {
    await rename(temporarySibling, target);
  } catch (cause) {
    await unlink(temporarySibling).catch(() => undefined);
    throw cause;
  }
  return target;
};
