import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import { decodeHousePlan, type HousePlan } from "../plan/index.js";
import {
  ArtifactSafetyError,
  confinedJoin,
  guardedWriteFile,
} from "../render/artifact-fs.js";
import {
  assetFilenameSegment,
  type CommentSidecar,
  type CommentsResult,
  commentFailure,
  commentSuccess,
  emptySidecar,
  type WebhookConfig,
} from "./model.js";
import { attachmentFilenamePattern, decodeCommentSidecar } from "./schema.js";
import { validateWebhookUrl } from "./webhook.js";

export type CommentsPaths = Readonly<{
  planPath: string;
  sidecarPath: string;
  assetsDir: string;
  webhookFallback?: WebhookConfig;
}>;

export const commentsSidecarPath = (
  planPath: string,
  commentsFlag?: string,
): string =>
  commentsFlag !== undefined
    ? resolve(commentsFlag)
    : `${resolve(planPath)}.comments.json`;

export const commentsAssetsDirectory = (sidecarPath: string): string => {
  const absolute = resolve(sidecarPath);
  const base = absolute.endsWith(".json") ? absolute.slice(0, -5) : absolute;
  return `${base}-assets`;
};

export const commentsPathsFor = (
  planPath: string,
  commentsFlag?: string,
): CommentsPaths => {
  const sidecarPath = commentsSidecarPath(planPath, commentsFlag);
  return {
    planPath: resolve(planPath),
    sidecarPath,
    assetsDir: commentsAssetsDirectory(sidecarPath),
  };
};

const isMissing = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  (cause as { code?: string }).code === "ENOENT";

export const loadSidecarFile = async (
  sidecarPath: string,
): Promise<CommentSidecar> => {
  let text: string;
  try {
    text = await readFile(sidecarPath, "utf8");
  } catch (cause) {
    if (isMissing(cause)) return emptySidecar();
    throw new Error(
      `Cannot read comments sidecar '${sidecarPath}': ${String(cause)}`,
      { cause },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `Comments sidecar '${sidecarPath}' is not valid JSON: ${String(cause)}`,
      { cause },
    );
  }
  const decoded = decodeCommentSidecar(parsed);
  if (Either.isLeft(decoded)) throw new Error(decoded.left);
  if (decoded.right.webhook) {
    const validated = validateWebhookUrl(
      decoded.right.webhook.url,
      decoded.right.webhook.allowRemote,
    );
    if (Either.isLeft(validated))
      throw new Error(
        `Comments sidecar webhook registration is invalid: ${validated.left.message}`,
      );
  }
  return decoded.right;
};

const atomicWriteJson = async (
  targetPath: string,
  value: unknown,
  beforeCommit?: () => void,
): Promise<void> => {
  const target = resolve(targetPath);
  await mkdir(dirname(target), { recursive: true });
  const temporarySibling = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(
    temporarySibling,
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8",
  );
  try {
    beforeCommit?.();
    await rename(temporarySibling, target);
  } catch (cause) {
    await unlink(temporarySibling);
    throw cause;
  }
};

export const saveWatchCursor = (cursorPath: string, cursor: number) =>
  atomicWriteJson(cursorPath, cursor);

export const saveSidecarFile = async (
  sidecarPath: string,
  sidecar: CommentSidecar,
  beforeCommit?: () => void,
): Promise<void> => {
  await atomicWriteJson(sidecarPath, sidecar, beforeCommit);
};

export const loadPlanFile = async (
  planPath: string,
): Promise<CommentsResult<HousePlan>> => {
  let text: string;
  try {
    text = await readFile(planPath, "utf8");
  } catch (cause) {
    return commentFailure(
      "invalid_input",
      `Cannot read plan at '${planPath}': ${String(cause)}`,
      "Provide a readable HousePlan JSON file path.",
      undefined,
      cause,
    );
  }
  try {
    return commentSuccess(decodeHousePlan(JSON.parse(text) as unknown));
  } catch (cause) {
    return commentFailure(
      "invalid_input",
      `Plan at '${planPath}' does not match the HousePlan schema: ${String(cause)}`,
      "Validate the plan with `house-plan validate --plan FILE`.",
      undefined,
      cause,
    );
  }
};

export const savePlanFile = async (
  planPath: string,
  plan: HousePlan,
): Promise<void> => {
  await atomicWriteJson(planPath, plan);
};

export const assetFilenameFor = (prefix: string, key: string): string => {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return `${prefix}-${assetFilenameSegment(key)}-${digest}.png`;
};

export const assetPathAllowlist = attachmentFilenamePattern;

export const commentAssetPath = (
  paths: CommentsPaths,
  filename: string,
): CommentsResult<string> => {
  if (!assetPathAllowlist.test(filename))
    return commentFailure(
      "invalid_input",
      `Asset name '${filename}' is not an allowlisted PNG filename`,
      "Asset names may only contain letters, digits, dots, underscores and hyphens and end in .png.",
    );
  try {
    return commentSuccess(confinedJoin(paths.assetsDir, filename));
  } catch (cause) {
    if (cause instanceof ArtifactSafetyError)
      return commentFailure(
        "invalid_input",
        cause.rejection.message,
        cause.rejection.hint,
        undefined,
        cause,
      );
    return commentFailure(
      "invalid_input",
      `Cannot resolve asset path for '${filename}'`,
      "Use a plain PNG filename inside the comments assets directory.",
      undefined,
      cause,
    );
  }
};

export type CommentAssetWriteOptions = Readonly<{
  /** Allow replacing a generated asset; false refuses an existing file. */
  overwrite?: boolean;
}>;

export const existingAssetBytes = async (
  paths: CommentsPaths,
  filename: string,
): Promise<CommentsResult<Option.Option<Buffer>>> => {
  const resolved = commentAssetPath(paths, filename);
  if (Either.isLeft(resolved)) return Either.left(resolved.left);
  try {
    return commentSuccess(Option.some(await readFile(resolved.right)));
  } catch (cause) {
    if (isMissing(cause)) return commentSuccess(Option.none());
    return commentFailure(
      "internal",
      `Cannot read comment asset '${filename}': ${String(cause)}`,
      "Check filesystem permissions for the comments assets directory, then retry.",
      undefined,
      cause,
    );
  }
};

export const removeCommentAsset = async (
  paths: CommentsPaths,
  filename: string,
): Promise<CommentsResult<void>> => {
  const resolved = commentAssetPath(paths, filename);
  if (Either.isLeft(resolved)) return Either.left(resolved.left);
  try {
    await unlink(resolved.right);
    return commentSuccess(undefined);
  } catch (cause) {
    if (isMissing(cause)) return commentSuccess(undefined);
    return commentFailure(
      "internal",
      `Cannot remove comment asset '${filename}': ${String(cause)}`,
      "Check filesystem permissions for the comments assets directory, then retry.",
      undefined,
      cause,
    );
  }
};

export const writeCommentAsset = async (
  paths: CommentsPaths,
  filename: string,
  contents: Uint8Array,
  options: CommentAssetWriteOptions = {},
): Promise<string> => {
  const resolved = commentAssetPath(paths, filename);
  if (Either.isLeft(resolved)) throw resolved.left;
  await mkdir(paths.assetsDir, { recursive: true });
  const overwrite = options.overwrite ?? true;
  await guardedWriteFile(resolved.right, contents, {
    protect: [paths.planPath, paths.sidecarPath],
    overwrite,
  });
  return resolved.right;
};
