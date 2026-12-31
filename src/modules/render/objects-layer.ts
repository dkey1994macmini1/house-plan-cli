import { cornerSofaShape } from "../../shared/corner-sofa.js";
import { isBuiltInFurnitureKind, type ObjectBox } from "../plan/index.js";
import { themeRoleAttr } from "./dark-plan-theme.js";
import { elementAttrs } from "./plan-graphics.js";

const svgY = (value: number): number => -value;
const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const rotationTransform = (object: ObjectBox): string =>
  `rotate(${-object.rotation} ${object.center.x} ${svgY(object.center.y)})`;

const objectFrame = (object: ObjectBox, interactive = false): string =>
  `<rect x="${object.center.x - object.width / 2}" y="${svgY(object.center.y + object.depth / 2)}" width="${object.width}" height="${object.depth}" fill="none" stroke="#555"${themeRoleAttr(interactive, "technical-object-stroke")}/>`;

const objectCross = (object: ObjectBox, interactive = false): string => {
  const left = object.center.x - object.width / 2;
  const right = object.center.x + object.width / 2;
  const bottom = svgY(object.center.y - object.depth / 2);
  const top = svgY(object.center.y + object.depth / 2);
  return `<path d="M${left} ${bottom} L${right} ${top} M${left} ${top} L${right} ${bottom}" stroke="#555"${themeRoleAttr(interactive, "technical-object-stroke")}/>`;
};

const clearanceFrame = (object: ObjectBox, interactive = false): string => {
  if (!object.clearance) return "";
  const { front, back, left, right } = object.clearance;
  return `<rect class="clearance" x="${object.center.x - object.width / 2 - left}" y="${svgY(object.center.y + object.depth / 2 + front)}" width="${object.width + left + right}" height="${object.depth + front + back}" fill="none" stroke="#888" stroke-dasharray="12 8"${themeRoleAttr(interactive, "technical-clearance")}/>`;
};

export const renderObjectSymbol = (
  object: ObjectBox,
  stroke = "#555",
  fill = "#ffffff",
): string | undefined => {
  if (!object.kind) return undefined;
  if (!isBuiltInFurnitureKind(object.kind)) return undefined;
  const w = object.width;
  const h = object.depth;
  const x0 = object.center.x - w / 2;
  const y0 = svgY(object.center.y + h / 2);
  const cx = object.center.x;
  const cy = svgY(object.center.y);

  switch (object.kind) {
    case "car": {
      const rx = Math.min(w, h) * 0.16;
      const bodyW = w * 0.88;
      const bodyH = h * 0.94;
      const bx = cx - bodyW / 2;
      const by = cy - bodyH / 2;
      const roofW = bodyW * 0.76;
      const roofH = bodyH * 0.44;
      const rx0 = cx - roofW / 2;
      const ry0 = cy - roofH * 0.38;
      return `<g class="symbol-car"><rect x="${bx}" y="${by}" width="${bodyW}" height="${bodyH}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="2.2"/><rect x="${rx0}" y="${ry0}" width="${roofW}" height="${roofH}" rx="${rx * 0.5}" fill="none" stroke="${stroke}" stroke-width="1.6"/><path d="M${bx + bodyW * 0.08} ${by + bodyH * 0.22} L${rx0} ${ry0} L${rx0 + roofW} ${ry0} L${bx + bodyW * 0.92} ${by + bodyH * 0.22} Z" fill="none" stroke="${stroke}" stroke-width="1.5"/><path d="M${bx + bodyW * 0.1} ${by + bodyH * 0.84} L${rx0} ${ry0 + roofH} L${rx0 + roofW} ${ry0 + roofH} L${bx + bodyW * 0.9} ${by + bodyH * 0.84} Z" fill="none" stroke="${stroke}" stroke-width="1.5"/><line x1="${bx}" y1="${by + bodyH * 0.25}" x2="${bx - w * 0.05}" y2="${by + bodyH * 0.22}" stroke="${stroke}" stroke-width="2"/><line x1="${bx + bodyW}" y1="${by + bodyH * 0.25}" x2="${bx + bodyW + w * 0.05}" y2="${by + bodyH * 0.22}" stroke="${stroke}" stroke-width="2"/></g>`;
    }
    case "bed_double": {
      const pw = w * 0.36;
      const ph = h * 0.16;
      const py = y0 + h * 0.06;
      const blanketY = y0 + h * 0.28;
      return `<g class="symbol-bed-double"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${x0 + w * 0.08}" y="${py}" width="${pw}" height="${ph}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><rect x="${x0 + w * 0.56}" y="${py}" width="${pw}" height="${ph}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><line x1="${x0}" y1="${blanketY}" x2="${x0 + w}" y2="${blanketY}" stroke="${stroke}" stroke-width="1.6"/></g>`;
    }
    case "bed_single": {
      const pw = w * 0.68;
      const ph = h * 0.16;
      const py = y0 + h * 0.06;
      const blanketY = y0 + h * 0.28;
      return `<g class="symbol-bed-single"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${cx - pw / 2}" y="${py}" width="${pw}" height="${ph}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><line x1="${x0}" y1="${blanketY}" x2="${x0 + w}" y2="${blanketY}" stroke="${stroke}" stroke-width="1.6"/></g>`;
    }
    case "sofa": {
      const backT = h * 0.24;
      const armW = Math.min(w * 0.08, 16);
      const seatW = w - 2 * armW;
      const c1 = x0 + armW + seatW / 3;
      const c2 = x0 + armW + (seatW * 2) / 3;
      return `<g class="symbol-sofa"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${x0}" y="${y0}" width="${w}" height="${backT}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><rect x="${x0}" y="${y0}" width="${armW}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><rect x="${x0 + w - armW}" y="${y0}" width="${armW}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><line x1="${c1}" y1="${y0 + backT}" x2="${c1}" y2="${y0 + h}" stroke="${stroke}" stroke-width="1.3"/><line x1="${c2}" y1="${y0 + backT}" x2="${c2}" y2="${y0 + h}" stroke="${stroke}" stroke-width="1.3"/></g>`;
    }
    case "armchair": {
      const backT = h * 0.26;
      const armW = Math.min(w * 0.16, 15);
      const armH = h * 0.92;
      const seatX = x0 + armW;
      const seatY = y0 + backT;
      const seatW = w - 2 * armW;
      const seatH = h - backT;
      return `<g class="symbol-armchair"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${seatX}" y="${seatY}" width="${seatW}" height="${seatH}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/><rect x="${x0}" y="${y0}" width="${w}" height="${backT}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><rect x="${x0}" y="${y0}" width="${armW}" height="${armH}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><rect x="${x0 + w - armW}" y="${y0}" width="${armW}" height="${armH}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/></g>`;
    }
    case "sofa_corner": {
      const { bandDepth: armD, backThickness: backT } = cornerSofaShape(w, h);
      return `<g class="symbol-sofa-corner"><polygon points="${x0},${y0} ${x0 + w},${y0} ${x0 + w},${y0 + armD} ${x0 + armD},${y0 + armD} ${x0 + armD},${y0 + h} ${x0},${y0 + h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><line x1="${x0 + backT}" y1="${y0 + backT}" x2="${x0 + w}" y2="${y0 + backT}" stroke="${stroke}" stroke-width="1.4"/><line x1="${x0 + backT}" y1="${y0 + backT}" x2="${x0 + backT}" y2="${y0 + h}" stroke="${stroke}" stroke-width="1.4"/><line x1="${x0 + armD}" y1="${y0}" x2="${x0 + armD}" y2="${y0 + armD}" stroke="${stroke}" stroke-width="1.3"/><line x1="${x0}" y1="${y0 + armD}" x2="${x0 + armD}" y2="${y0 + armD}" stroke="${stroke}" stroke-width="1.3"/><line x1="${x0}" y1="${y0 + armD + (h - armD) / 2}" x2="${x0 + armD}" y2="${y0 + armD + (h - armD) / 2}" stroke="${stroke}" stroke-width="1.3"/></g>`;
    }
    case "dining_set": {
      const tw = w * 0.56;
      const th = h * 0.76;
      const tx = cx - tw / 2;
      const ty = cy - th / 2;
      const cw = w * 0.14;
      const ch = th * 0.2;
      const rows = [0.14, 0.4, 0.66];
      const sideChairs = rows
        .map((r) => {
          const cyPos = ty + th * r;
          return `<rect x="${tx - cw - 4}" y="${cyPos}" width="${cw}" height="${ch}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><rect x="${tx + tw + 4}" y="${cyPos}" width="${cw}" height="${ch}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
        })
        .join("");
      const endW = tw * 0.42;
      const endH = h * 0.09;
      const endChairs = `<rect x="${cx - endW / 2}" y="${ty - endH - 4}" width="${endW}" height="${endH}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/><rect x="${cx - endW / 2}" y="${ty + th + 4}" width="${endW}" height="${endH}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
      return `<g class="symbol-dining-set">${sideChairs}${endChairs}<rect x="${tx}" y="${ty}" width="${tw}" height="${th}" fill="${fill}" stroke="${stroke}" stroke-width="2"/></g>`;
    }
    case "desk": {
      const deskH = h * 0.62;
      const chairR = Math.min(w, h) * 0.18;
      return `<g class="symbol-desk"><circle cx="${cx}" cy="${y0 + deskH + chairR * 0.7}" r="${chairR}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><rect x="${x0}" y="${y0}" width="${w}" height="${deskH}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${cx - 14}" y="${y0 + deskH * 0.2}" width="28" height="20" transform="rotate(-20 ${cx} ${y0 + deskH * 0.3})" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "bathtub": {
      const pad = 8;
      return `<g class="symbol-bathtub"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${x0 + pad}" y="${y0 + pad}" width="${w - 2 * pad}" height="${h - 2 * pad}" rx="${Math.min(w, h) * 0.25}" fill="none" stroke="${stroke}" stroke-width="1.6"/><circle cx="${cx}" cy="${y0 + pad + 14}" r="4" fill="none" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "shower": {
      const pad = 6;
      return `<g class="symbol-shower"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${x0 + pad}" y="${y0 + pad}" width="${w - 2 * pad}" height="${h - 2 * pad}" rx="4" fill="none" stroke="${stroke}" stroke-width="1.4"/><line x1="${x0 + pad}" y1="${y0 + pad}" x2="${x0 + w - pad}" y2="${y0 + h - pad}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.5"/><line x1="${x0 + w - pad}" y1="${y0 + pad}" x2="${x0 + pad}" y2="${y0 + h - pad}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.5"/><circle cx="${cx}" cy="${cy}" r="5" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/></g>`;
    }
    case "toilet": {
      const tankH = h * 0.28;
      const bowlW = w * 0.76;
      const bowlH = h * 0.68;
      return `<g class="symbol-toilet"><rect x="${x0}" y="${y0}" width="${w}" height="${tankH}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><ellipse cx="${cx}" cy="${y0 + tankH + bowlH * 0.48}" rx="${bowlW / 2}" ry="${bowlH / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/></g>`;
    }
    case "bidet": {
      const backH = h * 0.22;
      const bowlW = w * 0.74;
      const bowlH = h * 0.72;
      const rimY = y0 + backH + bowlH * 0.46;
      return `<g class="symbol-bidet"><rect x="${x0 + w * 0.1}" y="${y0}" width="${w * 0.8}" height="${backH}" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/><ellipse cx="${cx}" cy="${rimY}" rx="${bowlW / 2}" ry="${bowlH / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><ellipse cx="${cx}" cy="${rimY}" rx="${bowlW * 0.3}" ry="${bowlH * 0.32}" fill="none" stroke="${stroke}" stroke-width="1.2"/><circle cx="${cx}" cy="${y0 + backH + 5}" r="2.5" fill="${stroke}"/></g>`;
    }
    case "wardrobe": {
      const rodY = y0 + h * 0.48;
      const frontY = y0 + h - 5;
      return `<g class="symbol-wardrobe"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.2"/><line x1="${x0 + 4}" y1="${rodY}" x2="${x0 + w - 4}" y2="${rodY}" stroke="${stroke}" stroke-width="1.2" stroke-dasharray="6 4"/><line x1="${x0 + w * 0.22}" y1="${y0 + h * 0.22}" x2="${x0 + w * 0.22}" y2="${y0 + h * 0.74}" stroke="${stroke}" stroke-width="1.1" stroke-opacity="0.65"/><line x1="${x0 + w * 0.5}" y1="${y0 + h * 0.22}" x2="${x0 + w * 0.5}" y2="${y0 + h * 0.74}" stroke="${stroke}" stroke-width="1.1" stroke-opacity="0.65"/><line x1="${x0 + w * 0.78}" y1="${y0 + h * 0.22}" x2="${x0 + w * 0.78}" y2="${y0 + h * 0.74}" stroke="${stroke}" stroke-width="1.1" stroke-opacity="0.65"/></g>`;
    }
    case "cooktop": {
      const pad = Math.min(w, h) * 0.08;
      const rBig = Math.min(w, h) * 0.16;
      const rSmall = Math.min(w, h) * 0.12;
      const lx = x0 + w * 0.3;
      const rxPos = x0 + w * 0.7;
      const ty = y0 + h * 0.32;
      const by = y0 + h * 0.68;
      return `<g class="symbol-cooktop"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><rect x="${x0 + pad}" y="${y0 + pad}" width="${w - 2 * pad}" height="${h - 2 * pad}" rx="2" fill="none" stroke="${stroke}" stroke-width="1.2"/><circle cx="${lx}" cy="${ty}" r="${rBig}" fill="none" stroke="${stroke}" stroke-width="1.5"/><circle cx="${rxPos}" cy="${ty}" r="${rSmall}" fill="none" stroke="${stroke}" stroke-width="1.5"/><circle cx="${lx}" cy="${by}" r="${rSmall}" fill="none" stroke="${stroke}" stroke-width="1.5"/><circle cx="${rxPos}" cy="${by}" r="${rBig}" fill="none" stroke="${stroke}" stroke-width="1.5"/></g>`;
    }
    case "fridge": {
      const doorY = y0 + h - 7;
      const pad = Math.min(w, h) * 0.1;
      return `<g class="symbol-fridge"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${doorY}" x2="${x0 + w}" y2="${doorY}" stroke="${stroke}" stroke-width="1.4"/><line x1="${x0 + pad}" y1="${y0 + pad}" x2="${x0 + w - pad}" y2="${doorY - pad}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.45"/><line x1="${x0 + w - pad}" y1="${y0 + pad}" x2="${x0 + pad}" y2="${doorY - pad}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.45"/><line x1="${x0 + w * 0.72}" y1="${doorY + 3.5}" x2="${x0 + w * 0.9}" y2="${doorY + 3.5}" stroke="${stroke}" stroke-width="1.8"/></g>`;
    }
    case "dishwasher": {
      const pad = Math.min(w, h) * 0.12;
      const panelY = y0 + h - 9;
      return `<g class="symbol-dishwasher"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${panelY}" x2="${x0 + w}" y2="${panelY}" stroke="${stroke}" stroke-width="1.3"/><path d="M${x0 + pad} ${panelY - pad} L${cx} ${y0 + pad} L${x0 + w - pad} ${panelY - pad}" fill="none" stroke="${stroke}" stroke-width="1.3"/><line x1="${x0 + w * 0.3}" y1="${panelY + 4.5}" x2="${x0 + w * 0.7}" y2="${panelY + 4.5}" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "washer": {
      const rOuter = Math.min(w, h) * 0.32;
      const rInner = rOuter * 0.62;
      const panelY = y0 + h - 10;
      const drumCy = y0 + (panelY - y0) / 2;
      return `<g class="symbol-washer"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${panelY}" x2="${x0 + w}" y2="${panelY}" stroke="${stroke}" stroke-width="1.3"/><circle cx="${cx}" cy="${drumCy}" r="${rOuter}" fill="none" stroke="${stroke}" stroke-width="1.5"/><circle cx="${cx}" cy="${drumCy}" r="${rInner}" fill="none" stroke="${stroke}" stroke-width="1.2" stroke-dasharray="4 3"/><rect x="${x0 + 6}" y="${panelY + 2.5}" width="${w * 0.24}" height="5" rx="1" fill="none" stroke="${stroke}" stroke-width="1.1"/></g>`;
    }
    case "sink": {
      return `<g class="symbol-sink"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><rect x="${x0 + w * 0.14}" y="${y0 + h * 0.18}" width="${w * 0.72}" height="${h * 0.66}" rx="6" fill="none" stroke="${stroke}" stroke-width="1.4"/><circle cx="${cx}" cy="${y0 + h * 0.48}" r="3" fill="${stroke}"/></g>`;
    }
    case "double_sink": {
      const bw = w * 0.36;
      return `<g class="symbol-double-sink"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><rect x="${x0 + w * 0.08}" y="${y0 + h * 0.18}" width="${bw}" height="${h * 0.66}" rx="5" fill="none" stroke="${stroke}" stroke-width="1.4"/><rect x="${x0 + w * 0.56}" y="${y0 + h * 0.18}" width="${bw}" height="${h * 0.66}" rx="5" fill="none" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "kitchen_island": {
      const padX = w * 0.08;
      const itemH = Math.min(h * 0.62, Math.max(24, h - 20));
      const itemY = cy - itemH / 2;
      const sinkW = w * 0.34;
      const stoveW = w * 0.34;
      const sinkX = x0 + padX;
      const stoveX = x0 + w - padX - stoveW;
      const burnerR = Math.min(stoveW, itemH) * 0.14;
      const bx1 = stoveX + stoveW * 0.3;
      const bx2 = stoveX + stoveW * 0.7;
      const by1 = itemY + itemH * 0.3;
      const by2 = itemY + itemH * 0.7;
      return `<g class="symbol-kitchen-island"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${sinkX}" y="${itemY}" width="${sinkW}" height="${itemH}" rx="4" fill="none" stroke="${stroke}" stroke-width="1.5"/><circle cx="${sinkX + sinkW / 2}" cy="${cy}" r="3" fill="${stroke}"/><rect x="${stoveX}" y="${itemY}" width="${stoveW}" height="${itemH}" rx="2" fill="none" stroke="${stroke}" stroke-width="1.5"/><circle cx="${bx1}" cy="${by1}" r="${burnerR}" fill="none" stroke="${stroke}" stroke-width="1.4"/><circle cx="${bx2}" cy="${by1}" r="${burnerR}" fill="none" stroke="${stroke}" stroke-width="1.4"/><circle cx="${bx1}" cy="${by2}" r="${burnerR}" fill="none" stroke="${stroke}" stroke-width="1.4"/><circle cx="${bx2}" cy="${by2}" r="${burnerR}" fill="none" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "fireplace": {
      const pad = Math.min(w, h) * 0.14;
      const flameH = Math.min(w, h) * 0.56;
      const flameW = flameH * 0.72;
      const fyTop = cy - flameH * 0.5;
      const fyBot = cy + flameH * 0.5;
      const outerFlame = `M${cx} ${fyTop} C${cx + flameW * 0.55} ${cy - flameH * 0.12} ${cx + flameW * 0.52} ${cy + flameH * 0.36} ${cx} ${fyBot} C${cx - flameW * 0.52} ${cy + flameH * 0.36} ${cx - flameW * 0.55} ${cy - flameH * 0.12} ${cx} ${fyTop} Z`;
      const innerFlame = `M${cx} ${cy - flameH * 0.1} C${cx + flameW * 0.24} ${cy + flameH * 0.12} ${cx + flameW * 0.22} ${cy + flameH * 0.38} ${cx} ${fyBot - flameH * 0.08} C${cx - flameW * 0.22} ${cy + flameH * 0.38} ${cx - flameW * 0.24} ${cy + flameH * 0.12} ${cx} ${cy - flameH * 0.1} Z`;
      return `<g class="symbol-fireplace"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${x0 + pad}" y="${y0 + pad}" width="${w - 2 * pad}" height="${h - 2 * pad}" rx="2" fill="none" stroke="${stroke}" stroke-width="1.3"/><path d="${outerFlame}" fill="#e86f2c" fill-opacity="0.22" stroke="#d95d1e" stroke-width="1.6" stroke-linejoin="round"/><path d="${innerFlame}" fill="#e86f2c" fill-opacity="0.45" stroke="none"/></g>`;
    }
    case "bench": {
      const insetX = Math.min(4, w * 0.04);
      const insetY = Math.min(4, h * 0.12);
      const seatX = x0 + insetX;
      const seatY = y0 + insetY;
      const seatW = w - 2 * insetX;
      const seatH = h - 2 * insetY;
      const slatGap = seatH / 4;
      return `<g class="symbol-bench"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><rect x="${seatX}" y="${seatY}" width="${seatW}" height="${seatH}" rx="1.5" fill="none" stroke="${stroke}" stroke-width="1.2"/><line x1="${seatX}" y1="${seatY + slatGap}" x2="${seatX + seatW}" y2="${seatY + slatGap}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/><line x1="${seatX}" y1="${seatY + slatGap * 2}" x2="${seatX + seatW}" y2="${seatY + slatGap * 2}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/><line x1="${seatX}" y1="${seatY + slatGap * 3}" x2="${seatX + seatW}" y2="${seatY + slatGap * 3}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/></g>`;
    }
    case "coffee_table": {
      const inset = Math.min(w, h) * 0.12;
      return `<g class="symbol-coffee-table"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><rect x="${x0 + inset}" y="${y0 + inset}" width="${w - 2 * inset}" height="${h - 2 * inset}" rx="1.5" fill="none" stroke="${stroke}" stroke-width="1.2" stroke-opacity="0.7"/></g>`;
    }
    case "dining_table": {
      const inset = Math.min(w, h) * 0.09;
      const chairW = Math.min(w * 0.16, 34);
      const chairH = Math.min(h * 0.12, 10);
      const sideChairH = Math.min(h * 0.16, 34);
      const sideChairW = Math.min(w * 0.1, 10);
      const chairs = [0.28, 0.72]
        .map((share) => {
          const cyPos = y0 + h * share;
          return `<rect x="${x0 - sideChairW - 3}" y="${cyPos - sideChairH / 2}" width="${sideChairW}" height="${sideChairH}" fill="none" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/><rect x="${x0 + w + 3}" y="${cyPos - sideChairH / 2}" width="${sideChairW}" height="${sideChairH}" fill="none" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/>`;
        })
        .join("");
      const endChairs = `<rect x="${cx - chairW / 2}" y="${y0 - chairH - 3}" width="${chairW}" height="${chairH}" fill="none" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/><rect x="${cx - chairW / 2}" y="${y0 + h + 3}" width="${chairW}" height="${chairH}" fill="none" stroke="${stroke}" stroke-width="1" stroke-opacity="0.65"/>`;
      return `<g class="symbol-dining-table">${chairs}${endChairs}<rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/><rect x="${x0 + inset}" y="${y0 + inset}" width="${w - 2 * inset}" height="${h - 2 * inset}" fill="none" stroke="${stroke}" stroke-width="1.2" stroke-opacity="0.7"/></g>`;
    }
    case "dresser": {
      const frontY = y0 + h - Math.min(5, h * 0.14);
      const handle = Math.min(w * 0.16, 16);
      const handleY = frontY - Math.min(4, h * 0.12);
      return `<g class="symbol-dresser"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.2"/><line x1="${cx - handle}" y1="${handleY}" x2="${cx + handle}" y2="${handleY}" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "kitchen_base": {
      const frontY = y0 + h - Math.min(6, h * 0.16);
      const counterY = y0 + Math.min(4, h * 0.12);
      const handle = Math.min(w * 0.16, 18);
      const handleY = frontY - Math.min(4, h * 0.1);
      return `<g class="symbol-kitchen-base"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0 + 3}" y1="${counterY}" x2="${x0 + w - 3}" y2="${counterY}" stroke="${stroke}" stroke-width="1.2"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.3"/><line x1="${cx - handle}" y1="${handleY}" x2="${cx + handle}" y2="${handleY}" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "nightstand": {
      const frontY = y0 + h - Math.min(5, h * 0.18);
      const handle = Math.min(w * 0.18, 10);
      const handleY = frontY - Math.min(4, h * 0.14);
      return `<g class="symbol-nightstand"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.2"/><line x1="${cx - handle}" y1="${handleY}" x2="${cx + handle}" y2="${handleY}" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "pantry": {
      const frontY = y0 + h - Math.min(5, h * 0.1);
      const doorTop = y0 + Math.min(4, h * 0.06);
      const doorBottom = frontY - 2;
      const handle = Math.min(w * 0.08, 8);
      const handleY = doorBottom - Math.min(10, h * 0.16);
      return `<g class="symbol-pantry"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${cx}" y1="${doorTop}" x2="${cx}" y2="${doorBottom}" stroke="${stroke}" stroke-width="1.2"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.2"/><line x1="${cx - handle}" y1="${handleY}" x2="${cx - handle}" y2="${handleY + 6}" stroke="${stroke}" stroke-width="1.4"/><line x1="${cx + handle}" y1="${handleY}" x2="${cx + handle}" y2="${handleY + 6}" stroke="${stroke}" stroke-width="1.4"/></g>`;
    }
    case "shelving": {
      const ticks = [0.25, 0.5, 0.75]
        .map(
          (share) =>
            `<line x1="${x0 + w * share}" y1="${y0 + 3}" x2="${x0 + w * share}" y2="${y0 + h - 3}" stroke="${stroke}" stroke-width="1.1" stroke-opacity="0.65"/>`,
        )
        .join("");
      return `<g class="symbol-shelving"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>${ticks}</g>`;
    }
    case "sideboard": {
      const frontY = y0 + h - Math.min(6, h * 0.14);
      const divisions = [1 / 3, 2 / 3]
        .map(
          (share) =>
            `<line x1="${x0 + w * share}" y1="${y0 + 3}" x2="${x0 + w * share}" y2="${frontY - 2}" stroke="${stroke}" stroke-width="1.1" stroke-opacity="0.65"/>`,
        )
        .join("");
      return `<g class="symbol-sideboard"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.3"/>${divisions}</g>`;
    }
    case "tall_cabinet": {
      const frontY = y0 + h - Math.min(6, h * 0.1);
      const doorTop = y0 + Math.min(4, h * 0.05);
      const doorBottom = frontY - 2;
      return `<g class="symbol-tall-cabinet"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><line x1="${x0}" y1="${frontY}" x2="${x0 + w}" y2="${frontY}" stroke="${stroke}" stroke-width="1.2"/><line x1="${cx}" y1="${doorTop}" x2="${cx}" y2="${doorBottom}" stroke="${stroke}" stroke-width="1.2"/><line x1="${x0 + w * 0.22}" y1="${y0 + h * 0.18}" x2="${x0 + w * 0.78}" y2="${doorBottom}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.45"/></g>`;
    }
    case "tv_unit": {
      const screenW = w * 0.68;
      const screenH = Math.max(2, Math.min(h * 0.12, 5));
      const screenX = cx - screenW / 2;
      const screenY = y0 + Math.min(h * 0.18, 8);
      return `<g class="symbol-tv-unit"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/><rect x="${screenX}" y="${screenY}" width="${screenW}" height="${screenH}" fill="none" stroke="${stroke}" stroke-width="2"/><line x1="${cx - screenW * 0.18}" y1="${screenY + screenH + 3}" x2="${cx + screenW * 0.18}" y2="${screenY + screenH + 3}" stroke="${stroke}" stroke-width="1.2"/></g>`;
    }
    default: {
      const exhaustive: never = object.kind;
      return exhaustive;
    }
  }
};

const objectSymbolSvg = (object: ObjectBox, interactive: boolean): string => {
  const symbol = renderObjectSymbol(object);
  if (!symbol)
    return `${objectFrame(object, interactive)}${objectCross(object, interactive)}`;
  if (!interactive) return symbol;
  return `<g${themeRoleAttr(interactive, "technical-object-symbol")}>${symbol}</g>`;
};

export const renderObjectsLayer = (
  objects: readonly ObjectBox[],
  interactive = false,
  levelId = "",
): string =>
  objects
    .map((object) => {
      const attrs = interactive
        ? elementAttrs("object", object.id, object.name, levelId)
        : "";
      const symbolSvg = objectSymbolSvg(object, interactive);
      return `<g transform="${rotationTransform(object)}"${attrs}>${clearanceFrame(object, interactive)}${symbolSvg}${object.label ? `<text x="${object.center.x}" y="${svgY(object.center.y)}" text-anchor="middle" fill="#222" stroke="white" stroke-width="4" paint-order="stroke"${themeRoleAttr(interactive, "label-primary", "label-halo")}>${escapeXml(object.label)}</text>` : ""}</g>`;
    })
    .join("");
