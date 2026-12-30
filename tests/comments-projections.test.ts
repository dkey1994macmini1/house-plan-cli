import { describe, expect, it } from "vitest";
import {
  type CommentMessage,
  type CommentProposal,
  formatCommentMessage,
  formatCommentThread,
  formatListedThread,
  type ResolvedThread,
  summarizeDrawing,
  summarizeProposal,
  summarizeThread,
} from "../src/modules/comments/index.js";
import { MessageIdSchema } from "../src/modules/comments/schema.js";
import { proposalId, threadId } from "./comments-fixture.js";

const drawing = {
  strokes: [
    {
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    },
    { points: [{ x: 20, y: 20 }] },
  ],
} as const;

const message: CommentMessage = {
  id: MessageIdSchema.make("message-1"),
  author: "agent",
  createdAt: "2026-01-01T00:00:00.000Z",
  text: "Please widen the door",
  drawing,
};

const proposal: CommentProposal = {
  id: proposalId("proposal-1"),
  status: "pending",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:05:00.000Z",
  baseRevision: 3,
  message: "Widen the door",
  operations: [],
  previewPaths: ["preview-1.png"],
};

const thread: ResolvedThread = {
  id: threadId("thread-1"),
  status: "waiting_approval",
  target: { kind: "plan" },
  messages: [message],
  proposals: [proposal],
  planRevision: 3,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:05:00.000Z",
};

describe("comment view projections", () => {
  it("summarizes drawing strokes and point totals", () => {
    expect(summarizeDrawing(drawing)).toEqual({
      strokeCount: 2,
      pointCount: 3,
    });
  });

  it("replaces drawing geometry with its summary unless strokes are requested", () => {
    expect(formatCommentMessage(message, true)).toBe(message);
    expect(formatCommentMessage(message, false)).toEqual({
      ...message,
      drawing: { strokeCount: 2, pointCount: 3 },
    });
  });

  it("keeps messages without drawings untouched", () => {
    const { drawing: _drawing, ...withoutDrawing } = message;
    const plain: CommentMessage = withoutDrawing;
    expect(formatCommentMessage(plain, false)).toEqual(plain);
  });

  it("formats every message in a thread", () => {
    expect(
      formatCommentThread({ ...thread, messages: [message] }, false),
    ).toMatchObject({
      id: "thread-1",
      messages: [
        { id: "message-1", drawing: { strokeCount: 2, pointCount: 3 } },
      ],
    });
  });

  it("formats a listed thread view only when it carries a messages array", () => {
    expect(formatListedThread(thread, true)).toBe(thread);
    expect(formatListedThread(thread, false)).toMatchObject({
      id: "thread-1",
      messages: [
        { id: "message-1", drawing: { strokeCount: 2, pointCount: 3 } },
      ],
    });
    const projected = { id: "thread-1", status: "open" };
    expect(formatListedThread(projected, false)).toBe(projected);
  });

  it("summarizes a resolved thread", () => {
    expect(summarizeThread(thread)).toEqual({
      id: "thread-1",
      status: "waiting_approval",
      planRevision: 3,
      messageCount: 1,
      proposalCount: 1,
      updatedAt: "2026-01-01T00:05:00.000Z",
    });
  });

  it("summarizes a proposal and includes appliedRevision only when set", () => {
    expect(summarizeProposal(proposal)).toEqual({
      id: "proposal-1",
      status: "pending",
      baseRevision: 3,
      message: "Widen the door",
      operationCount: 0,
      previewPaths: ["preview-1.png"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:05:00.000Z",
    });
    expect(
      summarizeProposal({ ...proposal, status: "applied", appliedRevision: 4 }),
    ).toMatchObject({ status: "applied", appliedRevision: 4 });
  });
});
