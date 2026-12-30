import { PlanObject, SiteFeature } from "../plan/domain-objects.js";
import { boundsOverlap } from "../plan/geometry.js";
import type {
  Bounds,
  Dimension,
  HousePlan,
  ResolvedRoom,
  Storey,
} from "../plan/model.js";
import { resolvePlan } from "../plan/resolution.js";
import { compassDirectionFor } from "../plan/site.js";
import {
  type DerivedFace,
  DerivedTopology,
  pointStrictlyInsideFace,
} from "../plan/topology.js";
import {
  renderStairsLayer,
  renderVoidsLayer,
  voidHatchDefinition,
} from "./circulation-layer.js";
import { presentationOpeningRoles, themeRoleAttr } from "./dark-plan-theme.js";
import {
  centeredLabelPoint,
  estimatedTextWidth,
  labelObstacles,
} from "./label-placement.js";
import { renderObjectSymbol } from "./objects-layer.js";
import {
  dimensionSegment,
  elementAttrs,
  escapeXml,
  type GraphicsPalette,
  renderOpening,
  renderSiteElementsLayer,
  renderWall,
  svgY,
  terraceGridDefinition,
} from "./plan-graphics.js";
import { paperRect, unionBounds } from "./presentation-bounds.js";
import {
  floorThemeFor,
  type PresentationPalette,
  presentationPalette,
} from "./presentation-palette.js";
import type { AreaMode } from "./render-options.js";
import type { RenderSvgOptions } from "./svg-renderer.js";

/** Deterministic layout metrics: every band is derived from the plan, never from plan names. */
const paperMargin = 80;
const headerHeight = 300;
const interactiveHeaderHeight = 140;
const headerGap = 70;
const notesGap = 70;
const notesLineHeight = 34;
const notesFontSize = 22;
const notesPadding = 30;
const areaLabelFontSize = 20;
const furnitureLabelFontSize = 14;

const areaCm2ToM2 = (areaCm2: number, areaMode: AreaMode = "axis"): string =>
  `${(areaCm2 / 10000).toFixed(areaMode === "net" ? 2 : 1).replace(".", ",")} m²`;

/** Paper-space (SVG user space, Y mirrored) face polygon. */
const polygonPoints = (vertices: readonly { x: number; y: number }[]): string =>
  vertices.map((point) => `${point.x},${svgY(point.y)}`).join(" ");

const wrapText = (
  text: string,
  fontSize: number,
  maxWidth: number,
): readonly string[] => {
  const maxWidthCm = maxWidth;
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (estimatedTextWidth(candidate, fontSize) <= maxWidthCm || !current)
      current = candidate;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
};

type FaceLabelGroup = Readonly<{
  key: string;
  face: DerivedFace;
  rooms: readonly ResolvedRoom[];
}>;

const faceKey = (face: DerivedFace): string =>
  face.vertices.map((point) => `${point.x}:${point.y}`).join(";");

/**
 * Groups resolved rooms by their shared derived face so an open-plan zone gets
 * exactly one area label, instead of each room claiming the same area again.
 */
const groupRoomsByFace = (
  faces: readonly DerivedFace[],
  rooms: readonly ResolvedRoom[],
): readonly FaceLabelGroup[] =>
  faces
    .map((face) => ({
      key: faceKey(face),
      face,
      rooms: rooms
        .filter((room) => pointStrictlyInsideFace(face, room.seed))
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    }))
    .toSorted((left, right) => left.key.localeCompare(right.key));

const faceLabelLines = (
  group: FaceLabelGroup,
  areaMode: AreaMode,
): readonly string[] => {
  const names = group.rooms.map((room) => room.name).join(" · ");
  const firstRoom = group.rooms[0];
  const area = areaMode === "net" ? firstRoom?.netAreaCm2 : firstRoom?.areaCm2;
  const maxWidth = Math.max(60, Math.min(group.face.bounds.width - 40, 520));
  return [
    ...wrapText(names, areaLabelFontSize, maxWidth)
      .filter(Boolean)
      .map(escapeXml),
    ...(area !== undefined ? [escapeXml(areaCm2ToM2(area, areaMode))] : []),
  ];
};

/** One two-line label per unique face, placed clear of walls and furniture. */
const renderFaceLabels = (
  groups: readonly FaceLabelGroup[],
  storey: Storey,
  palette: PresentationPalette,
  areaMode: AreaMode,
  interactive = false,
): string => {
  const obstacles = labelObstacles(storey);
  return groups
    .flatMap((group) => {
      const lines = faceLabelLines(group, areaMode);
      if (lines.length === 0) return [];
      const blockWidth = Math.max(
        ...lines.map((line) =>
          estimatedTextWidth(stripTags(line), areaLabelFontSize),
        ),
      );
      const blockHeight = lines.length * areaLabelFontSize * 1.25;
      const anchor = centeredLabelPoint(
        group.face,
        { width: blockWidth, height: blockHeight },
        obstacles,
      );
      const linesHtml = lines.map((line, lineIndex) => {
        const headingLine = lineIndex === 0 && group.rooms.length > 0;
        const labelFill = headingLine
          ? palette.labelPrimary
          : palette.labelArea;
        const labelRole = headingLine ? "label-primary" : "label-area";
        return `<text x="${anchor.x}" y="${svgY(anchor.y) - blockHeight / 2 + areaLabelFontSize * 1.25 * (lineIndex + 0.5)}" font-size="${areaLabelFontSize}" text-anchor="middle" dominant-baseline="middle" fill="${labelFill}" stroke="${palette.background}" stroke-width="4" paint-order="stroke"${themeRoleAttr(interactive, labelRole, "label-halo")}>${line}</text>`;
      });
      return linesHtml;
    })
    .join("");
};

const stripTags = (line: string): string =>
  line
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"');

const presentationGraphics: GraphicsPalette = {
  openingCut: presentationPalette.openingCut,
  door: presentationPalette.door,
  window: presentationPalette.window,
};

const furnitureShapeSvg = (
  object: Storey["objects"][number],
  palette: PresentationPalette,
  interactive: boolean,
): string => {
  const symbol = renderObjectSymbol(
    object,
    palette.furniture.outline,
    "#ffffff",
  );
  if (!symbol)
    return `<rect class="object-fill" x="${object.center.x - object.width / 2}" y="${svgY(object.center.y + object.depth / 2)}" width="${object.width}" height="${object.depth}" fill="${palette.furniture.fill}" stroke="${palette.furniture.outline}" stroke-width="2"${themeRoleAttr(interactive, "furniture-fill", "furniture-outline")}/>`;
  if (!interactive) return symbol;
  return `<g${themeRoleAttr(interactive, "furniture-symbol")}>${symbol}</g>`;
};

/** Furniture labels either fit completely inside the domain footprint or use a keyed legend. */
const renderFurnitureLayer = (
  storey: Storey,
  palette: PresentationPalette,
  interactive = false,
  levelId = "",
): Readonly<{ svg: string; notes: readonly string[] }> => {
  const notes: string[] = [];
  const svg = storey.objects
    .map((object, index) => {
      const attrs = interactive
        ? elementAttrs("object", object.id, object.name, levelId)
        : "";
      const shapeSvg = furnitureShapeSvg(object, palette, interactive);
      if (
        object.kind === "fireplace" ||
        (object.kind && object.label.trim() === "")
      ) {
        return `<g transform="rotate(${-object.rotation} ${object.center.x} ${svgY(object.center.y)})"${attrs}>${shapeSvg}</g>`;
      }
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
            estimatedTextWidth(line, furnitureLabelFontSize) <=
            bounds.width - 10,
        );
      const key = `O${index + 1}`;
      const visible = fits ? lines : [key];
      if (!fits) notes.push(`${key}: ${object.label}`);
      const labels = visible
        .map(
          (line, index, all) =>
            `<text x="${object.center.x}" y="${svgY(object.center.y) + (index - (all.length - 1) / 2) * furnitureLabelFontSize * 1.25}" font-size="${furnitureLabelFontSize}" text-anchor="middle" dominant-baseline="middle" fill="${palette.furniture.label}"${themeRoleAttr(interactive, "furniture-label")}>${escapeXml(line)}</text>`,
        )
        .join("");
      return `<g transform="rotate(${-object.rotation} ${object.center.x} ${svgY(object.center.y)})"${attrs}>${shapeSvg}</g><g class="${fits ? "furniture-label" : "furniture-key"}"${attrs}>${labels}</g>`;
    })
    .join("");
  return { svg, notes };
};

const renderFloorsLayer = (
  faces: readonly DerivedFace[],
  rooms: readonly ResolvedRoom[],
  palette: PresentationPalette,
  interactive = false,
  levelId = "",
): string =>
  faces
    .flatMap((face) => {
      const roomsOnFace = rooms.filter((room) =>
        pointStrictlyInsideFace(face, room.seed),
      );
      const roomTypes = roomsOnFace.map((room) => room.type);
      const { fill, themeRole: floorRole } = floorThemeFor(roomTypes, palette);
      const firstRoom = roomsOnFace[0];
      const attrs =
        interactive && firstRoom
          ? `${elementAttrs("room", firstRoom.id, roomsOnFace.map((room) => room.name).join(" · "), levelId)} data-room-ids="${escapeXml(roomsOnFace.map((room) => room.id).join(","))}"`
          : "";
      return [
        `<polygon class="face-floor" points="${polygonPoints(face.vertices)}" fill="${fill}"${attrs}${themeRoleAttr(interactive, floorRole)}/>`,
      ];
    })
    .join("");

const scaleBarLength = (contentWidth: number): number => {
  const candidates = [2000, 1000, 500, 250, 200, 100, 50, 25];
  const target = contentWidth / 3;
  const fitting = candidates.find((candidate) => candidate <= target);
  return fitting ?? candidates[candidates.length - 1] ?? 25;
};

const formatMetres = (cm: number): string =>
  `${(cm / 100).toLocaleString("pl-PL")} m`;

const renderScaleBar = (
  x: number,
  y: number,
  contentWidth: number,
  palette: PresentationPalette,
  interactive: boolean,
): string => {
  const length = scaleBarLength(contentWidth);
  const half = length / 2;
  const fontSize = interactive ? areaLabelFontSize : 18;
  return `<g class="scale-bar"><rect x="${x}" y="${y}" width="${half}" height="8" fill="${palette.heading}"${themeRoleAttr(interactive, "heading-fill")}/><rect x="${x + half}" y="${y}" width="${half}" height="8" fill="${palette.background}" stroke="${palette.heading}" stroke-width="2"${themeRoleAttr(interactive, "plan-background", "heading-stroke")}/><text x="${x}" y="${y - 6}" font-size="${fontSize}" text-anchor="middle" fill="${palette.heading}"${themeRoleAttr(interactive, "heading-fill")}>0</text><text x="${x + length}" y="${y - 6}" font-size="${fontSize}" text-anchor="middle" fill="${palette.heading}"${themeRoleAttr(interactive, "heading-fill")}>${escapeXml(formatMetres(length))}</text></g>`;
};

const svgRound = (value: number): number => {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
};

/** Rotates a local offset by a clockwise-positive SVG angle (degrees). */
const rotateSvgOffset = (
  dx: number,
  dy: number,
  angleDeg: number,
): Readonly<{ x: number; y: number }> => {
  const radians = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    x: svgRound(dx * cos - dy * sin),
    y: svgRound(dx * sin + dy * cos),
  };
};

const formatAzimuthDeg = (degrees: number): string =>
  Number.isInteger(degrees)
    ? String(degrees)
    : String(Math.round(degrees * 10) / 10);

const northOrientationCaption = (
  topAzimuthDeg: number,
  explicit: boolean,
): string =>
  explicit
    ? `Góra: ${compassDirectionFor(topAzimuthDeg)} (${formatAzimuthDeg(topAzimuthDeg)}°)`
    : "+Y (przyjęte)";

const renderNorthMarker = (
  x: number,
  y: number,
  palette: PresentationPalette,
  interactive: boolean,
  topAzimuthDeg = 0,
  topAzimuthExplicit = false,
): string => {
  const pivotY = y - 55;
  const angle = -topAzimuthDeg;
  const point = (dx: number, dy: number) => {
    const offset = rotateSvgOffset(dx, dy, angle);
    return { x: svgRound(x + offset.x), y: svgRound(pivotY + offset.y) };
  };
  const shaftStart = point(0, 55);
  const shaftEnd = point(0, 0);
  const tip = point(0, -20);
  const baseLeft = point(-12, 10);
  const baseRight = point(12, 10);
  const label = point(0, -35);
  const caption = interactive
    ? ""
    : `<text x="${x}" y="${y + 24}" font-size="14" text-anchor="middle" fill="${palette.headingMuted}">${escapeXml(northOrientationCaption(topAzimuthDeg, topAzimuthExplicit))}</text>`;
  return `<g class="north"><line x1="${shaftStart.x}" y1="${shaftStart.y}" x2="${shaftEnd.x}" y2="${shaftEnd.y}" stroke="${palette.heading}" stroke-width="5"${themeRoleAttr(interactive, "heading-stroke")}/><polygon points="${tip.x},${tip.y} ${baseLeft.x},${baseLeft.y} ${baseRight.x},${baseRight.y}" fill="${palette.heading}"${themeRoleAttr(interactive, "heading-fill")}/><text x="${label.x}" y="${label.y}" font-size="24" font-weight="bold" text-anchor="middle" fill="${palette.heading}"${themeRoleAttr(interactive, "heading-fill")}>N</text>${caption}</g>`;
};

const renderHeader = (
  title: string,
  revision: number,
  contentPaperBounds: Bounds,
  palette: PresentationPalette,
  areaMode: AreaMode,
  interactive = false,
  bandHeight = headerHeight,
  topAzimuthDeg = 0,
  topAzimuthExplicit = false,
): string => {
  const top = contentPaperBounds.y - headerGap - bandHeight;
  const left = contentPaperBounds.x;
  const available = contentPaperBounds.width - 160;
  const titleLines = wrapText(title, 32, available);
  const subtitle =
    areaMode === "net"
      ? `Rewizja ${revision} · powierzchnia użytkowa netto (w świetle ścian)`
      : `Rewizja ${revision} · powierzchnie po osiach ścian, nie powierzchnia użytkowa`;
  const renderLines = (
    lines: readonly string[],
    firstY: number,
    size: number,
  ) =>
    lines
      .map(
        (line, index) =>
          `<text x="${left}" y="${firstY + index * size * 1.4}" font-size="${size}" fill="${palette.headingMuted}">${escapeXml(line)}</text>`,
      )
      .join("");
  const heading = interactive
    ? ""
    : `${renderLines(titleLines, top + 50, 32)}${renderLines(wrapText(subtitle, 18, available), top + 110, 18)}${renderLines(wrapText("Rysunek roboczy — nie projekt budowlany; bez potwierdzenia WT/MPZP i kosztu.", 16, available), top + 178, 16)}`;
  const scaleBarY = interactive ? top + 112 : top + 270;
  const northX = left + contentPaperBounds.width - (interactive ? 96 : 40);
  const northY = interactive ? top + 150 : top + 200;
  return `<g id="header" font-family="DejaVu Sans, sans-serif">${heading}${renderScaleBar(left + 12, scaleBarY, contentPaperBounds.width - 220, palette, interactive)}${renderNorthMarker(northX, northY, palette, interactive, topAzimuthDeg, topAzimuthExplicit)}</g>`;
};

const renderNotesPanel = (
  notes: readonly string[],
  contentPaperBounds: Bounds,
  palette: PresentationPalette,
  interactive = false,
): { svg: string; height: number } => {
  // The panel stays within the plan's paper width; narrow plans wrap more.
  const wrapWidth = Math.max(contentPaperBounds.width - 60, 300);
  const wrapped = notes.flatMap((note) =>
    wrapText(note, notesFontSize, wrapWidth),
  );
  if (wrapped.length === 0) return { svg: "", height: 0 };
  const panelHeight = wrapped.length * notesLineHeight + 2 * notesPadding;
  const top = contentPaperBounds.y + contentPaperBounds.height + notesGap;
  const width = contentPaperBounds.width;
  const lines = wrapped
    .map(
      (line, index) =>
        `<text class="notes-line" x="${contentPaperBounds.x}" y="${top + notesPadding + (index + 0.5) * notesLineHeight}" font-size="${notesFontSize}" fill="${palette.panel.text}"${themeRoleAttr(interactive, "panel-text")}>${escapeXml(line)}</text>`,
    )
    .join("");
  return {
    svg: `<g id="notes"><rect x="${contentPaperBounds.x - 10}" y="${top}" width="${width + 20}" height="${panelHeight}" fill="${palette.panel.background}" stroke="${palette.panel.border}" stroke-width="2"${themeRoleAttr(interactive, "panel-fill", "panel-border")}/>${lines}</g>`,
    height: notesGap + panelHeight,
  };
};

const dimensionNoteText = (dimension: Dimension): string =>
  `${dimension.name}: ${Math.hypot(dimension.b.x - dimension.a.x, dimension.b.y - dimension.a.y)} cm`;

const renderDimensionLayer = (
  dimensions: readonly Dimension[],
  contentPaperBounds: Bounds,
  interactive = false,
): { svg: string; note: string | undefined } => {
  const drawn: string[] = [];
  const deferred: string[] = [];
  const inside = (target: Bounds): boolean =>
    boundsOverlap(target, contentPaperBounds) ||
    (target.x + target.width >= contentPaperBounds.x &&
      target.x <= contentPaperBounds.x + contentPaperBounds.width);
  for (const dimension of dimensions) {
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
    const withinCanvas =
      inside(lineBounds) &&
      minY >= contentPaperBounds.y &&
      minY + lineBounds.height <=
        contentPaperBounds.y + contentPaperBounds.height;
    if (withinCanvas) {
      const midX = (seg.x1 + seg.x2) / 2;
      const midY = (y1Svg + y2Svg) / 2;
      const textAttrs = seg.isVertical
        ? `x="${midX - 6}" y="${midY}" transform="rotate(-90 ${midX - 6} ${midY})"`
        : `x="${midX}" y="${midY - 6}"`;
      drawn.push(
        `<g><line x1="${seg.x1}" y1="${y1Svg}" x2="${seg.x2}" y2="${y2Svg}" stroke="#8a8578"${themeRoleAttr(interactive, "dimension-line")}/><text ${textAttrs} font-size="18" text-anchor="middle" fill="${presentationPalette.headingMuted}"${themeRoleAttr(interactive, "dimension-text")}>${escapeXml(dimensionNoteText(dimension))}</text></g>`,
      );
    } else deferred.push(dimensionNoteText(dimension));
  }
  return {
    svg: drawn.join(""),
    note:
      deferred.length > 0
        ? `Wymiary wykraczające poza rzut: ${deferred.join("; ")}`
        : undefined,
  };
};

export const renderPresentationSvg = (
  plan: HousePlan,
  storey: Storey,
  areaMode: AreaMode = "axis",
  options: RenderSvgOptions = {},
): string => {
  const interactive = options.interactive === true;
  const levelId = storey.levelId;
  const resolved = resolvePlan(plan).storeys.find(
    (candidate) => candidate.id === storey.id,
  );
  if (!resolved) throw new Error(`Cannot render unknown storey '${storey.id}'`);
  const palette = presentationPalette;
  const topology = new DerivedTopology(storey.walls);
  const labelGroups = groupRoomsByFace(topology.faces, resolved.rooms);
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
  const contentPaper = {
    ...geometryPaper,
    width: Math.max(840, geometryPaper.width),
  };
  const furnitureLayer = renderFurnitureLayer(
    storey,
    palette,
    interactive,
    levelId,
  );
  const dimensionLayer = renderDimensionLayer(
    storey.dimensions,
    contentPaper,
    interactive,
  );
  const notes = [
    ...(storey.annotations.length > 0
      ? [
          `Notatki: ${storey.annotations.map((annotation) => annotation.text).join(" · ")}`,
        ]
      : []),
    ...(dimensionLayer.note ? [dimensionLayer.note] : []),
    ...furnitureLayer.notes,
  ];
  const notesPanel = renderNotesPanel(
    notes,
    contentPaper,
    palette,
    interactive,
  );
  const width = contentPaper.width + 2 * paperMargin;
  const headerBandHeight = interactive ? interactiveHeaderHeight : headerHeight;
  const headerOffset = headerGap + headerBandHeight;
  const height = headerOffset + contentPaper.height + notesPanel.height;
  const topAzimuthDeg = plan.site?.topAzimuthDeg ?? 0;
  const topAzimuthExplicit = plan.site?.topAzimuthDeg !== undefined;
  const header = renderHeader(
    `Rzut poziomu — ${plan.levels.find((level) => level.id === storey.levelId)?.name ?? storey.id}`,
    plan.revision,
    contentPaper,
    palette,
    areaMode,
    interactive,
    headerBandHeight,
    topAzimuthDeg,
    topAzimuthExplicit,
  );
  const siteSvg = renderSiteElementsLayer(
    storey.sites,
    interactive,
    levelId,
    storey.walls,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${contentPaper.x - paperMargin} ${contentPaper.y - headerOffset} ${width} ${height}" font-family="DejaVu Sans, sans-serif"><defs>${voidHatchDefinition(interactive)}${siteSvg ? terraceGridDefinition(interactive) : ""}</defs><rect x="${contentPaper.x - paperMargin}" y="${contentPaper.y - headerOffset}" width="${width}" height="${height}" fill="${palette.background}"${themeRoleAttr(interactive, "plan-background")}/>${siteSvg ? `<g id="sites">${siteSvg}</g>` : ""}<g id="floors">${renderFloorsLayer(topology.faces, resolved.rooms, palette, interactive, levelId)}</g><g id="walls">${storey.walls.map((wall) => renderWall(wall, palette.wall, interactive, levelId)).join("")}</g><g id="openings">${storey.openings.map((opening) => renderOpening(opening, storey, presentationGraphics, interactive, presentationOpeningRoles)).join("")}</g><g id="objects">${furnitureLayer.svg}</g><g id="room-labels">${renderFaceLabels(labelGroups, storey, palette, areaMode, interactive)}</g><g id="stairs">${renderStairsLayer(storey.stairs, interactive, levelId)}</g><g id="voids">${renderVoidsLayer(storey.voids, storey.stairs, interactive, levelId)}</g><g id="dimensions">${dimensionLayer.svg}</g>${header}${notesPanel.svg}</svg>`;
};
