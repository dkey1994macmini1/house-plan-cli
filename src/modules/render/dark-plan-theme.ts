/**
 * Ink Soft dark plan palette and its additive interactive SVG theme roles.
 * The render module owns every dark plan colour; the HTML viewer only embeds
 * `darkPlanThemeCss`. Interactive SVGs carry `data-theme-role` markers whose
 * rules live under `prefers-color-scheme: dark`, so light presentation
 * attributes and non-interactive exports stay byte-identical.
 */

export type DarkPlanPalette = Readonly<{
  background: string;
  floorFallback: string;
  floors: Readonly<Record<string, string>>;
  furniture: Readonly<{ fill: string; outline: string; label: string }>;
  wall: string;
  door: string;
  window: string;
  openingCut: string;
  labelPrimary: string;
  labelArea: string;
  labelHalo: string;
  heading: string;
  headingMuted: string;
  panel: Readonly<{ background: string; border: string; text: string }>;
  symbolFill: string;
  dimensionLine: string;
  terraceGrid: Readonly<{ fill: string; stroke: string }>;
  eaves: string;
  entryArrow: Readonly<{ fill: string; stroke: string }>;
  driveway: Readonly<{ fill: string; stroke: string }>;
  terraceStroke: string;
  column: string;
  stair: Readonly<{ tread: string; outline: string; text: string }>;
  void: Readonly<{ outline: string; hatch: string; text: string }>;
  invalidDraft: Readonly<{ background: string; text: string }>;
  technical: Readonly<{
    door: string;
    objectStroke: string;
    clearance: string;
    dimension: string;
  }>;
}>;

export const darkPlanPalette: DarkPlanPalette = {
  background: "#212327",
  floorFallback: "#292c33",
  floors: {
    bedroom: "#2a2c34",
    bathroom: "#252d34",
    kitchen: "#2b2c34",
    dining: "#2b2c34",
    living: "#2b2c34",
    office: "#282e2e",
    circulation: "#262a31",
    garage: "#272c33",
    utility: "#292c33",
    porch: "#2d2a30",
  },
  furniture: {
    fill: "#2c2e34",
    outline: "#575c61",
    label: "#939896",
  },
  wall: "#d8d8d8",
  door: "#989c9f",
  window: "#7c9dac",
  openingCut: "#212327",
  labelPrimary: "#e9e9e9",
  labelArea: "#bcbcbc",
  labelHalo: "#212327",
  heading: "#d8d8d8",
  headingMuted: "#a7a7aa",
  panel: {
    background: "#24262b",
    border: "#4c5055",
    text: "#a7a7aa",
  },
  symbolFill: "#2c2e34",
  dimensionLine: "#575c61",
  terraceGrid: { fill: "#24272c", stroke: "#3a3d42" },
  eaves: "#42464b",
  entryArrow: { fill: "#eaeaea", stroke: "#a1a1a1" },
  driveway: { fill: "#232528", stroke: "#4c5055" },
  terraceStroke: "#41454a",
  column: "#4c5055",
  stair: { tread: "#8b8b8f", outline: "#989c9f", text: "#a7a7aa" },
  void: { outline: "#8b8b8f", hatch: "#3d3f42", text: "#a7a7aa" },
  invalidDraft: { background: "#3a2425", text: "#f2b8ac" },
  technical: {
    door: "#85a8f3",
    objectStroke: "#8b8b8f",
    clearance: "#6d777e",
    dimension: "#8b8b8f",
  },
};

/** Additive theme role markers emitted on interactive SVG elements only. */
export const themeRoleAttr = (interactive: boolean, ...roles: string[]) =>
  interactive && roles.length > 0
    ? ` data-theme-role="${roles.join(" ")}"`
    : "";

const roleSelector = (role: string): string => `[data-theme-role~="${role}"]`;

const roleRule = (roles: readonly string[], declarations: string): string =>
  `${roles.map(roleSelector).join(",")}{${declarations}}`;

const descendantRule = (
  role: string,
  descendant: string,
  declarations: string,
): string => `${roleSelector(role)} ${descendant}{${declarations}}`;

const darkPlanRules = (palette: DarkPlanPalette): string =>
  [
    roleRule(["plan-background"], `fill:${palette.background}`),
    roleRule(["floor-fallback"], `fill:${palette.floorFallback}`),
    ...Object.entries(palette.floors).map(([type, fill]) =>
      roleRule([`floor-${type}`], `fill:${fill}`),
    ),
    roleRule(["furniture-fill"], `fill:${palette.furniture.fill}`),
    roleRule(["furniture-outline"], `stroke:${palette.furniture.outline}`),
    roleRule(["furniture-label"], `fill:${palette.furniture.label}`),
    descendantRule(
      "furniture-symbol",
      '[fill]:not([fill="none"])',
      `fill:${palette.symbolFill}`,
    ),
    descendantRule(
      "furniture-symbol",
      "[stroke]",
      `stroke:${palette.furniture.outline}`,
    ),
    descendantRule(
      "technical-object-symbol",
      '[fill]:not([fill="none"])',
      `fill:${palette.symbolFill}`,
    ),
    descendantRule(
      "technical-object-symbol",
      "[stroke]",
      `stroke:${palette.technical.objectStroke}`,
    ),
    roleRule(["wall", "wall-virtual"], `stroke:${palette.wall}`),
    roleRule(["door-stroke"], `stroke:${palette.door}`),
    roleRule(["technical-door-stroke"], `stroke:${palette.technical.door}`),
    roleRule(["door-fill"], `fill:${palette.door}`),
    roleRule(["technical-door-fill"], `fill:${palette.technical.door}`),
    roleRule(["window-stroke"], `stroke:${palette.window}`),
    roleRule(["opening-cut"], `stroke:${palette.openingCut}`),
    roleRule(["label-primary"], `fill:${palette.labelPrimary}`),
    roleRule(["label-area"], `fill:${palette.labelArea}`),
    roleRule(["label-halo"], `stroke:${palette.labelHalo}`),
    roleRule(["heading-fill"], `fill:${palette.heading}`),
    roleRule(["heading-stroke"], `stroke:${palette.heading}`),
    roleRule(["dimension-text"], `fill:${palette.headingMuted}`),
    roleRule(["stair-text"], `fill:${palette.stair.text}`),
    roleRule(["void-text"], `fill:${palette.void.text}`),
    roleRule(["annotation-text"], `fill:${palette.headingMuted}`),
    roleRule(["panel-fill"], `fill:${palette.panel.background}`),
    roleRule(["panel-border"], `stroke:${palette.panel.border}`),
    roleRule(["panel-text"], `fill:${palette.panel.text}`),
    roleRule(["dimension-line"], `stroke:${palette.dimensionLine}`),
    roleRule(["terrace-grid-fill"], `fill:${palette.terraceGrid.fill}`),
    roleRule(["terrace-grid-stroke"], `stroke:${palette.terraceGrid.stroke}`),
    roleRule(["site-eaves"], `stroke:${palette.eaves}`),
    roleRule(["entry-arrow-fill"], `fill:${palette.entryArrow.fill}`),
    roleRule(["entry-arrow-stroke"], `stroke:${palette.entryArrow.stroke}`),
    roleRule(["driveway-fill"], `fill:${palette.driveway.fill}`),
    roleRule(["driveway-stroke"], `stroke:${palette.driveway.stroke}`),
    roleRule(["site-terrace", "site-porch"], `stroke:${palette.terraceStroke}`),
    roleRule(["column"], `fill:${palette.column};stroke:${palette.column}`),
    roleRule(["stair-tread"], `stroke:${palette.stair.tread}`),
    roleRule(["stair-outline"], `stroke:${palette.stair.outline}`),
    roleRule(["void-outline"], `stroke:${palette.void.outline}`),
    roleRule(["void-hatch"], `stroke:${palette.void.hatch}`),
    roleRule(
      ["invalid-draft-badge"],
      `fill:${palette.invalidDraft.background}`,
    ),
    roleRule(["invalid-draft-text"], `fill:${palette.invalidDraft.text}`),
    roleRule(
      ["technical-object-stroke"],
      `stroke:${palette.technical.objectStroke}`,
    ),
    roleRule(["technical-clearance"], `stroke:${palette.technical.clearance}`),
    roleRule(
      ["technical-dimension-line"],
      `stroke:${palette.technical.dimension}`,
    ),
    roleRule(
      ["technical-dimension-text"],
      `fill:${palette.technical.dimension}`,
    ),
  ].join("");

export const darkPlanThemeCss = `@media (prefers-color-scheme: dark){${darkPlanRules(darkPlanPalette)}}`;

export const presentationOpeningRoles = {
  doorStroke: "door-stroke",
  doorFill: "door-fill",
  windowStroke: "window-stroke",
} as const;

export const technicalOpeningRoles = {
  doorStroke: "technical-door-stroke",
  doorFill: "technical-door-fill",
  windowStroke: "window-stroke",
} as const;

export type OpeningThemeRoles = Readonly<{
  doorStroke: string;
  doorFill: string;
  windowStroke: string;
}>;
