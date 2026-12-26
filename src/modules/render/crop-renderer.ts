import {
  type Bounds,
  type HousePlan,
  PlanObject,
  resolvePlan,
  SiteFeature,
  type Storey,
  WallSegment,
} from "../plan/index.js";
import { svgY } from "./plan-graphics.js";
import { unionBounds } from "./presentation-bounds.js";
import { renderPresentationSvg } from "./presentation-renderer.js";
import { renderPng } from "./raster/resvg-adapter.js";

export const defaultCropWidth = 1200;

export type CropRenderOptions = Readonly<{
  /** Output PNG pixel width; defaults to 1200 and stays within the raster guard. */
  width?: number;
  /** Extra padding per side, as a fraction of the selected bounds. */
  marginRatio?: number;
  /** Minimum padding per side in plan centimetres. */
  minPaddingCm?: number;
}>;

export type CropPng = Readonly<{
  bytes: Buffer;
  width: number;
  height: number;
  cropBoundsCm: Bounds;
}>;

const contentBoundsOf = (plan: HousePlan, storey: Storey): Bounds => {
  const resolved = resolvePlan(plan).storeys.find(
    (candidate) => candidate.id === storey.id,
  );
  if (!resolved) throw new Error(`Cannot render unknown storey '${storey.id}'`);
  const boxes: Bounds[] = [resolved.bounds];
  for (const wall of storey.walls)
    boxes.push(new WallSegment(wall).occupiedBounds);
  for (const site of storey.sites ?? []) {
    const bounds = new SiteFeature(site).bounds;
    if (bounds) boxes.push(bounds);
  }
  for (const stair of storey.stairs) boxes.push(stair.bounds);
  for (const voidItem of storey.voids) boxes.push(voidItem.bounds);
  for (const object of storey.objects)
    boxes.push(new PlanObject(object).bounds);
  const union = unionBounds(boxes);
  return union.width > 0 && union.height > 0 ? union : resolved.bounds;
};

const clampToStorey = (
  wanted: Bounds,
  storeyBounds: Bounds,
): Bounds | undefined => {
  if (storeyBounds.width <= 0 || storeyBounds.height <= 0) return undefined;
  const x1 = Math.max(wanted.x, storeyBounds.x);
  const y1 = Math.max(wanted.y, storeyBounds.y);
  const x2 = Math.min(
    wanted.x + wanted.width,
    storeyBounds.x + storeyBounds.width,
  );
  const y2 = Math.min(
    wanted.y + wanted.height,
    storeyBounds.y + storeyBounds.height,
  );
  if (x2 <= x1 || y2 <= y1) return undefined;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
};

/** Area bounds plus a proportional margin (min 100 cm), clamped to the storey extent. */
export const cropBoundsFor = (
  storeyBounds: Bounds,
  selected: Bounds,
  options: CropRenderOptions = {},
): Bounds => {
  const ratio = options.marginRatio ?? 0.25;
  const minPadding = options.minPaddingCm ?? 100;
  const marginX = Math.max(selected.width * ratio, minPadding);
  const marginY = Math.max(selected.height * ratio, minPadding);
  const wanted: Bounds = {
    x: selected.x - marginX,
    y: selected.y - marginY,
    width: selected.width + 2 * marginX,
    height: selected.height + 2 * marginY,
  };
  return (
    clampToStorey(wanted, storeyBounds) ??
    clampToStorey(selected, storeyBounds) ??
    selected
  );
};

const renderSelectionHighlight = (
  selected: Bounds,
  cropBoundsCm: Bounds,
): string => {
  const strokeWidth =
    Math.round(
      Math.max(2, Math.min(cropBoundsCm.width, cropBoundsCm.height) * 0.012) *
        10,
    ) / 10;
  return `<rect class="selection-highlight" x="${selected.x}" y="${svgY(selected.y + selected.height)}" width="${selected.width}" height="${selected.height}" fill="#1553E8" fill-opacity="0.08" stroke="#1553E8" stroke-width="${strokeWidth}"/>`;
};

export type SvgRasterViewport = Readonly<{ width: number; height: number }>;

/**
 * Presentation-style SVG cropped to an explicit viewBox bounds, appending an
 * optional SVG layer such as a selection highlight or area-note strokes. An
 * optional raster viewport pins the output pixel size for exact crops whose
 * aspect cannot stay inside the raster guards.
 */
export const renderCroppedPresentationSvg = (
  plan: HousePlan,
  storey: Storey,
  cropBoundsCm: Bounds,
  layer = "",
  rasterViewport?: SvgRasterViewport,
): string => {
  const presentation = renderPresentationSvg(plan, storey, "axis");
  const inner = presentation.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  const viewX = cropBoundsCm.x;
  const viewY = svgY(cropBoundsCm.y + cropBoundsCm.height);
  const viewport = rasterViewport
    ? ` width="${rasterViewport.width}" height="${rasterViewport.height}" preserveAspectRatio="none"`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${viewport} viewBox="${viewX} ${viewY} ${cropBoundsCm.width} ${cropBoundsCm.height}" font-family="DejaVu Sans, sans-serif">${inner}${layer}</svg>`;
};

/** Presentation-style SVG cropped to the padded selection with a #1553E8 highlight box. */
export const renderCropSvg = (
  plan: HousePlan,
  storey: Storey,
  selected: Bounds,
  options: CropRenderOptions = {},
): Readonly<{ svg: string; cropBoundsCm: Bounds }> => {
  const storeyBounds = contentBoundsOf(plan, storey);
  const cropBoundsCm = cropBoundsFor(storeyBounds, selected, options);
  const highlight = renderSelectionHighlight(selected, cropBoundsCm);
  const svg = renderCroppedPresentationSvg(
    plan,
    storey,
    cropBoundsCm,
    highlight,
  );
  return { svg, cropBoundsCm };
};

export const renderCropPng = async (
  plan: HousePlan,
  levelId: string,
  selected: Bounds,
  options: CropRenderOptions = {},
): Promise<CropPng> => {
  const storey = plan.storeys.find(
    (candidate) => candidate.levelId === levelId,
  );
  if (!storey)
    throw new Error(`Unknown level id '${levelId}' when rendering a crop.`);
  const { svg, cropBoundsCm } = renderCropSvg(plan, storey, selected, options);
  const image = await renderPng(svg, options.width ?? defaultCropWidth);
  return {
    bytes: image.bytes,
    width: image.width,
    height: image.height,
    cropBoundsCm,
  };
};
