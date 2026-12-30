import * as Either from "effect/Either";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { OperationSchema } from "../plan/index.js";
import {
  maxAreaDrawingPoints,
  maxAreaDrawingStrokes,
} from "../viewer/index.js";

export { maxAreaDrawingPoints, maxAreaDrawingStrokes };

const GridCentimetre = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isFinite(value) && Number.isInteger(value * 10)
      ? undefined
      : "must be a finite centimetre with at most one decimal place",
  ),
);

export const attachmentFilenamePattern = /^[A-Za-z0-9._-]+\.png$/u;

export const isAttachmentFilename = (value: string): boolean =>
  attachmentFilenamePattern.test(value);

const PreviewFilenameSchema = Schema.String.pipe(
  Schema.pattern(attachmentFilenamePattern),
);

const FiniteDrawingCoordinate = Schema.Number.pipe(
  Schema.filter((value) =>
    Number.isFinite(value) ? undefined : "must be a finite number",
  ),
);

export const DrawingPointSchema = Schema.Struct({
  x: FiniteDrawingCoordinate,
  y: FiniteDrawingCoordinate,
});
export interface DrawingPoint
  extends Schema.Schema.Type<typeof DrawingPointSchema> {}

export const DrawingStrokeSchema = Schema.Struct({
  points: Schema.Array(DrawingPointSchema).pipe(Schema.minItems(1)),
});
export interface DrawingStroke
  extends Schema.Schema.Type<typeof DrawingStrokeSchema> {}

const areaDrawingLimitProblem = (
  drawing: Readonly<{
    strokes: readonly Readonly<{ points: readonly unknown[] }>[];
  }>,
): Option.Option<string> => {
  if (drawing.strokes.length > maxAreaDrawingStrokes)
    return Option.some(`must contain at most ${maxAreaDrawingStrokes} strokes`);
  const points = drawing.strokes.reduce(
    (total, stroke) => total + stroke.points.length,
    0,
  );
  if (points > maxAreaDrawingPoints)
    return Option.some(`must contain at most ${maxAreaDrawingPoints} points`);
  return Option.none();
};

export const AreaDrawingSchema = Schema.Struct({
  strokes: Schema.Array(DrawingStrokeSchema),
}).pipe(
  Schema.filter((drawing) =>
    Option.getOrUndefined(areaDrawingLimitProblem(drawing)),
  ),
);
export interface AreaDrawingPayload
  extends Schema.Schema.Type<typeof AreaDrawingSchema> {}

const errorText = (error: unknown): string => String(error);

const decodeAreaDrawingEither = Schema.decodeUnknownEither(AreaDrawingSchema);
export const decodeAreaDrawing = (
  input: unknown,
): Either.Either<AreaDrawingPayload, string> => {
  const decoded = decodeAreaDrawingEither(input);
  return Either.isLeft(decoded)
    ? Either.left(errorText(decoded.left))
    : Either.right(decoded.right);
};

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
  attachment: Schema.optionalWith(PreviewFilenameSchema, { exact: true }),
  drawing: Schema.optionalWith(AreaDrawingSchema, { exact: true }),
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
