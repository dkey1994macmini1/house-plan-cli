import { describe, expect, it } from "vitest";
import {
  dimensionPaperBounds,
  dimensionSegment,
  renderDimension,
} from "../src/modules/render/plan-graphics.js";

describe("dimension rendering with normal-vector offset", () => {
  it("shifts horizontal left-to-right dimensions along Y", () => {
    const dim = {
      id: "d1",
      name: "width",
      a: { x: 0, y: 0 },
      b: { x: 1190, y: 0 },
      offset: -240,
    };
    const seg = dimensionSegment(dim);
    expect(seg).toEqual({
      x1: 0,
      y1: -240,
      x2: 1190,
      y2: -240,
      isVertical: false,
    });
    expect(dimensionPaperBounds(dim)).toEqual({
      x: 0,
      y: -240,
      width: 1190,
      height: 0,
    });
  });

  it("shifts vertical bottom-to-top dimensions along X (west for +offset) and rotates label", () => {
    const dim = {
      id: "d2",
      name: "depth",
      a: { x: 0, y: 0 },
      b: { x: 0, y: 865 },
      offset: 120,
    };
    const seg = dimensionSegment(dim);
    expect(seg).toEqual({
      x1: -120,
      y1: 0,
      x2: -120,
      y2: 865,
      isVertical: true,
    });
    expect(dimensionPaperBounds(dim)).toEqual({
      x: -120,
      y: 0,
      width: 0,
      height: 865,
    });
    const svg = renderDimension(dim);
    expect(svg).toContain('x1="-120"');
    expect(svg).toContain('x2="-120"');
    expect(svg).toContain("rotate(-90");
    expect(svg).toContain("865 cm");
  });
});
