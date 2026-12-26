import { createHash } from "node:crypto";
import { Data } from "effect";
import * as Either from "effect/Either";
import * as Option from "effect/Option";
import type { Bounds } from "../plan/index.js";
import type { AreaDrawing } from "./area-drawing.js";
import { attachMessageAttachment } from "./domain.js";
import {
  assetFilenameSegment,
  type CommentSidecar,
  CommentsError,
  type CommentsResult,
  commentSuccess,
  type MessageId,
  type ThreadId,
} from "./model.js";

export type AreaNoteAssetRequest = Readonly<{
  threadId: ThreadId;
  messageId: MessageId;
  target: Readonly<{ levelId: string; boundsCm: Bounds }>;
  drawing: AreaDrawing;
}>;

export type AreaNoteAssetDisposition = Data.TaggedEnum<{
  Create: Record<never, never>;
  Reuse: Record<never, never>;
}>;

const AreaNoteAssetDispositions = Data.taggedEnum<AreaNoteAssetDisposition>();

/**
 * A rendered area note PNG candidate: owns its deterministic content-addressed
 * identity and the immutability rule for an existing saved file.
 */
export class AreaNoteAsset {
  private constructor(
    readonly filename: string,
    readonly bytes: Uint8Array,
  ) {}

  static forRenderedNote(
    request: AreaNoteAssetRequest,
    renderedBytes: Uint8Array,
  ): AreaNoteAsset {
    const contentDigest = createHash("sha256")
      .update(
        JSON.stringify({
          threadId: request.threadId,
          messageId: request.messageId,
          boundsCm: request.target.boundsCm,
          strokes: request.drawing.strokes.map((stroke) =>
            stroke.points.map((point) => [point.x, point.y]),
          ),
        }),
      )
      .update(renderedBytes)
      .digest("hex")
      .slice(0, 16);
    const filenamePrefix = `note-${assetFilenameSegment(request.threadId)}-${assetFilenameSegment(request.messageId)}`;
    return new AreaNoteAsset(
      `${filenamePrefix}-${contentDigest}.png`,
      renderedBytes,
    );
  }

  /** Existing saved PNGs are immutable: identical bytes are reused, different bytes conflict. */
  dispositionAgainst(
    existing: Option.Option<Buffer>,
  ): CommentsResult<AreaNoteAssetDisposition> {
    return Option.match(existing, {
      onNone: () => commentSuccess(AreaNoteAssetDispositions.Create()),
      onSome: (existingBytes) =>
        existingBytes.equals(Buffer.from(this.bytes))
          ? commentSuccess(AreaNoteAssetDispositions.Reuse())
          : Either.left(this.immutabilityConflictFailure()),
    });
  }

  immutabilityConflictFailure(): CommentsError {
    return new CommentsError(
      "invalid_input",
      `Asset '${this.filename}' already exists with different contents`,
      "Existing saved PNGs are never rewritten; rename the thread or message id and retry.",
    );
  }
}

export type AreaNoteAssetPorts = Readonly<{
  renderPng: (
    request: AreaNoteAssetRequest,
  ) => Promise<CommentsResult<Uint8Array>>;
  existingBytes: (
    filename: string,
  ) => Promise<CommentsResult<Option.Option<Buffer>>>;
  writePng: (asset: AreaNoteAsset) => Promise<CommentsResult<void>>;
  removePng: (filename: string) => Promise<CommentsResult<void>>;
}>;

/**
 * Coordinates the area note asset policy: rasterize, resolve immutable asset
 * identity, attach to the sidecar in order, and roll back created PNGs when a
 * later step fails while surfacing cleanup failures to the caller.
 */
export class AreaNoteAssets {
  private constructor(
    readonly sidecar: CommentSidecar,
    readonly createdAssets: readonly string[],
    private readonly ports: AreaNoteAssetPorts,
  ) {}

  static async attach(
    sidecar: CommentSidecar,
    requests: readonly AreaNoteAssetRequest[],
    ports: AreaNoteAssetPorts,
  ): Promise<CommentsResult<AreaNoteAssets>> {
    let working = sidecar;
    const createdAssets: string[] = [];
    for (const request of requests) {
      const attached = await AreaNoteAssets.attachOne(
        working,
        request,
        ports,
        createdAssets,
      );
      if (Either.isLeft(attached)) {
        const rollbackFailures = await AreaNoteAssets.rollback(
          createdAssets,
          ports,
        );
        return Either.left(
          AreaNoteAssets.withRollbackFailures(attached.left, rollbackFailures),
        );
      }
      working = attached.right;
    }
    return commentSuccess(new AreaNoteAssets(working, createdAssets, ports));
  }

  /** Persists the sidecar; removes created PNGs when persistence fails. */
  async commitSidecar(save: () => Promise<void>): Promise<void> {
    try {
      await save();
    } catch (cause) {
      const rollbackFailures = await AreaNoteAssets.rollback(
        this.createdAssets,
        this.ports,
      );
      throw this.commitFailureWithRollback(cause, rollbackFailures);
    }
  }

  private commitFailureWithRollback(
    cause: unknown,
    failures: readonly CommentsError[],
  ): unknown {
    if (failures.length === 0) return cause;
    const primary =
      cause instanceof CommentsError
        ? cause
        : new CommentsError(
            "internal",
            `Cannot commit comments sidecar after creating area note PNGs: ${String(cause)}`,
            "Check the comments sidecar path and retry.",
            undefined,
            cause,
          );
    return AreaNoteAssets.withRollbackFailures(primary, failures);
  }

  private static withRollbackFailures(
    primary: CommentsError,
    failures: readonly CommentsError[],
  ): CommentsError {
    if (failures.length === 0) return primary;
    return new CommentsError(
      primary.type,
      `${primary.message}; rollback could not remove ${failures.length} created area note PNG(s): ${AreaNoteAssets.rollbackFailureSummary(failures)}`,
      `${primary.hint} The remaining area note PNG(s) may need manual cleanup in the assets directory.`,
      primary.diagnostics,
      primary,
    );
  }

  private static rollbackFailureSummary(
    failures: readonly CommentsError[],
  ): string {
    return failures.map((failure) => failure.message).join("; ");
  }

  private static async attachOne(
    sidecar: CommentSidecar,
    request: AreaNoteAssetRequest,
    ports: AreaNoteAssetPorts,
    createdAssets: string[],
  ): Promise<CommentsResult<CommentSidecar>> {
    const rendered = await ports.renderPng(request);
    if (Either.isLeft(rendered)) return Either.left(rendered.left);
    const asset = AreaNoteAsset.forRenderedNote(request, rendered.right);
    const existing = await ports.existingBytes(asset.filename);
    if (Either.isLeft(existing)) return Either.left(existing.left);
    const disposition = asset.dispositionAgainst(existing.right);
    if (Either.isLeft(disposition)) return Either.left(disposition.left);
    if (AreaNoteAssetDispositions.$is("Create")(disposition.right)) {
      const written = await ports.writePng(asset);
      if (Either.isLeft(written)) return Either.left(written.left);
      createdAssets.push(asset.filename);
    }
    return attachMessageAttachment(
      sidecar,
      request.threadId,
      request.messageId,
      asset.filename,
    );
  }

  private static async rollback(
    createdAssets: readonly string[],
    ports: AreaNoteAssetPorts,
  ): Promise<readonly CommentsError[]> {
    const removals = await Promise.all(
      createdAssets.map((filename) => ports.removePng(filename)),
    );
    return removals.flatMap((removal) =>
      Either.isLeft(removal) ? [removal.left] : [],
    );
  }
}
