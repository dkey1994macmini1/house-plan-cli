import {
  DerivedTopology,
  type HousePlan,
  pointStrictlyInsideFace,
  type ResolvedRoom,
  resolvePlan,
  SiteFeature,
  type Storey,
  validate,
} from "../plan/index.js";
import {
  renderStairsLayer,
  renderVoidsLayer,
  voidHatchDefinition,
} from "./circulation-layer.js";
import { technicalOpeningRoles, themeRoleAttr } from "./dark-plan-theme.js";
import {
  labelFontSize,
  labelObstacles,
  roomLabelPoint,
} from "./label-placement.js";
import { renderObjectsLayer } from "./objects-layer.js";
import {
  elementAttrs,
  escapeXml,
  renderDimension,
  renderOpening,
  renderSiteElementsLayer,
  renderWall,
  svgY,
  terraceGridDefinition,
} from "./plan-graphics.js";
import { unionBounds } from "./presentation-bounds.js";
import { renderPresentationSvg } from "./presentation-renderer.js";
import type { AreaMode, RenderStyle } from "./render-options.js";

const renderRoomLabel = (
  room: ResolvedRoom,
  storey: Storey,
  areaMode: AreaMode = "axis",
  interactive = false,
): string => {
  const area = areaMode === "net" ? room.netAreaCm2 : room.areaCm2;
  const decimals = areaMode === "net" ? 2 : 1;
  const label = `${room.name} ${(area / 10000).toFixed(decimals)}m²`;
  const point = roomLabelPoint(
    { bounds: room.bounds, vertices: room.face },
    label,
    labelObstacles(storey),
  );
  return `<text class="room-label" x="${point.x}" y="${svgY(point.y)}" font-size="${labelFontSize}" text-anchor="middle" dominant-baseline="middle" fill="#111" stroke="white" stroke-width="5" paint-order="stroke"${themeRoleAttr(interactive, "label-primary", "label-halo")}>${escapeXml(label)}</text>`;
};

export type RenderSvgOptions = Readonly<{ interactive?: boolean }>;

const technicalInteractiveFloors = (
  storey: Storey,
  rooms: readonly ResolvedRoom[],
): string => {
  const topology = new DerivedTopology(storey.walls);
  return topology.faces
    .flatMap((face) => {
      const roomsOnFace = rooms.filter((room) =>
        pointStrictlyInsideFace(face, room.seed),
      );
      if (roomsOnFace.length === 0) return [];
      const points = face.vertices
        .map((point) => `${point.x},${svgY(point.y)}`)
        .join(" ");
      const first = roomsOnFace[0];
      if (!first) return [];
      const names = roomsOnFace.map((room) => room.name).join(" · ");
      const roomIds = roomsOnFace.map((room) => room.id).join(",");
      return [
        `<polygon class="face-floor" points="${points}" fill="transparent"${elementAttrs("room", first.id, names, storey.levelId)} data-room-ids="${escapeXml(roomIds)}"/>`,
      ];
    })
    .join("");
};

const renderValidSvg = (
  plan: HousePlan,
  storey: Storey,
  style: RenderStyle = "technical",
  areaMode: AreaMode = "axis",
  options: RenderSvgOptions = {},
): string => {
  if (style === "presentation")
    return renderPresentationSvg(plan, storey, areaMode, options);
  const interactive = options.interactive === true;
  const levelId = storey.levelId;
  const resolved = resolvePlan(plan).storeys.find(
    (candidate) => candidate.id === storey.id,
  );
  if (!resolved) throw new Error(`Cannot render unknown storey '${storey.id}'`);
  const siteBounds = (storey.sites ?? []).flatMap((site) => {
    const b = new SiteFeature(site).bounds;
    return b ? [b] : [];
  });
  const { x, y, width, height } =
    siteBounds.length > 0
      ? unionBounds([resolved.bounds, ...siteBounds])
      : resolved.bounds;
  const siteSvg = renderSiteElementsLayer(
    storey.sites,
    interactive,
    levelId,
    storey.walls,
  );
  const roomsSvg = interactive
    ? technicalInteractiveFloors(storey, resolved.rooms)
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - 100} ${svgY(y + height + 100)} ${width + 200} ${height + 200}"><defs>${voidHatchDefinition(interactive)}${siteSvg ? terraceGridDefinition(interactive) : ""}</defs>${siteSvg ? `<g id="sites">${siteSvg}</g>` : ""}<g id="walls">${storey.walls.map((wall) => renderWall(wall, "black", interactive, levelId)).join("")}</g><g id="openings">${storey.openings.map((opening) => renderOpening(opening, storey, undefined, interactive, technicalOpeningRoles)).join("")}</g><g id="rooms">${roomsSvg}</g><g id="objects">${renderObjectsLayer(storey.objects, interactive, levelId)}</g><g id="room-labels">${resolved.rooms.map((room) => renderRoomLabel(room, storey, areaMode, interactive)).join("")}</g><g id="stairs">${renderStairsLayer(storey.stairs, interactive, levelId)}</g><g id="voids">${renderVoidsLayer(storey.voids, storey.stairs, interactive, levelId)}</g><g id="dimensions">${storey.dimensions.map((dimension) => renderDimension(dimension, interactive)).join("")}</g><g id="annotations">${storey.annotations.map((annotation) => `<text x="${annotation.at.x}" y="${svgY(annotation.at.y)}"${themeRoleAttr(interactive, "annotation-text")}>${escapeXml(annotation.text)}</text>`).join("")}</g></svg>`;
};

/** Invalid drafts retain their geometry but cannot be mistaken for a validated export. */
export const renderSvg = (
  plan: HousePlan,
  storey: Storey,
  style: RenderStyle = "technical",
  areaMode: AreaMode = "axis",
  options: RenderSvgOptions = {},
): string => {
  const svg = renderValidSvg(plan, storey, style, areaMode, options);
  if (!validate(plan).some((diagnostic) => diagnostic.severity === "error"))
    return svg;
  const viewport = svg.match(
    /viewBox="(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+([\d.eE+]+)\s+([\d.eE+]+)"/,
  );
  if (!viewport) return svg;
  const x = Number(viewport[1]);
  const y = Number(viewport[2]);
  const width = Number(viewport[3]);
  const size = Math.min(18, (width - 20) / 14);
  const interactive = options.interactive === true;
  const badge = `<g class="invalid-draft"><rect x="${x + 5}" y="${y + 4}" width="${width - 10}" height="${size + 10}" fill="#fff0e8"${themeRoleAttr(interactive, "invalid-draft-badge")}/><text x="${x + width / 2}" y="${y + size + 5}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="${size}" font-weight="bold" fill="#a33e26"${themeRoleAttr(interactive, "invalid-draft-text")}>NIEPOPRAWNY SZKIC</text></g>`;
  return svg.replace("</svg>", `${badge}</svg>`);
};

/**
 * Converts a rendered SVG into a self-contained inline visualization fragment
 * with a non-negative `0 0 width height` viewBox and scoped pattern IDs.
 */
export const renderVisualizeFragment = (svg: string, slug = "plan"): string => {
  const safeSlug =
    slug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "plan";
  const match = svg.match(
    /^<svg[^>]*viewBox="(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+([\d.eE+]+)\s+([\d.eE+]+)"[^>]*>([\s\S]*)<\/svg>$/,
  );
  if (!match) return svg;
  const x0 = Number(match[1]);
  const y0 = Number(match[2]);
  const width = Math.ceil(Number(match[3]));
  const height = Math.ceil(Number(match[4]));
  const inner = (match[5] ?? "")
    .replaceAll('id="void-hatch"', `id="${safeSlug}-void-hatch"`)
    .replaceAll("url(#void-hatch)", `url(#${safeSlug}-void-hatch)`)
    .replaceAll('id="terrace-grid"', `id="${safeSlug}-terrace-grid"`)
    .replaceAll("url(#terrace-grid)", `url(#${safeSlug}-terrace-grid)`);
  const defsMatch = inner.match(/^<defs>([\s\S]*?)<\/defs>([\s\S]*)$/);
  const defs = defsMatch ? `<defs>${defsMatch[1]}</defs>` : "";
  const body = defsMatch ? (defsMatch[2] ?? "") : inner;
  const dx = Math.round(-x0 * 10) / 10;
  const dy = Math.round(-y0 * 10) / 10;
  return `<svg id="${safeSlug}" width="100%" viewBox="0 0 ${width} ${height}" role="img" xmlns="http://www.w3.org/2000/svg"><title>Rzut poziomu</title><desc>Rzut wygenerowany przez house-plan-cli</desc>${defs}<g transform="translate(${dx}, ${dy})" font-family="DejaVu Sans, sans-serif">${body}</g></svg>\n`;
};
