import type { FreehandStrokeOptions } from "./perfect-freehand.js";

export const areaStrokeColor = "#E67E22";

/** Shared SVG path attributes for server markup and the inlined viewer. */
export const areaStrokeAttributes = {
  className: "area-stroke",
  fill: areaStrokeColor,
  fillRule: "nonzero",
} as const;

/** Shared per-area stroke options so preview and rasterized PNG match 1:1. */
export function areaStrokeOptionsForBounds(bounds: {
  width: number;
  height: number;
}): FreehandStrokeOptions {
  const minSide = Math.min(bounds.width, bounds.height);
  const size = Math.max(6, minSide * 0.025);
  return {
    size,
    thinning: 0.5,
    smoothing: 0.5,
    streamline: 0.5,
    last: true,
  };
}
