import { SiteFeature, WallSegment } from "../plan/domain-objects.js";
import type {
  Bounds,
  Dimension,
  Opening,
  Point,
  SiteElement,
  Storey,
  Wall,
} from "../plan/model.js";
import {
  type OpeningThemeRoles,
  technicalOpeningRoles,
  themeRoleAttr,
} from "./dark-plan-theme.js";
import { eavesContours } from "./eaves-contour.js";

/** SVG user units: X right, Y mirrored down from the plan's up-positive Y. */
export const svgY = (value: number): number => -value;

export const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export type RenderEntityKind =
  | "room"
  | "wall"
  | "opening"
  | "object"
  | "stair"
  | "void"
  | "site";

/** Semantic data attributes that let the HTML viewer map SVG hit-targets back to plan domain entities. */
export const elementAttrs = (
  kind: RenderEntityKind,
  id: string,
  name: string,
  levelId: string,
): string =>
  ` data-kind="${escapeXml(kind)}" data-id="${escapeXml(id)}" data-name="${escapeXml(name)}" data-level-id="${escapeXml(levelId)}"`;

export const technicalGraphicsPalette: GraphicsPalette = {
  openingCut: "white",
  door: "#246",
  window: "#168",
};

/**
 * Colors of one drawing style. Geometry stays identical; a style only picks
 * stroke colors, so technical and presentation renderers share every formula.
 */
export type GraphicsPalette = Readonly<{
  openingCut: string;
  door: string;
  window: string;
}>;

export const renderWall = (
  wall: Storey["walls"][number],
  color = "black",
  interactive = false,
  levelId = "",
): string => {
  const attrs = interactive
    ? elementAttrs("wall", wall.id, wall.name, levelId)
    : "";
  if (wall.kind === "virtual") {
    const line = `<line class="wall-virtual" x1="${wall.a.x}" y1="${svgY(wall.a.y)}" x2="${wall.b.x}" y2="${svgY(wall.b.y)}" stroke="${color}" stroke-width="2" stroke-dasharray="10 8" stroke-opacity="0.45"${attrs}${themeRoleAttr(interactive, "wall-virtual")}/>`;
    if (!interactive) return line;
    return `${line}<line class="hit-stroke" x1="${wall.a.x}" y1="${svgY(wall.a.y)}" x2="${wall.b.x}" y2="${svgY(wall.b.y)}" stroke="transparent" stroke-width="18" pointer-events="stroke"${attrs}/>`;
  }
  return `<line x1="${wall.a.x}" y1="${svgY(wall.a.y)}" x2="${wall.b.x}" y2="${svgY(wall.b.y)}" stroke="${color}" stroke-width="${wall.thickness}" stroke-linecap="square"${attrs}${themeRoleAttr(interactive, "wall")}/>`;
};

export const terraceGridDefinition = (interactive = false): string =>
  `<pattern id="terrace-grid" width="35" height="35" patternUnits="userSpaceOnUse"><rect width="35" height="35" fill="#f5f3ee"${themeRoleAttr(interactive, "terrace-grid-fill")}/><path d="M 35 0 L 0 0 0 35" fill="none" stroke="#9a958b" stroke-width="1.5"${themeRoleAttr(interactive, "terrace-grid-stroke")}/></pattern>`;

const polygonSvgPoints = (points: readonly Point[]): string =>
  points.map((point) => `${point.x},${svgY(point.y)}`).join(" ");

const renderEavesOutline = (
  points: readonly Point[],
  interactive = false,
): string =>
  `<polygon class="site-eaves" points="${polygonSvgPoints(points)}" fill="none" stroke="#9e9990" stroke-width="2" stroke-dasharray="10 8" pointer-events="none"${themeRoleAttr(interactive, "site-eaves")}/>`;

const renderEavesTarget = (points: readonly Point[]): string =>
  `<polygon class="site-eaves-hit" points="${polygonSvgPoints(points)}" fill="none" stroke="transparent" stroke-width="2" pointer-events="stroke"/>`;

const renderEntryArrow = (
  site: SiteElement,
  bounds: Bounds,
  interactive = false,
): string => {
  const { x, y, width, height } = bounds;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const direction = site.direction ?? "south";
  const tipAndBase: readonly [Point, Point, Point] =
    direction === "south"
      ? [
          { x: cx, y },
          { x, y: y + height },
          { x: x + width, y: y + height },
        ]
      : direction === "north"
        ? [
            { x: cx, y: y + height },
            { x, y },
            { x: x + width, y },
          ]
        : direction === "east"
          ? [
              { x: x + width, y: cy },
              { x, y: y + height },
              { x, y },
            ]
          : [
              { x, y: cy },
              { x: x + width, y: y + height },
              { x: x + width, y },
            ];
  return `<polygon class="site-entry-arrow" points="${polygonSvgPoints(tipAndBase)}" fill="#5bc0eb" stroke="#2d89b0" stroke-width="2"${themeRoleAttr(interactive, "entry-arrow-fill", "entry-arrow-stroke")}/>`;
};

const renderDrivewayCanopy = (
  bounds: Bounds,
  points: readonly Point[],
  bordered = true,
  interactive = false,
): string => {
  const { x, y, width, height } = bounds;
  const outline = bordered
    ? ' stroke="#6e6a63" stroke-width="2"'
    : ' stroke="none"';
  const surfaceRoles = bordered
    ? ["driveway-fill", "driveway-stroke"]
    : ["driveway-fill"];
  const surfaceRole = themeRoleAttr(interactive, ...surfaceRoles);
  const ridgeRole = themeRoleAttr(interactive, "driveway-stroke");
  if (height > width) {
    const ridgeY1 = y + height * 0.35;
    const ridgeY2 = y + height * 0.65;
    const ridgeX = x + width * 0.28;
    return `<g class="site-driveway"><polygon points="${polygonSvgPoints(points)}" fill="#fcfbf9"${outline}${surfaceRole}/><line x1="${x + width}" y1="${svgY(y)}" x2="${ridgeX}" y2="${svgY(ridgeY1)}" stroke="#6e6a63" stroke-width="1.8"${ridgeRole}/><line x1="${x + width}" y1="${svgY(y + height)}" x2="${ridgeX}" y2="${svgY(ridgeY2)}" stroke="#6e6a63" stroke-width="1.8"${ridgeRole}/><line x1="${ridgeX}" y1="${svgY(ridgeY1)}" x2="${ridgeX}" y2="${svgY(ridgeY2)}" stroke="#6e6a63" stroke-width="1.8"${ridgeRole}/><line x1="${x}" y1="${svgY(y)}" x2="${ridgeX}" y2="${svgY(ridgeY1)}" stroke="#6e6a63" stroke-width="1.2" stroke-opacity="0.5"${ridgeRole}/><line x1="${x}" y1="${svgY(y + height)}" x2="${ridgeX}" y2="${svgY(ridgeY2)}" stroke="#6e6a63" stroke-width="1.2" stroke-opacity="0.5"${ridgeRole}/></g>`;
  }
  const ridgeX1 = x + width * 0.35;
  const ridgeX2 = x + width * 0.65;
  const ridgeY = y + height * 0.72;
  return `<g class="site-driveway"><polygon points="${polygonSvgPoints(points)}" fill="#fcfbf9"${outline}${surfaceRole}/><line x1="${x}" y1="${svgY(y)}" x2="${ridgeX1}" y2="${svgY(ridgeY)}" stroke="#6e6a63" stroke-width="1.8"${ridgeRole}/><line x1="${x + width}" y1="${svgY(y)}" x2="${ridgeX2}" y2="${svgY(ridgeY)}" stroke="#6e6a63" stroke-width="1.8"${ridgeRole}/><line x1="${ridgeX1}" y1="${svgY(ridgeY)}" x2="${ridgeX2}" y2="${svgY(ridgeY)}" stroke="#6e6a63" stroke-width="1.8"${ridgeRole}/><line x1="${x}" y1="${svgY(y + height)}" x2="${ridgeX1}" y2="${svgY(ridgeY)}" stroke="#6e6a63" stroke-width="1.2" stroke-opacity="0.5"${ridgeRole}/><line x1="${x + width}" y1="${svgY(y + height)}" x2="${ridgeX2}" y2="${svgY(ridgeY)}" stroke="#6e6a63" stroke-width="1.2" stroke-opacity="0.5"${ridgeRole}/></g>`;
};

const renderSiteShape = (
  site: SiteElement,
  bounds: Bounds,
  points: readonly Point[],
  bordered = true,
  interactive = false,
): string => {
  switch (site.variant) {
    case "terrace":
    case "porch":
      return `<polygon class="site-${site.variant}" points="${polygonSvgPoints(points)}" fill="url(#terrace-grid)" stroke="#7a756c" stroke-width="2"${themeRoleAttr(interactive, `site-${site.variant}`)}/>`;
    case "driveway":
      return renderDrivewayCanopy(bounds, points, bordered, interactive);
    case "eaves":
      return renderEavesOutline(points, interactive);
    case "column":
      return `<polygon class="site-column" points="${polygonSvgPoints(points)}" fill="#2b3332" stroke="#2b3332" stroke-width="2"${themeRoleAttr(interactive, "column")}/>`;
    case "entry_arrow":
      return renderEntryArrow(site, bounds, interactive);
  }
};

const renderSiteElement = (
  feature: SiteFeature,
  outlined: boolean,
  canopies: ReadonlySet<SiteFeature>,
  interactive: boolean,
  levelId: string,
): string => {
  const site = feature.value;
  const points = feature.polygonPoints;
  const bounds = feature.bounds;
  if (points.length < 3 || !bounds) return "";
  const inner = outlined
    ? ""
    : renderSiteShape(
        site,
        bounds,
        points,
        !canopies.has(feature),
        interactive,
      );
  const hit =
    interactive && site.variant === "eaves" ? renderEavesTarget(points) : "";
  return interactive
    ? `<g${elementAttrs("site", site.id, site.name, levelId)}>${inner}${hit}</g>`
    : inner;
};

export const renderSiteElementsLayer = (
  sites: readonly SiteElement[] | undefined,
  interactive = false,
  levelId = "",
  walls: readonly Wall[] = [],
): string => {
  const features = (sites ?? []).map((site) => new SiteFeature(site));
  const { outlined, canopies, rings } = eavesContours(features, walls);
  const symbols = features
    .map((feature) =>
      renderSiteElement(
        feature,
        outlined.has(feature),
        canopies,
        interactive,
        levelId,
      ),
    )
    .join("");
  return (
    symbols +
    rings.map((ring) => renderEavesOutline(ring, interactive)).join("")
  );
};

/** Two panels offset to either side of the wall axis, overlapping in the middle like a slider track. */
const renderSlidingDoor = (
  opening: Opening,
  wall: WallSegment,
  color: string,
  interactive: boolean,
  roles: OpeningThemeRoles,
): string => {
  const { start, end } = wall.openingEndpoints(opening);
  const horizontal = wall.value.a.y === wall.value.b.y;
  const offset = wall.value.thickness / 4;
  const panelShare = 0.55;
  const along = (from: Point, towards: Point): Point => ({
    x: from.x + (towards.x - from.x) * panelShare,
    y: from.y + (towards.y - from.y) * panelShare,
  });
  const shifted = (point: Point, side: 1 | -1): Point =>
    horizontal
      ? { x: point.x, y: point.y + side * offset }
      : { x: point.x + side * offset, y: point.y };
  const panel = (from: Point, to: Point, side: 1 | -1): string => {
    const a = shifted(from, side);
    const b = shifted(to, side);
    return `<line x1="${a.x}" y1="${svgY(a.y)}" x2="${b.x}" y2="${svgY(b.y)}" stroke="${color}" stroke-width="4"${themeRoleAttr(interactive, roles.doorStroke)}/>`;
  };
  return `<g class="door-sliding">${panel(start, along(start, end), 1)}${panel(along(end, start), end, -1)}</g>`;
};

/** Full-width sectional overhead door: solid panel line, panel joints and a dashed track cue. */
const renderOverheadDoor = (
  opening: Opening,
  wall: WallSegment,
  color: string,
  interactive: boolean,
  roles: OpeningThemeRoles,
): string => {
  const { start, end } = wall.openingEndpoints(opening);
  const horizontal = wall.value.a.y === wall.value.b.y;
  const trackOffset = Math.max(3, wall.value.thickness / 4);
  const jointHalf = Math.max(2, wall.value.thickness * 0.22);
  const trackStart = horizontal
    ? { x: start.x, y: start.y + trackOffset }
    : { x: start.x + trackOffset, y: start.y };
  const trackEnd = horizontal
    ? { x: end.x, y: end.y + trackOffset }
    : { x: end.x + trackOffset, y: end.y };
  const joint = (share: number): string => {
    const point = {
      x: start.x + (end.x - start.x) * share,
      y: start.y + (end.y - start.y) * share,
    };
    return horizontal
      ? `<line class="door-overhead-joint" x1="${point.x}" y1="${svgY(point.y - jointHalf)}" x2="${point.x}" y2="${svgY(point.y + jointHalf)}" stroke="${color}" stroke-width="1.5"${themeRoleAttr(interactive, roles.doorStroke)}/>`
      : `<line class="door-overhead-joint" x1="${point.x - jointHalf}" y1="${svgY(point.y)}" x2="${point.x + jointHalf}" y2="${svgY(point.y)}" stroke="${color}" stroke-width="1.5"${themeRoleAttr(interactive, roles.doorStroke)}/>`;
  };
  const strokeRole = themeRoleAttr(interactive, roles.doorStroke);
  return `<g class="door-overhead"><line class="door-overhead-panel" x1="${start.x}" y1="${svgY(start.y)}" x2="${end.x}" y2="${svgY(end.y)}" stroke="${color}" stroke-width="4"${strokeRole}/><line class="door-overhead-track" x1="${trackStart.x}" y1="${svgY(trackStart.y)}" x2="${trackEnd.x}" y2="${svgY(trackEnd.y)}" stroke="${color}" stroke-width="1.5" stroke-dasharray="7 5"${strokeRole}/>${joint(1 / 3)}${joint(2 / 3)}</g>`;
};

type DoorSwingGeometry = Readonly<{
  hinge: Point;
  openLeaf: Point;
  closedLeafAt: string;
  openLeafAt: string;
  arcToOpenLeaf: string;
}>;

const doorSwing = (
  opening: Opening,
  wall: WallSegment,
): DoorSwingGeometry | undefined => {
  const geometry = wall.doorGeometry(opening);
  if (!geometry) return undefined;
  const sweep = opening.hinge === "left" ? 1 : 0;
  const closedLeafAt = `${geometry.closedLeaf.x} ${svgY(geometry.closedLeaf.y)}`;
  const openLeafAt = `${geometry.openLeaf.x} ${svgY(geometry.openLeaf.y)}`;
  return {
    hinge: geometry.hinge,
    openLeaf: geometry.openLeaf,
    closedLeafAt,
    openLeafAt,
    arcToOpenLeaf: `A${opening.width} ${opening.width} 0 0 ${sweep} ${openLeafAt}`,
  };
};

export const renderDoor = (
  opening: Opening,
  wall: WallSegment,
  color = technicalGraphicsPalette.door,
  interactive = false,
  roles: OpeningThemeRoles = technicalOpeningRoles,
): string => {
  if (opening.variant === "overhead")
    return renderOverheadDoor(opening, wall, color, interactive, roles);
  if (opening.variant === "sliding")
    return renderSlidingDoor(opening, wall, color, interactive, roles);
  const swing = doorSwing(opening, wall);
  if (!swing) return "";
  return `<line class="door-leaf" x1="${swing.hinge.x}" y1="${svgY(swing.hinge.y)}" x2="${swing.openLeaf.x}" y2="${svgY(swing.openLeaf.y)}" stroke="${color}" stroke-width="4"${themeRoleAttr(interactive, roles.doorStroke)}/><circle class="door-hinge" cx="${swing.hinge.x}" cy="${svgY(swing.hinge.y)}" r="5" fill="${color}"${themeRoleAttr(interactive, roles.doorFill)}/><path class="door-swing" d="M${swing.closedLeafAt} ${swing.arcToOpenLeaf}" fill="none" stroke="${color}" stroke-dasharray="8 5"${themeRoleAttr(interactive, roles.doorStroke)}/>`;
};

export const renderWindow = (
  opening: Opening,
  wall: WallSegment,
  color = technicalGraphicsPalette.window,
  interactive = false,
  roles: OpeningThemeRoles = technicalOpeningRoles,
): string => {
  const { start, end } = wall.openingEndpoints(opening);
  const horizontal = wall.value.a.y === wall.value.b.y;
  const offset = wall.value.thickness / 4;
  const first = horizontal
    ? {
        start: { x: start.x, y: start.y - offset },
        end: { x: end.x, y: end.y - offset },
      }
    : {
        start: { x: start.x - offset, y: start.y },
        end: { x: end.x - offset, y: end.y },
      };
  const second = horizontal
    ? {
        start: { x: start.x, y: start.y + offset },
        end: { x: end.x, y: end.y + offset },
      }
    : {
        start: { x: start.x + offset, y: start.y },
        end: { x: end.x + offset, y: end.y },
      };
  const windowRole = themeRoleAttr(interactive, roles.windowStroke);
  return `<g class="window"><line x1="${first.start.x}" y1="${svgY(first.start.y)}" x2="${first.end.x}" y2="${svgY(first.end.y)}" stroke="${color}" stroke-width="4"${windowRole}/><line x1="${second.start.x}" y1="${svgY(second.start.y)}" x2="${second.end.x}" y2="${svgY(second.end.y)}" stroke="${color}" stroke-width="4"${windowRole}/></g>`;
};

const openingHost = (opening: Opening, storey: Storey) =>
  storey.walls.find((wall) => wall.name === opening.wall);

const openingCutout = (
  start: Point,
  end: Point,
  thickness: number,
  palette: GraphicsPalette,
  interactive: boolean,
): string =>
  `<line x1="${start.x}" y1="${svgY(start.y)}" x2="${end.x}" y2="${svgY(end.y)}" stroke="${palette.openingCut}" stroke-width="${thickness + 4}"${themeRoleAttr(interactive, "opening-cut")}/>`;

const openingHitFootprint = (
  start: Point,
  end: Point,
  thickness: number,
): string => {
  const half = Math.max(thickness / 2, 1);
  const left = Math.min(start.x, end.x) - half;
  const top = svgY(Math.max(start.y, end.y) + half);
  const width = Math.abs(end.x - start.x) + 2 * half;
  const height = Math.abs(end.y - start.y) + 2 * half;
  return `<rect class="opening-hit" x="${left}" y="${top}" width="${width}" height="${height}" fill="transparent" pointer-events="all"/>`;
};

const doorSwingHitSector = (opening: Opening, wall: WallSegment): string => {
  const swing = doorSwing(opening, wall);
  if (!swing) return "";
  const path = `M${swing.hinge.x} ${svgY(swing.hinge.y)} L${swing.closedLeafAt} ${swing.arcToOpenLeaf} Z`;
  return `<path class="opening-hit" d="${path}" fill="transparent" pointer-events="all"/>`;
};

export const renderOpening = (
  opening: Opening,
  storey: Storey,
  palette = technicalGraphicsPalette,
  interactive = false,
  roles: OpeningThemeRoles = technicalOpeningRoles,
): string => {
  const host = openingHost(opening, storey);
  if (!host) return "";
  const wall = new WallSegment(host);
  const { start, end } = wall.openingEndpoints(opening);
  const cutout = openingCutout(
    start,
    end,
    host.thickness,
    palette,
    interactive,
  );
  const inner = `${cutout}${opening.type === "door" ? renderDoor(opening, wall, palette.door, interactive, roles) : renderWindow(opening, wall, palette.window, interactive, roles)}`;
  if (!interactive) return inner;
  const hitStroke = `<line class="hit-stroke" x1="${start.x}" y1="${svgY(start.y)}" x2="${end.x}" y2="${svgY(end.y)}" stroke="transparent" stroke-width="18" pointer-events="stroke"/>`;
  const hitFootprint = openingHitFootprint(start, end, host.thickness);
  const hitSwing = doorSwingHitSector(opening, wall);
  return `<g class="opening"${elementAttrs("opening", opening.id, opening.name, storey.levelId)}>${inner}${hitStroke}${hitFootprint}${hitSwing}</g>`;
};

const dimensionLength = (dimension: Dimension): number =>
  Math.hypot(dimension.b.x - dimension.a.x, dimension.b.y - dimension.a.y);

export const dimensionSegment = (
  dimension: Dimension,
): Readonly<{
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  isVertical: boolean;
}> => {
  const dx = dimension.b.x - dimension.a.x;
  const dy = dimension.b.y - dimension.a.y;
  const length = Math.hypot(dx, dy);
  const nx = length === 0 ? 0 : -dy / length;
  const ny = length === 0 ? 1 : dx / length;
  return {
    x1: dimension.a.x + nx * dimension.offset,
    y1: dimension.a.y + ny * dimension.offset,
    x2: dimension.b.x + nx * dimension.offset,
    y2: dimension.b.y + ny * dimension.offset,
    isVertical: Math.abs(dy) > Math.abs(dx),
  };
};

export const renderDimension = (
  dimension: Dimension,
  interactive = false,
): string => {
  const seg = dimensionSegment(dimension);
  const midX = (seg.x1 + seg.x2) / 2;
  const midY = svgY((seg.y1 + seg.y2) / 2);
  const transform = seg.isVertical
    ? ` transform="rotate(-90 ${midX} ${midY})"`
    : "";
  return `<g><line x1="${seg.x1}" y1="${svgY(seg.y1)}" x2="${seg.x2}" y2="${svgY(seg.y2)}" stroke="#666"${themeRoleAttr(interactive, "technical-dimension-line")}/><text x="${midX}" y="${midY}"${transform}${themeRoleAttr(interactive, "technical-dimension-text")}>${dimensionLength(dimension)} cm</text></g>`;
};

/** Paper-space bounds of a drawn dimension line, used to keep it in the viewport. */
export const dimensionPaperBounds = (dimension: Dimension): Bounds => {
  const seg = dimensionSegment(dimension);
  const x1 = Math.min(seg.x1, seg.x2);
  const x2 = Math.max(seg.x1, seg.x2);
  const y1 = Math.min(seg.y1, seg.y2);
  const y2 = Math.max(seg.y1, seg.y2);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
};
