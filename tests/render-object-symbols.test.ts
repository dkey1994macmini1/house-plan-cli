import { describe, expect, it } from "vitest";
import { renderObjectSymbol } from "../src/modules/render/objects-layer.js";

describe("renderObjectSymbol", () => {
  it("renders a straight sofa symbol spanning the full authored depth", () => {
    const svg = renderObjectSymbol({
      id: "obj_1",
      name: "living_sofa",
      label: "",
      kind: "sofa",
      center: { x: 150, y: 200 },
      width: 260,
      depth: 95,
      rotation: 90,
    });
    expect(svg).toBeDefined();
    expect(svg).toContain('class="symbol-sofa"');
    expect(svg).toContain('width="260"');
    expect(svg).toContain('height="95"');
  });

  it("renders sofa_corner with realistic 42% seat depth", () => {
    const svg = renderObjectSymbol({
      id: "obj_2",
      name: "corner_sofa",
      label: "",
      kind: "sofa_corner",
      center: { x: 200, y: 200 },
      width: 250,
      depth: 200,
      rotation: 0,
    });
    expect(svg).toBeDefined();
    expect(svg).toContain('class="symbol-sofa-corner"');
    // 200 * 0.42 = 84 cm arm depth; y0 = -(200 + 100) = -300, y0 + 84 = -216
    expect(svg).toContain("-216");
  });

  it("renders a fireplace symbol with a flame icon instead of a plain labeled block", () => {
    const svg = renderObjectSymbol({
      id: "obj_3",
      name: "Kominek",
      label: "Kominek",
      kind: "fireplace",
      center: { x: 400, y: 300 },
      width: 100,
      depth: 50,
      rotation: 0,
    });
    expect(svg).toBeDefined();
    expect(svg).toContain('class="symbol-fireplace"');
    expect(svg).toContain('stroke="#d95d1e"');
  });
});
