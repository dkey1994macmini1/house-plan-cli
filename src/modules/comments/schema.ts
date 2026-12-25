import * as Either from "effect/Either";
import * as Schema from "effect/Schema";
import { OperationSchema } from "../plan/index.js";

const GridCentimetre = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isFinite(value) && Number.isInteger(value * 10)
      ? undefined
      : "must be a finite centimetre with at most one decimal place",
  ),
);

const PreviewFilenameSchema = Schema.String.pipe(
  Schema.pattern(/^[A-Za-z0-9._-]+\.png$/u),
);

const BoundsSchema = Schema.Struct({
  x: GridCentimetre,
  y: GridCentimetre,
  width: GridCentimetre.pipe(Schema.greaterThan(0)),
  height: GridCentimetre.pipe(Schema.greaterThan(0)),
});

export const ThreadIdSchema = Schema.String.pipe(
  Schema.minLength(1),
  Schema.brand("CommentThreadId"),
);
export type ThreadId = typeof ThreadIdSchema.Type;

export const ProposalIdSchema = Schema.String.pipe(
  Schema.minLength(1),
  Schema.brand("CommentProposalId"),
);
export type ProposalId = typeof ProposalIdSchema.Type;

export const MessageIdSchema = Schema.String.pipe(
  Schema.minLength(1),
  Schema.brand("CommentMessageId"),
);
export type MessageId = typeof MessageIdSchema.Type;

export const CommentEntityKindSchema = Schema.Literal(
  "room",
  "wall",
  "opening",
  "object",
  "stair",
  "void",
  "site",
);
export type CommentEntityKind = Schema.Schema.Type<
  typeof CommentEntityKindSchema
>;

export const TargetElementSchema = Schema.Struct({
  kind: CommentEntityKindSchema,
  id: Schema.String.pipe(Schema.minLength(1)),
  lastSeenName: Schema.String,
});
export interface TargetElement
  extends Schema.Schema.Type<typeof TargetElementSchema> {}

export const PlanCommentTargetSchema = Schema.Struct({
  kind: Schema.Literal("plan"),
});
export type PlanCommentTarget = typeof PlanCommentTargetSchema.Type;

export const CommentTargetSchema = Schema.Union(
  PlanCommentTargetSchema,
  Schema.Struct({
    kind: Schema.Literal("element"),
    levelId: Schema.String.pipe(Schema.minLength(1)),
    element: TargetElementSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("area"),
    levelId: Schema.String.pipe(Schema.minLength(1)),
    boundsCm: BoundsSchema,
    elements: Schema.Array(TargetElementSchema),
  }),
);
export type CommentTarget = Schema.Schema.Type<typeof CommentTargetSchema>;

export const CommentAuthorSchema = Schema.Literal("owner", "agent");
export type CommentAuthor = Schema.Schema.Type<typeof CommentAuthorSchema>;

export const ThreadStatusSchema = Schema.Literal(
  "open",
  "waiting_approval",
  "resolved",
);
export type ThreadStatus = Schema.Schema.Type<typeof ThreadStatusSchema>;

export const ProposalStatusSchema = Schema.Literal(
  "pending",
  "approved",
  "rejected",
  "superseded",
  "applied",
);
export type ProposalStatus = Schema.Schema.Type<typeof ProposalStatusSchema>;

export const commentEventTypes = [
  "thread.created",
  "thread.replied",
  "thread.resolved",
  "thread.reopened",
  "proposal.created",
  "proposal.approved",
  "proposal.rejected",
  "proposal.applied",
] as const;

export const CommentEventTypeSchema = Schema.Literal(...commentEventTypes);
export type CommentEventType = Schema.Schema.Type<
  typeof CommentEventTypeSchema
>;

export const CommentMessageSchema = Schema.Struct({
  id: MessageIdSchema,
  author: CommentAuthorSchema,
  createdAt: Schema.String,
  text: Schema.String,
  proposalId: Schema.optionalWith(ProposalIdSchema, { exact: true }),
});
export interface CommentMessage
  extends Schema.Schema.Type<typeof CommentMessageSchema> {}

export const CommentProposalSchema = Schema.Struct({
  id: ProposalIdSchema,
  status: ProposalStatusSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  baseRevision: Schema.Number,
  message: Schema.String,
  operations: Schema.Array(OperationSchema),
  previewPaths: Schema.Array(PreviewFilenameSchema),
  appliedRevision: Schema.optionalWith(Schema.Number, { exact: true }),
});
export interface CommentProposal
  extends Schema.Schema.Type<typeof CommentProposalSchema> {}

export const CommentThreadSchema = Schema.Struct({
  id: ThreadIdSchema,
  status: ThreadStatusSchema,
  target: CommentTargetSchema,
  messages: Schema.Array(CommentMessageSchema),
  proposals: Schema.Array(CommentProposalSchema),
  planRevision: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export interface CommentThread
  extends Schema.Schema.Type<typeof CommentThreadSchema> {}

export const CommentEventSchema = Schema.Struct({
  seq: Schema.Number,
  type: CommentEventTypeSchema,
  threadId: ThreadIdSchema,
  createdAt: Schema.String,
  planRevision: Schema.Number,
  proposalId: Schema.optionalWith(ProposalIdSchema, { exact: true }),
  messageId: Schema.optionalWith(MessageIdSchema, { exact: true }),
  actor: Schema.optionalWith(CommentAuthorSchema, { exact: true }),
});
export interface CommentEvent
  extends Schema.Schema.Type<typeof CommentEventSchema> {}

export const WebhookConfigSchema = Schema.Struct({
  url: Schema.String.pipe(Schema.minLength(1)),
  allowRemote: Schema.Boolean,
});
export interface WebhookConfig
  extends Schema.Schema.Type<typeof WebhookConfigSchema> {}

export const CommentSidecarSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  planRevision: Schema.Number,
  eventSeq: Schema.Number,
  threads: Schema.Array(CommentThreadSchema),
  events: Schema.Array(CommentEventSchema),
  webhook: Schema.optionalWith(WebhookConfigSchema, { exact: true }),
});
export interface CommentSidecar
  extends Schema.Schema.Type<typeof CommentSidecarSchema> {}

const decodeSidecar = Schema.decodeUnknownEither(CommentSidecarSchema);
const decodeThreadArray = Schema.decodeUnknownEither(
  Schema.Array(CommentThreadSchema),
);

const errorText = (error: unknown): string => String(error);

export const decodeCommentSidecar = (
  input: unknown,
): Either.Either<CommentSidecar, string> => {
  const decoded = decodeSidecar(input);
  return Either.isLeft(decoded)
    ? Either.left(errorText(decoded.left))
    : Either.right(decoded.right);
};

/**
 * Accepts the browser export shape (`{ schemaVersion, threads }`), a bare
 * thread array, or a full sidecar document. Threads carry their own targets
 * and messages; merge semantics live in the domain aggregate.
 */
export const decodeImportedThreads = (
  input: unknown,
): Either.Either<readonly CommentThread[], string> => {
  const candidate = Array.isArray(input)
    ? input
    : typeof input === "object" &&
        input !== null &&
        Array.isArray((input as { threads?: unknown }).threads)
      ? (input as { threads: unknown[] }).threads
      : undefined;
  if (candidate === undefined)
    return Either.left(
      "Import document must be a comment export with a threads array (or a bare array of threads).",
    );
  const decoded = decodeThreadArray(candidate);
  return Either.isLeft(decoded)
    ? Either.left(errorText(decoded.left))
    : Either.right(decoded.right);
};
