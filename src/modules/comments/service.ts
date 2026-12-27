import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { buffer } from "node:stream/consumers";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import {
  type Bounds,
  type Diagnostic,
  type HousePlan,
  resolvePlan,
  validate,
} from "../plan/index.js";
import { ArtifactSafetyError } from "../render/artifact-fs.js";
import { defaultCropWidth, renderCropPng } from "../render/crop-renderer.js";
import { renderPng } from "../render/raster/resvg-adapter.js";
import type { AreaMode, RenderStyle } from "../render/render-options.js";
import { renderSvg } from "../render/svg-renderer.js";
import { AreaDrawing } from "./area-drawing.js";
import {
  type AreaNoteAssetPorts,
  type AreaNoteAssetRequest,
  AreaNoteAssets,
} from "./area-note-assets.js";
import { renderAnnotatedAreaPng } from "./area-note-renderer.js";
import {
  appendReply,
  applyProposalChange,
  attachMessageAttachment,
  attachProposalPreviews,
  type CreateThreadInput,
  changeThreadStatus,
  createThread,
  type DecisionInput,
  decideProposal,
  type ImportSummary,
  importComments,
  type PendingOrApprovedProposal,
  pendingOrApprovedProposals,
  proposeChanges,
  type ReplyInput,
  type ThreadStatusInput,
} from "./domain.js";
import { type RenderHtmlResult, renderHtmlToFile } from "./html-viewer.js";
import {
  type CommentContext,
  type CommentEvent,
  type CommentMessage,
  type CommentProposal,
  type CommentSidecar,
  CommentsError,
  type CommentsResult,
  type CommentTarget,
  commentFailure,
  commentSuccess,
  type EntityHit,
  type ResolvedElement,
  type ResolvedThread,
  randomCommentContext,
  type ThreadStatus,
} from "./model.js";
import {
  assetFilenameFor,
  type CommentsPaths,
  commentAssetPath,
  commentsPathsFor,
  existingAssetBytes,
  loadPlanFile,
  loadSidecarFile,
  removeCommentAsset,
  savePlanFile,
  saveSidecarFile,
  writeCommentAsset,
} from "./store.js";
import { entityBounds, resolveThread, resolveThreads } from "./targeting.js";
import { WatcherUnavailable } from "./watcher-presence.js";
import {
  clearWebhook,
  configureWebhook,
  deliverWebhook,
  type WebhookDelivery,
  webhookEnvelope,
} from "./webhook.js";

const unwrap = <T>(result: CommentsResult<T>): T => {
  if (Either.isLeft(result)) throw result.left;
  return result.right;
};

const loadBoth = async (paths: CommentsPaths) => {
  const plan = unwrap(await loadPlanFile(paths.planPath));
  let sidecar: CommentSidecar;
  try {
    sidecar = await loadSidecarFile(paths.sidecarPath);
  } catch (cause) {
    throw new CommentsError(
      "invalid_input",
      cause instanceof Error ? cause.message : String(cause),
      "Fix or remove the malformed comments sidecar file, then retry.",
      undefined,
      cause,
    );
  }
  return { plan, sidecar };
};

const deliverEvent = async (
  paths: CommentsPaths,
  sidecar: CommentSidecar,
  event: CommentEvent | undefined,
): Promise<WebhookDelivery> => {
  if (!event) return { attempted: false, ok: true, attempts: 0 };
  return deliverWebhook(
    sidecar.webhook ?? paths.webhookFallback,
    webhookEnvelope(event, event.planRevision),
  );
};

const saveSidecarOrThrow = async (
  paths: CommentsPaths,
  sidecar: CommentSidecar,
  beforeCommit?: () => void,
): Promise<void> => {
  try {
    await saveSidecarFile(paths.sidecarPath, sidecar, beforeCommit);
  } catch (cause) {
    if (cause instanceof WatcherUnavailable) throw cause;
    throw new CommentsError(
      "internal",
      `Cannot write comments sidecar '${paths.sidecarPath}': ${String(cause)}`,
      "Check filesystem permissions and free space, then retry.",
      undefined,
      cause,
    );
  }
};

export type ListedComments = Readonly<{
  plan: HousePlan;
  sidecar: CommentSidecar;
  threads: readonly ResolvedThread[];
}>;

export const listComments = async (
  paths: CommentsPaths,
): Promise<ListedComments> => {
  const { plan, sidecar } = await loadBoth(paths);
  return { plan, sidecar, threads: resolveThreads(plan, sidecar.threads) };
};

export type ProposalGuardResult = Readonly<{
  blocked: boolean;
  pendingOrApproved: readonly PendingOrApprovedProposal[];
}>;

/**
 * Comments-owned guard query reporting whether any thread has a pending or
 * approved proposal.
 */
export const pendingOrApprovedProposalGuard = async (
  paths: CommentsPaths,
): Promise<ProposalGuardResult> => {
  let sidecar: CommentSidecar;
  try {
    sidecar = await loadSidecarFile(paths.sidecarPath);
  } catch (cause) {
    throw new CommentsError(
      "invalid_input",
      cause instanceof Error ? cause.message : String(cause),
      "Fix or remove the malformed comments sidecar file, then retry.",
      undefined,
      cause,
    );
  }
  const pendingOrApproved = pendingOrApprovedProposals(sidecar);
  return { blocked: pendingOrApproved.length > 0, pendingOrApproved };
};

export const commentThreadFieldNames = [
  "id",
  "status",
  "target",
  "messages",
  "proposals",
  "planRevision",
  "createdAt",
  "updatedAt",
] as const;

export type CommentThreadField = (typeof commentThreadFieldNames)[number];

const isCommentThreadField = (value: string): value is CommentThreadField =>
  (commentThreadFieldNames as readonly string[]).includes(value);

export const parseCommentThreadFields = (
  raw: string,
): CommentsResult<readonly CommentThreadField[]> => {
  const requested = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const unknown = requested.filter((value) => !isCommentThreadField(value));
  if (unknown.length > 0)
    return commentFailure(
      "invalid_input",
      `Unknown thread field '${unknown.join(", ")}'`,
      `Pass --fields with a comma-separated subset of: ${commentThreadFieldNames.join(", ")}.`,
    );
  return commentSuccess(requested.filter(isCommentThreadField));
};

export type ListCommentsOptions = Readonly<{
  status?: ThreadStatus;
  limit?: number;
  fields?: readonly CommentThreadField[];
}>;

type ListedCommentMessage = CommentMessage &
  Readonly<{ attachmentPath?: string }>;

type ListedResolvedThread = Omit<ResolvedThread, "messages"> &
  Readonly<{ messages: readonly ListedCommentMessage[] }>;

const messageWithAttachmentPath = (
  paths: CommentsPaths,
  message: CommentMessage,
): ListedCommentMessage =>
  message.attachment === undefined
    ? message
    : {
        ...message,
        attachmentPath: unwrap(commentAssetPath(paths, message.attachment)),
      };

const threadWithAttachmentPaths = (
  paths: CommentsPaths,
  thread: ResolvedThread,
): ListedResolvedThread => ({
  ...thread,
  messages: thread.messages.map((message) =>
    messageWithAttachmentPath(paths, message),
  ),
});

const areaNoteRenderFailure = (cause: unknown): CommentsResult<never> =>
  commentFailure(
    "internal",
    `Cannot render area note PNG: ${String(cause)}`,
    "Check that the plan validates and that the comments assets directory is writable.",
    undefined,
    cause,
  );

const areaNoteAssetPorts = (
  paths: CommentsPaths,
  plan: HousePlan,
): AreaNoteAssetPorts => ({
  renderPng: async (request) => {
    try {
      const rendered = await renderAnnotatedAreaPng(
        plan,
        request.target.levelId,
        request.target.boundsCm,
        request.drawing,
      );
      return Either.map(rendered, (image) => image.bytes);
    } catch (cause) {
      return areaNoteRenderFailure(cause);
    }
  },
  existingBytes: (filename) => existingAssetBytes(paths, filename),
  writePng: async (asset) => {
    try {
      await writeCommentAsset(paths, asset.filename, asset.bytes, {
        overwrite: false,
      });
      return commentSuccess(undefined);
    } catch (cause) {
      if (
        cause instanceof ArtifactSafetyError &&
        cause.kind === "output-exists"
      )
        return Either.left(asset.immutabilityConflictFailure());
      return areaNoteRenderFailure(cause);
    }
  },
  removePng: (filename) => removeCommentAsset(paths, filename),
});

export type ListedThreadView =
  | ListedResolvedThread
  | Readonly<Record<string, unknown>>;

export type CommentsListView = Readonly<{
  plan: HousePlan;
  sidecar: CommentSidecar;
  threads: readonly ListedThreadView[];
}>;

const projectThread = (
  thread: ListedResolvedThread,
  fields: readonly CommentThreadField[] | undefined,
): ListedThreadView => {
  if (!fields) return thread;
  const projected: Record<string, unknown> = {};
  for (const field of fields) projected[field] = thread[field];
  return projected;
};

export const listCommentsView = async (
  paths: CommentsPaths,
  options: ListCommentsOptions = {},
): Promise<CommentsListView> => {
  if (
    options.limit !== undefined &&
    (!Number.isInteger(options.limit) || options.limit < 0)
  )
    throw new CommentsError(
      "invalid_input",
      "--limit must be a non-negative integer",
      "Pass --limit N where N is zero or greater.",
    );
  const { plan, sidecar } = await loadBoth(paths);
  const matchingThreads =
    options.status === undefined
      ? sidecar.threads
      : sidecar.threads.filter((thread) => thread.status === options.status);
  const selectedThreads = matchingThreads.slice(
    0,
    options.limit ?? matchingThreads.length,
  );
  return {
    plan,
    sidecar,
    threads: resolveThreads(plan, selectedThreads)
      .map((thread) => threadWithAttachmentPaths(paths, thread))
      .map((thread) => projectThread(thread, options.fields)),
  };
};

export type CreateCommentResult = Readonly<{
  thread: ResolvedThread;
  event: CommentEvent;
  webhookDelivery: WebhookDelivery;
}>;

export const createCommentOnDisk = async (
  paths: CommentsPaths,
  input: CreateThreadInput,
  context: CommentContext = randomCommentContext(),
  beforeCommit?: () => void,
): Promise<CreateCommentResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const created = unwrap(createThread(plan, sidecar, input, context));
  const areaNoteRequests: AreaNoteAssetRequest[] = [];
  if (created.thread.target.kind === "area") {
    areaNoteRequests.push({
      threadId: created.thread.id,
      messageId: created.message.id,
      target: created.thread.target,
      drawing: Option.getOrElse(created.drawing, () => AreaDrawing.empty()),
    });
  }
  const attachments = unwrap(
    await AreaNoteAssets.attach(
      created.sidecar,
      areaNoteRequests,
      areaNoteAssetPorts(paths, plan),
    ),
  );
  const finalThread =
    attachments.sidecar.threads.find(
      (candidate) => candidate.id === created.thread.id,
    ) ?? created.thread;
  await attachments.commitSidecar(() =>
    saveSidecarOrThrow(paths, attachments.sidecar, beforeCommit),
  );
  const webhookDelivery = await deliverEvent(
    paths,
    attachments.sidecar,
    created.event,
  );
  return {
    thread: resolveThread(plan, finalThread),
    event: created.event,
    webhookDelivery,
  };
};

export type ReplyCommentResult = Readonly<{
  thread: ResolvedThread;
  event: CommentEvent;
  webhookDelivery: WebhookDelivery;
}>;

const maxReplyPngBytes = 16 * 1024 * 1024;
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");

const invalidReplyPng = (cause?: unknown) =>
  new CommentsError(
    "invalid_input",
    "Cannot attach the supplied PNG",
    "Pass a readable PNG file of at most 16 MiB and 8192 pixels per side.",
    undefined,
    cause,
  );

const readReplyPng = async (path: string): Promise<Buffer> => {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxReplyPngBytes)
        throw invalidReplyPng();
      const bytes = await buffer(
        file.createReadStream({ end: maxReplyPngBytes, autoClose: false }),
      );
      if (
        bytes.length < 45 ||
        bytes.length > maxReplyPngBytes ||
        !bytes.subarray(0, 8).equals(pngSignature) ||
        bytes.readUInt32BE(8) !== 13 ||
        bytes.toString("ascii", 12, 16) !== "IHDR" ||
        !bytes.subarray(-12).equals(pngEnd)
      )
        throw invalidReplyPng();
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      if (width === 0 || height === 0 || width > 8192 || height > 8192)
        throw invalidReplyPng();
      return bytes;
    } finally {
      await file.close();
    }
  } catch (cause) {
    if (cause instanceof CommentsError) throw cause;
    throw invalidReplyPng(cause);
  }
};

export const replyToCommentOnDisk = async (
  paths: CommentsPaths,
  input: ReplyInput & { attachmentPath?: string },
  context: CommentContext = randomCommentContext(),
  beforeCommit?: () => void,
): Promise<ReplyCommentResult> => {
  const attachment =
    input.attachmentPath !== undefined
      ? await readReplyPng(input.attachmentPath)
      : undefined;
  const { plan, sidecar } = await loadBoth(paths);
  const replied = unwrap(appendReply(plan, sidecar, input, context));
  let nextSidecar = replied.sidecar;
  let filename: string | undefined;
  if (attachment !== undefined) {
    filename = assetFilenameFor("reply", replied.message.id);
    nextSidecar = unwrap(
      attachMessageAttachment(
        nextSidecar,
        input.threadId,
        replied.message.id,
        filename,
      ),
    );
    await writeCommentAsset(paths, filename, attachment, { overwrite: false });
  }
  try {
    await saveSidecarOrThrow(paths, nextSidecar, beforeCommit);
  } catch (cause) {
    if (filename !== undefined) await removeCommentAsset(paths, filename);
    throw cause;
  }
  const webhookDelivery = await deliverEvent(paths, nextSidecar, replied.event);
  const thread =
    nextSidecar.threads.find((entry) => entry.id === input.threadId) ??
    replied.thread;
  return {
    thread: resolveThread(plan, thread),
    event: replied.event,
    webhookDelivery,
  };
};

export type ProposeCommentInput = Readonly<{
  threadId: string;
  rawOperations: unknown;
  expectedRevision: number;
  message: string;
  previewWidth?: number;
}>;

export type ProposeCommentResult = Readonly<{
  thread: ResolvedThread;
  proposal: CommentProposal;
  previewPaths: readonly string[];
  previewFiles: readonly string[];
  afterPlanRevision: number;
  event: CommentEvent;
  webhookDelivery: WebhookDelivery;
}>;

const previewWidthFor = (input: number | undefined): number =>
  input ?? defaultCropWidth;

const storeyForTargetLevel = (plan: HousePlan, levelId: string) => {
  const afterStorey = plan.storeys.find((storey) => storey.levelId === levelId);
  if (!afterStorey)
    throw new CommentsError(
      "not_found",
      `Level id '${levelId}' no longer exists in the plan`,
      "Reopen the thread against the current plan or create a new comment.",
    );
  return afterStorey;
};

const writeLevelPreview = async (
  paths: CommentsPaths,
  afterPlan: HousePlan,
  levelId: string,
  filename: string,
  width: number,
): Promise<string> => {
  const afterStorey = storeyForTargetLevel(afterPlan, levelId);
  const levelSvg = renderSvg(afterPlan, afterStorey, "presentation", "axis");
  const levelImage = await renderPng(levelSvg, width);
  return writeCommentAsset(paths, filename, levelImage.bytes);
};

const renderProposalPreviews = async (
  paths: CommentsPaths,
  afterPlan: HousePlan,
  target: CommentTarget,
  threadId: string,
  proposalId: string,
  width: number,
): Promise<Readonly<{ previewPaths: string[]; previewFiles: string[] }>> => {
  const previewPaths: string[] = [];
  const previewFiles: string[] = [];
  const levelIds =
    target.kind === "plan"
      ? afterPlan.levels
          .toSorted((left, right) => left.order - right.order)
          .map((level) => level.id)
      : [target.levelId];
  for (const levelId of levelIds) {
    const previewKey =
      target.kind === "plan"
        ? `${threadId}:${proposalId}:${levelId}`
        : `${threadId}:${proposalId}`;
    const filename = assetFilenameFor("proposal-level", previewKey);
    previewFiles.push(
      await writeLevelPreview(paths, afterPlan, levelId, filename, width),
    );
    previewPaths.push(filename);
  }
  if (target.kind === "area") {
    const areaFilename = assetFilenameFor(
      "proposal-area",
      `${threadId}:${proposalId}`,
    );
    const areaImage = await renderCropPng(
      afterPlan,
      target.levelId,
      target.boundsCm,
      { width },
    );
    previewFiles.push(
      await writeCommentAsset(paths, areaFilename, areaImage.bytes),
    );
    previewPaths.push(areaFilename);
  }
  return { previewPaths, previewFiles };
};

export const proposeCommentOnDisk = async (
  paths: CommentsPaths,
  input: ProposeCommentInput,
  context: CommentContext = randomCommentContext(),
): Promise<ProposeCommentResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const proposed = unwrap(
    proposeChanges(
      plan,
      sidecar,
      {
        threadId: input.threadId,
        rawOperations: input.rawOperations,
        expectedRevision: input.expectedRevision,
        message: input.message,
      },
      context,
    ),
  );
  const rawThread = proposed.thread;
  const width = previewWidthFor(input.previewWidth);
  let preview: Readonly<{ previewPaths: string[]; previewFiles: string[] }>;
  try {
    preview = await renderProposalPreviews(
      paths,
      proposed.afterPlan,
      rawThread.target,
      rawThread.id,
      proposed.proposal.id,
      width,
    );
  } catch (cause) {
    if (cause instanceof CommentsError) throw cause;
    throw new CommentsError(
      "internal",
      `Cannot render proposal preview PNGs: ${String(cause)}`,
      "Check that the plan validates and that the comments assets directory is writable.",
      undefined,
      cause,
    );
  }
  const sidecarWithPreviews = attachProposalPreviews(
    proposed.sidecar,
    rawThread.id,
    proposed.proposal.id,
    preview.previewPaths,
  );
  await saveSidecarOrThrow(paths, sidecarWithPreviews);
  const webhookDelivery = await deliverEvent(
    paths,
    sidecarWithPreviews,
    proposed.event,
  );
  const finalThread =
    sidecarWithPreviews.threads.find((thread) => thread.id === rawThread.id) ??
    rawThread;
  const finalProposal =
    finalThread.proposals.find(
      (proposal) => proposal.id === proposed.proposal.id,
    ) ?? proposed.proposal;
  return {
    thread: resolveThread(plan, finalThread),
    proposal: finalProposal,
    previewPaths: preview.previewPaths,
    previewFiles: preview.previewFiles,
    afterPlanRevision: proposed.afterPlan.revision,
    event: proposed.event,
    webhookDelivery,
  };
};

export type DecisionCommentResult = Readonly<{
  thread: ResolvedThread;
  proposal: CommentProposal;
  idempotent: boolean;
  webhookDelivery: WebhookDelivery;
}>;

const decideOnDisk = async (
  paths: CommentsPaths,
  input: DecisionInput,
  context: CommentContext,
): Promise<DecisionCommentResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const decided = unwrap(decideProposal(plan, sidecar, input, context));
  if (!decided.idempotent) await saveSidecarOrThrow(paths, decided.sidecar);
  const webhookDelivery = await deliverEvent(
    paths,
    decided.sidecar,
    decided.event,
  );
  return {
    thread: resolveThread(plan, decided.thread),
    proposal: decided.proposal,
    idempotent: decided.idempotent,
    webhookDelivery,
  };
};

export const approveCommentOnDisk = async (
  paths: CommentsPaths,
  input: Omit<DecisionInput, "decision">,
  context: CommentContext = randomCommentContext(),
): Promise<DecisionCommentResult> =>
  decideOnDisk(paths, { ...input, decision: "approve" }, context);

export const rejectCommentOnDisk = async (
  paths: CommentsPaths,
  input: Omit<DecisionInput, "decision">,
  context: CommentContext = randomCommentContext(),
): Promise<DecisionCommentResult> =>
  decideOnDisk(paths, { ...input, decision: "reject" }, context);

export type ApplyProposalResult = Readonly<{
  planRevision: number;
  plan: HousePlan;
  thread: ResolvedThread;
  proposal: CommentProposal;
  event: CommentEvent;
  webhookDelivery: WebhookDelivery;
}>;

export const applyProposalOnDisk = async (
  paths: CommentsPaths,
  input: { threadId: string; proposalId?: string; expectedRevision: number },
  context: CommentContext = randomCommentContext(),
): Promise<ApplyProposalResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const applied = unwrap(
    applyProposalChange(
      plan,
      sidecar,
      {
        threadId: input.threadId,
        ...(input.proposalId !== undefined
          ? { proposalId: input.proposalId }
          : {}),
        expectedRevision: input.expectedRevision,
      },
      context,
    ),
  );
  try {
    await savePlanFile(paths.planPath, applied.plan);
  } catch (cause) {
    throw new CommentsError(
      "internal",
      `Cannot write plan at '${paths.planPath}': ${String(cause)}`,
      "Check filesystem permissions; no plan or sidecar changes were committed.",
      undefined,
      cause,
    );
  }
  try {
    await saveSidecarFile(paths.sidecarPath, applied.sidecar);
  } catch (cause) {
    throw new CommentsError(
      "internal",
      `Plan was updated to revision ${applied.plan.revision}, but the comments sidecar '${paths.sidecarPath}' could not be updated: ${String(cause)}`,
      `Recovery: the plan now has revision ${applied.plan.revision} and proposal '${applied.proposal.id}' is still recorded as approved in the sidecar. Do not re-apply the operations; fix the sidecar write path/permissions and update the proposal status to applied with appliedRevision ${applied.plan.revision}.`,
      undefined,
      cause,
    );
  }
  const webhookDelivery = await deliverEvent(
    paths,
    applied.sidecar,
    applied.event,
  );
  return {
    planRevision: applied.plan.revision,
    plan: applied.plan,
    thread: resolveThread(applied.plan, applied.thread),
    proposal: applied.proposal,
    event: applied.event,
    webhookDelivery,
  };
};

export type ThreadStatusResult = Readonly<{
  thread: ResolvedThread;
  idempotent: boolean;
  webhookDelivery: WebhookDelivery;
}>;

export const changeThreadStatusOnDisk = async (
  paths: CommentsPaths,
  input: ThreadStatusInput,
  context: CommentContext = randomCommentContext(),
): Promise<ThreadStatusResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const changed = unwrap(changeThreadStatus(plan, sidecar, input, context));
  if (!changed.idempotent) await saveSidecarOrThrow(paths, changed.sidecar);
  const webhookDelivery = await deliverEvent(
    paths,
    changed.sidecar,
    changed.event,
  );
  return {
    thread: resolveThread(plan, changed.thread),
    idempotent: changed.idempotent,
    webhookDelivery,
  };
};

export type ImportCommentsResult = Readonly<{
  summary: ImportSummary;
  threads: readonly ResolvedThread[];
  eventSeq: number;
  webhookDeliveries: readonly WebhookDelivery[];
}>;

export const importCommentsOnDisk = async (
  paths: CommentsPaths,
  inputFile: string,
  context: CommentContext = randomCommentContext(),
): Promise<ImportCommentsResult> => {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(inputFile, "utf8"));
  } catch (cause) {
    throw new CommentsError(
      "invalid_input",
      `Cannot read comment export '${inputFile}': ${String(cause)}`,
      "Pass a readable JSON file exported from the HTML viewer.",
      undefined,
      cause,
    );
  }
  const { plan, sidecar } = await loadBoth(paths);
  const imported = unwrap(importComments(plan, sidecar, raw, context));
  const attachments = unwrap(
    await AreaNoteAssets.attach(
      imported.sidecar,
      imported.areaDrawings,
      areaNoteAssetPorts(paths, plan),
    ),
  );
  await attachments.commitSidecar(() =>
    saveSidecarOrThrow(paths, attachments.sidecar),
  );
  const finalSidecar = attachments.sidecar;
  const webhookDeliveries: WebhookDelivery[] = [];
  for (const event of imported.events)
    webhookDeliveries.push(await deliverEvent(paths, finalSidecar, event));
  return {
    summary: imported.summary,
    threads: resolveThreads(plan, finalSidecar.threads),
    eventSeq: finalSidecar.eventSeq,
    webhookDeliveries,
  };
};

export type ContextCommentResult = Readonly<{
  threadId: string;
  levelId?: string;
  pngPath?: string;
  pngFile?: string;
  pngWidth?: number;
  pngHeight?: number;
  boundsCm?: Bounds;
  cropBoundsCm?: Bounds;
  elements: readonly ResolvedElement[];
  currentElements: readonly EntityHit[];
  messages: readonly CommentMessage[];
  thread: ResolvedThread;
  annotatedPngPath?: string;
  annotatedPngFile?: string;
}>;

const selectedBoundsForContext = (
  plan: HousePlan,
  target: Exclude<ResolvedThread["target"], { kind: "plan" }>,
  threadId: string,
): Bounds => {
  if (target.kind === "area") return target.boundsCm;
  const bounds = entityBounds(
    plan,
    target.levelId,
    target.element.kind,
    target.element.id,
  );
  if (Option.isSome(bounds)) return bounds.value;
  const resolvedStorey = resolvePlan(plan).storeys.find(
    (storey) => storey.levelId === target.levelId,
  );
  if (!resolvedStorey || resolvedStorey.bounds.width <= 0)
    throw new CommentsError(
      "invalid_input",
      `Thread '${threadId}' targets an orphaned element and its level has no bounds to crop`,
      "Use `comments list` to inspect the thread, or create a new comment on the current plan.",
    );
  return resolvedStorey.bounds;
};

export const contextCommentOnDisk = async (
  paths: CommentsPaths,
  input: { threadId: string; width?: number; noRender?: boolean },
): Promise<ContextCommentResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const thread = sidecar.threads.find(
    (candidate) => candidate.id === input.threadId,
  );
  if (!thread)
    throw new CommentsError(
      "not_found",
      `Unknown comment thread '${input.threadId}'`,
      "Run `house-plan comments list` to inspect existing thread IDs.",
    );
  const resolved = resolveThread(plan, thread);
  const target = resolved.target;
  const annotatedAttachment = Option.flatMap(
    Option.fromNullable(
      resolved.messages.find((message) => message.attachment !== undefined),
    ),
    (message) => Option.fromNullable(message.attachment),
  );
  const annotated = Option.match(annotatedAttachment, {
    onNone: () => ({}),
    onSome: (attachment) => ({
      annotatedPngFile: attachment,
      annotatedPngPath: unwrap(commentAssetPath(paths, attachment)),
    }),
  });
  const context = {
    threadId: resolved.id,
    elements:
      target.kind === "plan"
        ? []
        : target.kind === "area"
          ? target.elements
          : [target.element],
    currentElements: target.kind === "area" ? target.currentElements : [],
    messages: resolved.messages,
    thread: resolved,
    ...annotated,
  };
  if (input.noRender) {
    if (target.kind === "plan") return context;
    const bounds =
      target.kind === "area"
        ? Option.some(target.boundsCm)
        : entityBounds(
            plan,
            target.levelId,
            target.element.kind,
            target.element.id,
          );
    return {
      ...context,
      levelId: target.levelId,
      ...(Option.isSome(bounds) ? { boundsCm: bounds.value } : {}),
    };
  }
  if (target.kind === "plan")
    throw new CommentsError(
      "invalid_input",
      `Thread '${input.threadId}' is plan-wide and has no spatial crop`,
      "Use `house-plan comments list` to read the plan-wide thread and its messages.",
    );
  const selected = selectedBoundsForContext(plan, target, input.threadId);
  const levelExists = plan.levels.some((level) => level.id === target.levelId);
  if (!levelExists)
    throw new CommentsError(
      "not_found",
      `Level id '${target.levelId}' no longer exists in the plan`,
      "The thread target is orphaned; inspect `comments list` and create a new comment if needed.",
    );
  let crop: Awaited<ReturnType<typeof renderCropPng>>;
  try {
    crop = await renderCropPng(plan, target.levelId, selected, {
      width: input.width ?? defaultCropWidth,
    });
  } catch (cause) {
    throw new CommentsError(
      "internal",
      `Cannot render context crop PNG: ${String(cause)}`,
      "Check that the plan validates and the comments assets directory is writable.",
      undefined,
      cause,
    );
  }
  const filename = assetFilenameFor("context", input.threadId);
  const pngPath = await writeCommentAsset(paths, filename, crop.bytes);
  return {
    ...context,
    levelId: target.levelId,
    pngPath,
    pngFile: filename,
    pngWidth: crop.width,
    pngHeight: crop.height,
    boundsCm: selected,
    cropBoundsCm: crop.cropBoundsCm,
  };
};

export type WebhookSetResult = Readonly<{
  webhook: NonNullable<CommentSidecar["webhook"]>;
  planRevision: number;
}>;

export const setWebhookOnDisk = async (
  paths: CommentsPaths,
  input: { url: string; allowRemote: boolean },
): Promise<WebhookSetResult> => {
  const { plan, sidecar } = await loadBoth(paths);
  const configured = unwrap(
    configureWebhook(sidecar, input.url, input.allowRemote),
  );
  await saveSidecarOrThrow(paths, {
    ...configured.sidecar,
    planRevision: plan.revision,
  });
  return { webhook: configured.webhook, planRevision: plan.revision };
};

export const showWebhookOnDisk = async (
  paths: CommentsPaths,
): Promise<
  Readonly<{ webhook: CommentSidecar["webhook"] | null; planRevision: number }>
> => {
  const { plan, sidecar } = await loadBoth(paths);
  return { webhook: sidecar.webhook ?? null, planRevision: plan.revision };
};

export const clearWebhookOnDisk = async (
  paths: CommentsPaths,
): Promise<Readonly<{ webhook: null; planRevision: number }>> => {
  const { plan, sidecar } = await loadBoth(paths);
  await saveSidecarOrThrow(paths, {
    ...clearWebhook(sidecar),
    planRevision: plan.revision,
  });
  return { webhook: null, planRevision: plan.revision };
};

export type RenderHtmlOnDiskInput = Readonly<{
  planPath: string;
  commentsFlag?: string;
  levelName?: string;
  style: RenderStyle;
  areaMode?: AreaMode;
  outPath?: string | undefined;
  allowInvalid: boolean;
  overwrite: boolean;
}>;

export type RenderHtmlOnDiskResult = Readonly<{
  rendered: RenderHtmlResult;
  planRevision: number;
  diagnostics?: readonly Diagnostic[];
}>;

const loadSidecarForRender = async (
  sidecarPath: string,
): Promise<CommentSidecar> => {
  try {
    return await loadSidecarFile(sidecarPath);
  } catch (cause) {
    throw new CommentsError(
      "invalid_input",
      cause instanceof Error ? cause.message : String(cause),
      "Fix or remove the malformed comments sidecar file, then retry.",
      undefined,
      cause,
    );
  }
};

const renderPlanValidationErrors = (plan: HousePlan): readonly Diagnostic[] =>
  validate(plan);

const assetsBaseFor = (outPath: string, assetsDir: string): string => {
  const relativeAssets = relative(dirname(resolve(outPath)), assetsDir)
    .split(sep)
    .join("/");
  return relativeAssets.length === 0 ? "./" : `${relativeAssets}/`;
};

export const renderHtmlOnDisk = async (
  input: RenderHtmlOnDiskInput,
): Promise<RenderHtmlOnDiskResult> => {
  if (input.outPath === undefined)
    throw new CommentsError(
      "invalid_input",
      "render --format html requires --out FILE",
      "Pass --out FILE (and optional --level LEVEL for a single storey).",
    );
  const outPath = input.outPath;
  const paths = commentsPathsFor(input.planPath, input.commentsFlag);
  const plan = unwrap(await loadPlanFile(paths.planPath));
  if (plan.levels.length === 0)
    throw new CommentsError(
      "invalid_input",
      "Plan has no levels to render as HTML",
      "Add a level with an operations document first.",
    );
  const allDiagnostics = renderPlanValidationErrors(plan);
  if (
    !input.allowInvalid &&
    allDiagnostics.some((diagnostic) => diagnostic.severity === "error")
  )
    throw new CommentsError(
      "invalid_input",
      "Plan has validation errors",
      "Fix diagnostics and retry, or pass --allow-invalid for a draft HTML view.",
      allDiagnostics,
    );
  const diagnostics = input.allowInvalid ? allDiagnostics : undefined;
  const sidecar = await loadSidecarForRender(paths.sidecarPath);
  const rendered = await renderHtmlToFile({
    plan,
    sidecar,
    ...(input.levelName !== undefined ? { levelName: input.levelName } : {}),
    style: input.style,
    areaMode: input.areaMode ?? "axis",
    served: false,
    assetsBase: assetsBaseFor(outPath, paths.assetsDir),
    outPath,
    sidecarPath: paths.sidecarPath,
    protectedInputs: [paths.planPath, paths.sidecarPath],
    overwrite: input.overwrite,
  });
  return {
    rendered,
    planRevision: plan.revision,
    ...(diagnostics !== undefined ? { diagnostics } : {}),
  };
};
