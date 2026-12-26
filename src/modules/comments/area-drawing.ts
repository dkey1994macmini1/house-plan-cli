import { Data } from "effect";
import * as Either from "effect/Either";
import type { Bounds } from "../plan/index.js";
import {
  type CommentsResult,
  commentFailure,
  commentSuccess,
} from "./model.js";
import {
  type AreaDrawingPayload,
  type DrawingPoint,
  decodeAreaDrawing,
  maxAreaDrawingPoints,
  maxAreaDrawingStrokes,
} from "./schema.js";

const areaBoundsEpsilon = 1e-6;

export type AreaDrawingRejection = Data.TaggedEnum<{
  Invalid: { readonly detail: string };
  OutsideBounds: Record<never, never>;
}>;

const AreaDrawingRejections = Data.taggedEnum<AreaDrawingRejection>();

/**
 * A validated area note drawing: payload decoding enforces the shared stroke
 * and point limits, and `withinBounds` enforces that every point lies inside
 * the selected area bounds (cm).
 */
export class AreaDrawing {
  private constructor(private readonly payloadValue: AreaDrawingPayload) {}

  static empty(): AreaDrawing {
    return new AreaDrawing({ strokes: [] });
  }

  static fromUnknown(
    input: unknown,
  ): Either.Either<AreaDrawing, AreaDrawingRejection> {
    const decoded = decodeAreaDrawing(input);
    return Either.isLeft(decoded)
      ? Either.left(AreaDrawingRejections.Invalid({ detail: decoded.left }))
      : Either.right(new AreaDrawing(decoded.right));
  }

  get strokes(): AreaDrawingPayload["strokes"] {
    return this.payloadValue.strokes;
  }

  toPayload(): AreaDrawingPayload {
    return this.payloadValue;
  }

  fitsWithin(bounds: Bounds): boolean {
    return this.payloadValue.strokes.every((stroke) =>
      stroke.points.every((point) => this.pointFitsWithin(point, bounds)),
    );
  }

  private pointFitsWithin(point: DrawingPoint, bounds: Bounds): boolean {
    const withinX = this.coordinateFitsWithin(
      point.x,
      bounds.x,
      bounds.x + bounds.width,
    );
    const withinY = this.coordinateFitsWithin(
      point.y,
      bounds.y,
      bounds.y + bounds.height,
    );
    return withinX && withinY;
  }

  private coordinateFitsWithin(
    coordinate: number,
    minimum: number,
    maximum: number,
  ): boolean {
    return (
      coordinate >= minimum - areaBoundsEpsilon &&
      coordinate <= maximum + areaBoundsEpsilon
    );
  }

  withinBounds(
    bounds: Bounds,
  ): Either.Either<AreaDrawing, AreaDrawingRejection> {
    return this.fitsWithin(bounds)
      ? Either.right(this)
      : Either.left(AreaDrawingRejections.OutsideBounds());
  }
}

const invalidDrawingHint = `Draw strokes with finite centimetre coordinates inside the selected area (at most ${maxAreaDrawingStrokes} strokes and ${maxAreaDrawingPoints.toLocaleString("en-US")} points).`;

const drawingFailure = (
  rejection: AreaDrawingRejection,
  subject: string,
): CommentsResult<never> =>
  AreaDrawingRejections.$match(rejection, {
    Invalid: ({ detail }) =>
      commentFailure(
        "invalid_input",
        `${subject} is invalid: ${detail}`,
        invalidDrawingHint,
      ),
    OutsideBounds: () =>
      commentFailure(
        "invalid_input",
        `${subject} points must lie inside the selected area bounds`,
        "Draw only inside the previewed area, then retry.",
      ),
  });

export const areaDrawingForBounds = (
  input: unknown,
  bounds: Bounds,
  subject = "Area drawing",
): CommentsResult<AreaDrawing> => {
  const parsed = AreaDrawing.fromUnknown(input);
  if (Either.isLeft(parsed)) return drawingFailure(parsed.left, subject);
  const fitted = parsed.right.withinBounds(bounds);
  if (Either.isLeft(fitted)) return drawingFailure(fitted.left, subject);
  return commentSuccess(fitted.right);
};
