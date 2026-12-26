import { describe, expect, it } from "vitest";
import {
  emptySidecar,
  renderHtmlDocument,
} from "../src/modules/comments/index.js";
import type { Bounds, SiteElement } from "../src/modules/plan/model.js";
import { renderSvg } from "../src/modules/render/svg-renderer.js";
import { groundPlan } from "./comments-fixture.js";

const site = (
  id: string,
  bounds: Bounds,
  variant: SiteElement["variant"] = "eaves",
): SiteElement => ({ id, name: id, variant, bounds });

const render = (sites: readonly SiteElement[]) => {
  const base = groundPlan();
  const original = base.storeys[0];
  if (!original) throw new Error("Missing test storey");
  const storey = { ...original, sites };
  const plan = { ...base, storeys: [storey] };
  return {
    svg: renderSvg(plan, storey, "presentation"),
    technical: renderSvg(plan, storey, "technical"),
    html: renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    }),
  };
};

const contours = (markup: string) =>
  Array.from(
    markup.matchAll(
      /<polygon class="site-eaves" points="([^"]*)"[^>]*stroke-dasharray="10 8"/g,
    ),
    (match) => match[1],
  );

describe("rendered eaves contours", () => {
  it("draws the stepped union with an attached canopy and preserves individual HTML targets", () => {
    const main = site("main-eaves", { x: -100, y: 0, width: 100, height: 100 });
    const overlap = site("side-eaves", {
      x: -50,
      y: 50,
      width: 100,
      height: 100,
    });
    const canopy = site(
      "garage-canopy",
      { x: -140, y: 20, width: 60, height: 60 },
      "driveway",
    );
    const { svg, technical, html } = render([main, overlap, canopy]);
    const combined =
      "0,0 0,-50 50,-50 50,-150 -50,-150 -50,-100 -100,-100 -100,-80 -140,-80 -140,-20 -100,-20 -100,0";
    for (const markup of [svg, technical, html]) {
      expect(contours(markup)).toEqual([combined]);
      expect(markup).toMatch(
        /<g class="site-driveway"><polygon[^>]*\/>\s*(<line[^>]*\/>){5}<\/g>/,
      );
      expect(markup).toMatch(/class="door-swing"[^>]*stroke-dasharray="8 5"/);
    }
    expect(html).toMatch(
      /data-kind="site" data-id="main-eaves"[^>]*><polygon class="site-eaves-hit" points="-100,0 0,0 0,-100 -100,-100"[^>]*stroke="transparent"[^>]*pointer-events="stroke"/,
    );
    expect(html).toMatch(
      /data-kind="site" data-id="side-eaves"[^>]*><polygon class="site-eaves-hit" points="-50,-50 50,-50 50,-150 -50,-150"/,
    );
    expect(html).toMatch(
      /data-kind="site" data-id="garage-canopy"[^>]*><g class="site-driveway"/,
    );
    expect(html).toMatch(/class="site-eaves"[^>]*pointer-events="none"/);
  });

  it("keeps the dashed eaves contour visible around an attached canopy in SVG and interactive HTML", () => {
    const main = site("main-eaves", { x: 0, y: 0, width: 100, height: 100 });
    const attached = site(
      "garage-canopy",
      { x: 40, y: 20, width: 100, height: 40 },
      "driveway",
    );
    const detached = site(
      "far-canopy",
      { x: 300, y: 20, width: 60, height: 40 },
      "driveway",
    );
    const { svg, html } = render([main, attached, detached]);
    for (const markup of [svg, html]) {
      const drawn = contours(markup);
      expect(drawn).toHaveLength(1);
      expect(drawn[0]).toContain("140,-20 140,-60 100,-60");
      expect(drawn[0]).toContain("100,-20");
      const canopy = markup.match(/<g class="site-driveway">.*?<\/g>/g) ?? [];
      expect(canopy).toHaveLength(2);
      expect(canopy[0]).toMatch(
        /<g class="site-driveway"><polygon points="40,-20 140,-20 140,-60 40,-60" fill="#fcfbf9" stroke="none"(?: data-theme-role="driveway-fill")?\/>/,
      );
      expect(canopy[0]?.match(/<line/g)).toHaveLength(5);
      expect(canopy[1]).toMatch(/stroke="#6e6a63" stroke-width="2"/);
      expect(canopy[1]?.match(/<line/g)).toHaveLength(5);
    }
    expect(html).toContain('data-kind="site" data-id="garage-canopy"');
    expect(html).toContain('data-kind="site" data-id="far-canopy"');
  });

  it("offsets the attached canopy contour outward by the authored eaves overhang in fixture dimensions", () => {
    const { svg, html } = render([
      site("lab-eave-main", { x: -30, y: -30, width: 660, height: 460 }),
      site("lab-eave-wing", { x: 530, y: 250, width: 190, height: 245 }),
      site(
        "lab-canopy",
        { x: 610, y: 310, width: 330, height: 145 },
        "driveway",
      ),
      site("lab-eave-detached", { x: -200, y: 50, width: 120, height: 140 }),
    ]);
    for (const markup of [svg, html]) {
      const drawn = contours(markup);
      expect(drawn).toHaveLength(2);
      expect(drawn).toContain(
        "630,30 630,-250 720,-250 720,-280 970,-280 970,-485 720,-485 720,-495 530,-495 530,-430 -30,-430 -30,30",
      );
      expect(drawn).toContain("-80,-50 -80,-190 -200,-190 -200,-50");
      expect(markup).toMatch(
        /<g class="site-driveway"><polygon points="610,-310 940,-310 940,-455 610,-455" fill="#fcfbf9" stroke="none"(?: data-theme-role="driveway-fill")?\/>\s*(<line[^>]*\/>){5}<\/g>/,
      );
    }
  });

  it("offsets an edge-attached canopy and a corner-overlapping canopy outward from the shared eaves outline", () => {
    const edge = render([
      site("main", { x: -30, y: -30, width: 660, height: 460 }),
      site(
        "edge-canopy",
        { x: 630, y: 100, width: 120, height: 80 },
        "driveway",
      ),
    ]).svg;
    expect(contours(edge)).toEqual([
      "630,30 630,-70 780,-70 780,-210 630,-210 630,-430 -30,-430 -30,30",
    ]);
    const corner = render([
      site("main", { x: -30, y: -30, width: 660, height: 460 }),
      site(
        "corner-canopy",
        { x: 600, y: 400, width: 80, height: 80 },
        "driveway",
      ),
    ]).svg;
    expect(contours(corner)).toEqual([
      "630,30 630,-370 710,-370 710,-510 570,-510 570,-430 -30,-430 -30,30",
    ]);
  });

  it("derives the smallest authored overhang margin when an eaves footprint extends past the walls", () => {
    const { svg } = render([
      site("main", { x: -20, y: -15, width: 630, height: 440 }),
      site("canopy", { x: 610, y: 100, width: 60, height: 60 }, "driveway"),
    ]);
    expect(contours(svg)).toEqual([
      "610,15 610,-90 680,-90 680,-170 610,-170 610,-425 -20,-425 -20,15",
    ]);
  });

  it("falls back to the authored canopy footprint when no eaves overhang encloses the walls", () => {
    const { svg } = render([
      site("main", { x: -30, y: -30, width: 200, height: 200 }),
      site("canopy", { x: 120, y: 50, width: 80, height: 60 }, "driveway"),
    ]);
    expect(contours(svg)).toEqual([
      "170,30 170,-50 200,-50 200,-110 170,-110 170,-170 -30,-170 -30,30",
    ]);
  });

  it("keeps disjoint and corner-touching eaves separate and skips unattached canopies", () => {
    const { svg } = render([
      site("first", { x: 0, y: 0, width: 100, height: 100 }),
      site("corner", { x: 100, y: 100, width: 50, height: 50 }),
      site("isolated", { x: 200, y: 0, width: 30, height: 40 }),
      site(
        "detached-canopy",
        { x: 100, y: -40, width: 60, height: 40 },
        "driveway",
      ),
    ]);
    expect(contours(svg)).toEqual([
      "100,0 100,-100 0,-100 0,0",
      "230,0 230,-40 200,-40 200,0",
      "150,-100 150,-150 100,-150 100,-100",
    ]);
    expect(svg).toContain('class="site-driveway"');
  });

  it("uses the authored concave footprint and joins decimal bounds on the millimetre grid", () => {
    const { svg } = render([
      site("roof", { x: -0.3, y: 0, width: 0.1, height: 50 }),
      {
        id: "garage",
        name: "garage",
        variant: "driveway",
        points: [
          { x: -0.2, y: 10 },
          { x: 30, y: 10 },
          { x: 30, y: 30 },
          { x: 10, y: 30 },
          { x: 10, y: 20 },
          { x: -0.2, y: 20 },
        ],
      },
    ]);
    expect(contours(svg)).toEqual([
      "-0.2,0 -0.2,-10 30,-10 30,-30 10,-30 10,-20 -0.2,-20 -0.2,-50 -0.3,-50 -0.3,0",
    ]);
  });

  it("draws only the exterior when eaves enclose an interior gap", () => {
    const { svg } = render([
      site("bottom", { x: 0, y: 0, width: 100, height: 20 }),
      site("left", { x: 0, y: 20, width: 20, height: 60 }),
      site("right", { x: 80, y: 20, width: 20, height: 60 }),
      site("top", { x: 0, y: 80, width: 100, height: 20 }),
      site("duplicate", { x: 0, y: 0, width: 100, height: 20 }),
    ]);
    expect(contours(svg)).toEqual(["100,0 100,-100 0,-100 0,0"]);
  });

  it("preserves diagonal footprints and only combines supported orthogonal geometry", () => {
    const { svg } = render([
      site("roof", { x: 0, y: 0, width: 100, height: 100 }),
      {
        id: "diagonal",
        name: "diagonal",
        variant: "eaves",
        points: [
          { x: 20, y: 20 },
          { x: 120, y: 25 },
          { x: 40, y: 130 },
        ],
      },
      {
        id: "diagonal-canopy",
        name: "diagonal-canopy",
        variant: "driveway",
        points: [
          { x: 60, y: 20 },
          { x: 160, y: 25 },
          { x: 60, y: 80 },
        ],
      },
    ]);
    expect(contours(svg)).toEqual([
      "20,-20 120,-25 40,-130",
      "100,0 100,-100 0,-100 0,0",
    ]);
    expect(svg).toContain(
      '<g class="site-driveway"><polygon points="60,-20 160,-25 60,-80"',
    );
  });
});
