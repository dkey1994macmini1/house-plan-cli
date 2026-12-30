import { PlanObject, SiteFeature } from "../plan/domain-objects.js";
import { boundsOverlap } from "../plan/geometry.js";
import type {
  Bounds,
  Dimension,
  HousePlan,
  ObjectBox,
  ResolvedStorey,
  Storey,
} from "../plan/model.js";
import { resolvePlan } from "../plan/resolution.js";
import { estimatedTextWidth, wrapText } from "./label-placement.js";
import { dimensionSegment, svgY } from "./plan-graphics.js";
import { paperRect, unionBounds } from "./presentation-bounds.js";

export const furnitureLabelFontSize = 14;

export type LevelLegendObject = Readonly<{
  key: string;
  objectId: string;
  name: string;
  label: string;
}>;

export type LevelLegendData = Readonly<{
  objects: readonly LevelLegendObject[];
  annotations: readonly string[];
  deferredDimensions: readonly string[];
}>;

export type FurnitureLabelLayout = Readonly<{
  object: ObjectBox;
  key: string;
  shapeOnly: boolean;
  fits: boolean;
  lines: readonly string[];
}>;

/** One label layout per authored object, matching the furniture layer's rendering rules. */
export const furnitureLabelLayouts = (
  storey: Storey,
): readonly FurnitureLabelLayout[] =>
  storey.objects.map((object, index) => {
    const key = `O${index + 1}`;
    if (
      object.kind === "fireplace" ||
      (object.kind && object.label.trim() === "")
    )
      return { object, key, shapeOnly: true, fits: true, lines: [] };
    const bounds = new PlanObject(object).bounds;
    const lines = wrapText(
      object.label,
      furnitureLabelFontSize,
      Math.max(12, bounds.width - 12),
    );
    const fits =
      lines.length * furnitureLabelFontSize * 1.25 <= bounds.height - 10 &&
      lines.every(
        (line) =>
          estimatedTextWidth(line, furnitureLabelFontSize) <= bounds.width - 10,
      );
    return { object, key, shapeOnly: false, fits, lines };
  });

/** Paper-space drawable box for a resolved storey, with the presentation minimum width. */
export const presentationContentPaper = (
  storey: Storey,
  resolved: ResolvedStorey,
): Bounds => {
  const contentPlanBounds = unionBounds([
    resolved.bounds,
    ...storey.walls.flatMap((wall) => [
      {
        x: Math.min(wall.a.x, wall.b.x) - wall.thickness / 2,
        y: Math.min(wall.a.y, wall.b.y) - wall.thickness / 2,
        width: Math.abs(wall.a.x - wall.b.x) + wall.thickness,
        height: Math.abs(wall.a.y - wall.b.y) + wall.thickness,
      },
    ]),
    ...(storey.sites ?? []).flatMap((site) => {
      const bounds = new SiteFeature(site).bounds;
      return bounds ? [bounds] : [];
    }),
    ...storey.stairs.map((stair) => stair.bounds),
    ...storey.voids.map((voidItem) => voidItem.bounds),
    ...storey.objects.map((object) => new PlanObject(object).bounds),
  ]);
  const geometryPaper = paperRect(contentPlanBounds);
  return {
    ...geometryPaper,
    width: Math.max(840, geometryPaper.width),
  };
};

export const dimensionNoteText = (dimension: Dimension): string =>
  `${dimension.name}: ${Math.hypot(dimension.b.x - dimension.a.x, dimension.b.y - dimension.a.y)} cm`;

/** Whether a dimension's rendered line and label box stay inside the plan paper. */
export const dimensionFitsContentPaper = (
  dimension: Dimension,
  contentPaperBounds: Bounds,
): boolean => {
  const seg = dimensionSegment(dimension);
  const y1Svg = svgY(seg.y1);
  const y2Svg = svgY(seg.y2);
  const minX = Math.min(seg.x1, seg.x2);
  const minY = Math.min(y1Svg, y2Svg);
  const lineBounds = {
    x: minX,
    y: minY,
    width: Math.max(Math.abs(seg.x2 - seg.x1), 20),
    height: Math.max(Math.abs(y2Svg - y1Svg), 20),
  };
  const inside = (target: Bounds): boolean =>
    boundsOverlap(target, contentPaperBounds) ||
    (target.x + target.width >= contentPaperBounds.x &&
      target.x <= contentPaperBounds.x + contentPaperBounds.width);
  return (
    inside(lineBounds) &&
    minY >= contentPaperBounds.y &&
    minY + lineBounds.height <= contentPaperBounds.y + contentPaperBounds.height
  );
};

/** Structured per-storey legend data shared by the HTML viewer and live refresh payloads. */
export const extractLevelLegend = (
  plan: HousePlan,
  storey: Storey,
): LevelLegendData => {
  const resolved = resolvePlan(plan).storeys.find(
    (candidate) => candidate.id === storey.id,
  );
  if (!resolved)
    throw new Error(`Cannot extract legend for unknown storey '${storey.id}'`);
  const contentPaper = presentationContentPaper(storey, resolved);
  return {
    objects: furnitureLabelLayouts(storey)
      .filter((layout) => !layout.shapeOnly && !layout.fits)
      .map((layout) => ({
        key: layout.key,
        objectId: layout.object.id,
        name: layout.object.name,
        label: layout.object.label,
      })),
    annotations: storey.annotations.map((annotation) => annotation.text),
    deferredDimensions: storey.dimensions
      .filter(
        (dimension) => !dimensionFitsContentPaper(dimension, contentPaper),
      )
      .map(dimensionNoteText),
  };
};
