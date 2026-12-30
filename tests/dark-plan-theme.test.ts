import { describe, expect, it } from "vitest";
import {
  emptySidecar,
  renderHtmlDocument,
} from "../src/modules/comments/index.js";
import type { HousePlan, Storey } from "../src/modules/plan/index.js";
import type { RenderStyle } from "../src/modules/render/render-options.js";
import { renderSvg } from "../src/modules/render/svg-renderer.js";

const level = { id: "level-ground", name: "ground", elevationCm: 0, order: 0 };

const planOf = (storey: Storey): HousePlan => ({
  schemaVersion: 1,
  revision: 1,
  levels: [level],
  storeys: [storey],
});

const richStorey: Storey = {
  id: "storey-ground",
  levelId: level.id,
  walls: [
    {
      id: "w-s",
      name: "south",
      a: { x: 0, y: 0 },
      b: { x: 800, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-e",
      name: "east",
      a: { x: 800, y: 0 },
      b: { x: 800, y: 600 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-n",
      name: "north",
      a: { x: 800, y: 600 },
      b: { x: 0, y: 600 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-w",
      name: "west",
      a: { x: 0, y: 600 },
      b: { x: 0, y: 0 },
      thickness: 20,
      kind: "exterior",
    },
    {
      id: "w-v",
      name: "virtual-partition",
      a: { x: 400, y: 0 },
      b: { x: 400, y: 600 },
      thickness: 0,
      kind: "virtual",
    },
  ],
  rooms: [
    {
      id: "r-living",
      name: "living",
      type: "living",
      seed: { x: 200, y: 300 },
    },
  ],
  openings: [
    {
      id: "o-door",
      name: "entry",
      wall: "south",
      type: "door",
      variant: "single",
      offset: 150,
      width: 90,
      hinge: "left",
      swing: "in",
    },
    {
      id: "o-sliding",
      name: "patio",
      wall: "north",
      type: "door",
      variant: "sliding",
      offset: 100,
      width: 80,
    },
    {
      id: "o-window",
      name: "glazing",
      wall: "south",
      type: "window",
      variant: "fixed",
      offset: 420,
      width: 120,
    },
  ],
  objects: [
    {
      id: "ob-fallback",
      name: "wardrobe",
      label: "Wardrobe",
      center: { x: 100, y: 100 },
      width: 80,
      depth: 60,
      rotation: 0,
    },
    {
      id: "ob-bed",
      name: "bed",
      label: "Bed",
      kind: "bed_double",
      center: { x: 250, y: 150 },
      width: 160,
      depth: 200,
      rotation: 0,
    },
    {
      id: "ob-desk",
      name: "desk",
      label: "Desk",
      center: { x: 600, y: 480 },
      width: 100,
      depth: 80,
      rotation: 0,
      clearance: { front: 20, back: 10, left: 15, right: 15 },
    },
  ],
  stairs: [
    {
      id: "st-1",
      name: "stairs",
      run: "main",
      direction: "up",
      bounds: { x: 500, y: 40, width: 90, height: 260 },
    },
  ],
  voids: [
    {
      id: "vo-1",
      name: "shaft",
      bounds: { x: 620, y: 400, width: 80, height: 80 },
    },
  ],
  annotations: [
    { id: "an-1", name: "note", text: "Callout", at: { x: 100, y: 300 } },
  ],
  dimensions: [
    {
      id: "di-1",
      name: "width",
      a: { x: 0, y: 0 },
      b: { x: 800, y: 0 },
      offset: 40,
    },
  ],
  sites: [
    {
      id: "si-terrace",
      name: "terrace",
      variant: "terrace",
      bounds: { x: 0, y: -150, width: 200, height: 100 },
    },
    {
      id: "si-porch",
      name: "porch",
      variant: "porch",
      bounds: { x: 250, y: -150, width: 100, height: 100 },
    },
    {
      id: "si-eaves",
      name: "eaves",
      variant: "eaves",
      bounds: { x: -30, y: -30, width: 860, height: 660 },
    },
    {
      id: "si-column",
      name: "column",
      variant: "column",
      bounds: { x: -20, y: 0, width: 20, height: 20 },
    },
    {
      id: "si-arrow",
      name: "entry",
      variant: "entry_arrow",
      bounds: { x: 450, y: -150, width: 60, height: 80 },
      direction: "north",
    },
    {
      id: "si-drive",
      name: "driveway",
      variant: "driveway",
      bounds: { x: 900, y: 100, width: 150, height: 100 },
    },
  ],
};

const invalidStorey: Storey = {
  ...richStorey,
  id: "storey-invalid",
  objects: [
    {
      id: "bad",
      name: "bad",
      label: "bad",
      center: { x: 0, y: 0 },
      width: 100,
      depth: 100,
      rotation: 0,
    },
  ],
  stairs: [],
  voids: [],
  dimensions: [],
  sites: [],
};

const floorStorey = (type: string): Storey => ({
  id: "storey-floor",
  levelId: level.id,
  walls: richStorey.walls.slice(0, 4),
  rooms: [{ id: "r-floor", name: "room", type, seed: { x: 400, y: 300 } }],
  openings: [],
  objects: [],
  stairs: [],
  voids: [],
  annotations: [],
  dimensions: [],
});

const interactiveSvg = (
  storey: Storey,
  style: RenderStyle,
  interactive: boolean,
): string => renderSvg(planOf(storey), storey, style, "axis", { interactive });

const htmlFor = (plan: HousePlan, style: RenderStyle, served = false): string =>
  renderHtmlDocument({
    plan,
    sidecar: emptySidecar(plan.revision),
    style,
    served,
    assetsBase: "./",
  });

const viewerStyleOf = (html: string): string =>
  html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";

const findMatchingBrace = (source: string, openIndex: number): number => {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return index;
  }
  return -1;
};

const DARK_OS_SCOPE = ':root:not([data-theme="light"])';
const DARK_FORCED_SCOPE = ':root[data-theme="dark"]';

const darkPlanCssOf = (html: string): string => {
  const style = viewerStyleOf(html);
  const marker = "@media (prefers-color-scheme: dark)";
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const markerIndex = style.indexOf(marker, from);
    if (markerIndex < 0) break;
    const open = style.indexOf("{", markerIndex);
    if (open < 0) break;
    const close = findMatchingBrace(style, open);
    if (close < 0) break;
    const body = style.slice(open + 1, close);
    const isChromeBlock =
      body.includes("--bg:#212327") && body.includes("color-scheme:dark");
    if (!isChromeBlock) blocks.push(body);
    from = close + 1;
  }
  return blocks.join("");
};

const forcedDarkPlanCssOf = (html: string): string => {
  const style = viewerStyleOf(html);
  const rules: string[] = [];
  let cursor = 0;
  while (cursor < style.length) {
    const open = style.indexOf("{", cursor);
    if (open < 0) break;
    const close = findMatchingBrace(style, open);
    if (close < 0) break;
    const prelude = style.slice(cursor, open).trim();
    const body = style.slice(open + 1, close);
    if (
      prelude.startsWith(DARK_FORCED_SCOPE) &&
      prelude.includes("[data-theme-role~=")
    )
      rules.push(`${prelude}{${body}}`);
    cursor = close + 1;
  }
  return rules.join("");
};

const selectorsOfCss = (css: string): readonly string[] =>
  [...css.matchAll(/([^{}]+)\{/g)].flatMap((match) =>
    (match[1] ?? "").split(",").map((selector) => selector.trim()),
  );

type RoleOverride = Readonly<{
  selfFill?: string;
  selfStroke?: string;
  descendantFill?: string;
  descendantStroke?: string;
}>;

type DarkPlanRules = ReadonlyMap<string, RoleOverride>;

const parseDarkPlanRules = (darkCss: string): DarkPlanRules => {
  const rules = new Map<
    string,
    {
      selfFill?: string;
      selfStroke?: string;
      descendantFill?: string;
      descendantStroke?: string;
    }
  >();
  for (const match of darkCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? "").split(",").map((s) => s.trim());
    const declarations = match[2] ?? "";
    const fill = /(?:^|;)fill:([^;]+)/.exec(declarations)?.[1];
    const stroke = /(?:^|;)stroke:([^;]+)/.exec(declarations)?.[1];
    for (const selector of selectors) {
      const parsed =
        /^(?:(?::root:not\(\[data-theme="light"\]\)|:root\[data-theme="dark"\])\s+)?\[data-theme-role~="([^"]+)"\](?: (.+))?$/.exec(
          selector,
        );
      if (!parsed) continue;
      const token = parsed[1] ?? "";
      const descendant = parsed[2];
      const entry = rules.get(token) ?? {};
      if (descendant === undefined) {
        if (fill !== undefined) entry.selfFill = fill;
        if (stroke !== undefined) entry.selfStroke = stroke;
      } else if (descendant === "[stroke]") {
        if (stroke !== undefined) entry.descendantStroke = stroke;
      } else if (descendant === '[fill]:not([fill="none"])') {
        if (fill !== undefined) entry.descendantFill = fill;
      }
      rules.set(token, entry);
    }
  }
  return rules;
};

type SvgElement = Readonly<{
  tag: string;
  attrs: Readonly<Record<string, string>>;
  roleTokens: readonly string[];
  ancestorRoleTokens: readonly string[];
}>;

const parseSvgElements = (svg: string): readonly SvgElement[] => {
  const elements: SvgElement[] = [];
  const stack: { tag: string; roleTokens: readonly string[] }[] = [];
  for (const match of svg.matchAll(
    /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|[^>"'])*?)(\/?)>/g,
  )) {
    const closing = match[1] === "/";
    const tag = match[2] ?? "";
    const rawAttrs = match[3] ?? "";
    const selfClosing = match[4] === "/";
    if (closing) {
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const attr of rawAttrs.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      attrs[attr[1] ?? ""] = attr[2] ?? "";
    }
    const roleTokens = (attrs["data-theme-role"] ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const ancestorRoleTokens = stack.flatMap((entry) => entry.roleTokens);
    elements.push({ tag, attrs, roleTokens, ancestorRoleTokens });
    if (!selfClosing) stack.push({ tag, roleTokens });
  }
  return elements;
};

/**
 * Explicit colour exemptions for the interactive plan: `transparent` hit
 * targets stay marker-free; preview PNG content lives in HTML `<img>` assets
 * (not the plan SVG, D7); user text content is a text node and takes its
 * themed colour from the element's role marker.
 */
const colourLiteral = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  if (value === "none" || value === "transparent") return undefined;
  if (value.startsWith("url(")) return undefined;
  return value;
};

const coveredByRules = (
  token: string,
  property: "fill" | "stroke",
  source: "self" | "ancestor",
  rules: DarkPlanRules,
): boolean => {
  const override = rules.get(token);
  if (!override) return false;
  if (source === "self")
    return property === "fill"
      ? override.selfFill !== undefined
      : override.selfStroke !== undefined;
  return property === "fill"
    ? override.descendantFill !== undefined
    : override.descendantStroke !== undefined;
};

const uncoveredPlanColours = (
  svg: string,
  rules: DarkPlanRules,
): readonly string[] => {
  const problems: string[] = [];
  for (const element of parseSvgElements(svg)) {
    if (
      element.attrs.fill === "transparent" ||
      element.attrs.stroke === "transparent"
    ) {
      if (element.roleTokens.length > 0)
        problems.push(
          `transparent hit target <${element.tag}> must not carry theme roles`,
        );
      continue;
    }
    for (const property of ["fill", "stroke"] as const) {
      const value = colourLiteral(element.attrs[property]);
      if (value === undefined) continue;
      const coveredSelf = element.roleTokens.some((token) =>
        coveredByRules(token, property, "self", rules),
      );
      const coveredAncestor = element.ancestorRoleTokens.some((token) =>
        coveredByRules(token, property, "ancestor", rules),
      );
      if (!coveredSelf && !coveredAncestor)
        problems.push(
          `<${element.tag} ${property}="${value}"> has no dark override`,
        );
    }
    if (
      element.tag === "text" &&
      !element.roleTokens.some((token) =>
        coveredByRules(token, "fill", "self", rules),
      ) &&
      !element.ancestorRoleTokens.some((token) =>
        coveredByRules(token, "fill", "ancestor", rules),
      )
    )
      problems.push(
        `<text> has no dark fill override (role=${element.roleTokens.join(" ")})`,
      );
  }
  return problems;
};

const roleTokensOf = (svg: string): readonly string[] => [
  ...new Set(parseSvgElements(svg).flatMap((element) => element.roleTokens)),
];

const slidingDoorElements = (svg: string): readonly SvgElement[] => {
  const group = /<g class="door-sliding">[\s\S]*?<\/g>/.exec(svg)?.[0] ?? "";
  return parseSvgElements(group).filter((element) => element.tag === "line");
};

const expectedDarkTable: readonly (readonly [
  string,
  "fill" | "stroke",
  string,
])[] = [
  ["plan-background", "fill", "#212327"],
  ["floor-fallback", "fill", "#292c33"],
  ["floor-bedroom", "fill", "#2a2c34"],
  ["floor-bathroom", "fill", "#252d34"],
  ["floor-kitchen", "fill", "#2b2c34"],
  ["floor-dining", "fill", "#2b2c34"],
  ["floor-living", "fill", "#2b2c34"],
  ["floor-office", "fill", "#282e2e"],
  ["floor-circulation", "fill", "#262a31"],
  ["floor-garage", "fill", "#272c33"],
  ["floor-utility", "fill", "#292c33"],
  ["floor-porch", "fill", "#2d2a30"],
  ["furniture-fill", "fill", "#2c2e34"],
  ["furniture-outline", "stroke", "#575c61"],
  ["furniture-label", "fill", "#939896"],
  ["wall", "stroke", "#d8d8d8"],
  ["wall-virtual", "stroke", "#d8d8d8"],
  ["door-stroke", "stroke", "#989c9f"],
  ["door-fill", "fill", "#989c9f"],
  ["window-stroke", "stroke", "#7c9dac"],
  ["opening-cut", "stroke", "#212327"],
  ["label-primary", "fill", "#e9e9e9"],
  ["label-area", "fill", "#bcbcbc"],
  ["label-halo", "stroke", "#212327"],
  ["heading-fill", "fill", "#d8d8d8"],
  ["heading-stroke", "stroke", "#d8d8d8"],
  ["dimension-text", "fill", "#a7a7aa"],
  ["panel-fill", "fill", "#24262b"],
  ["panel-border", "stroke", "#4c5055"],
  ["panel-text", "fill", "#a7a7aa"],
  ["dimension-line", "stroke", "#575c61"],
  ["terrace-grid-fill", "fill", "#24272c"],
  ["terrace-grid-stroke", "stroke", "#3a3d42"],
  ["site-eaves", "stroke", "#42464b"],
  ["entry-arrow-fill", "fill", "#eaeaea"],
  ["entry-arrow-stroke", "stroke", "#a1a1a1"],
  ["driveway-fill", "fill", "#232528"],
  ["driveway-stroke", "stroke", "#4c5055"],
  ["site-terrace", "stroke", "#41454a"],
  ["site-porch", "stroke", "#41454a"],
  ["column", "fill", "#4c5055"],
  ["column", "stroke", "#4c5055"],
  ["stair-tread", "stroke", "#8b8b8f"],
  ["stair-outline", "stroke", "#989c9f"],
  ["stair-text", "fill", "#a7a7aa"],
  ["void-outline", "stroke", "#8b8b8f"],
  ["void-hatch", "stroke", "#3d3f42"],
  ["void-text", "fill", "#a7a7aa"],
  ["invalid-draft-badge", "fill", "#3a2425"],
  ["invalid-draft-text", "fill", "#f2b8ac"],
  ["technical-door-stroke", "stroke", "#85a8f3"],
  ["technical-door-fill", "fill", "#85a8f3"],
  ["technical-object-stroke", "stroke", "#8b8b8f"],
  ["technical-clearance", "stroke", "#6d777e"],
  ["technical-dimension-line", "stroke", "#8b8b8f"],
  ["technical-dimension-text", "fill", "#8b8b8f"],
];

const overrideValue = (
  rules: DarkPlanRules,
  role: string,
  property: "fill" | "stroke",
): string | undefined => {
  const override = rules.get(role);
  if (!override) return undefined;
  return property === "fill" ? override.selfFill : override.selfStroke;
};

describe("dark plan SVG theme (Ink Soft)", () => {
  it("embeds the render-owned dark plan CSS in the HTML viewer document for both styles", () => {
    const presentation = htmlFor(planOf(richStorey), "presentation");
    const technical = htmlFor(planOf(richStorey), "technical");
    const served = htmlFor(planOf(richStorey), "presentation", true);
    for (const html of [presentation, technical, served]) {
      expect(html).toContain("@media (prefers-color-scheme: dark)");
      expect(darkPlanCssOf(html)).not.toBe("");
      expect(html).toContain("--bg:#212327");
      expect(html).toContain("color-scheme:dark");
      expect(html).not.toContain("https://");
      expect(html.match(/<script/g)).toHaveLength(2);
    }
    expect(darkPlanCssOf(presentation)).toBe(darkPlanCssOf(technical));
    expect(presentation).toContain("--bg:#F5F3EF");
    expect(
      presentation.indexOf("@media (prefers-color-scheme: dark)"),
    ).toBeGreaterThan(presentation.indexOf(".plan-svg{width:100%"));
    expect(htmlFor(planOf(richStorey), "presentation")).toBe(presentation);
  });

  it("scopes dark plan rules to OS media preference and forced data-theme from one Ink Soft palette", () => {
    const html = htmlFor(planOf(richStorey), "presentation");
    const style = viewerStyleOf(html);
    const osCss = darkPlanCssOf(html);
    const forcedCss = forcedDarkPlanCssOf(html);
    expect(osCss).not.toBe("");
    expect(forcedCss).not.toBe("");
    const osSelectors = selectorsOfCss(osCss);
    const forcedSelectors = selectorsOfCss(forcedCss);
    expect(osSelectors.length).toBeGreaterThan(0);
    expect(forcedSelectors.length).toBeGreaterThan(0);
    for (const selector of osSelectors)
      expect(selector.startsWith(`${DARK_OS_SCOPE} `), selector).toBe(true);
    for (const selector of forcedSelectors)
      expect(selector.startsWith(`${DARK_FORCED_SCOPE} `), selector).toBe(true);
    const osRules = parseDarkPlanRules(osCss);
    const forcedRules = parseDarkPlanRules(forcedCss);
    expect([...forcedRules.entries()].sort()).toEqual(
      [...osRules.entries()].sort(),
    );
    expect(osRules.get("plan-background")?.selfFill).toBe("#212327");
    expect(forcedRules.get("plan-background")?.selfFill).toBe("#212327");
    const forcedBackgroundRule = `${DARK_FORCED_SCOPE} [data-theme-role~="plan-background"]{fill:#212327}`;
    expect(osCss).toContain(
      `${DARK_OS_SCOPE} [data-theme-role~="plan-background"]{fill:#212327}`,
    );
    expect(forcedCss).toContain(forcedBackgroundRule);
    expect(style.indexOf(forcedBackgroundRule)).toBeGreaterThan(
      style.indexOf("@media (prefers-color-scheme: dark)"),
    );
  });

  it("keeps non-interactive SVG output free of theme scoping and byte-identical across calls", () => {
    for (const style of ["presentation", "technical"] as const) {
      const omitted = renderSvg(planOf(richStorey), richStorey, style, "axis");
      const explicitFalse = renderSvg(
        planOf(richStorey),
        richStorey,
        style,
        "axis",
        { interactive: false },
      );
      expect(explicitFalse).toBe(omitted);
      expect(omitted).not.toContain("data-theme-role");
      expect(omitted).not.toContain("prefers-color-scheme");
      expect(omitted).not.toContain("data-theme");
    }
  });

  it("emits theme role markers only on interactive SVG", () => {
    for (const style of ["presentation", "technical"] as const) {
      const interactive = interactiveSvg(richStorey, style, true);
      const explicitFalse = renderSvg(
        planOf(richStorey),
        richStorey,
        style,
        "axis",
        { interactive: false },
      );
      const omitted = renderSvg(planOf(richStorey), richStorey, style, "axis");
      expect(roleTokensOf(interactive).length).toBeGreaterThan(0);
      expect(explicitFalse).not.toContain("data-theme-role");
      expect(omitted).toBe(explicitFalse);
    }
  });

  it("binds sliding-door lines to the door stroke role and dark door colour, not the window colour", () => {
    const rules = parseDarkPlanRules(
      darkPlanCssOf(htmlFor(planOf(richStorey), "presentation")),
    );
    const windowStroke = overrideValue(rules, "window-stroke", "stroke");
    expect(windowStroke).toBe("#7c9dac");
    const cases = [
      { style: "presentation", role: "door-stroke", darkStroke: "#989c9f" },
      {
        style: "technical",
        role: "technical-door-stroke",
        darkStroke: "#85a8f3",
      },
    ] as const;
    for (const { style, role, darkStroke } of cases) {
      const panels = slidingDoorElements(
        interactiveSvg(richStorey, style, true),
      );
      expect(panels).toHaveLength(2);
      for (const panel of panels) {
        expect(panel.roleTokens).toEqual([role]);
        expect(panel.roleTokens).not.toContain("window-stroke");
      }
      expect(overrideValue(rules, role, "stroke")).toBe(darkStroke);
      expect(overrideValue(rules, role, "stroke")).not.toBe(windowStroke);
    }
  });

  it("maps every floor room type and the unknown fallback to a dark floor role", () => {
    const html = htmlFor(planOf(richStorey), "presentation");
    const rules = parseDarkPlanRules(darkPlanCssOf(html));
    const expected: readonly (readonly [string, string])[] = [
      ["bedroom", "#2a2c34"],
      ["bathroom", "#252d34"],
      ["kitchen", "#2b2c34"],
      ["dining", "#2b2c34"],
      ["living", "#2b2c34"],
      ["office", "#282e2e"],
      ["circulation", "#262a31"],
      ["garage", "#272c33"],
      ["utility", "#292c33"],
      ["porch", "#2d2a30"],
    ];
    for (const [type, dark] of expected) {
      const svg = interactiveSvg(floorStorey(type), "presentation", true);
      expect(roleTokensOf(svg)).toContain(`floor-${type}`);
      expect(rules.get(`floor-${type}`)?.selfFill).toBe(dark);
    }
    const fallback = interactiveSvg(
      floorStorey("unlisted-room"),
      "presentation",
      true,
    );
    expect(roleTokensOf(fallback)).toContain("floor-fallback");
    expect(rules.get("floor-fallback")?.selfFill).toBe("#292c33");
  });

  it("publishes every approved Ink Soft dark plan table value", () => {
    const html = htmlFor(planOf(richStorey), "presentation");
    const darkCss = darkPlanCssOf(html);
    const rules = parseDarkPlanRules(darkCss);
    for (const [role, property, dark] of expectedDarkTable) {
      expect(overrideValue(rules, role, property)).toBe(dark);
      expect(darkCss).toContain(dark);
    }
    expect(rules.get("furniture-symbol")?.descendantFill).toBe("#2c2e34");
    expect(rules.get("furniture-symbol")?.descendantStroke).toBe("#575c61");
    expect(rules.get("technical-object-symbol")?.descendantFill).toBe(
      "#2c2e34",
    );
    expect(rules.get("technical-object-symbol")?.descendantStroke).toBe(
      "#8b8b8f",
    );
  });

  it("assigns a dark override to every interactive presentation and technical plan colour literal", () => {
    const html = htmlFor(planOf(richStorey), "presentation");
    const rules = parseDarkPlanRules(darkPlanCssOf(html));
    const presentationalRoles = [
      "plan-background",
      "floor-living",
      "wall",
      "wall-virtual",
      "door-stroke",
      "door-fill",
      "window-stroke",
      "opening-cut",
      "furniture-symbol",
      "furniture-fill",
      "furniture-outline",
      "furniture-label",
      "label-primary",
      "label-area",
      "label-halo",
      "heading-fill",
      "heading-stroke",
      "dimension-line",
      "dimension-text",
      "panel-fill",
      "panel-border",
      "panel-text",
      "terrace-grid-fill",
      "terrace-grid-stroke",
      "site-terrace",
      "site-porch",
      "site-eaves",
      "driveway-fill",
      "driveway-stroke",
      "column",
      "entry-arrow-fill",
      "entry-arrow-stroke",
      "stair-outline",
      "stair-tread",
      "stair-text",
      "void-outline",
      "void-hatch",
      "void-text",
    ];
    const technicalRoles = [
      "wall",
      "wall-virtual",
      "technical-door-stroke",
      "technical-door-fill",
      "window-stroke",
      "opening-cut",
      "label-primary",
      "label-halo",
      "technical-object-symbol",
      "technical-object-stroke",
      "technical-clearance",
      "technical-dimension-line",
      "technical-dimension-text",
      "annotation-text",
      "terrace-grid-fill",
      "terrace-grid-stroke",
      "site-terrace",
      "site-porch",
      "site-eaves",
      "driveway-fill",
      "driveway-stroke",
      "column",
      "entry-arrow-fill",
      "entry-arrow-stroke",
      "stair-outline",
      "stair-tread",
      "stair-text",
      "void-outline",
      "void-hatch",
      "void-text",
    ];
    for (const style of ["presentation", "technical"] as const) {
      const tokens: string[] = [];
      for (const storey of [richStorey, invalidStorey]) {
        const svg = interactiveSvg(storey, style, true);
        expect(uncoveredPlanColours(svg, rules)).toEqual([]);
        tokens.push(...roleTokensOf(svg));
        for (const token of roleTokensOf(svg))
          expect(rules.has(token)).toBe(true);
      }
      expect(tokens).toEqual(
        expect.arrayContaining(
          style === "presentation" ? presentationalRoles : technicalRoles,
        ),
      );
      const invalid = interactiveSvg(invalidStorey, style, true);
      expect(invalid).toContain('data-theme-role="invalid-draft-badge"');
      expect(invalid).toContain('data-theme-role="invalid-draft-text"');
    }
  });

  it("themes the 3D viewer mode controls and notice through scoped Ink Soft dark tokens", () => {
    const html = htmlFor(planOf(richStorey), "presentation");
    const scopes = [
      ':root:not([data-theme="light"])',
      ':root[data-theme="dark"]',
    ];
    expect(html).toContain(
      ".mode-group{display:flex;gap:2px;background:var(--track);border-radius:12px;padding:2px}",
    );
    expect(html).toContain(
      ".mode-btn.active{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow);font-weight:600}",
    );
    expect(html).toContain(
      ".viewer-3d-notice{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:min(360px,calc(100% - 32px));margin:0;padding:10px 14px;border-radius:14px;border:1px solid var(--line);background:var(--glass);color:var(--ink);font-size:12.5px;text-align:center;pointer-events:none}",
    );
    for (const scope of scopes) {
      expect(html).toContain(`${scope}{--bg:#212327`);
      expect(html).toContain("--track:rgba(200,220,222,.07)");
      expect(html).toContain("--glass:rgba(35,42,44,.92)");
      expect(html).toContain(`${scope} .viewer-3d{background:#1d222b}`);
    }
  });
});
