import * as Either from "effect/Either";
import * as Option from "effect/Option";
import {
  apply,
  type Bounds,
  decodeOperations,
  type Failure,
  type HousePlan,
  isGridCentimetre,
  type Operation,
  validateOpeningVariants,
} from "../plan/index.js";
import { type AreaDrawing, areaDrawingForBounds } from "./area-drawing.js";
import type { AreaNoteAssetRequest } from "./area-note-assets.js";
import {
  type CommentAuthor,
  type CommentContext,
  type CommentEvent,
  type CommentEventType,
  type CommentMessage,
  type CommentProposal,
  type CommentSidecar,
  CommentsError,
  type CommentsResult,
  type CommentTarget,
  type CommentThread,
  commentFailure,
  commentSuccess,
  eventRingCapacity,
  type ProposalId,
  type TargetElement,
  type ThreadId,
  type ThreadStatus,
} from "./model.js";
import {
  type AreaDrawingPayload,
  decodeImportedThreads,
  isAttachmentFilename,
  type PlanCommentTarget,
  ProposalIdSchema,
  ThreadIdSchema,
} from "./schema.js";
import { collectStoreyEntities, entitiesIntersecting } from "./targeting.js";
import {
  transitionProposalLocally,
  transitionThreadStatusLocally,
} from "./transitions.js";

const mapApplyFailure = <T>(failure: Failure): CommentsResult<T> => {
  const type = failure.error.type;
  const diagnostics = failure.error.diagnostics;
  return commentFailure(
    type,
    failure.error.message,
    failure.error.hint,
    diagnostics,
  );
};

const hasNonEmptyText = (text: string): boolean => text.trim().length > 0;

type AreaCommentTarget = Extract<CommentTarget, { kind: "area" }>;

class AreaNoteMedia {
  private constructor(
    readonly drawing: Option.Option<AreaDrawing>,
    readonly attachment: Option.Option<string>,
  ) {}

  static empty(): AreaNoteMedia {
    return new AreaNoteMedia(Option.none(), Option.none());
  }

  static forAreaNote(
    target: CommentTarget,
    input: Readonly<{
      drawing?: AreaDrawingPayload;
    }>,
    subject = "Area drawing",
  ): CommentsResult<AreaNoteMedia> {
    return AreaNoteMedia.validated(
      target,
      Option.fromNullable(input.drawing),
      Option.none(),
      subject,
    );
  }

  static forAttachment(
    target: CommentTarget,
    attachment: string,
  ): CommentsResult<AreaNoteMedia> {
    return AreaNoteMedia.validated(
      target,
      Option.none(),
      Option.some(attachment),
      "Area attachment",
    );
  }

  /**
   * Imported messages never trust a client-supplied attachment: only the
   * drawing is validated, and the server-derived attachment is applied after
   * rasterization. Media on a non-area target is still rejected.
   */
  static forImportedMessage(
    target: CommentTarget,
    message: CommentMessage,
    subject: string,
  ): CommentsResult<AreaNoteMedia> {
    const hasClientMedia =
      message.drawing !== undefined || message.attachment !== undefined;
    if (target.kind !== "area" && hasClientMedia)
      return Either.left(AreaNoteMedia.nonAreaFailure());
    return AreaNoteMedia.validated(
      target,
      Option.fromNullable(message.drawing),
      Option.none(),
      subject,
    );
  }

  get needsRasterization(): boolean {
    return Option.isSome(this.drawing) && Option.isNone(this.attachment);
  }

  messageFields(): Pick<CommentMessage, "drawing" | "attachment"> {
    return {
      ...(Option.isSome(this.drawing)
        ? { drawing: this.drawing.value.toPayload() }
        : {}),
      ...(Option.isSome(this.attachment)
        ? { attachment: this.attachment.value }
        : {}),
    };
  }

  /** Normalized imported message: client-supplied attachment is never trusted. */
  importedMessage(message: CommentMessage): CommentMessage {
    const {
      attachment: _clientAttachment,
      drawing: _clientDrawing,
      ...retained
    } = message;
    return { ...retained, ...this.messageFields() };
  }

  private static validated(
    target: CommentTarget,
    drawing: Option.Option<AreaDrawingPayload>,
    attachment: Option.Option<string>,
    subject: string,
  ): CommentsResult<AreaNoteMedia> {
    if (Option.isNone(drawing) && Option.isNone(attachment))
      return commentSuccess(AreaNoteMedia.empty());
    const areaTarget = AreaNoteMedia.areaTarget(target);
    if (Either.isLeft(areaTarget)) return Either.left(areaTarget.left);
    if (Option.isSome(attachment) && !isAttachmentFilename(attachment.value))
      return Either.left(
        AreaNoteMedia.invalidAttachmentFailure(attachment.value),
      );
    const validatedDrawing: CommentsResult<Option.Option<AreaDrawing>> =
      Option.isNone(drawing)
        ? commentSuccess(Option.none())
        : Either.map(
            areaDrawingForBounds(
              drawing.value,
              areaTarget.right.boundsCm,
              subject,
            ),
            (value) => Option.some(value),
          );
    if (Either.isLeft(validatedDrawing))
      return Either.left(validatedDrawing.left);
    return commentSuccess(
      new AreaNoteMedia(validatedDrawing.right, attachment),
    );
  }

  private static areaTarget(
    target: CommentTarget,
  ): CommentsResult<AreaCommentTarget> {
    return target.kind === "area"
      ? commentSuccess(target)
      : Either.left(AreaNoteMedia.nonAreaFailure());
  }

  private static nonAreaFailure(): CommentsError {
    return new CommentsError(
      "invalid_input",
      "Drawings and attachments are only supported on area notes",
      "Select an area on the plan before adding a drawing or image attachment, or export area notes from the HTML viewer.",
    );
  }

  private static invalidAttachmentFailure(attachment: string): CommentsError {
    return new CommentsError(
      "invalid_input",
      `Attachment '${attachment}' is not an allowlisted PNG filename`,
      "Attachment names may only contain letters, digits, dots, underscores and hyphens and end in .png.",
    );
  }
}

const parseThreadId = (raw: string): CommentsResult<ThreadId> =>
  raw.length > 0
    ? commentSuccess(ThreadIdSchema.make(raw))
    : commentFailure(
        "invalid_input",
        "Thread id must not be empty",
        "Run `house-plan comments list` to inspect existing thread IDs.",
      );

const parseProposalIdOption = (
  raw: string | undefined,
): CommentsResult<Option.Option<ProposalId>> =>
  raw === undefined
    ? commentSuccess(Option.none())
    : raw.length > 0
      ? commentSuccess(Option.some(ProposalIdSchema.make(raw)))
      : commentFailure(
          "invalid_input",
          "Proposal id must not be empty",
          "Run `house-plan comments list` to inspect thread proposals.",
        );

export type CreateThreadTargetInput =
  | PlanCommentTarget
  | Readonly<{
      kind: "element";
      levelId: string;
      elementKind: TargetElement["kind"];
      elementId: string;
    }>
  | Readonly<{
      kind: "area";
      levelId: string;
      boundsCm: Bounds;
    }>;

export type CreateThreadInput = Readonly<{
  target: CreateThreadTargetInput;
  text: string;
  author?: CommentAuthor;
  drawing?: AreaDrawingPayload;
}>;

export type ReplyInput = Readonly<{
  threadId: string;
  author?: CommentAuthor;
  text: string;
}>;

export type ProposeInput = Readonly<{
  threadId: string;
  rawOperations: unknown;
  expectedRevision: number;
  message: string;
}>;

export type DecisionInput = Readonly<{
  threadId: string;
  proposalId?: string;
  decision: "approve" | "reject";
  expectedRevision?: number;
  actor?: CommentAuthor;
}>;

export type ApplyProposalInput = Readonly<{
  threadId: string;
  proposalId?: string;
  expectedRevision: number;
}>;

export type ThreadStatusInput = Readonly<{
  threadId: string;
  action: "resolve" | "reopen";
  actor?: CommentAuthor;
}>;

export type ImportSummary = Readonly<{
  threadsAdded: number;
  threadsMerged: number;
  messagesAdded: number;
  proposalsAdded: number;
}>;

export type PendingOrApprovedProposal = Readonly<{
  threadId: ThreadId;
  proposalId: ProposalId;
  status: "pending" | "approved";
}>;

/** Proposals that block destructive plan operations. */
export const pendingOrApprovedProposals = (
  sidecar: CommentSidecar,
): readonly PendingOrApprovedProposal[] =>
  sidecar.threads.flatMap((thread) =>
    thread.proposals.flatMap((proposal) => {
      const entity = new CommentProposalEntity(proposal);
      if (!entity.isAwaitingDecision()) return [];
      return [
        {
          threadId: thread.id,
          proposalId: proposal.id,
          status: proposal.status === "approved" ? "approved" : "pending",
        },
      ];
    }),
  );

type RecordedEvent = Readonly<{
  sidecar: CommentSidecar;
  event: CommentEvent;
}>;

type ImportedMergeOutcome = Readonly<{
  sidecar: CommentsSidecarDocument;
  changed: boolean;
  thread: CommentThread;
  newMessages: readonly CommentMessage[];
  newProposals: readonly CommentProposal[];
  changedProposals: readonly CommentProposal[];
  statusEvent?: "thread.resolved" | "thread.reopened";
}>;

type ImportedAreaNoteMessage = Readonly<{
  message: CommentMessage;
  media: AreaNoteMedia;
}>;

export const maxImportedAreaNoteRenders = 100;

class CommentProposalEntity {
  constructor(readonly value: CommentProposal) {}

  get id(): ProposalId {
    return this.value.id;
  }

  get status(): CommentProposal["status"] {
    return this.value.status;
  }

  withPreviews(previewPaths: readonly string[]): CommentProposalEntity {
    return new CommentProposalEntity({ ...this.value, previewPaths });
  }

  approve(now: string): CommentProposalEntity {
    return this.withStatus("approved", now);
  }

  reject(now: string): CommentProposalEntity {
    return this.withStatus("rejected", now);
  }

  supersede(now: string): CommentProposalEntity {
    return this.withStatus("superseded", now);
  }

  apply(now: string, appliedRevision: number): CommentProposalEntity {
    return new CommentProposalEntity({
      ...this.value,
      status: "applied",
      appliedRevision,
      updatedAt: now,
    });
  }

  isAwaitingDecision(): boolean {
    return this.status === "pending" || this.status === "approved";
  }

  approvalTransition(
    planRevision: number,
    expectedRevision: Option.Option<number>,
    now: string,
  ): CommentsResult<
    Readonly<{ proposal: CommentProposalEntity; idempotent: boolean }>
  > {
    if (this.status === "approved")
      return commentSuccess({ proposal: this, idempotent: true });
    if (this.status !== "pending")
      return commentFailure(
        "invalid_input",
        `Cannot approve a ${this.status} proposal`,
        "Only a pending proposal can be approved.",
      );
    const revisionProblem = this.approvalRevisionProblem(
      planRevision,
      expectedRevision,
    );
    if (Either.isLeft(revisionProblem))
      return Either.left(revisionProblem.left);
    return commentSuccess({ proposal: this.approve(now), idempotent: false });
  }

  rejectionTransition(
    now: string,
  ): CommentsResult<
    Readonly<{ proposal: CommentProposalEntity; idempotent: boolean }>
  > {
    if (this.status === "rejected")
      return commentSuccess({ proposal: this, idempotent: true });
    if (this.status !== "pending")
      return commentFailure(
        "invalid_input",
        `Cannot reject a ${this.status} proposal`,
        "Only a pending proposal can be rejected.",
      );
    return commentSuccess({ proposal: this.reject(now), idempotent: false });
  }

  applicationStatusProblem(): CommentsResult<void> {
    switch (this.status) {
      case "applied":
        return commentFailure(
          "invalid_input",
          "Proposal has already been applied",
          "Approve the proposal with `house-plan comments approve` before applying it.",
        );
      case "pending":
        return commentFailure(
          "invalid_input",
          "Proposal has not been approved yet",
          "Approve the proposal with `house-plan comments approve` before applying it.",
        );
      case "rejected":
        return commentFailure(
          "invalid_input",
          "Proposal was rejected",
          "Approve the proposal with `house-plan comments approve` before applying it.",
        );
      case "superseded":
        return commentFailure(
          "invalid_input",
          "Proposal was superseded by a newer proposal",
          "Approve the proposal with `house-plan comments approve` before applying it.",
        );
      case "approved":
        return commentSuccess<void>(undefined);
    }
  }

  applicationRevisionProblem(
    planRevision: number,
    expectedRevision: number,
  ): CommentsResult<void> {
    if (expectedRevision !== planRevision)
      return commentFailure(
        "revision_conflict",
        `Expected revision ${expectedRevision}; plan is ${planRevision}`,
        "Read the plan again and retry with its current revision.",
      );
    if (this.value.baseRevision !== planRevision)
      return commentFailure(
        "revision_conflict",
        `Proposal was prepared for revision ${this.value.baseRevision}; plan is ${planRevision}`,
        "Ask the agent to propose the change again against the current plan revision.",
      );
    return commentSuccess<void>(undefined);
  }

  contentMatches(imported: CommentProposal): boolean {
    return (
      this.value.baseRevision === imported.baseRevision &&
      this.value.message === imported.message &&
      this.value.previewPaths.length === imported.previewPaths.length &&
      this.value.previewPaths.every(
        (path, index) => path === imported.previewPaths[index],
      ) &&
      JSON.stringify(this.value.operations) ===
        JSON.stringify(imported.operations)
    );
  }

  normalizeForImport(): CommentProposal {
    if (this.status !== "approved" && this.status !== "applied")
      return this.value;
    return {
      id: this.value.id,
      status: "pending",
      createdAt: this.value.createdAt,
      updatedAt: this.value.updatedAt,
      baseRevision: this.value.baseRevision,
      message: this.value.message,
      operations: this.value.operations,
      previewPaths: this.value.previewPaths,
    };
  }

  mergedWithImported(imported: CommentProposal): CommentProposal {
    if (imported.updatedAt <= this.value.updatedAt) return this.value;
    if (!this.contentMatches(imported)) return this.value;
    const normalized = new CommentProposalEntity(imported).normalizeForImport();
    const importedContent = {
      ...this.value,
      message: imported.message,
      baseRevision: imported.baseRevision,
      operations: imported.operations,
      previewPaths: imported.previewPaths,
      updatedAt: imported.updatedAt,
    };
    if (imported.status === "approved" || imported.status === "applied")
      return {
        ...importedContent,
        status: this.statusAfterImportedApproval(imported.status),
      };
    return {
      ...importedContent,
      status: normalized.status,
      ...(normalized.appliedRevision !== undefined
        ? { appliedRevision: normalized.appliedRevision }
        : {}),
    };
  }

  eventTypeForImport(): Option.Option<CommentEventType> {
    switch (this.status) {
      case "pending":
        return Option.some("proposal.created");
      case "approved":
        return Option.some("proposal.approved");
      case "rejected":
        return Option.some("proposal.rejected");
      case "applied":
        return Option.some("proposal.applied");
      case "superseded":
        return Option.none();
    }
  }

  private approvalRevisionProblem(
    planRevision: number,
    expectedRevision: Option.Option<number>,
  ): CommentsResult<void> {
    if (
      Option.isSome(expectedRevision) &&
      expectedRevision.value !== planRevision
    )
      return commentFailure(
        "revision_conflict",
        `Expected revision ${expectedRevision.value}; plan is ${planRevision}`,
        "Reload the plan and re-review the proposal preview.",
      );
    if (this.value.baseRevision !== planRevision)
      return commentFailure(
        "revision_conflict",
        `Proposal was prepared for revision ${this.value.baseRevision}; plan is ${planRevision}`,
        "Reload the viewer and ask the agent to propose the change against the current revision.",
      );
    return commentSuccess<void>(undefined);
  }

  private statusAfterImportedApproval(
    importedStatus: "approved" | "applied",
  ): CommentProposal["status"] {
    if (importedStatus === "approved" && this.status === "pending")
      return "approved";
    return this.status;
  }

  private withStatus(
    status: "approved" | "rejected" | "superseded",
    now: string,
  ): CommentProposalEntity {
    return new CommentProposalEntity({
      ...this.value,
      status,
      updatedAt: now,
    });
  }
}

class CommentThreadEntity {
  constructor(readonly value: CommentThread) {}

  get id(): ThreadId {
    return this.value.id;
  }

  get status(): ThreadStatus {
    return this.value.status;
  }

  findProposal(
    proposalId: Option.Option<ProposalId>,
  ): CommentsResult<CommentProposalEntity> {
    const proposal = Option.isSome(proposalId)
      ? this.value.proposals.find(
          (candidate) => candidate.id === proposalId.value,
        )
      : this.value.proposals[this.value.proposals.length - 1];
    if (!proposal)
      return commentFailure(
        "not_found",
        Option.isSome(proposalId)
          ? `Unknown proposal '${proposalId.value}' on thread '${this.id}'`
          : `Thread '${this.id}' has no proposals`,
        "Run `house-plan comments list` to inspect thread proposals.",
      );
    return commentSuccess(new CommentProposalEntity(proposal));
  }

  withReply(message: CommentMessage, now: string): CommentThreadEntity {
    return this.copy({
      messages: [...this.value.messages, message],
      updatedAt: now,
    });
  }

  withMessageAttachment(
    messageId: string,
    attachment: string,
  ): CommentsResult<CommentThreadEntity> {
    const media = AreaNoteMedia.forAttachment(this.value.target, attachment);
    if (Either.isLeft(media)) return Either.left(media.left);
    if (!this.value.messages.some((message) => message.id === messageId))
      return commentFailure(
        "not_found",
        `Unknown message '${messageId}' on thread '${this.id}'`,
        "Reload the comments sidecar and retry.",
      );
    return commentSuccess(
      this.copy({
        messages: this.value.messages.map((message) =>
          message.id === messageId
            ? { ...message, ...media.right.messageFields() }
            : message,
        ),
      }),
    );
  }

  withProposal(
    proposal: CommentProposalEntity,
    message: CommentMessage,
    now: string,
  ): CommentThreadEntity {
    const superseded = this.value.proposals.map((candidate) =>
      new CommentProposalEntity(candidate).isAwaitingDecision()
        ? new CommentProposalEntity(candidate).supersede(now).value
        : candidate,
    );
    return this.copy({
      status: "waiting_approval",
      messages: [...this.value.messages, message],
      proposals: [...superseded, proposal.value],
      updatedAt: now,
    });
  }

  withPreviews(
    proposalId: ProposalId,
    previewPaths: readonly string[],
  ): CommentThreadEntity {
    return this.copy({
      proposals: this.value.proposals.map((candidate) =>
        candidate.id === proposalId
          ? new CommentProposalEntity(candidate).withPreviews(previewPaths)
              .value
          : candidate,
      ),
    });
  }

  withReplacedProposal(proposal: CommentProposalEntity): CommentThreadEntity {
    return this.copy({
      proposals: this.value.proposals.map((candidate) =>
        candidate.id === proposal.id ? proposal.value : candidate,
      ),
    });
  }

  withStatus(status: ThreadStatus, now: string): CommentThreadEntity {
    return this.copy({ status, updatedAt: now });
  }

  remainingAwaitingDecision(): number {
    return this.value.proposals.filter((candidate) =>
      new CommentProposalEntity(candidate).isAwaitingDecision(),
    ).length;
  }

  withLocalProposalDecision(
    proposalId: ProposalId,
    decision: "approve" | "reject",
    now: string,
  ): CommentThreadEntity | null {
    const next = transitionProposalLocally(
      this.value,
      proposalId,
      decision,
      now,
    );
    return next === null ? null : new CommentThreadEntity(next);
  }

  withLocalStatusChange(
    action: "resolve" | "reopen",
    now: string,
  ): CommentThreadEntity | null {
    const next = transitionThreadStatusLocally(this.value, action, now);
    return next === null ? null : new CommentThreadEntity(next);
  }

  statusAfterImport(proposals: readonly CommentProposal[]): ThreadStatus {
    if (this.status === "resolved") return "resolved";
    if (proposals.some((proposal) => proposal.status === "pending"))
      return "waiting_approval";
    if (this.status === "waiting_approval") return "open";
    return this.status;
  }

  private copy(changes: Partial<CommentThread>): CommentThreadEntity {
    return new CommentThreadEntity({ ...this.value, ...changes });
  }
}

class CommentsSidecarDocument {
  constructor(readonly value: CommentSidecar) {}

  withPlanRevision(planRevision: number): CommentsSidecarDocument {
    return new CommentsSidecarDocument({ ...this.value, planRevision });
  }

  withThread(thread: CommentThreadEntity): CommentsSidecarDocument {
    return new CommentsSidecarDocument({
      ...this.value,
      threads: this.value.threads.map((candidate) =>
        candidate.id === thread.id ? thread.value : candidate,
      ),
    });
  }

  withAddedThread(thread: CommentThreadEntity): CommentsSidecarDocument {
    return new CommentsSidecarDocument({
      ...this.value,
      threads: [...this.value.threads, thread.value],
    });
  }

  findThread(threadId: string): CommentsResult<CommentThreadEntity> {
    const parsed = parseThreadId(threadId);
    if (Either.isLeft(parsed)) return Either.left(parsed.left);
    const thread = this.value.threads.find(
      (candidate) => candidate.id === parsed.right,
    );
    if (!thread)
      return commentFailure(
        "not_found",
        `Unknown comment thread '${threadId}'`,
        "Run `house-plan comments list` to inspect existing thread IDs.",
      );
    return commentSuccess(new CommentThreadEntity(thread));
  }

  recordEvent(fact: Omit<CommentEvent, "seq">): RecordedEvent {
    const event: CommentEvent = { ...fact, seq: this.value.eventSeq + 1 };
    return {
      sidecar: {
        ...this.value,
        eventSeq: event.seq,
        events: [...this.value.events, event].slice(-eventRingCapacity),
      },
      event,
    };
  }

  createThread(
    plan: HousePlan,
    input: CreateThreadInput,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      message: CommentMessage;
      event: CommentEvent;
      drawing: Option.Option<AreaDrawing>;
    }>
  > {
    if (!hasNonEmptyText(input.text))
      return commentFailure(
        "invalid_input",
        "Comment text must not be empty",
        "Write a short note describing what you want changed or confirmed.",
      );
    const target = this.targetForCreate(plan, input.target);
    if (Either.isLeft(target)) return Either.left(target.left);
    const media = AreaNoteMedia.forAreaNote(target.right, input);
    if (Either.isLeft(media)) return Either.left(media.left);
    const now = context.now();
    const message: CommentMessage = {
      id: context.newMessageId(),
      author: input.author ?? "owner",
      createdAt: now,
      text: input.text,
      ...media.right.messageFields(),
    };
    const thread: CommentThread = {
      id: context.newThreadId(),
      status: "open",
      target: target.right,
      messages: [message],
      proposals: [],
      planRevision: plan.revision,
      createdAt: now,
      updatedAt: now,
    };
    const recorded = this.withPlanRevision(plan.revision)
      .withAddedThread(new CommentThreadEntity(thread))
      .recordEvent({
        type: "thread.created",
        threadId: thread.id,
        createdAt: now,
        planRevision: plan.revision,
        messageId: message.id,
        actor: message.author,
      });
    return commentSuccess({
      sidecar: recorded.sidecar,
      thread,
      message,
      event: recorded.event,
      drawing: media.right.drawing,
    });
  }

  appendReply(
    plan: HousePlan,
    input: ReplyInput,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      message: CommentMessage;
      event: CommentEvent;
    }>
  > {
    if (!hasNonEmptyText(input.text))
      return commentFailure(
        "invalid_input",
        "Reply text must not be empty",
        "Write a reply describing your decision or question.",
      );
    const existing = this.findThread(input.threadId);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    const now = context.now();
    const message: CommentMessage = {
      id: context.newMessageId(),
      author: input.author ?? "agent",
      createdAt: now,
      text: input.text,
    };
    const thread = existing.right.withReply(message, now);
    const recorded = this.withPlanRevision(plan.revision)
      .withThread(thread)
      .recordEvent({
        type: "thread.replied",
        threadId: thread.id,
        createdAt: now,
        planRevision: plan.revision,
        messageId: message.id,
        actor: message.author,
      });
    return commentSuccess({
      sidecar: recorded.sidecar,
      thread: thread.value,
      message,
      event: recorded.event,
    });
  }

  proposeChanges(
    plan: HousePlan,
    input: ProposeInput,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      proposal: CommentProposal;
      message: CommentMessage;
      event: CommentEvent;
      afterPlan: HousePlan;
    }>
  > {
    if (!hasNonEmptyText(input.message))
      return commentFailure(
        "invalid_input",
        "Proposal message must not be empty",
        "Describe the proposed change for the owner before they approve it.",
      );
    const existing = this.findThread(input.threadId);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    if (existing.right.status === "resolved")
      return commentFailure(
        "invalid_input",
        `Thread '${input.threadId}' is resolved`,
        "Reopen the thread with `house-plan comments reopen` before proposing changes.",
      );
    if (input.expectedRevision !== plan.revision)
      return commentFailure(
        "revision_conflict",
        `Expected revision ${input.expectedRevision}; plan is ${plan.revision}`,
        "Read the plan again and retry with its current revision.",
      );
    const operations = this.validatedOperations(input.rawOperations);
    if (Either.isLeft(operations)) return Either.left(operations.left);
    const afterPlan = this.simulateProposal(plan, operations.right);
    if (Either.isLeft(afterPlan)) return Either.left(afterPlan.left);
    const now = context.now();
    const proposalId = context.newProposalId();
    const message: CommentMessage = {
      id: context.newMessageId(),
      author: "agent",
      createdAt: now,
      text: input.message,
      proposalId,
    };
    const proposal = new CommentProposalEntity({
      id: proposalId,
      status: "pending",
      createdAt: now,
      updatedAt: now,
      baseRevision: plan.revision,
      message: input.message,
      operations: operations.right,
      previewPaths: [],
    });
    const thread = existing.right.withProposal(proposal, message, now);
    const recorded = this.withPlanRevision(plan.revision)
      .withThread(thread)
      .recordEvent({
        type: "proposal.created",
        threadId: thread.id,
        createdAt: now,
        planRevision: plan.revision,
        proposalId,
        messageId: message.id,
        actor: "agent",
      });
    return commentSuccess({
      sidecar: recorded.sidecar,
      thread: thread.value,
      proposal: proposal.value,
      message,
      event: recorded.event,
      afterPlan: afterPlan.right,
    });
  }

  attachProposalPreviews(
    threadId: string,
    proposalId: string,
    previewPaths: readonly string[],
  ): CommentSidecar {
    const parsedThread = parseThreadId(threadId);
    if (Either.isLeft(parsedThread)) return this.value;
    const parsedProposal = parseProposalIdOption(proposalId);
    if (Either.isLeft(parsedProposal)) return this.value;
    const proposalIdValue = Option.getOrUndefined(parsedProposal.right);
    if (proposalIdValue === undefined) return this.value;
    const thread = this.value.threads.find(
      (candidate) => candidate.id === parsedThread.right,
    );
    if (!thread) return this.value;
    const proposalExists = thread.proposals.some(
      (proposal) => proposal.id === proposalIdValue,
    );
    if (!proposalExists) return this.value;
    return this.withThread(
      new CommentThreadEntity(thread).withPreviews(
        proposalIdValue,
        previewPaths,
      ),
    ).value;
  }

  decideProposal(
    plan: HousePlan,
    input: DecisionInput,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      proposal: CommentProposal;
      event?: CommentEvent;
      idempotent: boolean;
    }>
  > {
    const existing = this.findThread(input.threadId);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    const proposalId = parseProposalIdOption(input.proposalId);
    if (Either.isLeft(proposalId)) return Either.left(proposalId.left);
    const found = existing.right.findProposal(proposalId.right);
    if (Either.isLeft(found)) return Either.left(found.left);
    const expectedRevision = Option.fromNullable(input.expectedRevision);
    const actor = input.actor ?? "owner";
    return input.decision === "approve"
      ? this.approveProposal(
          plan,
          existing.right,
          found.right,
          expectedRevision,
          actor,
          context,
        )
      : this.rejectProposal(plan, existing.right, found.right, actor, context);
  }

  applyProposalChange(
    plan: HousePlan,
    input: ApplyProposalInput,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      plan: HousePlan;
      sidecar: CommentSidecar;
      thread: CommentThread;
      proposal: CommentProposal;
      event: CommentEvent;
    }>
  > {
    const existing = this.findThread(input.threadId);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    const proposalId = parseProposalIdOption(input.proposalId);
    if (Either.isLeft(proposalId)) return Either.left(proposalId.left);
    const found = existing.right.findProposal(proposalId.right);
    if (Either.isLeft(found)) return Either.left(found.left);
    const current = found.right;
    const statusProblem = current.applicationStatusProblem();
    if (Either.isLeft(statusProblem)) return Either.left(statusProblem.left);
    const revisionProblem = current.applicationRevisionProblem(
      plan.revision,
      input.expectedRevision,
    );
    if (Either.isLeft(revisionProblem))
      return Either.left(revisionProblem.left);
    const openingVariantError = validateOpeningVariants(
      current.value.operations,
    );
    if (openingVariantError)
      return commentFailure(
        "invalid_input",
        openingVariantError,
        "Use a supported opening variant and matching hinge/swing fields.",
      );
    const applied = apply(
      plan,
      input.expectedRevision,
      current.value.operations,
    );
    if ("ok" in applied) return mapApplyFailure(applied);
    const now = context.now();
    const proposal = current.apply(now, applied.revision);
    const thread = existing.right
      .withReplacedProposal(proposal)
      .withStatus("open", now);
    const recorded = this.withThread(thread).recordEvent({
      type: "proposal.applied",
      threadId: thread.id,
      createdAt: now,
      planRevision: applied.revision,
      proposalId: proposal.id,
      actor: "agent",
    });
    return commentSuccess({
      plan: applied,
      sidecar: recorded.sidecar,
      thread: thread.value,
      proposal: proposal.value,
      event: recorded.event,
    });
  }

  changeThreadStatus(
    plan: HousePlan,
    input: ThreadStatusInput,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      event?: CommentEvent;
      idempotent: boolean;
    }>
  > {
    const existing = this.findThread(input.threadId);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    const targetStatus: ThreadStatus =
      input.action === "resolve" ? "resolved" : "open";
    if (
      input.action === "reopen" &&
      existing.right.status === "waiting_approval"
    )
      return commentFailure(
        "invalid_input",
        `Thread '${input.threadId}' is waiting for proposal approval`,
        "Approve, reject or supersede the pending proposal before reopening the thread.",
      );
    if (existing.right.status === targetStatus)
      return commentSuccess({
        sidecar: this.value,
        thread: existing.right.value,
        idempotent: true,
      });
    const now = context.now();
    const thread = existing.right.withLocalStatusChange(input.action, now);
    if (thread === null)
      return commentFailure(
        "invalid_input",
        `Thread '${input.threadId}' cannot change to ${targetStatus}`,
        "Reload the thread and try again.",
      );
    const eventType: CommentEventType =
      input.action === "resolve" ? "thread.resolved" : "thread.reopened";
    const recorded = this.withThread(thread).recordEvent({
      type: eventType,
      threadId: thread.id,
      createdAt: now,
      planRevision: plan.revision,
      actor: input.actor ?? "owner",
    });
    return commentSuccess({
      sidecar: recorded.sidecar,
      thread: thread.value,
      event: recorded.event,
      idempotent: false,
    });
  }

  importThreads(
    plan: HousePlan,
    rawImport: unknown,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      summary: ImportSummary;
      events: readonly CommentEvent[];
      areaDrawings: readonly AreaNoteAssetRequest[];
    }>
  > {
    return new CommentImportMerge(this).merge(plan, rawImport, context);
  }

  attachMessageAttachment(
    threadId: string,
    messageId: string,
    attachment: string,
  ): CommentsResult<CommentSidecar> {
    const existing = this.findThread(threadId);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    const updated = existing.right.withMessageAttachment(messageId, attachment);
    if (Either.isLeft(updated)) return Either.left(updated.left);
    return commentSuccess(this.withThread(updated.right).value);
  }

  private validBounds(bounds: Bounds): boolean {
    return (
      [bounds.x, bounds.y, bounds.width, bounds.height].every(
        isGridCentimetre,
      ) &&
      bounds.width > 0 &&
      bounds.height > 0
    );
  }

  private targetForCreate(
    plan: HousePlan,
    input: CreateThreadTargetInput,
  ): CommentsResult<CommentTarget> {
    if (input.kind === "plan") return commentSuccess({ kind: "plan" });
    if (!plan.levels.some((level) => level.id === input.levelId))
      return commentFailure(
        "not_found",
        `Unknown level id '${input.levelId}'`,
        "Use a level id present in the plan (see `house-plan survey`).",
      );
    if (input.kind === "area") {
      if (!this.validBounds(input.boundsCm))
        return commentFailure(
          "invalid_input",
          "Area selection bounds must be positive grid-aligned centimetres",
          "Pass boundsCm with x, y and positive width/height on the 0.1 cm grid.",
        );
      const elements = entitiesIntersecting(
        plan,
        input.levelId,
        input.boundsCm,
      ).map<TargetElement>((entity) => ({
        kind: entity.kind,
        id: entity.id,
        lastSeenName: entity.name,
      }));
      return commentSuccess({
        kind: "area",
        levelId: input.levelId,
        boundsCm: input.boundsCm,
        elements,
      });
    }
    const entity = collectStoreyEntities(plan, input.levelId).find(
      (candidate) =>
        candidate.kind === input.elementKind &&
        candidate.id === input.elementId,
    );
    if (!entity)
      return commentFailure(
        "not_found",
        `Unknown ${input.elementKind} '${input.elementId}' on level '${input.levelId}'`,
        "Refresh the rendered HTML viewer and select an existing entity.",
      );
    return commentSuccess({
      kind: "element",
      levelId: input.levelId,
      element: {
        kind: entity.kind,
        id: entity.id,
        lastSeenName: entity.name,
      },
    });
  }

  private validatedOperations(
    rawOperations: unknown,
  ): CommentsResult<readonly Operation[]> {
    const decoded = decodeOperations(rawOperations);
    if (Either.isLeft(decoded))
      return commentFailure(
        "invalid_input",
        `Operation document does not match the HousePlan schema: ${String(decoded.left)}`,
        "Pass a JSON array of HousePlan operations.",
      );
    const operations = decoded.right;
    const openingVariantError = validateOpeningVariants(operations);
    if (openingVariantError)
      return commentFailure(
        "invalid_input",
        openingVariantError,
        "Use a supported opening variant and matching hinge/swing fields.",
      );
    return commentSuccess(operations);
  }

  private simulateProposal(
    plan: HousePlan,
    operations: readonly Operation[],
  ): CommentsResult<HousePlan> {
    const applied = apply(plan, plan.revision, operations);
    return "ok" in applied ? mapApplyFailure(applied) : commentSuccess(applied);
  }

  private approveProposal(
    plan: HousePlan,
    existing: CommentThreadEntity,
    current: CommentProposalEntity,
    expectedRevision: Option.Option<number>,
    actor: CommentAuthor,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      proposal: CommentProposal;
      event?: CommentEvent;
      idempotent: boolean;
    }>
  > {
    const now = context.now();
    const transition = current.approvalTransition(
      plan.revision,
      expectedRevision,
      now,
    );
    if (Either.isLeft(transition)) return Either.left(transition.left);
    if (transition.right.idempotent)
      return commentSuccess({
        sidecar: this.value,
        thread: existing.value,
        proposal: current.value,
        idempotent: true,
      });
    const thread = existing.withLocalProposalDecision(
      current.id,
      "approve",
      now,
    );
    if (thread === null)
      return commentFailure(
        "invalid_input",
        "Proposal can no longer be approved",
        "Reload the thread and try again.",
      );
    const proposal =
      thread.value.proposals.find((candidate) => candidate.id === current.id) ??
      current.value;
    const recorded = this.withPlanRevision(plan.revision)
      .withThread(thread)
      .recordEvent({
        type: "proposal.approved",
        threadId: thread.id,
        createdAt: now,
        planRevision: plan.revision,
        proposalId: proposal.id,
        actor,
      });
    return commentSuccess({
      sidecar: recorded.sidecar,
      thread: thread.value,
      proposal,
      event: recorded.event,
      idempotent: false,
    });
  }

  private rejectProposal(
    plan: HousePlan,
    existing: CommentThreadEntity,
    current: CommentProposalEntity,
    actor: CommentAuthor,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      thread: CommentThread;
      proposal: CommentProposal;
      event?: CommentEvent;
      idempotent: boolean;
    }>
  > {
    const now = context.now();
    const transition = current.rejectionTransition(now);
    if (Either.isLeft(transition)) return Either.left(transition.left);
    if (transition.right.idempotent)
      return commentSuccess({
        sidecar: this.value,
        thread: existing.value,
        proposal: current.value,
        idempotent: true,
      });
    const thread = existing.withLocalProposalDecision(
      current.id,
      "reject",
      now,
    );
    if (thread === null)
      return commentFailure(
        "invalid_input",
        "Proposal can no longer be rejected",
        "Reload the thread and try again.",
      );
    const proposal =
      thread.value.proposals.find((candidate) => candidate.id === current.id) ??
      current.value;
    const recorded = this.withPlanRevision(plan.revision)
      .withThread(thread)
      .recordEvent({
        type: "proposal.rejected",
        threadId: thread.id,
        createdAt: now,
        planRevision: plan.revision,
        proposalId: proposal.id,
        actor,
      });
    return commentSuccess({
      sidecar: recorded.sidecar,
      thread: thread.value,
      proposal,
      event: recorded.event,
      idempotent: false,
    });
  }
}

class CommentImportMerge {
  constructor(private readonly document: CommentsSidecarDocument) {}

  merge(
    plan: HousePlan,
    rawImport: unknown,
    context: CommentContext,
  ): CommentsResult<
    Readonly<{
      sidecar: CommentSidecar;
      summary: ImportSummary;
      events: readonly CommentEvent[];
      areaDrawings: readonly AreaNoteAssetRequest[];
    }>
  > {
    const decoded = decodeImportedThreads(rawImport);
    if (Either.isLeft(decoded))
      return commentFailure(
        "invalid_input",
        `Import document is not a valid comment export: ${decoded.left}`,
        "Pass a comments JSON document (a sidecar, a threads array or a previously saved JSON file) with --input.",
      );
    const now = context.now();
    let working = this.document.withPlanRevision(plan.revision);
    const events: CommentEvent[] = [];
    const areaDrawings: AreaNoteAssetRequest[] = [];
    const summary: {
      threadsAdded: number;
      threadsMerged: number;
      messagesAdded: number;
      proposalsAdded: number;
    } = {
      threadsAdded: 0,
      threadsMerged: 0,
      messagesAdded: 0,
      proposalsAdded: 0,
    };
    for (const imported of decoded.right) {
      const existing = working.value.threads.find(
        (candidate) => candidate.id === imported.id,
      );
      if (!existing) {
        const validatedMessages = this.validatedImportedAreaNoteMessages(
          imported.id,
          imported.target,
          imported.messages,
        );
        if (Either.isLeft(validatedMessages))
          return Either.left(validatedMessages.left);
        areaDrawings.push(
          ...this.areaDrawingsForImportedMessages(
            imported.id,
            imported.target,
            validatedMessages.right,
          ),
        );
        const added = this.addImportedThread(
          working,
          imported,
          validatedMessages.right,
          plan,
        );
        working = this.recordAddedThreadImportEvents(
          added.sidecar,
          events,
          added.thread,
          plan.revision,
          now,
        );
        summary.threadsAdded += 1;
        summary.messagesAdded += added.thread.messages.length;
        summary.proposalsAdded += added.thread.proposals.length;
        continue;
      }
      const existingThread = new CommentThreadEntity(existing);
      const newMessages = this.newImportedMessages(existingThread, imported);
      const validatedMessages = this.validatedImportedAreaNoteMessages(
        imported.id,
        existingThread.value.target,
        newMessages,
      );
      if (Either.isLeft(validatedMessages))
        return Either.left(validatedMessages.left);
      const merged = this.mergeImportedThread(
        working,
        existingThread,
        imported,
        validatedMessages.right.map((entry) => entry.message),
        plan.revision,
      );
      if (Either.isLeft(merged)) return Either.left(merged.left);
      const outcome = merged.right;
      working = outcome.sidecar;
      if (!outcome.changed) continue;
      areaDrawings.push(
        ...this.areaDrawingsForImportedMessages(
          imported.id,
          existingThread.value.target,
          validatedMessages.right,
        ),
      );
      summary.threadsMerged += 1;
      summary.messagesAdded += outcome.newMessages.length;
      summary.proposalsAdded += outcome.newProposals.length;
      working = this.recordMergedThreadImportEvents(
        working,
        events,
        outcome,
        plan.revision,
        now,
      );
    }
    if (areaDrawings.length > maxImportedAreaNoteRenders)
      return commentFailure(
        "invalid_input",
        `Import contains ${areaDrawings.length} new area drawings; at most ${maxImportedAreaNoteRenders} can be rasterized per import`,
        "Split the export into smaller batches of area notes and import them again.",
      );
    return commentSuccess({
      sidecar: working.value,
      summary,
      events,
      areaDrawings,
    });
  }

  private validatedImportedAreaNoteMessages(
    threadId: CommentThread["id"],
    target: CommentTarget,
    messages: readonly CommentMessage[],
  ): CommentsResult<readonly ImportedAreaNoteMessage[]> {
    const validated: ImportedAreaNoteMessage[] = [];
    for (const message of messages) {
      const media = AreaNoteMedia.forImportedMessage(
        target,
        message,
        `Imported area drawing on thread '${threadId}'`,
      );
      if (Either.isLeft(media)) return Either.left(media.left);
      validated.push({
        message: media.right.importedMessage(message),
        media: media.right,
      });
    }
    return commentSuccess(validated);
  }

  private areaDrawingsForImportedMessages(
    threadId: CommentThread["id"],
    target: CommentTarget,
    messages: readonly ImportedAreaNoteMessage[],
  ): readonly AreaNoteAssetRequest[] {
    if (target.kind !== "area") return [];
    const areaTarget = target;
    return messages.flatMap(({ message, media }) => {
      if (!media.needsRasterization || Option.isNone(media.drawing)) return [];
      return [
        {
          threadId,
          messageId: message.id,
          target: {
            levelId: areaTarget.levelId,
            boundsCm: areaTarget.boundsCm,
          },
          drawing: media.drawing.value,
        },
      ];
    });
  }

  private recordImportEvent(
    working: CommentsSidecarDocument,
    events: CommentEvent[],
    event: Omit<CommentEvent, "seq">,
  ): CommentsSidecarDocument {
    const recorded = working.recordEvent(event);
    events.push(recorded.event);
    return new CommentsSidecarDocument(recorded.sidecar);
  }

  private addImportedThread(
    doc: CommentsSidecarDocument,
    imported: CommentThread,
    validatedMessages: readonly ImportedAreaNoteMessage[],
    plan: HousePlan,
  ): Readonly<{ sidecar: CommentsSidecarDocument; thread: CommentThread }> {
    const normalizedProposals = imported.proposals.map((proposal) =>
      new CommentProposalEntity(proposal).normalizeForImport(),
    );
    const thread: CommentThread = {
      ...imported,
      status: new CommentThreadEntity(imported).statusAfterImport(
        normalizedProposals,
      ),
      messages: validatedMessages.map((entry) => entry.message),
      proposals: normalizedProposals,
    };
    return {
      sidecar: new CommentsSidecarDocument({
        ...doc.value,
        planRevision: plan.revision,
        threads: [...doc.value.threads, thread],
      }),
      thread,
    };
  }

  private recordAddedThreadImportEvents(
    working: CommentsSidecarDocument,
    events: CommentEvent[],
    thread: CommentThread,
    planRevision: number,
    now: string,
  ): CommentsSidecarDocument {
    let doc = this.recordImportEvent(working, events, {
      type: "thread.created",
      threadId: thread.id,
      createdAt: now,
      planRevision,
      ...(thread.messages[0] ? { messageId: thread.messages[0].id } : {}),
    });
    for (const proposal of thread.proposals)
      doc = this.recordImportEvent(doc, events, {
        type: "proposal.created",
        threadId: thread.id,
        createdAt: now,
        planRevision,
        proposalId: proposal.id,
      });
    return doc;
  }

  private newImportedMessages(
    existing: CommentThreadEntity,
    imported: CommentThread,
  ): readonly CommentMessage[] {
    const existingMessageIds = new Set(
      existing.value.messages.map((message) => message.id),
    );
    return imported.messages.filter(
      (message) => !existingMessageIds.has(message.id),
    );
  }

  private newImportedProposals(
    existing: CommentThreadEntity,
    imported: CommentThread,
  ): readonly CommentProposal[] {
    const existingProposalIds = new Set(
      existing.value.proposals.map((proposal) => proposal.id),
    );
    return imported.proposals
      .filter((proposal) => !existingProposalIds.has(proposal.id))
      .map((proposal) =>
        new CommentProposalEntity(proposal).normalizeForImport(),
      );
  }

  private mergedExistingImportedProposals(
    existing: CommentThreadEntity,
    imported: CommentThread,
  ): readonly CommentProposal[] {
    return existing.value.proposals.map((existingProposal) => {
      const importedProposal = imported.proposals.find(
        (candidate) => candidate.id === existingProposal.id,
      );
      return importedProposal
        ? new CommentProposalEntity(existingProposal).mergedWithImported(
            importedProposal,
          )
        : existingProposal;
    });
  }

  private changedImportedProposals(
    existing: CommentThreadEntity,
    mergedExistingProposals: readonly CommentProposal[],
  ): readonly CommentProposal[] {
    return mergedExistingProposals.filter((proposal) => {
      const previous = existing.value.proposals.find(
        (candidate) => candidate.id === proposal.id,
      );
      return (
        !previous ||
        previous.updatedAt !== proposal.updatedAt ||
        previous.status !== proposal.status
      );
    });
  }

  private importStatusEvent(
    previousStatus: ThreadStatus,
    nextStatus: ThreadStatus,
  ): ImportedMergeOutcome["statusEvent"] {
    if (previousStatus === nextStatus) return undefined;
    if (nextStatus === "resolved") return "thread.resolved";
    if (previousStatus === "resolved") return "thread.reopened";
    return undefined;
  }

  private mergeImportedThread(
    doc: CommentsSidecarDocument,
    existing: CommentThreadEntity,
    imported: CommentThread,
    newMessages: readonly CommentMessage[],
    planRevision: number,
  ): CommentsResult<ImportedMergeOutcome> {
    const newProposals = this.newImportedProposals(existing, imported);
    const mergedExistingProposals = this.mergedExistingImportedProposals(
      existing,
      imported,
    );
    const proposals = [...mergedExistingProposals, ...newProposals];
    const importedIsNewer = imported.updatedAt > existing.value.updatedAt;
    const status = importedIsNewer
      ? new CommentThreadEntity(imported).statusAfterImport(proposals)
      : existing.status;
    const updatedAt = importedIsNewer
      ? imported.updatedAt
      : existing.value.updatedAt;
    const merged: CommentThread = {
      ...existing.value,
      status,
      messages: [...existing.value.messages, ...newMessages],
      proposals,
      updatedAt,
    };
    const changedProposals = this.changedImportedProposals(
      existing,
      mergedExistingProposals,
    );
    const changed =
      newMessages.length > 0 ||
      newProposals.length > 0 ||
      changedProposals.length > 0 ||
      merged.status !== existing.status ||
      merged.updatedAt !== existing.value.updatedAt;
    if (!changed)
      return commentSuccess({
        sidecar: doc,
        changed: false,
        thread: existing.value,
        newMessages,
        newProposals,
        changedProposals,
      });
    const sidecar = doc
      .withPlanRevision(planRevision)
      .withThread(new CommentThreadEntity(merged));
    const statusEvent = this.importStatusEvent(existing.status, merged.status);
    return commentSuccess({
      sidecar,
      changed: true,
      thread: merged,
      newMessages,
      newProposals,
      changedProposals,
      ...(statusEvent !== undefined ? { statusEvent } : {}),
    });
  }

  private recordMergedThreadImportEvents(
    working: CommentsSidecarDocument,
    events: CommentEvent[],
    outcome: ImportedMergeOutcome,
    planRevision: number,
    now: string,
  ): CommentsSidecarDocument {
    let doc = working;
    for (const message of outcome.newMessages)
      doc = this.recordImportEvent(doc, events, {
        type: "thread.replied",
        threadId: outcome.thread.id,
        createdAt: now,
        planRevision,
        messageId: message.id,
        actor: message.author,
      });
    for (const proposal of outcome.newProposals)
      doc = this.recordImportEvent(doc, events, {
        type: "proposal.created",
        threadId: outcome.thread.id,
        createdAt: now,
        planRevision,
        proposalId: proposal.id,
      });
    for (const changedProposal of outcome.changedProposals) {
      const eventType = new CommentProposalEntity(
        changedProposal,
      ).eventTypeForImport();
      if (Option.isSome(eventType))
        doc = this.recordImportEvent(doc, events, {
          type: eventType.value,
          threadId: outcome.thread.id,
          createdAt: now,
          planRevision,
          proposalId: changedProposal.id,
        });
    }
    if (outcome.statusEvent)
      doc = this.recordImportEvent(doc, events, {
        type: outcome.statusEvent,
        threadId: outcome.thread.id,
        createdAt: now,
        planRevision,
      });
    return doc;
  }
}

export const createThread = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  input: CreateThreadInput,
  context: CommentContext,
) => new CommentsSidecarDocument(sidecar).createThread(plan, input, context);

/** Attach a deterministic PNG filename to one existing message. */
export const attachMessageAttachment = (
  sidecar: CommentSidecar,
  threadId: string,
  messageId: string,
  attachment: string,
): CommentsResult<CommentSidecar> =>
  new CommentsSidecarDocument(sidecar).attachMessageAttachment(
    threadId,
    messageId,
    attachment,
  );

export const appendReply = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  input: ReplyInput,
  context: CommentContext,
) => new CommentsSidecarDocument(sidecar).appendReply(plan, input, context);

export const proposeChanges = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  input: ProposeInput,
  context: CommentContext,
) => new CommentsSidecarDocument(sidecar).proposeChanges(plan, input, context);

/** Attach deterministic preview asset filenames to a freshly created proposal. */
export const attachProposalPreviews = (
  sidecar: CommentSidecar,
  threadId: string,
  proposalId: string,
  previewPaths: readonly string[],
): CommentSidecar =>
  new CommentsSidecarDocument(sidecar).attachProposalPreviews(
    threadId,
    proposalId,
    previewPaths,
  );

export const decideProposal = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  input: DecisionInput,
  context: CommentContext,
) => new CommentsSidecarDocument(sidecar).decideProposal(plan, input, context);

export const applyProposalChange = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  input: ApplyProposalInput,
  context: CommentContext,
) =>
  new CommentsSidecarDocument(sidecar).applyProposalChange(
    plan,
    input,
    context,
  );

export const changeThreadStatus = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  input: ThreadStatusInput,
  context: CommentContext,
) =>
  new CommentsSidecarDocument(sidecar).changeThreadStatus(plan, input, context);

export const importComments = (
  plan: HousePlan,
  sidecar: CommentSidecar,
  rawImport: unknown,
  context: CommentContext,
) =>
  new CommentsSidecarDocument(sidecar).importThreads(plan, rawImport, context);
