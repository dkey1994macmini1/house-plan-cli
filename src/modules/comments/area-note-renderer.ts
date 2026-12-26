import * as Option from "effect/Option";
import type { Bounds, HousePlan, Storey } from "../plan/index.js";
import {
  defaultCropWidth,
  renderCroppedPresentationSvg,
  type SvgRasterViewport,
} from "../render/crop-renderer.js";
import { svgY } from "../render/plan-graphics.js";
import {
  renderPng,
  renderPngViewport,
} from "../render/raster/resvg-adapter.js";
import {
  fitRasterToWidth,
  maxPngHeight,
  maxPngWidth,
  minPngHeight,
  minPngWidth,
} from "../render/render-options.js";
import type { AreaDrawing } from "./area-drawing.js";
import {
  type CommentsResult,
  commentFailure,
  commentSuccess,
} from "./model.js";
import {
  type FreehandStrokeOptions,
  strokeToSvgPath,
} from "./perfect-freehand.js";

export const areaStrokeColor = "#E67E22";

/** Shared SVG path attributes for server markup and the inlined viewer. */
export const areaStrokeAttributes = {
  className: "area-stroke",
  fill: areaStrokeColor,
  fillRule: "nonzero",
} as const;

/** Shared per-area stroke options so preview and rasterized PNG match 1:1. */
export function areaStrokeOptionsForBounds(bounds: {
  width: number;
  height: number;
}): FreehandStrokeOptions {
  const minSide = Math.min(bounds.width, bounds.height);
  const size = Math.max(6, minSide * 0.025);
  return {
    size,
    thinning: 0.5,
    smoothing: 0.5,
    streamline: 0.5,
    last: true,
  };
}

type AnnotatedAreaPng = Readonly<{
  bytes: Buffer;
  width: number;
  height: number;
}>;

/**
 * Rendering-intent owner for the area note marker strokes: turns an
 * `AreaDrawing` into the grouped perfect-freehand SVG overlay using the shared
 * stroke options and path attributes.
 */
export class AreaStrokeOverlay {
  private constructor(private readonly paths: readonly string[]) {}

  static forDrawing(drawing: AreaDrawing, boundsCm: Bounds): AreaStrokeOverlay {
    const options = areaStrokeOptionsForBounds(boundsCm);
    const paths = drawing.strokes.flatMap((stroke) => {
      const path = AreaStrokeOverlay.pathForStroke(stroke, options);
      return path.length > 0 ? [path] : [];
    });
    return new AreaStrokeOverlay(paths);
  }

  toSvgMarkup(): string {
    if (this.paths.length === 0) return "";
    const pathMarkup = this.paths
      .map((path) => AreaStrokeOverlay.pathMarkup(path))
      .join("");
    return `<g class="area-drawing">${pathMarkup}</g>`;
  }

  private static pathForStroke(
    stroke: AreaDrawing["strokes"][number],
    options: FreehandStrokeOptions,
  ): string {
    return strokeToSvgPath(
      stroke.points.map((point) => ({ x: point.x, y: svgY(point.y) })),
      options,
    );
  }

  private static pathMarkup(path: string): string {
    return `<path class="${areaStrokeAttributes.className}" d="${path}" fill="${areaStrokeAttributes.fill}" fill-rule="${areaStrokeAttributes.fillRule}"/>`;
  }
}

const annotatedAreaSvg = (
  plan: HousePlan,
  storey: Storey,
  boundsCm: Bounds,
  drawing: AreaDrawing,
  rasterViewport?: SvgRasterViewport,
): string => {
  const overlay = AreaStrokeOverlay.forDrawing(drawing, boundsCm).toSvgMarkup();
  return renderCroppedPresentationSvg(
    plan,
    storey,
    boundsCm,
    overlay,
    rasterViewport,
  );
};

export const renderAnnotatedAreaSvg = (
  plan: HousePlan,
  storey: Storey,
  boundsCm: Bounds,
  drawing: AreaDrawing,
): Readonly<{ svg: string }> => ({
  svg: annotatedAreaSvg(plan, storey, boundsCm, drawing),
});

/**
 * Pixel target that keeps an exact `boundsCm` crop inside the PNG raster
 * guards. Exact pixel dimensions clamp to the guard limit when the bounds
 * aspect cannot derive a height within the guards; the viewBox never expands
 * beyond the selected area.
 */
class AreaRasterFit {
  private constructor(
    readonly width: number,
    private readonly height?: number,
  ) {}

  static forBounds(boundsCm: Bounds): AreaRasterFit {
    const preferredWidth = Math.min(defaultCropWidth, maxPngWidth);
    if (AreaRasterFit.fitsAtWidth(boundsCm, preferredWidth))
      return new AreaRasterFit(preferredWidth);
    if (AreaRasterFit.fitsAtWidth(boundsCm, maxPngWidth))
      return new AreaRasterFit(maxPngWidth);
    const fittedWidth = AreaRasterFit.fittingWidthForTallBounds(
      boundsCm,
      preferredWidth,
    );
    if (fittedWidth !== undefined) return new AreaRasterFit(fittedWidth);
    return AreaRasterFit.clampedToRasterGuards(boundsCm);
  }

  get viewport(): SvgRasterViewport | undefined {
    if (this.height === undefined) return undefined;
    return { width: this.width, height: this.height };
  }

  private static clampedToRasterGuards(boundsCm: Bounds): AreaRasterFit {
    return boundsCm.width >= boundsCm.height
      ? new AreaRasterFit(maxPngWidth, minPngHeight)
      : new AreaRasterFit(minPngWidth, maxPngHeight);
  }

  private static fitsAtWidth(boundsCm: Bounds, width: number): boolean {
    return fitRasterToWidth(boundsCm.width, boundsCm.height, width).ok;
  }

  private static fittingWidthForTallBounds(
    boundsCm: Bounds,
    upperBound: number,
  ): number | undefined {
    let low = minPngWidth;
    let high = upperBound;
    let best: number | undefined;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (AreaRasterFit.fitsAtWidth(boundsCm, middle)) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return best;
  }
}

/** Deterministic annotated area note PNG rasterized through `@resvg/resvg-js`. */
export const renderAnnotatedAreaPng = async (
  plan: HousePlan,
  levelId: string,
  boundsCm: Bounds,
  drawing: AreaDrawing,
): Promise<CommentsResult<AnnotatedAreaPng>> => {
  const storey = Option.fromNullable(
    plan.storeys.find((candidate) => candidate.levelId === levelId),
  );
  if (Option.isNone(storey))
    return commentFailure(
      "not_found",
      `Level id '${levelId}' no longer exists in the plan`,
      "Reopen the thread against the current plan or create a new area note.",
    );
  const fitted = AreaRasterFit.forBounds(boundsCm);
  const viewport = fitted.viewport;
  const svg = annotatedAreaSvg(plan, storey.value, boundsCm, drawing, viewport);
  const image = viewport
    ? await renderPngViewport(svg, viewport.width, viewport.height)
    : await renderPng(svg, fitted.width);
  return commentSuccess({
    bytes: image.bytes,
    width: image.width,
    height: image.height,
  });
};
