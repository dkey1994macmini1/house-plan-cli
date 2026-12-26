import { StairOccurrence } from "../plan/domain-objects.js";
import type { Stair, Void } from "../plan/model.js";
import { themeRoleAttr } from "./dark-plan-theme.js";
import { elementAttrs } from "./plan-graphics.js";

const svgY = (value: number): number => -value;
const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const center = (
  bounds: Stair["bounds"],
): Readonly<{ x: number; y: number }> => ({
  x: bounds.x + bounds.width / 2,
  y: bounds.y + bounds.height / 2,
});

const stairTreads = (stair: Stair, interactive = false): string => {
  const { x, y, width, height } = stair.bounds;
  const count = 10;
  const role = themeRoleAttr(interactive, "stair-tread");
  return Array.from({ length: count - 1 }, (_, index) => {
    const treadY = y + ((index + 1) * height) / count;
    return `<line x1="${x}" y1="${svgY(treadY)}" x2="${x + width}" y2="${svgY(treadY)}" stroke="#777" stroke-width="2"${role}/>`;
  }).join("");
};

const renderStair = (
  stair: Stair,
  interactive = false,
  levelId = "",
): string => {
  const { x, y, width, height } = stair.bounds;
  const midpoint = center(stair.bounds);
  const arrow = stair.direction === "up" ? "↑" : "↓";
  const label = interactive ? escapeXml(stair.run) : stair.run;
  const inner = `<rect x="${x}" y="${svgY(y + height)}" width="${width}" height="${height}" fill="none" stroke="#444"${themeRoleAttr(interactive, "stair-outline")}/>${stairTreads(stair, interactive)}<text x="${midpoint.x}" y="${svgY(midpoint.y)}" text-anchor="middle"${themeRoleAttr(interactive, "stair-text")}>${arrow} ${label}</text>`;
  return interactive
    ? `<g class="stair"${elementAttrs("stair", stair.id, stair.name, levelId)}>${inner}</g>`
    : inner;
};

/** A void around a stair keeps its name as a tooltip; printing it would overwrite the stair label. */
const renderVoid = (
  voidItem: Void,
  stairs: readonly Stair[],
  interactive = false,
  levelId = "",
): string => {
  const { x, y, width, height } = voidItem.bounds;
  const midpoint = center(voidItem.bounds);
  const name = escapeXml(voidItem.name);
  const holdsStair = stairs.some((stair) =>
    new StairOccurrence(stair).isContainedBy(voidItem.bounds),
  );
  const label = holdsStair
    ? ""
    : `<text x="${midpoint.x}" y="${svgY(midpoint.y)}" text-anchor="middle"${themeRoleAttr(interactive, "void-text")}>${name}</text>`;
  const attrs = interactive
    ? elementAttrs("void", voidItem.id, voidItem.name, levelId)
    : "";
  return `<g class="void"${attrs}><title>${name}</title><rect x="${x}" y="${svgY(y + height)}" width="${width}" height="${height}" fill="url(#void-hatch)" stroke="#555" stroke-dasharray="16 8"${themeRoleAttr(interactive, "void-outline")}/>${label}</g>`;
};

export const renderStairsLayer = (
  stairs: readonly Stair[],
  interactive = false,
  levelId = "",
): string =>
  stairs.map((stair) => renderStair(stair, interactive, levelId)).join("");
export const renderVoidsLayer = (
  voids: readonly Void[],
  stairs: readonly Stair[],
  interactive = false,
  levelId = "",
): string =>
  voids
    .map((voidItem) => renderVoid(voidItem, stairs, interactive, levelId))
    .join("");
export const voidHatchDefinition = (interactive = false): string =>
  `<pattern id="void-hatch" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M0 12L12 0" stroke="#999" stroke-width="1"${themeRoleAttr(interactive, "void-hatch")}/></pattern>`;
