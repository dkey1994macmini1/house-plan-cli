import type {
  CommentMessage,
  CommentProposal,
  ResolvedThread,
} from "./model.js";
import type { AreaDrawingPayload } from "./schema.js";
import type { ListedThreadView } from "./service.js";

export type DrawingSummary = Readonly<{
  strokeCount: number;
  pointCount: number;
}>;

export const summarizeDrawing = (
  drawing: AreaDrawingPayload,
): DrawingSummary => ({
  strokeCount: drawing.strokes.length,
  pointCount: drawing.strokes.reduce(
    (total, stroke) => total + stroke.points.length,
    0,
  ),
});

export const formatCommentMessage = <T extends CommentMessage>(
  message: T,
  includeStrokes: boolean,
) => {
  if (includeStrokes || message.drawing === undefined) return message;
  return {
    ...message,
    drawing: summarizeDrawing(message.drawing),
  };
};

export const formatCommentThread = <
  T extends Readonly<{ messages: readonly CommentMessage[] }>,
>(
  thread: T,
  includeStrokes: boolean,
) => ({
  ...thread,
  messages: thread.messages.map((message) =>
    formatCommentMessage(message, includeStrokes),
  ),
});

export const formatListedThread = (
  thread: ListedThreadView,
  includeStrokes: boolean,
): unknown => {
  if (includeStrokes) return thread;
  const candidate = thread as Readonly<{
    messages?: readonly CommentMessage[];
  }>;
  if (!Array.isArray(candidate.messages)) return thread;
  return {
    ...thread,
    messages: candidate.messages.map((message) =>
      formatCommentMessage(message, false),
    ),
  };
};

export const summarizeThread = (thread: ResolvedThread) => ({
  id: thread.id,
  status: thread.status,
  planRevision: thread.planRevision,
  messageCount: thread.messages.length,
  proposalCount: thread.proposals.length,
  updatedAt: thread.updatedAt,
});

export const summarizeProposal = (proposal: CommentProposal) => ({
  id: proposal.id,
  status: proposal.status,
  baseRevision: proposal.baseRevision,
  ...(proposal.appliedRevision !== undefined
    ? { appliedRevision: proposal.appliedRevision }
    : {}),
  message: proposal.message,
  operationCount: proposal.operations.length,
  previewPaths: proposal.previewPaths,
  createdAt: proposal.createdAt,
  updatedAt: proposal.updatedAt,
});
