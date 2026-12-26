export type RenderStyle = "technical" | "presentation";
export type RenderFormat = "svg" | "png" | "html";
export type AreaMode = "axis" | "net";

export type RenderSettings = Readonly<{
  style: RenderStyle;
  format: RenderFormat;
  areaMode?: AreaMode;
  /**
   * PNG pixel width. Present only when explicitly selected for PNG; the
   * adapter's default width applies otherwise.
   */
  width?: number;
}>;

export type RenderConfigRejection = Readonly<{ message: string; hint: string }>;

export const defaultPngWidth = 2400;
export const minPngWidth = 1;
export const minPngHeight = 1;
export const maxPngWidth = 8192;

/**
 * Raster memory guards: the derived pixel height and the total pixel count of
 * one exported image must stay far below sizes that could exhaust memory.
 */
export const maxPngHeight = 16384;
export const maxPngPixels = maxPngWidth * maxPngWidth;

const renderStyles: readonly RenderStyle[] = ["technical", "presentation"];
const renderFormats: readonly RenderFormat[] = ["svg", "png", "html"];
const areaModes: readonly AreaMode[] = ["axis", "net"];

const styleRejection = (style: string): RenderConfigRejection => ({
  message: `Unknown render style '${style}'`,
  hint: "Pass --style technical or --style presentation.",
});

const formatRejection = (format: string): RenderConfigRejection => ({
  message: `Unknown render format '${format}'`,
  hint: "Pass --format svg, --format png or --format html.",
});

const areaModeRejection = (areaMode: string): RenderConfigRejection => ({
  message: `Unknown area mode '${areaMode}'`,
  hint: "Pass --area-mode axis or --area-mode net.",
});

/** Parses and validates the style/format/width/area-mode flags as one render configuration. */
export const parseRenderSettings = (input: {
  readonly style?: string;
  readonly format?: string;
  readonly areaMode?: string;
  readonly width?: number;
  readonly allLevels?: boolean;
  readonly visualizeOut?: boolean;
  readonly outProvided?: boolean;
  readonly commentsProvided?: boolean;
}):
  | Readonly<{ ok: true; settings: RenderSettings }>
  | Readonly<{ ok: false; rejection: RenderConfigRejection }> => {
  if (input.style !== undefined) {
    if (!renderStyles.includes(input.style as RenderStyle))
      return { ok: false, rejection: styleRejection(input.style) };
  }
  if (input.format !== undefined) {
    if (!renderFormats.includes(input.format as RenderFormat))
      return { ok: false, rejection: formatRejection(input.format) };
  }
  if (input.areaMode !== undefined) {
    if (!areaModes.includes(input.areaMode as AreaMode))
      return { ok: false, rejection: areaModeRejection(input.areaMode) };
  }
  const format: RenderFormat =
    input.format === "png" ? "png" : input.format === "html" ? "html" : "svg";
  const style: RenderStyle =
    input.style === "presentation" ||
    (format === "html" && input.style === undefined)
      ? "presentation"
      : "technical";
  const areaMode: AreaMode = input.areaMode === "net" ? "net" : "axis";
  if (format === "html") {
    if (input.allLevels === true)
      return {
        ok: false,
        rejection: {
          message: "--all-levels is not supported with --format html",
          hint: "Use `render --plan FILE --format html --out FILE` without --level to render all storeys in one HTML document.",
        },
      };
    if (input.visualizeOut === true)
      return {
        ok: false,
        rejection: {
          message: "--visualize-out is not supported with --format html",
          hint: "HTML output is already interactive; drop --visualize-out.",
        },
      };
    if (input.outProvided === false)
      return {
        ok: false,
        rejection: {
          message: "render --format html requires --out FILE",
          hint: "Pass --out FILE (and optional --level LEVEL for a single storey).",
        },
      };
  } else if (input.commentsProvided === true)
    return {
      ok: false,
      rejection: {
        message: "--comments applies only to --format html",
        hint: "Drop --comments for SVG/PNG rendering.",
      },
    };
  if (input.width !== undefined) {
    if (format !== "png")
      return {
        ok: false,
        rejection: {
          message: "--width applies only to --format png",
          hint: "Drop --width for SVG/HTML rendering or select --format png.",
        },
      };
    if (!Number.isInteger(input.width))
      return {
        ok: false,
        rejection: {
          message: `--width must be a positive integer, got '${input.width}'`,
          hint: `Pass an integer between ${minPngWidth} and ${maxPngWidth}.`,
        },
      };
    if (input.width < minPngWidth || input.width > maxPngWidth)
      return {
        ok: false,
        rejection: {
          message: `--width ${input.width} is outside the supported pixel range`,
          hint: `Pass an integer between ${minPngWidth} and ${maxPngWidth}.`,
        },
      };
  }
  return {
    ok: true,
    settings: {
      style,
      format,
      ...(input.areaMode !== undefined ? { areaMode } : {}),
      ...(input.width !== undefined ? { width: input.width } : {}),
    },
  };
};

/**
 * The pixel width a PNG rasterization of this SVG aspect will produce, and
 * whether it fits the bounded raster budget. Guards happen before rendering so
 * an oversized derived image costs nothing.
 */
export const fitRasterToWidth = (
  svgAspectRatioWidth: number,
  svgAspectRatioHeight: number,
  requestedWidth: number,
): Readonly<
  { ok: true; width: number; height: number } | { ok: false; reason: string }
> => {
  if (svgAspectRatioWidth <= 0 || svgAspectRatioHeight <= 0)
    return { ok: false, reason: "The SVG viewport has no drawable area." };
  const height = Math.round(
    (requestedWidth * svgAspectRatioHeight) / svgAspectRatioWidth,
  );
  if (height < minPngHeight)
    return {
      ok: false,
      reason: `Derived raster height ${height} px is below the supported minimum ${minPngHeight} px for width ${requestedWidth}.`,
    };
  if (height > maxPngHeight)
    return {
      ok: false,
      reason: `Derived raster height ${height} px exceeds the supported maximum ${maxPngHeight} px for width ${requestedWidth}.`,
    };
  if (requestedWidth * height > maxPngPixels)
    return {
      ok: false,
      reason: `Derived raster ${requestedWidth}x${height} px exceeds the supported pixel budget ${maxPngPixels}.`,
    };
  return { ok: true, width: requestedWidth, height };
};

/**
 * Validates explicit raster pixel dimensions against the same raster guards as
 * derived heights, so an exact crop whose aspect cannot derive a height inside
 * the guard still rasterizes at bounded whole-pixel dimensions.
 */
export const fitRasterViewport = (
  width: number,
  height: number,
): Readonly<
  { ok: true; width: number; height: number } | { ok: false; reason: string }
> => {
  if (!Number.isInteger(width) || !Number.isInteger(height))
    return {
      ok: false,
      reason: `Raster dimensions ${width}x${height} px must be whole pixels.`,
    };
  if (width < minPngWidth || height < minPngHeight)
    return {
      ok: false,
      reason: `Raster ${width}x${height} px is below the supported minimum ${minPngWidth}x${minPngHeight} px.`,
    };
  if (width > maxPngWidth || height > maxPngHeight)
    return {
      ok: false,
      reason: `Raster ${width}x${height} px exceeds the supported maximum ${maxPngWidth}x${maxPngHeight} px.`,
    };
  if (width * height > maxPngPixels)
    return {
      ok: false,
      reason: `Raster ${width}x${height} px exceeds the supported pixel budget ${maxPngPixels}.`,
    };
  return { ok: true, width, height };
};
