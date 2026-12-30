import * as Either from "effect/Either";
import type { Bounds, Diagnostic } from "../plan/index.js";
import {
  type CommentEntityKind,
  type CommentSidecar,
  type CommentThread,
  type MessageId,
  MessageIdSchema,
  type PlanCommentTarget,
  type ProposalId,
  ProposalIdSchema,
  type TargetElement,
  type ThreadId,
  ThreadIdSchema,
} from "./schema.js";

export type {
  CommentAuthor,
  CommentEntityKind,
  CommentEvent,
  CommentEventType,
  CommentMessage,
  CommentProposal,
  CommentSidecar,
  CommentTarget,
  CommentThread,
  MessageId,
  ProposalId,
  TargetElement,
  ThreadId,
  ThreadStatus,
  WebhookConfig,
} from "./schema.js";

export const eventRingCapacity = 500;

/**
 * Consumer-owned project identity and filesystem paths. Declared locally with
 * the same shape as the projects registry entries so comments never imports
 * the projects module.
 */
export type ProjectIdentity = Readonly<{
  slug: string;
  name: string;
  agentLabel: string;
  agentInstructions?: string;
}>;

export type ProjectPathSet = Readonly<{
  planPath: string;
  sidecarPath: string;
  assetsDir: string;
  versionsDir: string;
}>;

/** Safe filename segment shared by generated comment asset names. */
export const assetFilenameSegment = (value: string): string => {
  const safe = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  return safe.length > 0 ? safe : "item";
};

export const emptySidecar = (planRevision = 0): CommentSidecar => ({
  schemaVersion: 1,
  planRevision,
  eventSeq: 0,
  threads: [],
  events: [],
});

export type EntityHit = Readonly<{
  kind: CommentEntityKind;
  id: string;
  name: string;
  bounds: Bounds;
}>;

export type ResolvedElement = TargetElement &
  Readonly<{ currentName: string | null; orphaned: boolean }>;

export type ResolvedTarget =
  | PlanCommentTarget
  | Readonly<{
      kind: "element";
      levelId: string;
      element: ResolvedElement;
    }>
  | Readonly<{
      kind: "area";
      levelId: string;
      boundsCm: Bounds;
      elements: readonly ResolvedElement[];
      currentElements: readonly EntityHit[];
    }>;

export type ResolvedThread = Omit<CommentThread, "target"> &
  Readonly<{ target: ResolvedTarget }>;

export type CommentsErrorType =
  | "invalid_input"
  | "revision_conflict"
  | "not_found"
  | "internal";

export class CommentsError extends Error {
  constructor(
    readonly type: CommentsErrorType,
    message: string,
    readonly hint: string,
    readonly diagnostics?: readonly Diagnostic[],
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CommentsError";
  }
}

export type CommentsResult<T> = Either.Either<T, CommentsError>;

export const commentSuccess = <T>(value: T): CommentsResult<T> =>
  Either.right(value);

export const commentFailure = <T = never>(
  type: CommentsErrorType,
  message: string,
  hint: string,
  diagnostics?: readonly Diagnostic[],
  cause?: unknown,
): CommentsResult<T> =>
  Either.left(new CommentsError(type, message, hint, diagnostics, cause));

/** Injectable time and identity so domain tests stay deterministic. */
export type CommentContext = Readonly<{
  now: () => string;
  newThreadId: () => ThreadId;
  newProposalId: () => ProposalId;
  newMessageId: () => MessageId;
}>;

export const randomCommentContext = (): CommentContext => ({
  now: () => new Date().toISOString(),
  newThreadId: () => ThreadIdSchema.make(crypto.randomUUID()),
  newProposalId: () => ProposalIdSchema.make(crypto.randomUUID()),
  newMessageId: () => MessageIdSchema.make(crypto.randomUUID()),
});
