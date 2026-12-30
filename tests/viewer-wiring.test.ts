import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  emptySidecar,
  renderHtmlDocument,
} from "../src/modules/comments/index.js";
import {
  cardinalDirections,
  defaultSiteLocation,
} from "../src/modules/plan/index.js";
import {
  computeSolarDaySummary,
  computeSolarPosition,
  defaultOpeningStyle,
  type isValidSolarDate,
  normalizeOpeningStyle,
  openingStyleAliases,
  openingStyleDescriptions,
  openingStyleLabels,
  openingStyleSwatches,
  openingStyles,
  resolveTimezoneOffsetMinutes,
  solarDirectionVector3,
} from "../src/modules/viewer3d/index.js";
import { groundPlan } from "./comments-fixture.js";

const renderedHtml = (): string => {
  const plan = groundPlan();
  return renderHtmlDocument({
    plan,
    sidecar: emptySidecar(plan.revision),
    style: "presentation",
    served: false,
    assetsBase: "./",
  });
};

describe("3D viewer wiring", () => {
  it("normalizes legacy opening style aliases in viewer3d", () => {
    expect(normalizeOpeningStyle("soft-classic")).toBe("farmhouse");
    for (const style of openingStyles) {
      expect(normalizeOpeningStyle(style)).toBe(style);
    }
    expect(normalizeOpeningStyle("prairie")).toBeUndefined();
    expect(normalizeOpeningStyle(undefined)).toBeUndefined();
    expect(openingStyleAliases).toEqual({ "soft-classic": "farmhouse" });
  });

  it("derives opening style markup, swatches, and runtime config from the viewer3d catalog", () => {
    const html = renderedHtml();
    for (const style of openingStyles) {
      expect(html).toContain(`id="opening-style-${style}"`);
      expect(html).toContain(`data-opening-style="${style}"`);
      expect(html).toContain(openingStyleLabels[style]);
      expect(html).toContain(
        openingStyleDescriptions[style].replaceAll("&", "&amp;"),
      );
      expect(html).toContain(
        `--opening-swatch-${style}:${openingStyleSwatches[style].light}`,
      );
      expect(html).toContain(
        `--opening-swatch-${style}:${openingStyleSwatches[style].dark}`,
      );
      expect(html).toContain(
        `.opening-style-swatch[data-style="${style}"]{background:var(--opening-swatch-${style})}`,
      );
    }
    expect(html).toContain(":root{--opening-swatch-original:");
    expect(html).not.toContain(":root{:root{");
    expect(html).toContain(
      `id="opening-style-${defaultOpeningStyle}" type="button" class="opening-style-option active"`,
    );
    expect(html).toContain(JSON.stringify(openingStyles));
    expect(html).toContain(JSON.stringify(openingStyleAliases));
    expect(html).toContain(
      `var OPENING_STYLE_DEFAULT = ${JSON.stringify(defaultOpeningStyle)}`,
    );
  });

  it("injects plan-site defaults and cardinal directions into the viewer config", () => {
    const html = renderedHtml();
    expect(html).toContain(
      JSON.stringify({ defaultSiteLocation, cardinalDirections }),
    );
  });

  it("exposes the canonical solar engine from the built 3D viewer bundle", async () => {
    const source = await readFile(
      join(process.cwd(), "assets/viewer-3d.bundle.js"),
      "utf8",
    );
    const context: Record<string, unknown> = { console };
    runInNewContext(source, context);
    const api = context.HousePlanViewer3d as Record<string, unknown>;
    expect(api).toBeTypeOf("object");
    for (const name of [
      "computeSolarPosition",
      "computeSolarDaySummary",
      "resolveTimezoneOffsetMinutes",
      "solarDirectionVector3",
      "isValidSolarDate",
      "normalizeOpeningStyle",
    ]) {
      expect(api[name], name).toBeTypeOf("function");
    }

    const input = {
      lat: 52,
      lon: 19.5,
      date: "2025-06-21",
      minutesOfDay: 720,
      timezoneOffsetMinutes: 120,
    };
    const bundledPosition = (
      api.computeSolarPosition as typeof computeSolarPosition
    )(input);
    const canonicalPosition = computeSolarPosition(input);
    expect(bundledPosition.azimuthDeg).toBeCloseTo(
      canonicalPosition.azimuthDeg,
      10,
    );
    expect(bundledPosition.elevationDeg).toBeCloseTo(
      canonicalPosition.elevationDeg,
      10,
    );
    expect(bundledPosition.isDaylight).toBe(canonicalPosition.isDaylight);

    const summaryInput = {
      lat: 52,
      lon: 19.5,
      date: "2025-06-21",
      timezoneOffsetMinutes: 120,
    };
    expect(
      (api.computeSolarDaySummary as typeof computeSolarDaySummary)(
        summaryInput,
      ).polarState,
    ).toBe(computeSolarDaySummary(summaryInput).polarState);
    expect(
      (api.resolveTimezoneOffsetMinutes as typeof resolveTimezoneOffsetMinutes)(
        "Europe/Warsaw",
        "2025-06-21",
        { lon: 19.5, isDefault: true },
      ),
    ).toBe(
      resolveTimezoneOffsetMinutes("Europe/Warsaw", "2025-06-21", {
        lon: 19.5,
        isDefault: true,
      }),
    );
    const vectorInput = {
      azimuthDeg: canonicalPosition.azimuthDeg,
      elevationDeg: canonicalPosition.elevationDeg,
      topAzimuthDeg: 135,
    };
    expect(
      (api.solarDirectionVector3 as typeof solarDirectionVector3)(vectorInput)
        .y,
    ).toBeCloseTo(solarDirectionVector3(vectorInput).y, 10);
    expect(
      (api.isValidSolarDate as typeof isValidSolarDate)("2025-06-21"),
    ).toBe(true);
    expect(
      (api.normalizeOpeningStyle as typeof normalizeOpeningStyle)(
        "soft-classic",
      ),
    ).toBe("farmhouse");
  });

  it("keeps the hand-written viewer script free of duplicated solar math and style catalogs", async () => {
    const viewerDirectory = join(process.cwd(), "src/modules/viewer");
    const files = (await readdir(viewerDirectory)).filter((name) =>
      name.endsWith(".ts"),
    );
    const sources = await Promise.all(
      files.map((name) => readFile(join(viewerDirectory, name), "utf8")),
    );
    const source = sources.join("\n");
    for (const duplicated of [
      "function solarEphemeris",
      "function solarJulianDay",
      "function solarParseDate",
      "function solarComputePosition",
      "function solarDaySummary",
      "function solarResolveOffsetMinutes",
      "function solarDirectionVector",
      "280.46646",
      "0.0003032",
      "solarCompassLabels",
      "52.0",
      "19.5",
      '"Europe/Warsaw"',
      '"soft-classic"',
      "Default light wood",
      "--opening-swatch-original:linear-gradient",
    ]) {
      expect(source, duplicated).not.toContain(duplicated);
    }
    expect(source).toContain("VIEWER_SITE_CONFIG");
    expect(source).toContain("openingStyleSwatches");
    expect(source).toContain("openingStyleDescriptions");
  });
});
