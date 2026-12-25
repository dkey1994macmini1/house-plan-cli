import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it } from "vitest";
import {
  createThread,
  emptySidecar,
  renderHtmlDocument,
  renderHtmlToFile,
} from "../src/modules/comments/index.js";
import type { HousePlan } from "../src/modules/plan/index.js";
import { ArtifactSafetyError } from "../src/modules/render/artifact-fs.js";
import { parseRenderSettings } from "../src/modules/render/render-options.js";
import { fixedClock, groundPlan, twoStoreyPlan } from "./comments-fixture.js";

const expectOk = <T, E extends Readonly<{ message: string }>>(
  result: Either.Either<T, E>,
): T => {
  if (Either.isLeft(result)) throw new Error(result.left.message);
  return result.right;
};

const tempDirectories: string[] = [];

const makeTempDirectory = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  tempDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

type ViewerListener = (event: Record<string, unknown>) => void;

class FakeSvgElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeSvgElement[] = [];
  readonly listeners = new Map<string, ViewerListener[]>();
  readonly capturedPointers: number[] = [];
  readonly releasedPointers: number[] = [];
  readonly classList = { add() {}, remove() {}, toggle() {} };
  textContent = "";
  value = "";
  disabled = false;
  type = "";
  className = "";
  style: Record<string, string> = {};
  parentNode: FakeSvgElement | null = null;
  levelView: FakeSvgElement | null = null;
  clickNode: FakeSvgElement | null = null;
  containsResult = false;
  queryResult: FakeSvgElement | null = null;
  popoverOpen = false;
  constructor(readonly tagName: string) {}
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(type: string, listener: ViewerListener) {
    const bucket = this.listeners.get(type) ?? [];
    bucket.push(listener);
    this.listeners.set(type, bucket);
  }
  appendChild(child: FakeSvgElement) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeSvgElement) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    return child;
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ preventDefault() {}, ...event });
    }
  }
  closest(selector: string) {
    return selector === ".level-view" ? this.levelView : this.clickNode;
  }
  contains(node: unknown) {
    return this.containsResult || node === this;
  }
  querySelector(selector: string) {
    return selector === "svg.plan-svg" ? this.queryResult : null;
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, width: 700, height: 500 };
  }
  createSVGPoint() {
    const point = {
      x: 0,
      y: 0,
      matrixTransform: () => ({ x: point.x, y: point.y }),
    };
    return point;
  }
  getScreenCTM() {
    return { inverse: () => ({}) };
  }
  setPointerCapture(pointerId: number) {
    this.capturedPointers.push(pointerId);
  }
  releasePointerCapture(pointerId: number) {
    this.releasedPointers.push(pointerId);
  }
  showPopover() {
    this.popoverOpen = true;
  }
  hidePopover() {
    this.popoverOpen = false;
  }
  focus() {}
  select() {}
  click() {
    this.dispatch("click");
  }
}

const runViewerScript = () => {
  const plan = groundPlan();
  const html = renderHtmlDocument({
    plan,
    sidecar: emptySidecar(plan.revision),
    style: "presentation",
    served: false,
    assetsBase: "./",
  });
  const script = html.slice(
    html.indexOf("<script>") + "<script>".length,
    html.lastIndexOf("</script>"),
  );
  const levelId = plan.levels[0]?.id ?? "";
  const state = {
    planRevision: plan.revision,
    served: false,
    assetsBase: "./",
    webhookUrl: null,
    levels: plan.levels.map((level) => ({
      id: level.id,
      name: level.name,
      order: level.order,
    })),
    entities: {},
    threads: [],
    eventSeq: 0,
  };
  const svg = new FakeSvgElement("svg");
  svg.setAttribute("class", "plan-svg");
  svg.setAttribute("viewBox", "0 0 700 500");
  const view = new FakeSvgElement("div");
  view.setAttribute("data-level-id", levelId);
  view.queryResult = svg;
  svg.levelView = view;
  const elements = new Map<string, FakeSvgElement>();
  for (const id of [
    "zoom-readout",
    "mode-element",
    "mode-area",
    "zoom-in",
    "zoom-out",
    "zoom-reset",
    "notes-toggle",
    "notes-drawer",
    "drawer-filters",
    "drawer-body",
    "notes-count",
    "copy-json",
    "download-json",
    "webhook-status",
    "popover-close",
    "popover-cancel",
    "popover-submit",
    "note-popover",
    "popover-title",
    "popover-chips",
    "popover-text",
  ]) {
    const element = new FakeSvgElement("div");
    element.setAttribute("id", id);
    elements.set(id, element);
  }
  const stateNode = new FakeSvgElement("script");
  stateNode.textContent = JSON.stringify(state);
  elements.set("house-plan-state", stateNode);
  const document = {
    readyState: "complete",
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tagName: string) => new FakeSvgElement(tagName),
    createElementNS: (_namespace: string, tagName: string) =>
      new FakeSvgElement(tagName),
    querySelector: (selector: string) =>
      selector.startsWith(".level-view") ? view : null,
    querySelectorAll: (selector: string) =>
      selector === ".plan-svg" ? [svg] : [],
    addEventListener: () => {},
  };
  const windowStub = {
    CSS: undefined,
    console,
    innerWidth: 1000,
    innerHeight: 800,
  };
  runInNewContext(script, {
    document,
    window: windowStub,
    console,
    JSON,
    Object,
    Array,
    Math,
    String,
    Number,
    isFinite,
    Date,
    RegExp,
    setTimeout: () => 0,
    clearTimeout: () => {},
    navigator: {},
  });
  return { svg, levelId, elements };
};

const renderTwo = () => {
  const plan = twoStoreyPlan();
  return renderHtmlDocument({
    plan,
    sidecar: emptySidecar(plan.revision),
    style: "presentation",
    served: false,
    assetsBase: "./plan.houseplan.json.comments-assets/",
  });
};

describe("parseRenderSettings for html", () => {
  it("accepts html, defaults its style to presentation and honors an explicit style", () => {
    const htmlDefault = parseRenderSettings({ format: "html" });
    expect(htmlDefault.ok).toBe(true);
    if (htmlDefault.ok)
      expect(htmlDefault.settings).toMatchObject({
        format: "html",
        style: "presentation",
      });
    const htmlTechnical = parseRenderSettings({
      format: "html",
      style: "technical",
    });
    expect(htmlTechnical.ok).toBe(true);
    if (htmlTechnical.ok)
      expect(htmlTechnical.settings).toMatchObject({
        format: "html",
        style: "technical",
      });
    const svgDefault = parseRenderSettings({});
    expect(svgDefault.ok).toBe(true);
    if (svgDefault.ok)
      expect(svgDefault.settings).toMatchObject({
        format: "svg",
        style: "technical",
      });
  });

  it("rejects --width for html with a structured rejection", () => {
    const result = parseRenderSettings({ format: "html", width: 1200 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.rejection.message).toContain("--width");
      expect(result.rejection.hint.length).toBeGreaterThan(0);
    }
  });
});

describe("self-contained baukit HTML document", () => {
  it("renders every storey sorted by level order with scoped defs IDs and a level switcher", () => {
    const html = renderTwo();
    expect(html).toContain('data-house-plan-viewer="1"');
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('id="lv0-void-hatch"');
    expect(html).toContain('id="lv1-void-hatch"');
    expect(html).toContain("url(#lv1-void-hatch)");
    expect(html).not.toContain('id="void-hatch"');
    expect(html).toContain('id="level-pill"');
    expect(html.match(/class="plan-svg"/g)).toHaveLength(2);
    expect(html).toContain(">ground<");
    expect(html).toContain(">upper<");
    const groundIndex = html.indexOf(
      'data-level-id="',
      html.indexOf('<section id="canvas"'),
    );
    const upperIndex = html.indexOf("upper</button>");
    expect(groundIndex).toBeGreaterThan(-1);
    expect(upperIndex).toBeGreaterThan(-1);
    expect(html).toContain("--page:#F1EEE9");
    expect(html).toContain("--canvas:#F8F6F2");
    expect(html).toContain("--card:#FFFDFB");
    expect(html).toContain("--ink:#171513");
    expect(html).toContain("--muted:#625E58");
    expect(html).toContain("--line:#DCD8D2");
    expect(html).toContain("--accent:#1553E8");
    expect(html).toContain('data-kind="room"');
    expect(html).toContain('data-kind="opening"');
  });

  it("renders only the requested storey when --level is passed", () => {
    const plan = twoStoreyPlan();
    const upper = plan.levels.find((level) => level.name === "upper");
    const ground = plan.levels.find((level) => level.name === "ground");
    expect(upper && ground).toBeTruthy();
    if (!upper || !ground) return;
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      levelName: "upper",
      style: "presentation",
      served: false,
      assetsBase: "./assets/",
    });
    expect(html.match(/class="level-view"/g)).toHaveLength(1);
    expect(html.match(/class="plan-svg"/g)).toHaveLength(1);
    expect(html).toContain(`data-level-id="${upper.id}"`);
    expect(html).not.toContain(`data-level-id="${ground.id}"`);
    expect(html).not.toContain('id="level-pill"');
  });

  it("includes selection tools, zoom, popover, draft notes drawer and export fallback controls", () => {
    const html = renderTwo();
    for (const id of [
      "mode-element",
      "mode-area",
      "zoom-pill",
      "zoom-in",
      "zoom-out",
      "zoom-reset",
      "notes-drawer",
      "notes-toggle",
      "note-popover",
      "popover-chips",
      "popover-text",
      "copy-json",
      "download-json",
      "webhook-status",
    ])
      expect(html).toContain(`id="${id}"`);
    expect(html).toContain('popover="auto"');
    expect(html).toContain("showPopover");
    expect(html).toContain("textContent");
    expect(html).not.toContain("innerHTML");
    expect(html).toContain("data-room-ids=");
  });

  it("disables pointer events on SVG label and annotation overlays", () => {
    const html = renderTwo();
    for (const id of [
      "room-labels",
      "dimensions",
      "annotations",
      "header",
      "notes",
    ]) {
      expect(html).toMatch(
        new RegExp(`#${id}[^{}]*\\{[^}]*pointer-events:none`),
      );
    }
  });

  it("keeps element click targets intact and defers pointer capture until pan movement exceeds 4px", () => {
    const { svg, levelId, elements } = runViewerScript();
    const popover = elements.get("note-popover");
    const title = elements.get("popover-title");
    const modeArea = elements.get("mode-area");
    expect(popover && title && modeArea).toBeTruthy();
    if (!popover || !title || !modeArea) return;
    const node = new FakeSvgElement("g");
    node.setAttribute("data-kind", "room");
    node.setAttribute("data-id", "r-living");
    node.setAttribute("data-level-id", levelId);
    const clickEvent = {
      clientX: 100,
      clientY: 100,
      target: {
        closest: (selector: string) =>
          selector === "[data-kind]" ? node : null,
      },
    };
    svg.containsResult = true;

    svg.dispatch("pointerdown", {
      button: 0,
      pointerId: 7,
      clientX: 100,
      clientY: 100,
    });
    expect(svg.capturedPointers).toEqual([]);
    svg.dispatch("pointerup", {
      pointerId: 7,
      clientX: 100,
      clientY: 100,
    });
    svg.dispatch("click", clickEvent);
    expect(popover.popoverOpen).toBe(true);
    expect(title.textContent).toBe("room note");

    popover.popoverOpen = false;
    svg.dispatch("pointerdown", {
      button: 0,
      pointerId: 8,
      clientX: 100,
      clientY: 100,
    });
    svg.dispatch("pointermove", {
      pointerId: 8,
      clientX: 104,
      clientY: 100,
    });
    expect(svg.capturedPointers).toEqual([]);
    svg.dispatch("pointermove", {
      pointerId: 8,
      clientX: 105,
      clientY: 100,
    });
    expect(svg.capturedPointers).toEqual([8]);
    svg.dispatch("pointermove", {
      pointerId: 8,
      clientX: 106,
      clientY: 100,
    });
    expect(svg.capturedPointers).toEqual([8]);
    svg.dispatch("pointerup", {
      pointerId: 8,
      clientX: 105,
      clientY: 100,
    });
    expect(svg.releasedPointers).toEqual([8]);
    svg.dispatch("click", clickEvent);
    expect(popover.popoverOpen).toBe(false);

    modeArea.dispatch("click");
    svg.dispatch("pointerdown", {
      button: 0,
      pointerId: 9,
      clientX: 100,
      clientY: 100,
    });
    expect(svg.capturedPointers).toEqual([8, 9]);
    svg.dispatch("pointerup", {
      pointerId: 9,
      clientX: 100,
      clientY: 100,
    });
    expect(svg.releasedPointers).toEqual([8, 9]);
  });

  it("escapes hostile room names, script-closing comment text and line separators", () => {
    const base = groundPlan();
    const hostileRoom = '<img src=x onerror="window.__xss=1">';
    const plan: HousePlan = {
      ...base,
      storeys: base.storeys.map((storey) => ({
        ...storey,
        rooms: storey.rooms.map((room) => ({ ...room, name: hostileRoom })),
      })),
    };
    const levelId = plan.levels[0]?.id ?? "";
    const hostileText = "</script><script>window.__xss=2</script>\u2028\u2029";
    const created = expectOk(
      createThread(
        plan,
        emptySidecar(plan.revision),
        {
          target: {
            kind: "element",
            levelId,
            elementKind: "room",
            elementId: plan.storeys[0]?.rooms[0]?.id ?? "",
          },
          text: hostileText,
        },
        fixedClock(),
      ),
    );
    const html = renderHtmlDocument({
      plan,
      sidecar: created.sidecar,
      style: "presentation",
      served: false,
      assetsBase: "./assets/",
    });
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("</script><script>");
    expect(html).toContain("\\u003cimg src=x");
    expect(html).toContain("\\u003c/script\\u003e\\u003cscript\\u003e");
    expect(html).toContain("\\u2028");
    expect(html).toContain("\\u2029");
    expect(html).not.toContain("\u2028");
    expect(html).not.toContain("\u2029");
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).not.toContain("innerHTML");
  });
});

describe("embedded viewer escaping", () => {
  it("escapes hostile stair run names before embedding SVG", () => {
    const base = twoStoreyPlan();
    const hostileRun = "</text><script>window.__stairXss=1</script><text>";
    const plan: HousePlan = {
      ...base,
      storeys: base.storeys.map((storey) => ({
        ...storey,
        stairs: storey.stairs.map((stair) => ({
          ...stair,
          run: hostileRun,
        })),
      })),
    };
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(html).not.toContain("<script>window.__stairXss=1</script>");
    expect(html).toContain(
      "&lt;/text&gt;&lt;script&gt;window.__stairXss=1&lt;/script&gt;&lt;text&gt;",
    );
  });
});

describe("renderHtmlToFile write safety", () => {
  it("writes HTML through guardedWriteFile, protects plan and sidecar, and requires --overwrite for existing HTML", async () => {
    const directory = await makeTempDirectory("house-plan-html-write-");
    const planPath = join(directory, "plan.houseplan.json");
    const sidecarPath = `${planPath}.comments.json`;
    const outPath = join(directory, "plan.html");
    const plan = groundPlan();
    const { savePlan } = await import("../src/modules/filesystem/plan-file.js");
    await savePlan(planPath, plan);
    const before = await readFile(planPath, "utf8");
    const input = {
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation" as const,
      served: false,
      assetsBase: "./assets/",
      sidecarPath,
      protectedInputs: [planPath, sidecarPath],
      overwrite: false,
    };
    const first = await renderHtmlToFile({ ...input, outPath });
    expect(first).toMatchObject({
      path: outPath,
      format: "html",
      levels: ["ground"],
      sidecar: sidecarPath,
    });
    const written = await readFile(outPath, "utf8");
    expect(written).toContain('data-house-plan-viewer="1"');
    expect(await readFile(planPath, "utf8")).toBe(before);

    await expect(
      renderHtmlToFile({ ...input, outPath }),
    ).rejects.toBeInstanceOf(ArtifactSafetyError);
    const replaced = await renderHtmlToFile({
      ...input,
      outPath,
      overwrite: true,
    });
    expect(replaced.path).toBe(outPath);

    await expect(
      renderHtmlToFile({ ...input, outPath: planPath, overwrite: true }),
    ).rejects.toBeInstanceOf(ArtifactSafetyError);
    await writeFile(sidecarPath, '{"schemaVersion":1}\n', "utf8");
    await expect(
      renderHtmlToFile({ ...input, outPath: sidecarPath, overwrite: true }),
    ).rejects.toBeInstanceOf(ArtifactSafetyError);
    expect(await readFile(sidecarPath, "utf8")).toBe('{"schemaVersion":1}\n');
  });
});
