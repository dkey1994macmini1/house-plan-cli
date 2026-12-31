import { describe, expect, it } from "vitest";
import {
  renderObjectSymbol,
  renderObjectsLayer,
} from "../src/modules/render/objects-layer.js";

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

  it("renders an armchair symbol with backrest, armrests and seat cushion", () => {
    const svg = renderObjectSymbol({
      id: "obj_4",
      name: "reading_chair",
      label: "",
      kind: "armchair",
      center: { x: 100, y: 100 },
      width: 90,
      depth: 97,
      rotation: 0,
    });
    expect(svg).toBeDefined();
    expect(svg).toContain('class="symbol-armchair"');
    expect(svg).not.toContain('class="object-fill"');
    expect(svg).toContain('width="90"');
    expect(svg).toContain('height="97"');
  });

  it.each([
    ["bidet", 40, 60, "symbol-bidet"],
    ["wardrobe", 150, 58, "symbol-wardrobe"],
    ["cooktop", 60, 60, "symbol-cooktop"],
    ["fridge", 60, 65, "symbol-fridge"],
    ["dishwasher", 60, 60, "symbol-dishwasher"],
    ["washer", 60, 60, "symbol-washer"],
  ])(
    "renders %s with a dedicated architectural symbol",
    (kind, width, depth, className) => {
      const svg = renderObjectSymbol({
        id: `obj_${kind}`,
        name: kind,
        label: "",
        kind,
        center: { x: 100, y: 100 },
        width,
        depth,
        rotation: 0,
      });
      expect(svg).toBeDefined();
      expect(svg).toContain(`class="${className}"`);
      expect(svg).not.toContain('class="object-fill"');
    },
  );

  it.each([
    ["bench", 120, 40, "symbol-bench"],
    ["coffee_table", 110, 60, "symbol-coffee-table"],
    ["dining_table", 160, 90, "symbol-dining-table"],
    ["dresser", 120, 50, "symbol-dresser"],
    ["kitchen_base", 60, 60, "symbol-kitchen-base"],
    ["nightstand", 45, 40, "symbol-nightstand"],
    ["pantry", 60, 60, "symbol-pantry"],
    ["shelving", 80, 28, "symbol-shelving"],
    ["sideboard", 120, 40, "symbol-sideboard"],
    ["tall_cabinet", 40, 35, "symbol-tall-cabinet"],
    ["tv_unit", 120, 40, "symbol-tv-unit"],
  ])(
    "renders %s with a dedicated architectural symbol instead of a generic crossed box",
    (kind, width, depth, className) => {
      const svg = renderObjectSymbol({
        id: `obj_${kind}`,
        name: kind,
        label: "",
        kind,
        center: { x: 100, y: 100 },
        width,
        depth,
        rotation: 0,
      });
      expect(svg).toBeDefined();
      expect(svg).toContain(`class="${className}"`);
      expect(svg).not.toContain('class="object-fill"');
    },
  );

  it("falls back to the generic crossed box for an unknown custom kind", () => {
    const svg = renderObjectsLayer([
      {
        id: "obj_custom",
        name: "custom widget",
        label: "",
        kind: "custom_widget",
        center: { x: 100, y: 100 },
        width: 80,
        depth: 40,
        rotation: 0,
      },
    ]);
    expect(svg).toContain(
      '<rect x="60" y="-120" width="80" height="40" fill="none" stroke="#555"',
    );
    expect(svg).toContain('d="M60 -80 L140 -120 M60 -120 L140 -80"');
    expect(svg).not.toContain("symbol-custom");
  });

  it("renders kitchen_island with side-by-side non-overlapping sink and cooktop", () => {
    const svg = renderObjectSymbol({
      id: "obj_island",
      name: "k3_island",
      label: "",
      kind: "kitchen_island",
      center: { x: 200, y: 200 },
      width: 180,
      depth: 90,
      rotation: 0,
    });
    expect(svg).toBeDefined();
    expect(svg).toContain('class="symbol-kitchen-island"');
    const rects = [
      ...(svg ?? "").matchAll(
        /<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g,
      ),
    ].map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
      w: Number(m[3]),
      h: Number(m[4]),
    }));
    const [island, sink, stove] = rects;
    if (!island || !sink || !stove) {
      throw new Error("Expected 3 rects in kitchen_island SVG");
    }
    expect(sink.y).toBeGreaterThan(island.y);
    expect(sink.y + sink.h).toBeLessThan(island.y + island.h);
    expect(sink.x + sink.w).toBeLessThan(stove.x);
  });
});

describe("renderObjectsLayer arbitrary rotation", () => {
  it("rotates a 45 degree object continuously around its centre", () => {
    const svg = renderObjectsLayer([
      {
        id: "obj_angled",
        name: "angled-sofa",
        label: "Angled sofa",
        kind: "sofa",
        center: { x: 100, y: 200 },
        width: 120,
        depth: 60,
        rotation: 45,
      },
    ]);
    expect(svg).toContain('transform="rotate(-45 100 -200)"');
  });
});
