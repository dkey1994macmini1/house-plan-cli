import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  areaStrokeAttributes,
  areaStrokeOptionsForBounds,
} from "../src/modules/comments/area-note-renderer.js";
import {
  type CommentThread,
  createThread,
  emptySidecar,
  renderHtmlDocument,
  renderHtmlToFile,
} from "../src/modules/comments/index.js";
import {
  MessageIdSchema,
  ProposalIdSchema,
  ThreadIdSchema,
} from "../src/modules/comments/schema.js";
import { ArtifactSafetyError } from "../src/modules/filesystem/index.js";
import type { HousePlan } from "../src/modules/plan/index.js";
import { parseRenderSettings } from "../src/modules/render/render-options.js";
import {
  type FreehandStrokeOptions,
  PlanEntityCatalog,
  perfectFreehandBrowserSource,
  strokeToSvgPath,
} from "../src/modules/viewer/index.js";
import {
  computeSolarDaySummary,
  computeSolarPosition,
  isValidSolarDate,
  resolveTimezoneOffsetMinutes,
  solarDirectionVector3,
} from "../src/modules/viewer3d/index.js";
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
  vi.useRealTimers();
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

type ViewerListener = (event: Record<string, unknown>) => void;

const parseViewBoxAttribute = (value: string | null) => {
  const parts = String(value || "0 0 700 500")
    .trim()
    .split(/\s+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part)))
    return { x: 0, y: 0, width: 700, height: 500 };
  return {
    x: parts[0] ?? 0,
    y: parts[1] ?? 0,
    width: parts[2] ?? 700,
    height: parts[3] ?? 500,
  };
};

class FakeSvgElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeSvgElement[] = [];
  readonly listeners = new Map<string, ViewerListener[]>();
  readonly capturedPointers: number[] = [];
  readonly releasedPointers: number[] = [];
  private textValue = "";
  value = "";
  src = "";
  placeholder = "";
  checked = false;
  disabled = false;
  hidden = true;
  open = false;
  focused = false;
  type = "";
  className = "";
  style: {
    [key: string]: unknown;
    setProperty(name: string, value: string): void;
  } = {
    setProperty(name: string, value: string) {
      this[name] = value;
    },
  };
  parentNode: FakeSvgElement | null = null;
  focusTarget: { activeElement: FakeSvgElement | null } | null = null;
  levelView: FakeSvgElement | null = null;
  clickNode: FakeSvgElement | null = null;
  containsResult = false;
  queryResult: FakeSvgElement | null = null;
  popoverOpen = false;
  boundingRect: {
    left: number;
    top: number;
    width: number;
    height: number;
  } | null = null;
  constructor(readonly tagName: string) {}
  get localName(): string {
    return this.tagName;
  }
  get id(): string {
    return this.getAttribute("id") ?? "";
  }
  set id(value: string) {
    this.setAttribute("id", value);
  }
  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean);
    const write = (values: string[]) => {
      this.className = values.join(" ");
    };
    return {
      add: (name: string) => {
        const values = read();
        if (!values.includes(name)) write([...values, name]);
      },
      remove: (name: string) => {
        write(read().filter((value) => value !== name));
      },
      toggle: (name: string, force?: boolean) => {
        const values = read();
        const has = values.includes(name);
        const next = force === undefined ? !has : force;
        if (next && !has) write([...values, name]);
        if (!next && has) write(values.filter((value) => value !== name));
        return next;
      },
      contains: (name: string) => read().includes(name),
    };
  }
  setProperty(name: string, value: string) {
    this.style.setProperty(name, value);
  }
  get textContent(): string {
    return this.textValue;
  }
  set textContent(value: string) {
    this.textValue = value;
    if (value === "") this.children.length = 0;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
    if (name === "class") this.className = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "src") this.src = "";
  }
  addEventListener(type: string, listener: ViewerListener) {
    const bucket = this.listeners.get(type) ?? [];
    bucket.push(listener);
    this.listeners.set(type, bucket);
  }
  removeEventListener(type: string, listener: ViewerListener) {
    const bucket = this.listeners.get(type);
    if (!bucket) return;
    this.listeners.set(
      type,
      bucket.filter((entry) => entry !== listener),
    );
  }
  appendChild(child: FakeSvgElement) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeSvgElement) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }
  replaceChild(next: FakeSvgElement, previous: FakeSvgElement) {
    const index = this.children.indexOf(previous);
    if (index >= 0) {
      this.children[index] = next;
      next.parentNode = this;
      if (previous.parentNode === this) previous.parentNode = null;
    }
    return previous;
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ preventDefault() {}, stopPropagation() {}, ...event });
    }
  }
  closest(selector: string) {
    return selector === ".level-view" ? this.levelView : this.clickNode;
  }
  contains(node: unknown) {
    return this.containsResult || node === this;
  }
  querySelector(selector: string) {
    if (selector !== "svg.plan-svg") return null;
    const child = this.children.find(
      (candidate) =>
        candidate.tagName === "svg" &&
        candidate.className.split(/\s+/).includes("plan-svg"),
    );
    return child ?? this.queryResult;
  }
  getBoundingClientRect() {
    if (this.boundingRect) {
      const { left, top, width, height } = this.boundingRect;
      return {
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
      };
    }
    return { left: 0, top: 0, bottom: 500, width: 700, height: 500 };
  }
  createSVGPoint() {
    const point = {
      x: 0,
      y: 0,
      matrixTransform: (matrix?: {
        apply?: (x: number, y: number) => { x: number; y: number };
      }) =>
        matrix?.apply
          ? matrix.apply(point.x, point.y)
          : { x: point.x, y: point.y },
    };
    return point;
  }
  getScreenCTM() {
    const box = parseViewBoxAttribute(this.getAttribute("viewBox"));
    const rect = this.getBoundingClientRect();
    const preserve =
      this.getAttribute("preserveAspectRatio") ?? "xMidYMid meet";
    const meet = preserve.includes("meet");
    const scaleX = rect.width / box.width;
    const scaleY = rect.height / box.height;
    const uniformScale = meet ? Math.min(scaleX, scaleY) : undefined;
    const offsetX =
      uniformScale === undefined
        ? 0
        : (rect.width - box.width * uniformScale) / 2;
    const offsetY =
      uniformScale === undefined
        ? 0
        : (rect.height - box.height * uniformScale) / 2;
    return {
      inverse: () => ({
        apply: (screenX: number, screenY: number) =>
          uniformScale === undefined
            ? {
                x: box.x + ((screenX - rect.left) / rect.width) * box.width,
                y: box.y + ((screenY - rect.top) / rect.height) * box.height,
              }
            : {
                x: box.x + (screenX - rect.left - offsetX) / uniformScale,
                y: box.y + (screenY - rect.top - offsetY) / uniformScale,
              },
      }),
    };
  }
  cloneNode(deep = false): FakeSvgElement {
    const copy = new FakeSvgElement(this.tagName);
    copy.className = this.className;
    copy.src = this.src;
    copy.value = this.value;
    copy.placeholder = this.placeholder;
    copy.disabled = this.disabled;
    copy.hidden = this.hidden;
    copy.type = this.type;
    copy.textContent = this.textContent;
    for (const [name, value] of this.attributes) copy.setAttribute(name, value);
    if (deep)
      for (const child of this.children)
        copy.appendChild(child.cloneNode(true));
    return copy;
  }
  querySelectorAll(selector: string): FakeSvgElement[] {
    const selectors = selector
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const matches = (node: FakeSvgElement, simple: string): boolean => {
      if (simple.startsWith("."))
        return node.className.split(/\s+/).includes(simple.slice(1));
      if (simple.startsWith("#"))
        return node.getAttribute("id") === simple.slice(1);
      if (simple.startsWith("[")) {
        const attr = simple.slice(1, -1);
        return node.getAttribute(attr) !== null;
      }
      return node.tagName === simple;
    };
    const found: FakeSvgElement[] = [];
    const walk = (node: FakeSvgElement) => {
      for (const child of node.children) {
        if (selectors.some((simple) => matches(child, simple)))
          found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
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
  showModal() {
    this.open = true;
    this.setAttribute("open", "");
  }
  close() {
    this.open = false;
    this.removeAttribute("open");
    this.dispatch("close");
  }
  focus() {
    this.focused = true;
    if (this.focusTarget) this.focusTarget.activeElement = this;
  }
  select() {}
  click() {
    this.dispatch("click");
  }
}

const decodeXmlEntities = (value: string): string =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

class FakeXmlDocument {
  documentElement: FakeSvgElement | null = null;
  getElementsByTagName(_tag: string): FakeSvgElement[] {
    return [];
  }
}

class FakeDomParser {
  parseFromString(markup: string, _type: string): FakeXmlDocument {
    const doc = new FakeXmlDocument();
    const stack: FakeSvgElement[] = [];
    const tokens = /<[^>]+>|[^<]+/g;
    const source = String(markup);
    for (;;) {
      const match = tokens.exec(source);
      if (match === null) break;
      const raw = match[0];
      if (raw.startsWith("<?") || raw.startsWith("<!")) continue;
      if (raw.startsWith("</")) {
        stack.pop();
        continue;
      }
      if (raw.startsWith("<")) {
        const selfClosing = /\/>\s*$/.test(raw);
        const inner = raw.slice(1, selfClosing ? -2 : -1).trim();
        const boundary = inner.search(/\s/);
        const tag = (boundary < 0 ? inner : inner.slice(0, boundary)).trim();
        const attributes = boundary < 0 ? "" : inner.slice(boundary + 1);
        const element = new FakeSvgElement(tag);
        const attributePattern =
          /([:A-Za-z_][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/g;
        for (;;) {
          const attribute = attributePattern.exec(attributes);
          if (attribute === null) break;
          const quoted = attribute[2] ?? "";
          element.setAttribute(
            attribute[1] ?? "",
            decodeXmlEntities(quoted.slice(1, -1)),
          );
        }
        const parent = stack[stack.length - 1];
        if (parent) parent.appendChild(element);
        else if (!doc.documentElement) doc.documentElement = element;
        if (!selfClosing) stack.push(element);
        continue;
      }
      const current = stack[stack.length - 1];
      if (current) current.textContent = current.textContent + raw;
    }
    return doc;
  }
}

const runViewerScript = (
  options: Readonly<{
    threads?: readonly CommentThread[];
    entities?: Record<string, unknown>;
    served?: boolean;
    fetch?: typeof fetch;
    copyPrompt?: (text: string) => Promise<void>;
    schedule?: (callback: () => void) => void;
    innerWidth?: number;
    innerHeight?: number;
    visualViewport?: { height: number; offsetTop?: number };
    plan?: HousePlan;
    levelName?: string;
    assetsBase?: string;
    apiBase?: string;
    versionsApi?: string;
    reloadPage?: () => void;
    prefersDark?: boolean;
    storage?: Readonly<{
      initial?: Readonly<Record<string, string>>;
      blocked?: boolean;
      unavailable?: boolean;
    }>;
    project?: Readonly<{
      slug: string;
      name: string;
      agentLabel: string;
      agentInstructions?: string;
    }>;
    projects?: readonly Readonly<{
      slug: string;
      name: string;
      agentLabel: string;
    }>[];
    viewer3dFactory?: unknown;
  }> = {},
) => {
  const plan = options.plan ?? groundPlan();
  const html = renderHtmlDocument({
    plan,
    sidecar: emptySidecar(plan.revision),
    style: "presentation",
    served: options.served ?? false,
    assetsBase: options.assetsBase ?? "./",
    ...(options.levelName !== undefined
      ? { levelName: options.levelName }
      : {}),
    ...(options.apiBase !== undefined ? { apiBase: options.apiBase } : {}),
    ...(options.versionsApi !== undefined
      ? { versionsApi: options.versionsApi }
      : {}),
    ...(options.project !== undefined ? { project: options.project } : {}),
    ...(options.projects !== undefined ? { projects: options.projects } : {}),
  });
  const script = html.slice(
    html.indexOf("<script>") + "<script>".length,
    html.lastIndexOf("</script>"),
  );
  const embeddedState = (() => {
    const marker = 'id="house-plan-state">';
    const start = html.indexOf(marker);
    const end = html.indexOf("</script>", start);
    if (start < 0 || end < 0) return {} as Record<string, unknown>;
    return JSON.parse(html.slice(start + marker.length, end)) as Record<
      string,
      unknown
    >;
  })();
  const levelId = plan.levels[0]?.id ?? "";
  const renderedLevels =
    options.levelName !== undefined
      ? plan.levels.filter((level) => level.name === options.levelName)
      : plan.levels;
  const state = {
    ...embeddedState,
    planRevision: plan.revision,
    served: options.served ?? false,
    assetsBase: options.assetsBase ?? "./",
    ...(options.apiBase !== undefined ? { apiBase: options.apiBase } : {}),
    levels: renderedLevels.map((level) => {
      const embeddedLevels = Array.isArray(embeddedState.levels)
        ? (embeddedState.levels as Array<{
            id?: string;
            legend?: unknown;
          }>)
        : [];
      const embeddedLevel = embeddedLevels.find(
        (candidate) => candidate.id === level.id,
      );
      return {
        id: level.id,
        name: level.name,
        order: level.order,
        ...(embeddedLevel?.legend !== undefined
          ? { legend: embeddedLevel.legend }
          : {}),
      };
    }),
    entities: options.entities ?? {},
    threads: options.threads ?? [],
    eventSeq: 0,
  };
  const svg = new FakeSvgElement("svg");
  svg.setAttribute("class", "plan-svg");
  svg.setAttribute("viewBox", "0 0 700 500");
  const orderedRenderedLevels = renderedLevels.toSorted(
    (left, right) =>
      left.order - right.order ||
      left.id.localeCompare(right.id) ||
      left.name.localeCompare(right.name),
  );
  const levelViews: FakeSvgElement[] = [];
  const levelSvgs: FakeSvgElement[] = [];
  orderedRenderedLevels.forEach((level, index) => {
    const levelView = new FakeSvgElement("div");
    levelView.setAttribute("class", "level-view");
    levelView.setAttribute("data-level-id", index === 0 ? levelId : level.id);
    levelView.hidden = index !== 0;
    if (index === 0) levelView.removeAttribute("hidden");
    else levelView.setAttribute("hidden", "");
    const levelSvg = index === 0 ? svg : new FakeSvgElement("svg");
    if (index !== 0) {
      levelSvg.setAttribute("class", "plan-svg");
      levelSvg.setAttribute("viewBox", "0 0 700 500");
    }
    levelView.queryResult = levelSvg;
    levelSvg.levelView = levelView;
    levelViews.push(levelView);
    levelSvgs.push(levelSvg);
  });
  const elements = new Map<string, FakeSvgElement>();
  const servedOnlyIds = new Set([
    "reply-watcher-gate",
    "reply-connect-watcher",
    "note-watcher-gate",
    "note-connect-watcher",
    "watcher-connect-dialog",
    "watcher-connect-card",
    "watcher-step-progress",
    "watcher-connect-title",
    "watcher-connect-close",
    "watcher-step-1",
    "watcher-step-2",
    "watcher-step-3",
    "watcher-prompt-preview",
    "watcher-copy-prompt",
    "watcher-prompt-status",
    "watcher-connection-status",
    "watcher-back",
    "watcher-next",
  ]);
  const offlineOnlyIds = new Set(["offline-notice"]);
  const focusState: { activeElement: FakeSvgElement | null } = {
    activeElement: null,
  };
  const buttonIds = new Set([
    "sun-close",
    "sun-mode-studio",
    "sun-mode-sun",
    "opening-style-close",
    "legend-toggle",
    "legend-close",
  ]);
  for (const id of [
    "zoom-readout",
    "new-note",
    "zoom-in",
    "zoom-out",
    "zoom-reset",
    "view-2d",
    "view-3d",
    "wall-modes",
    "walls-cutaway",
    "walls-section",
    "walls-full",
    "orbit-quarter",
    "walk-person",
    "walk-drag-ghost",
    "toggle-openings",
    "viewer-3d",
    "viewer-3d-notice",
    "viewer-3d-compass",
    "viewer-3d-compass-needle",
    "sun-toggle",
    "sun-popover",
    "sun-head",
    "sun-close",
    "opening-style-toggle",
    "opening-style-popover",
    "opening-style-head",
    "opening-style-close",
    "opening-style-original",
    "opening-style-farmhouse",
    "opening-style-modern-barn",
    "opening-style-japandi",
    "opening-style-mid-century",
    "sun-mode-studio",
    "sun-mode-sun",
    "sun-location",
    "sun-date",
    "sun-season-spring",
    "sun-season-summer",
    "sun-season-autumn",
    "sun-season-winter",
    "sun-sunrise",
    "sun-noon",
    "sun-sunset",
    "sun-polar-state",
    "sun-time",
    "sun-time-readout",
    "sun-play",
    "sun-arc",
    "sun-arc-path",
    "sun-arc-dot",
    "sun-day-length",
    "sun-az-el",
    "sun-top",
    "sun-roof-shadow",
    "level-pill",
    "legend-toggle",
    "legend-count",
    "legend-panel",
    "legend-head",
    "legend-panel-count",
    "legend-close",
    "legend-body",
    "notes-toggle",
    "theme-toggle",
    "theme-icon-moon",
    "theme-icon-sun",
    "notes-drawer",
    "drawer-filters",
    "drawer-body",
    "notes-count",
    "zoom-pill",
    "canvas",
    "level-summary",
    "versions-toggle",
    "versions-popover",
    "version-label-input",
    "save-version",
    "version-list",
    "project-switcher",
    "reply-input",
    "reply-send",
    "reply-composer",
    "reply-watcher-gate",
    "reply-connect-watcher",
    "webhook-status",
    "popover-close",
    "popover-cancel",
    "popover-submit",
    "popover-actions",
    "note-popover",
    "comment-area",
    "comment-session",
    "popover-head",
    "popover-title",
    "popover-chips",
    "popover-text",
    "area-composer",
    "area-preview",
    "area-preview-crop",
    "area-draw",
    "area-badge",
    "area-undo",
    "area-hint",
    "note-watcher-gate",
    "note-connect-watcher",
    "watcher-status",
    "offline-notice",
    "watcher-connect-dialog",
    "watcher-connect-card",
    "watcher-step-progress",
    "watcher-connect-title",
    "watcher-connect-close",
    "watcher-step-1",
    "watcher-step-2",
    "watcher-step-3",
    "watcher-prompt-preview",
    "watcher-copy-prompt",
    "watcher-prompt-status",
    "watcher-connection-status",
    "watcher-back",
    "watcher-next",
    "notes-handle",
    "notes-resize-handle",
    "notes-width-toggle",
    "notes-width-icon-expand",
    "notes-width-icon-collapse",
    "notes-close",
    "gesture-hint",
    "gesture-hint-dismiss",
    "error-banner",
    "error-message",
    "error-dismiss",
    "delivery-status",
    "revert-dialog",
    "revert-dialog-title",
    "revert-dialog-message",
    "revert-confirm",
    "revert-cancel",
    "image-lightbox",
    "image-lightbox-close",
    "image-lightbox-content",
  ]) {
    if (options.served !== true && servedOnlyIds.has(id)) continue;
    if (options.served === true && offlineOnlyIds.has(id)) continue;
    const element = new FakeSvgElement(buttonIds.has(id) ? "button" : "div");
    element.setAttribute("id", id);
    element.focusTarget = focusState;
    elements.set(id, element);
  }
  const view2dElement = elements.get("view-2d");
  view2dElement?.setAttribute("class", "dock-btn mode-btn active");
  view2dElement?.setAttribute("aria-pressed", "true");
  const view3dElement = elements.get("view-3d");
  view3dElement?.setAttribute("class", "dock-btn mode-btn");
  view3dElement?.setAttribute("aria-pressed", "false");
  elements.get("wall-modes")?.setAttribute("hidden", "");
  elements.get("orbit-quarter")?.setAttribute("hidden", "");
  const walkPersonElement = elements.get("walk-person");
  walkPersonElement?.setAttribute("class", "dock-btn walk-btn");
  walkPersonElement?.setAttribute("aria-pressed", "false");
  walkPersonElement?.setAttribute("hidden", "");
  const walkDragGhostElement = elements.get("walk-drag-ghost");
  walkDragGhostElement?.setAttribute("class", "walk-drag-ghost");
  walkDragGhostElement?.setAttribute("hidden", "");
  const openingsToggleElement = elements.get("toggle-openings");
  openingsToggleElement?.setAttribute("class", "dock-btn openings-btn");
  openingsToggleElement?.setAttribute("aria-pressed", "false");
  openingsToggleElement?.setAttribute("hidden", "");
  const legendToggleElement = elements.get("legend-toggle");
  legendToggleElement?.setAttribute("class", "dock-btn legend-toggle");
  legendToggleElement?.setAttribute("aria-expanded", "false");
  legendToggleElement?.setAttribute("hidden", "");
  const legendPanelElement = elements.get("legend-panel");
  legendPanelElement?.setAttribute("class", "legend-panel");
  legendPanelElement?.setAttribute("hidden", "");
  const legendBodyElement = elements.get("legend-body");
  legendBodyElement?.setAttribute("class", "legend-body");
  const viewer3dElement = elements.get("viewer-3d");
  viewer3dElement?.setAttribute("hidden", "");
  const viewer3dNoticeElement = elements.get("viewer-3d-notice");
  viewer3dNoticeElement?.setAttribute("hidden", "");
  const stateNode = new FakeSvgElement("script");
  stateNode.textContent = JSON.stringify(state);
  elements.set("house-plan-state", stateNode);
  const documentEvents = new FakeSvgElement("document");
  const documentElement = new FakeSvgElement("html");
  const body = new FakeSvgElement("body");
  const document = {
    readyState: "complete",
    documentElement,
    body,
    get activeElement() {
      return focusState.activeElement;
    },
    set activeElement(node: FakeSvgElement | null) {
      focusState.activeElement = node;
    },
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tagName: string) => {
      const element = new FakeSvgElement(tagName);
      element.focusTarget = focusState;
      return element;
    },
    createElementNS: (_namespace: string, tagName: string) => {
      const element = new FakeSvgElement(tagName);
      element.focusTarget = focusState;
      return element;
    },
    querySelector: (selector: string) => {
      if (!selector.startsWith(".level-view")) return null;
      if (selector.includes(":not([hidden])"))
        return levelViews.find((candidate) => !candidate.hidden) ?? null;
      const match = selector.match(/data-level-id="([^"]+)"/);
      if (match)
        return (
          levelViews.find(
            (candidate) => candidate.getAttribute("data-level-id") === match[1],
          ) ?? null
        );
      return levelViews[0] ?? null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === ".plan-svg") return levelSvgs;
      if (selector === ".level-view") return levelViews;
      return [];
    },
    execCommand: () => true,
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
    removeEventListener:
      documentEvents.removeEventListener.bind(documentEvents),
  };
  const mediaListeners = new Map<
    string,
    Array<(event: { matches: boolean }) => void>
  >();
  const prefersDarkState = { value: options.prefersDark ?? false };
  const storageValues: Record<string, string> = {
    ...(options.storage?.initial ?? {}),
  };
  const localStorageStub = {
    getItem: (key: string) => {
      if (options.storage?.blocked) throw new Error("storage blocked");
      return Object.hasOwn(storageValues, key)
        ? (storageValues[key] ?? null)
        : null;
    },
    setItem: (key: string, value: string) => {
      if (options.storage?.blocked) throw new Error("storage blocked");
      storageValues[key] = String(value);
    },
  };
  const windowEvents = new Map<string, ViewerListener[]>();
  const windowStub: {
    CSS: undefined;
    console: typeof console;
    innerWidth: number;
    innerHeight: number;
    addEventListener: (type: string, listener: ViewerListener) => void;
    removeEventListener: (type: string, listener: ViewerListener) => void;
    localStorage?: {
      getItem: (key: string) => string | null;
      setItem: (key: string, value: string) => void;
    };
    matchMedia: (query: string) => {
      media: string;
      readonly matches: boolean;
      addEventListener: (
        type: string,
        listener: (event: { matches: boolean }) => void,
      ) => void;
      removeEventListener: (
        type: string,
        listener: (event: { matches: boolean }) => void,
      ) => void;
    };
    visualViewport?: {
      height: number;
      offsetTop: number;
      addEventListener: (type: string, listener: ViewerListener) => void;
    };
    location: { reload: () => void };
  } = {
    CSS: undefined,
    console,
    innerWidth: options.innerWidth ?? 1000,
    innerHeight: options.innerHeight ?? 800,
    addEventListener: (type: string, listener: ViewerListener) => {
      const bucket = windowEvents.get(type) ?? [];
      bucket.push(listener);
      windowEvents.set(type, bucket);
    },
    removeEventListener: (type: string, listener: ViewerListener) => {
      const bucket = windowEvents.get(type) ?? [];
      windowEvents.set(
        type,
        bucket.filter((entry) => entry !== listener),
      );
    },
    location: {
      reload: () => {
        options.reloadPage?.();
      },
    },
    matchMedia: (query: string) => ({
      media: query,
      get matches() {
        if (query === "(prefers-color-scheme: dark)")
          return prefersDarkState.value;
        return windowStub.innerWidth <= 767 || windowStub.innerHeight <= 500;
      },
      addEventListener: (
        _type: string,
        listener: (event: { matches: boolean }) => void,
      ) => {
        const bucket = mediaListeners.get(query) ?? [];
        bucket.push(listener);
        mediaListeners.set(query, bucket);
      },
      removeEventListener: (
        _type: string,
        listener: (event: { matches: boolean }) => void,
      ) => {
        const bucket = mediaListeners.get(query) ?? [];
        mediaListeners.set(
          query,
          bucket.filter((entry) => entry !== listener),
        );
      },
    }),
  };
  if (!options.storage?.unavailable) windowStub.localStorage = localStorageStub;
  const visualViewportListeners = new Map<string, ViewerListener[]>();
  const visualViewport = options.visualViewport
    ? {
        height: options.visualViewport.height,
        offsetTop: options.visualViewport.offsetTop ?? 0,
        addEventListener: (type: string, listener: ViewerListener) => {
          const bucket = visualViewportListeners.get(type) ?? [];
          bucket.push(listener);
          visualViewportListeners.set(type, bucket);
        },
      }
    : undefined;
  if (visualViewport) windowStub.visualViewport = visualViewport;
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
    setTimeout: (callback: () => void) => options.schedule?.(callback),
    clearTimeout: () => {},
    AbortSignal,
    fetch: options.fetch,
    navigator: { clipboard: { writeText: options.copyPrompt } },
    HousePlanViewer3d: options.viewer3dFactory,
    DOMParser: FakeDomParser,
  });
  function getElement(id: string): FakeSvgElement {
    const element = elements.get(id);
    if (!element) throw new Error(`Missing viewer element: ${id}`);
    return element;
  }
  function setViewport(width: number, height: number) {
    windowStub.innerWidth = width;
    windowStub.innerHeight = height;
    const matches = width <= 767 || height <= 500;
    const mobile = mediaListeners.get(
      "(max-width: 767px), (max-height: 500px)",
    );
    for (const listener of mobile?.slice() ?? []) listener({ matches });
  }
  function setPrefersDark(prefersDark: boolean) {
    prefersDarkState.value = prefersDark;
    const listeners = mediaListeners.get("(prefers-color-scheme: dark)");
    for (const listener of listeners?.slice() ?? [])
      listener({ matches: prefersDark });
  }
  function dispatchVisualViewport(
    type: string,
    patch?: { height?: number; offsetTop?: number },
  ) {
    if (!visualViewport)
      throw new Error("visualViewport stub is not configured");
    if (patch?.height !== undefined) visualViewport.height = patch.height;
    if (patch?.offsetTop !== undefined)
      visualViewport.offsetTop = patch.offsetTop;
    for (const listener of visualViewportListeners.get(type) ?? [])
      listener({});
  }
  function dispatchWindow(type: string, event: Record<string, unknown> = {}) {
    for (const listener of windowEvents.get(type)?.slice() ?? []) {
      listener({ preventDefault() {}, stopPropagation() {}, ...event });
    }
  }
  return {
    svg,
    levelId,
    html,
    elements,
    getElement,
    levelViews,
    levelSvgs,
    document,
    documentEvents,
    documentElement,
    body,
    setViewport,
    setPrefersDark,
    storageValues,
    dispatchVisualViewport,
    dispatchWindow,
  };
};

const collectText = (node: FakeSvgElement): string => {
  let text = node.textContent ?? "";
  for (const child of node.children) text += ` ${collectText(child)}`;
  return text;
};

const findClass = (
  node: FakeSvgElement,
  className: string,
): FakeSvgElement | undefined => {
  if (node.className.split(/\s+/).includes(className)) return node;
  for (const child of node.children) {
    const found = findClass(child, className);
    if (found) return found;
  }
  return undefined;
};

const findTag = (
  node: FakeSvgElement,
  tagName: string,
): FakeSvgElement | undefined => {
  if (node.tagName === tagName) return node;
  for (const child of node.children) {
    const found = findTag(child, tagName);
    if (found) return found;
  }
  return undefined;
};

const findAllTags = (
  node: FakeSvgElement,
  tagName: string,
): FakeSvgElement[] => {
  const found: FakeSvgElement[] = [];
  if (node.tagName === tagName) found.push(node);
  for (const child of node.children) found.push(...findAllTags(child, tagName));
  return found;
};

const findButtonWithText = (
  node: FakeSvgElement,
  label: string,
): FakeSvgElement | undefined =>
  findAllTags(node, "button").find((button) => button.textContent === label);

const findAllClass = (
  node: FakeSvgElement,
  className: string,
): FakeSvgElement[] => {
  const found: FakeSvgElement[] = [];
  if (node.className.split(/\s+/).includes(className)) found.push(node);
  for (const child of node.children)
    found.push(...findAllClass(child, className));
  return found;
};

const streamFixture = (plan: HousePlan) => {
  const levelId = plan.levels[0]?.id ?? "";
  const roomId = plan.storeys[0]?.rooms[0]?.id ?? "";
  const iso = "2026-12-25T00:00:00.000Z";
  const threadOne: CommentThread = {
    id: ThreadIdSchema.make("thread-1"),
    status: "waiting_approval",
    target: {
      kind: "element",
      levelId,
      element: { kind: "room", id: roomId, lastSeenName: "living" },
    },
    messages: [
      {
        id: MessageIdSchema.make("m-1"),
        author: "owner",
        createdAt: iso,
        text: "Widen island passage",
      },
      {
        id: MessageIdSchema.make("m-2"),
        author: "agent",
        createdAt: iso,
        text: "Shifted door 10 cm",
      },
    ],
    proposals: [
      {
        id: ProposalIdSchema.make("p-1"),
        status: "pending",
        createdAt: iso,
        updatedAt: iso,
        baseRevision: plan.revision,
        message: "Shift door",
        operations: [],
        previewPaths: ["after-1.png"],
      },
    ],
    planRevision: plan.revision,
    createdAt: iso,
    updatedAt: iso,
  };
  const threadTwo: CommentThread = {
    id: ThreadIdSchema.make("thread-2"),
    status: "resolved",
    target: {
      kind: "element",
      levelId,
      element: { kind: "room", id: "r-kitchen", lastSeenName: "kitchen" },
    },
    messages: [
      {
        id: MessageIdSchema.make("m-3"),
        author: "owner",
        createdAt: iso,
        text: "Widen island",
      },
    ],
    proposals: [],
    planRevision: plan.revision,
    createdAt: iso,
    updatedAt: iso,
  };
  return {
    threads: [threadOne, threadTwo],
    entities: {
      [levelId]: [
        { kind: "room", id: roomId, name: "living" },
        { kind: "room", id: "r-kitchen", name: "kitchen" },
      ],
    },
    levelId,
    iso,
  };
};

const cardFor = (
  body: FakeSvgElement,
  threadId: string,
): FakeSvgElement | undefined =>
  body.children.find(
    (child) => child.getAttribute("data-thread-id") === threadId,
  );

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

describe("self-contained Apple HIG Deference HTML document", () => {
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
    expect(html).toContain("--bg:#F5F3EF");
    expect(html).toContain("--ink:#2f3c40");
    expect(html).toContain("--muted:#6d7a7d");
    expect(html).toContain("--subtle:#94a0a2");
    expect(html).toContain("--line:rgba(110,116,112,0.16)");
    expect(html).toContain("--accent:#4c7480");
    expect(html).toContain("--glass:#fbfaf6");
    expect(html).toContain("--selection-fill:rgba(76,116,128,0.15)");
    expect(html).toContain("--selected:#426873");
    expect(html).toContain("background-color:#F7F5F2");
    expect(html).not.toContain("topbar");
    expect(html).toContain('class="float-title"');
    expect(html).toContain('id="level-summary"');
    expect(html).toContain('class="dock"');
    expect(html).toContain('class="inspector"');
    expect(html).not.toContain("backdrop-filter:blur(24px)");
    expect(html).toContain("border-radius:18px");
    expect(html).toContain(
      ".msg.agent{border-left:2px solid var(--agent-line)",
    );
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

  it("includes selection tools, zoom, popover, floating inspector and composer controls", () => {
    const html = renderTwo();
    for (const id of [
      "new-note",
      "zoom-pill",
      "zoom-in",
      "zoom-out",
      "zoom-reset",
      "notes-drawer",
      "notes-toggle",
      "note-popover",
      "popover-chips",
      "popover-text",
      "reply-input",
      "reply-send",
      "webhook-status",
    ])
      expect(html).toContain(`id="${id}"`);
    for (const id of [
      "export-menu-toggle",
      "export-menu",
      "copy-json",
      "download-json",
      "export-fallback",
    ]) {
      expect(html).not.toContain(`id="${id}"`);
    }
    expect(html).not.toContain("Export JSON");
    expect(html).not.toContain("Copy JSON");
    expect(html).not.toContain("Download JSON");
    expect(html).not.toContain('aria-label="Selection mode"');
    expect(html).toContain("<title>House plan</title>");
    expect(html).toContain("<h2>Comments</h2>");
    expect(html).toContain('aria-label="New comment"');
    expect(html).not.toContain(">New note</button>");
    expect(html).toContain(">Add</button>");
    expect(html).not.toContain(">Add note</button>");
    expect(html).toContain('popover="manual"');
    expect(html).toContain("showPopover");
    expect(html).toContain("textContent");
    expect(html).not.toContain("innerHTML");
    expect(html).toContain("data-room-ids=");
    expect(html).not.toContain('id="export-menu"');
  });

  it("renders the compact #theme-toggle button inside the dock right of #notes-toggle in every HTML variant", () => {
    const plan = groundPlan();
    const variants = [
      renderTwo(),
      renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "presentation",
        served: true,
        assetsBase: "/api/assets/",
        apiBase: "/api/comments",
        versionsApi: "/api/versions",
        project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      }),
      renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "presentation",
        served: true,
        assetsBase: "/api/projects/dom/assets/",
        apiBase: "/api/projects/dom/comments",
        versionsApi: "/api/projects/dom/versions",
        project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
        projects: [
          { slug: "dom", name: "Dom", agentLabel: "Claude" },
          { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
        ],
      }),
      renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "technical",
        served: false,
        assetsBase: "./",
      }),
    ];
    for (const html of variants) {
      const dockStart = html.indexOf('<div class="dock"');
      const dockEnd = html.indexOf('<div id="gesture-hint"', dockStart);
      expect(dockStart).toBeGreaterThan(-1);
      expect(dockEnd).toBeGreaterThan(dockStart);
      const dock = html.slice(dockStart, dockEnd);
      const notesAt = dock.indexOf('id="notes-toggle"');
      const toggleAt = dock.indexOf('id="theme-toggle"');
      expect(notesAt).toBeGreaterThan(-1);
      expect(toggleAt).toBeGreaterThan(notesAt);
      expect(dock.slice(notesAt, toggleAt)).toContain(
        '<div class="div"></div>',
      );
      const toggleMarkup = dock.slice(toggleAt);
      expect(toggleMarkup).toContain(
        'id="theme-toggle" type="button" class="dock-btn theme-toggle"',
      );
      expect(toggleMarkup).toContain('aria-pressed="false"');
      expect(toggleMarkup).toContain('aria-label="Switch to dark theme"');
      expect(toggleMarkup).toContain('title="Switch to dark theme"');
      const icons = [...toggleMarkup.matchAll(/<svg\b[^>]*>/g)].map(
        (match) => match[0],
      );
      expect(icons).toHaveLength(2);
      for (const icon of icons) {
        expect(icon).toContain('aria-hidden="true"');
        expect(icon).toContain('focusable="false"');
        expect(icon).toContain("currentColor");
      }
      expect(icons[0]).toContain('id="theme-icon-moon"');
      expect(icons[0]).not.toContain(" hidden");
      expect(icons[1]).toContain('id="theme-icon-sun"');
      expect(icons[1]).toContain(" hidden");
      expect(html).not.toContain("innerHTML");
      expect(html.match(/<script\b/g)).toHaveLength(2);
    }
    const html = variants[0] ?? "";
    expect(html).toContain(
      ".theme-toggle{display:inline-flex;align-items:center;justify-content:center;padding:7px;border-radius:10px}",
    );
    expect(html).toContain(".theme-toggle:hover{background:var(--hover-tint)}");
    expect(html).toContain(
      ".theme-toggle svg{width:16px;height:16px;display:block}",
    );
    expect(html).toContain(".theme-toggle svg[hidden]{display:none}");
  });

  it("keeps webhook configuration out of served and offline HTML", () => {
    const plan = groundPlan();
    const url = "http://127.0.0.1:8081/example-private-hook";
    for (const served of [true, false]) {
      const html = renderHtmlDocument({
        plan,
        sidecar: {
          ...emptySidecar(plan.revision),
          webhook: { url, allowRemote: false },
        },
        style: "presentation",
        served,
        assetsBase: "./",
      });
      expect(html).not.toContain(url);
      expect(html).not.toContain("webhookUrl");
    }
  });

  it("keeps the compass arrow and sizes both scale labels for interactive viewing", () => {
    const html = renderTwo();
    expect(html).toMatch(
      /class="north"><line[^>]+><polygon[^>]+><text[^>]+>N<\/text><\/g>/,
    );
    expect(html).not.toContain("+Y (przyjęte)");
    const scale = html.match(/class="scale-bar">(.*?)<\/g>/)?.[1];
    const roomLabel = html.match(
      /id="room-labels"><text[^>]+font-size="(\d+)"/,
    )?.[1];
    const sizes = [...(scale ?? "").matchAll(/font-size="(\d+)"/g)];
    expect(sizes).toHaveLength(2);
    for (const size of sizes)
      expect(Number(size[1])).toBeGreaterThanOrEqual(Number(roomLabel));
  });

  it("keeps note and reply drafts through no-watcher and stale-submit responses", async () => {
    let connected = false;
    let rejectWrites = true;
    const posts: Record<string, unknown>[] = [];
    const tasks: Array<() => void> = [];
    const [firstThread] = streamFixture(groundPlan()).threads;
    if (!firstThread) throw new Error("Missing test thread");
    const browser = runViewerScript({
      served: true,
      threads: [firstThread],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body));
          return rejectWrites
            ? Response.json(
                { ok: false, code: "watcher_unavailable" },
                { status: 503 },
              )
            : Response.json({
                ok: true,
                data: {
                  eventSeq: 1,
                  threads: [firstThread],
                  thread: firstThread,
                },
              });
        }
        return Response.json({
          ok: true,
          data: {
            watcherConnected: connected,
            eventSeq: 0,
            threads: [firstThread],
          },
        });
      },
    });
    const tick = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const get = browser.getElement;
    await tick();
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      true,
    );
    expect(get("reply-watcher-gate").hidden).toBe(false);
    expect(get("reply-input").disabled).toBe(true);
    expect(get("reply-input").placeholder).toBe(
      "Connect a watcher to comment…",
    );

    get("new-note").dispatch("click");
    expect(get("note-watcher-gate").hidden).toBe(false);
    expect(get("popover-text").disabled).toBe(true);
    expect(get("popover-submit").disabled).toBe(true);
    get("popover-text").value = "Draft note";
    get("popover-submit").dispatch("click");
    expect(posts).toHaveLength(0);
    expect(get("note-popover").popoverOpen).toBe(true);

    connected = true;
    tasks.shift()?.();
    await tick();
    expect(get("note-watcher-gate").hidden).toBe(true);
    expect(get("popover-text").disabled).toBe(false);
    expect(get("popover-submit").disabled).toBe(false);
    get("popover-submit").dispatch("click");
    await tick();
    expect(posts).toHaveLength(1);
    expect(get("note-watcher-gate").hidden).toBe(false);
    expect(get("popover-text").value).toBe("Draft note");
    expect(get("note-popover").popoverOpen).toBe(true);

    get("reply-input").value = "Draft reply";
    get("reply-input").dispatch("input");
    get("reply-send").dispatch("click");
    expect(posts).toHaveLength(1);
    expect(get("reply-input").value).toBe("Draft reply");

    rejectWrites = false;
    tasks.shift()?.();
    await tick();
    expect(get("watcher-status").textContent).toBe("Watcher connected");
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      false,
    );
    get("reply-send").dispatch("click");
    await tick();
    expect(posts[1]).toMatchObject({ action: "reply", text: "Draft reply" });
    expect(get("reply-input").value).toBe("");
    expect(get("popover-text").value).toBe("Draft note");
    get("popover-submit").dispatch("click");
    await tick();
    expect(posts[2]).toMatchObject({ action: "create", text: "Draft note" });
    expect(get("note-popover").popoverOpen).toBe(false);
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

  it("opens an item on primary click and previews and saves a dragged area", () => {
    const { svg, elements, getElement } = runViewerScript();
    const room = new FakeSvgElement("g");
    room.setAttribute("data-kind", "room");
    room.setAttribute("data-id", "r-living");
    svg.containsResult = true;
    const click = {
      clientX: 100,
      clientY: 100,
      target: { closest: () => room },
    };
    const start = { clientX: 100, clientY: 100, pointerId: 7 };

    svg.dispatch("pointerdown", { ...start, button: 0 });
    svg.dispatch("pointerup", start);
    svg.dispatch("click", click);
    expect(elements.get("popover-title")?.textContent).toBe("");
    expect(svg.capturedPointers).toEqual([]);
    elements.get("popover-cancel")?.dispatch("click");

    svg.dispatch("pointerdown", { ...start, button: 0 });
    svg.dispatch("pointermove", { ...start, clientX: 104 });
    expect(svg.children[0]?.children).toHaveLength(0);
    const end = { ...start, clientX: 80, clientY: 130 };
    svg.dispatch("pointermove", end);
    const rect = svg.children[0]?.children[0];
    expect(rect?.getAttribute("x")).toBe("80");
    expect(rect?.getAttribute("y")).toBe("100");
    expect(rect?.getAttribute("width")).toBe("20");
    expect(rect?.getAttribute("height")).toBe("30");
    expect(rect?.getAttribute("rx")).toBe("5");
    expect(rect?.getAttribute("ry")).toBe("5");
    expect(svg.getAttribute("viewBox")).toBe("0 0 700 500");

    svg.dispatch("pointerup", end);
    svg.dispatch("click", click);
    expect(elements.get("popover-title")?.textContent).toBe("");
    expect(elements.get("area-badge")?.textContent).toBe("20x30 cm");
    expect(svg.children[0]?.children).toHaveLength(0);
    getElement("popover-text").value = "Area feedback";
    elements.get("popover-submit")?.dispatch("click");
    const body = getElement("drawer-body");
    expect(collectText(body)).toContain("Area feedback");
    const card = body.children[0];
    expect(card).toBeTruthy();
    if (!card) return;
    const preview = findClass(card, "area-preview");
    expect(preview).toBeTruthy();
    expect(findTag(preview ?? card, "svg")?.getAttribute("viewBox")).toBe(
      "80 100 20 30",
    );
    expect(collectText(card)).toContain("Area 20x30 cm");
  });

  it.each(["Escape", "pointercancel", "lostpointercapture"])(
    "clears the preview and suppresses note creation on %s",
    (cancel) => {
      const { svg, elements, documentEvents } = runViewerScript();
      const start = { clientX: 100, clientY: 100, pointerId: 7 };
      const end = { ...start, clientX: 130, clientY: 140 };
      svg.dispatch("pointerdown", { ...start, button: 0 });
      svg.dispatch("pointermove", end);
      expect(svg.children[0]?.children).toHaveLength(1);
      if (cancel === "Escape")
        documentEvents.dispatch("keydown", { key: cancel });
      else svg.dispatch(cancel, end);
      svg.dispatch("pointerup", end);
      svg.dispatch("click", { target: { closest: () => svg } });
      expect(svg.children[0]?.children).toHaveLength(0);
      expect(elements.get("note-popover")?.popoverOpen).toBe(false);
    },
  );

  it("pans with the secondary button, suppresses the canvas context menu and keeps wheel zoom", () => {
    const { svg, elements } = runViewerScript();
    const preventDefault = vi.fn();
    const start = { clientX: 100, clientY: 100, pointerId: 8 };
    const end = { ...start, clientX: 130, clientY: 140 };
    svg.dispatch("pointerdown", { ...start, button: 2 });
    svg.dispatch("pointermove", end);
    svg.dispatch("contextmenu", { preventDefault });
    svg.dispatch("pointerup", end);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(svg.getAttribute("viewBox")).toBe("-30 -40 700 500");
    expect(svg.children[0]?.children).toHaveLength(0);
    expect(elements.get("note-popover")?.popoverOpen).toBe(false);
    svg.dispatch("wheel", { ...end, deltaY: -1 });
    expect(elements.get("zoom-readout")?.textContent).toBe("112%");
  });

  it("creates a plan note from the Notes panel with no selection", () => {
    const { elements, getElement } = runViewerScript();
    elements.get("new-note")?.dispatch("click");
    expect(elements.get("note-popover")?.popoverOpen).toBe(true);
    getElement("popover-text").value = "Review the whole plan";
    elements.get("popover-submit")?.dispatch("click");
    const body = getElement("drawer-body");
    expect(collectText(body)).toContain("Review the whole plan");
    expect(collectText(body)).toContain("Plan-wide");
    expect(body.children[0]?.getAttribute("data-thread-id")).toBeTruthy();
  });

  it("renders a minimalist thread stream with clean names, relative times and preview proposal", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-25T00:02:00.000Z"));
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const { elements } = runViewerScript({
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const body = elements.get("drawer-body");
    expect(body).toBeTruthy();
    if (!body) return;
    const streamText = collectText(body);
    expect(streamText).toContain("Widen island passage");
    expect(streamText).toContain("Shifted door 10 cm");
    expect(streamText).toContain("living");
    expect(streamText).toContain("Waiting");
    expect(streamText).not.toContain("Done");
    expect(streamText).not.toContain("You · 2m");
    expect(streamText).not.toContain("Agent · 2m");
    expect(streamText).toContain("2m");
    expect(collectText(body)).not.toContain(fixture.levelId);
    expect(streamText).not.toContain(fixture.iso);
    expect(streamText).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(findClass(body, "dot")).toBeTruthy();
    expect(findClass(body, "agent")).toBeTruthy();
    const messages = findAllClass(body, "msg");
    expect(messages.map((message) => message.getAttribute("title"))).toEqual([
      "You · 2m",
      "Agent · 2m",
    ]);
    expect(findClass(body, "t-head")?.getAttribute("title")).toBe(
      "Waiting · 2m",
    );
    const preview = findClass(body, "preview-box");
    expect(preview).toBeTruthy();
    if (!preview) return;
    expect(findTag(preview, "img")?.src).toBe("./after-1.png");
    const previewText = collectText(preview);
    expect(findClass(preview, "preview-caption")).toBeUndefined();
    expect(previewText).toContain(
      `Preview · rev ${plan.revision}→${plan.revision + 1}`,
    );
    expect(previewText).toContain("Reject");
    expect(previewText).toContain("Approve");
  });

  it("gives every card even padding and makes resolved state and secondary actions explicit", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-25T00:02:00.000Z"));
    const html = renderTwo();
    expect(html).toContain(
      ".thread{display:flex;flex-direction:column;gap:8px;cursor:pointer;border-radius:14px;padding:13px 13px 12px;border:1px solid transparent;background:transparent;transition:background-color .16s ease,border-color .16s ease,box-shadow .16s ease}",
    );
    expect(html).toContain(".preview-box{margin-left:0;");
    expect(html).toContain(
      ".preview-box img{width:100%;height:auto;max-height:360px;object-fit:contain;display:block}",
    );
    expect(html).not.toContain(".preview-box img{width:100%;height:126px");
    expect(html).toContain(
      ".t-actions{display:flex;align-items:center;gap:8px}",
    );
    expect(html).not.toContain('class="who"');
    expect(html).toContain(".status-chip.done{color:var(--done)}");
    expect(html).toContain(
      ".btn-s.secondary{background:transparent;border:1px solid var(--line);color:var(--accent);font-weight:500;font-size:12px;padding:6px 10px;box-shadow:none}",
    );
    const fixture = streamFixture(groundPlan());
    const { elements } = runViewerScript({
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const body = elements.get("drawer-body");
    expect(body).toBeTruthy();
    if (!body) return;
    const waitingCard = cardFor(body, "thread-1");
    expect(waitingCard).toBeTruthy();
    if (!waitingCard) return;
    const waitingChip = findClass(waitingCard, "status-chip");
    expect(waitingChip?.className).toBe("status-chip waiting");
    expect(collectText(waitingChip ?? waitingCard)).toContain("Waiting");
    expect(findTag(waitingChip ?? waitingCard, "svg")).toBeUndefined();
    const waitingActions = findClass(waitingCard, "t-actions");
    const waitingResolve = waitingActions
      ? findTag(waitingActions, "button")
      : undefined;
    expect(waitingResolve?.textContent).toBe("Resolve");
    expect(waitingResolve?.className).toBe("btn-s secondary");
    expect(waitingResolve?.disabled).toBe(false);
    elements
      .get("drawer-filters")
      ?.children.find(
        (child) => child.getAttribute("data-filter") === "history",
      )
      ?.dispatch("click");
    const resolvedBody = elements.get("drawer-body");
    expect(resolvedBody).toBeTruthy();
    if (!resolvedBody) return;
    const resolvedCard = cardFor(resolvedBody, "thread-2");
    expect(resolvedCard).toBeTruthy();
    if (!resolvedCard) return;
    const resolvedChip = findClass(resolvedCard, "status-chip");
    expect(resolvedChip?.className).toBe("status-chip done");
    expect(collectText(resolvedChip ?? resolvedCard)).toContain("Done");
    expect(findTag(resolvedChip ?? resolvedCard, "svg")).toBeTruthy();
    const resolvedActions = findClass(resolvedCard, "t-actions");
    const reopen = resolvedActions
      ? findTag(resolvedActions, "button")
      : undefined;
    expect(reopen?.textContent).toBe("Reopen");
    expect(reopen?.className).toBe("btn-s secondary");
    expect(reopen?.disabled).toBe(false);
  });

  it("renders a centered paper-plane send icon with an accessible name and disabled state", () => {
    const html = renderTwo();
    expect(html).toContain('aria-label="Send reply"');
    expect(html).toMatch(
      /<button id="reply-send" type="button" class="send" aria-label="Send reply"[^>]*disabled><svg class="send-icon" viewBox="0 0 24 24"[^>]*><path d="M21\.5 2\.5 2\.5 10l8 3 3 8 8-18\.5Z"\/><path d="m10\.5 13 11-10\.5"\/><\/svg><\/button>/,
    );
    expect(html).not.toContain(">↑</button>");
    expect(html).toContain(".send{width:32px;height:32px;");
    expect(html).toContain(
      "display:inline-flex;align-items:center;justify-content:center",
    );
    expect(html).toContain(
      ".send:disabled{background:var(--field);color:var(--subtle);opacity:1;box-shadow:none;cursor:default}",
    );
  });

  it("routes the single composer reply to the selected active thread", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-25T00:02:00.000Z"));
    const fixture = streamFixture(groundPlan());
    const activeThreads = fixture.threads.map((thread) =>
      thread.id === "thread-2"
        ? { ...thread, status: "open" as const }
        : thread,
    );
    const { elements } = runViewerScript({
      threads: activeThreads,
      entities: fixture.entities,
    });
    const replyInput = elements.get("reply-input");
    const replySend = elements.get("reply-send");
    const firstBody = elements.get("drawer-body");
    expect(replyInput && replySend && firstBody).toBeTruthy();
    if (!replyInput || !replySend || !firstBody) return;
    expect(replyInput.placeholder).toBe("Reply to living…");
    expect(replyInput.disabled).toBe(false);
    expect(replySend.disabled).toBe(true);
    replyInput.value = "   ";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(true);
    replyInput.value = "Looks good";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(false);
    cardFor(firstBody, "thread-2")?.dispatch("click");
    const selectedBody = elements.get("drawer-body");
    expect(selectedBody).toBeTruthy();
    if (!selectedBody) return;
    expect(
      cardFor(selectedBody, "thread-2")?.getAttribute("aria-current"),
    ).toBe("true");
    expect(
      cardFor(selectedBody, "thread-1")?.getAttribute("aria-current"),
    ).toBe("false");
    expect(replyInput.placeholder).toBe("Reply to kitchen…");
    expect(replySend.disabled).toBe(false);
    replySend.dispatch("click");
    const updatedBody = elements.get("drawer-body");
    expect(updatedBody).toBeTruthy();
    if (!updatedBody) return;
    expect(
      collectText(cardFor(updatedBody, "thread-2") ?? updatedBody),
    ).toContain("Looks good");
    expect(
      collectText(cardFor(updatedBody, "thread-1") ?? updatedBody),
    ).not.toContain("Looks good");
  });

  it("keeps the reply send control disabled until there is sendable text on an active thread", () => {
    const fixture = streamFixture(groundPlan());
    const { elements } = runViewerScript({
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const replyInput = elements.get("reply-input");
    const replySend = elements.get("reply-send");
    expect(replyInput && replySend).toBeTruthy();
    if (!replyInput || !replySend) return;
    expect(replyInput.disabled).toBe(false);
    expect(replySend.disabled).toBe(true);
    replyInput.value = "";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(true);
    replyInput.value = "  \t ";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(true);
    replyInput.value = "Valid reply";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(false);
    replyInput.value = "";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(true);
    const selectedBody = elements.get("drawer-body");
    expect(selectedBody).toBeTruthy();
    if (!selectedBody) return;
    cardFor(selectedBody, "thread-2")?.dispatch("click");
    expect(replySend.disabled).toBe(true);
    replyInput.value = "Another reply";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(false);
  });

  it("keeps the reply send control disabled without an active thread", () => {
    const { elements } = runViewerScript({ threads: [] });
    const replyInput = elements.get("reply-input");
    const replySend = elements.get("reply-send");
    expect(replyInput && replySend).toBeTruthy();
    if (!replyInput || !replySend) return;
    expect(replyInput.disabled).toBe(true);
    replyInput.value = "No thread yet";
    replyInput.dispatch("input");
    expect(replySend.disabled).toBe(true);
  });

  it("removes the Comments JSON export UI and points offline watcher copy at comments import", () => {
    const html = renderTwo();
    for (const id of [
      "export-menu-toggle",
      "export-menu",
      "copy-json",
      "download-json",
      "export-fallback",
    ]) {
      expect(html).not.toContain(`id="${id}"`);
    }
    expect(html).not.toContain("Export JSON");
    expect(html).not.toContain("Copy JSON");
    expect(html).not.toContain("Download JSON");
    expect(html).not.toContain(".menu-wrap");
    expect(html).not.toContain(".menu-item");
    expect(html).toContain(
      "Drafts stay local. Import later with <code>house-plan comments import</code>.",
    );
    const { elements } = runViewerScript();
    elements.get("new-note")?.dispatch("click");
    const popoverText = elements.get("popover-text");
    if (popoverText) popoverText.value = "Offline note";
    elements.get("popover-submit")?.dispatch("click");
    const body = elements.get("drawer-body");
    expect(body ? collectText(body) : "").toContain("Offline note");
  });

  it("declutters verbose SVG header text in interactive HTML while keeping scale bar and north marker", () => {
    const html = renderTwo();
    expect(html).toContain('class="scale-bar"');
    expect(html).toContain('class="north"');
    expect(html).not.toContain("Rzut poziomu");
    expect(html).not.toContain("Rewizja");
    expect(html).not.toContain("Rysunek roboczy");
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

const LANDSCAPE_MEDIA_QUERY =
  "@media (max-height: 500px) and (orientation: landscape)";
// Capsule height with 44px touch pills: 7px*2 padding + 2px border + (44px pill + 2px*2 pills padding).
const TITLE_CAPSULE_HEIGHT_WITH_PILLS = 64;

type CssRule = { selector: string; body: string };

const findMatchingBrace = (source: string, openIndex: number): number => {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return index;
  }
  return -1;
};

const extractMediaRules = (html: string, mediaQuery: string): CssRule[] => {
  const markerIndex = html.indexOf(mediaQuery);
  if (markerIndex < 0) return [];
  const blockStart = html.indexOf("{", markerIndex);
  if (blockStart < 0) return [];
  const blockEnd = findMatchingBrace(html, blockStart);
  if (blockEnd < 0) return [];
  return [
    ...html.slice(blockStart + 1, blockEnd).matchAll(/([^{}]+)\{([^{}]*)\}/g),
  ].map(([, selector = "", body = ""]) => ({
    selector: selector.trim(),
    body,
  }));
};

const ruleSelectors = (rule: CssRule): string[] =>
  rule.selector.split(",").map((selector) => selector.trim());

const cssTopOffsetPx = (html: string, className: string): number =>
  Number(
    new RegExp(
      `\\.${className}\\{[^}]*?top:calc\\((\\d+)px \\+ env\\(safe-area-inset-top`,
    ).exec(html)?.[1],
  );

const DARK_MEDIA_QUERY = "@media (prefers-color-scheme: dark)";
const DARK_OS_SCOPE = ':root:not([data-theme="light"])';
const DARK_FORCED_SCOPE = ':root[data-theme="dark"]';

const stripDarkScope = (selector: string): string =>
  selector === DARK_OS_SCOPE || selector === DARK_FORCED_SCOPE
    ? ":root"
    : selector
        .replace(`${DARK_OS_SCOPE} `, "")
        .replace(`${DARK_FORCED_SCOPE} `, "");

type StyleTextBlock = { prelude: string; body: string };
type CssDeclaration = { property: string; value: string };
type ParsedCssRule = {
  media: string | null;
  selectors: string[];
  declarations: CssDeclaration[];
};

const styleContentOf = (html: string): string =>
  html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";

const topLevelStyleBlocks = (css: string): StyleTextBlock[] => {
  const blocks: StyleTextBlock[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const open = css.indexOf("{", cursor);
    if (open < 0) break;
    const close = findMatchingBrace(css, open);
    if (close < 0) break;
    blocks.push({
      prelude: css.slice(cursor, open).trim(),
      body: css.slice(open + 1, close),
    });
    cursor = close + 1;
  }
  return blocks;
};

const parseStyleDeclarations = (body: string): CssDeclaration[] =>
  body
    .split(";")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const colon = chunk.indexOf(":");
      return {
        property: chunk.slice(0, colon).trim(),
        value: chunk.slice(colon + 1).trim(),
      };
    });

const parseNestedStyleRules = (
  prelude: string,
  body: string,
): ParsedCssRule[] =>
  [...body.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
    ([, selector = "", declarations = ""]) => ({
      media: prelude,
      selectors: selector
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
      declarations: parseStyleDeclarations(declarations),
    }),
  );

const parseTopLevelStyleRule = (block: StyleTextBlock): ParsedCssRule => ({
  media: null,
  selectors: block.prelude
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean),
  declarations: parseStyleDeclarations(block.body),
});

const styleRulesOfBlocks = (
  blocks: readonly StyleTextBlock[],
): ParsedCssRule[] =>
  blocks.flatMap((block) =>
    block.prelude.startsWith("@media")
      ? parseNestedStyleRules(block.prelude, block.body)
      : [parseTopLevelStyleRule(block)],
  );

const lightStyleRulesOf = (html: string): ParsedCssRule[] => {
  const blocks = topLevelStyleBlocks(styleContentOf(html));
  const darkIndex = blocks.findIndex(
    (block) => block.prelude === DARK_MEDIA_QUERY,
  );
  return styleRulesOfBlocks(
    darkIndex < 0 ? blocks : blocks.slice(0, darkIndex),
  );
};

const darkStyleBlocksOf = (html: string): StyleTextBlock[] =>
  topLevelStyleBlocks(styleContentOf(html)).filter(
    (block) => block.prelude === DARK_MEDIA_QUERY,
  );

const isDarkChromeBlock = (block: StyleTextBlock): boolean =>
  block.body.includes("--bg:#212327") &&
  block.body.includes("color-scheme:dark");

const darkChromeBlockOf = (html: string): StyleTextBlock | undefined =>
  darkStyleBlocksOf(html).find(isDarkChromeBlock);

const darkChromeCssOf = (html: string): string =>
  darkChromeBlockOf(html)?.body ?? "";

const darkPlanCssOf = (html: string): string =>
  darkStyleBlocksOf(html)
    .filter((block) => !isDarkChromeBlock(block))
    .map((block) => block.body)
    .join("");

const colorLiteralsIn = (value: string): string[] =>
  value.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? [];

const declarationsBySelector = (
  rules: readonly ParsedCssRule[],
): Map<string, CssDeclaration[]> => {
  const map = new Map<string, CssDeclaration[]>();
  for (const rule of rules)
    for (const selector of rule.selectors)
      map.set(selector, [...(map.get(selector) ?? []), ...rule.declarations]);
  return map;
};

const darkValueOf = (
  declarations: ReadonlyMap<string, CssDeclaration[]>,
  selector: string,
  property: string,
): string[] =>
  (declarations.get(selector) ?? [])
    .filter((declaration) => declaration.property === property)
    .map((declaration) => declaration.value);

describe("mobile interactive HTML viewer", () => {
  const mobileOptions = { innerWidth: 390, innerHeight: 844 } as const;

  it("emits the responsive shell, safe-area, touch sizing, sheet and popover contract without new dependencies", () => {
    const html = renderTwo();
    expect(html).toContain(
      'content="width=device-width, initial-scale=1, viewport-fit=cover"',
    );
    expect(html).toContain("@media (max-width: 767px), (max-height: 500px)");
    expect(html).toContain(
      "@media (pointer: coarse), (max-width: 767px), (max-height: 500px)",
    );
    expect(html).toContain(
      "@media (max-height: 500px) and (orientation: landscape)",
    );
    expect(html).toContain("env(safe-area-inset-top");
    expect(html).toContain("env(safe-area-inset-bottom");
    expect(html).toContain("env(safe-area-inset-left");
    expect(html).toContain("env(safe-area-inset-right");
    expect(html).toContain("min-height:44px");
    expect(html).toContain("min-width:44px");
    expect(html).toContain(
      ".dock-btn,.pill,.tabs button,.chip,.btn,.btn-s,.version-item,.send{min-height:44px;min-width:44px}",
    );
    expect(html).toContain(
      "max-height:calc(70vh - var(--keyboard-offset,0px))",
    );
    expect(html).toContain(
      "bottom:calc(122px + env(safe-area-inset-bottom,0px) + var(--keyboard-offset,0px))",
    );
    expect(html).toContain("min(360px, 55vw)");
    expect(html).toContain('.inspector[data-detent="half"]{height:55vh}');
    expect(html).toContain('.inspector[data-detent="full"]{height:90vh}');
    expect(html).toContain('id="notes-handle"');
    expect(html).toContain('id="notes-close"');
    expect(html).toContain('id="gesture-hint"');
    expect(html).toContain("Tap: item note · Drag: area note");
    expect(html).toContain('enterkeyhint="send"');
    expect(html).toContain(".composer input,.popover textarea{font-size:16px}");
    expect(html).toContain(".dock-btn:active");
    expect(html).toContain(
      ".plan-svg{width:100%;height:100%;max-width:100%;max-height:100%;user-select:none;touch-action:none;cursor:default}",
    );
    expect(html).toContain(
      ".inspector{position:fixed;top:18px;right:18px;bottom:18px;z-index:10;width:var(--inspector-width, 348px);",
    );
    expect(html).toContain(
      ".popover{position:fixed;inset:auto;margin:0;border:1px solid var(--line);border-radius:18px;",
    );
    expect(html).toContain("window.matchMedia");
    expect(html).not.toContain("innerHTML");
    expect(html).toContain('id="theme-toggle"');
    expect(html).not.toContain("https://");
    expect(html.match(/<script/g)).toHaveLength(2);
  });

  it("declares a wrapping, viewport-bounded mobile dock with matching sheet and canvas clearance", () => {
    const html = renderTwo();
    const mobileQuery = "@media (max-width: 767px), (max-height: 500px)";
    const mobileRules = extractMediaRules(html, mobileQuery);
    const dockRule = mobileRules.find((rule) =>
      ruleSelectors(rule).includes(".dock"),
    );
    expect(dockRule).toBeTruthy();
    expect(dockRule?.body).toContain("flex-wrap:wrap");
    expect(dockRule?.body).toContain("max-width:calc(100vw - 20px");
    expect(dockRule?.body).not.toContain("overflow-x:auto");
    for (const selector of [".level-view", ".viewer-3d"]) {
      const rule = mobileRules.find((candidate) =>
        ruleSelectors(candidate).includes(selector),
      );
      expect(rule?.body).toContain("calc(122px + env(safe-area-inset-bottom");
    }
  });

  it("keeps the landscape side sheet full height with pills and places the hint below the title capsule", () => {
    const html = renderTwo();
    const landscapeRules = extractMediaRules(html, LANDSCAPE_MEDIA_QUERY);
    expect(landscapeRules.length).toBeGreaterThan(0);
    const sideSheetRules = landscapeRules.filter((rule) =>
      rule.body.includes("height:auto"),
    );
    const sideSheetSelectors = sideSheetRules.flatMap(ruleSelectors);
    expect(sideSheetSelectors).toContain(".inspector");
    expect(sideSheetSelectors).toContain('.inspector[data-detent="half"]');
    expect(sideSheetSelectors).toContain('.inspector[data-detent="full"]');
    const inspectorOverride = sideSheetRules.find((rule) =>
      ruleSelectors(rule).includes(".inspector"),
    );
    expect(inspectorOverride?.body).toContain("top:0");
    expect(inspectorOverride?.body).toContain(
      "bottom:var(--keyboard-offset,0px)",
    );

    const titleBottomWithPills =
      cssTopOffsetPx(html, "float-title-anchor") +
      TITLE_CAPSULE_HEIGHT_WITH_PILLS;
    expect(cssTopOffsetPx(html, "gesture-hint")).toBeGreaterThanOrEqual(
      titleBottomWithPills,
    );
  });

  it("keeps single-storey mobile documents without a level pill row", () => {
    const plan = groundPlan();
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(html).not.toContain('id="level-pill"');
    expect(html).toContain('id="notes-handle"');
  });

  it("activates mobile from a short landscape viewport while desktop viewports stay desktop", () => {
    const landscape = runViewerScript({ innerWidth: 844, innerHeight: 390 });
    expect(landscape.documentElement.classList.contains("mobile-viewer")).toBe(
      true,
    );
    expect(
      landscape.getElement("notes-drawer").classList.contains("collapsed"),
    ).toBe(true);
    expect(landscape.getElement("gesture-hint").hidden).toBe(false);
    expect(
      landscape.getElement("notes-drawer").getAttribute("data-detent"),
    ).toBe("half");
    const desktop = runViewerScript({ innerWidth: 1024, innerHeight: 768 });
    expect(desktop.documentElement.classList.contains("mobile-viewer")).toBe(
      false,
    );
    expect(desktop.getElement("gesture-hint").hidden).toBe(true);
  });

  it("starts the Notes sheet hidden on mobile and the inspector open on desktop", () => {
    const mobile = runViewerScript(mobileOptions);
    expect(mobile.documentElement.classList.contains("mobile-viewer")).toBe(
      true,
    );
    expect(
      mobile.getElement("notes-drawer").classList.contains("collapsed"),
    ).toBe(true);
    expect(
      mobile.getElement("canvas").classList.contains("inspector-closed"),
    ).toBe(true);
    expect(mobile.getElement("notes-drawer").getAttribute("data-detent")).toBe(
      "half",
    );
    expect(mobile.getElement("gesture-hint").hidden).toBe(false);

    const desktop = runViewerScript();
    expect(desktop.documentElement.classList.contains("mobile-viewer")).toBe(
      false,
    );
    expect(
      desktop.getElement("notes-drawer").classList.contains("collapsed"),
    ).toBe(false);
    expect(
      desktop.getElement("canvas").classList.contains("inspector-closed"),
    ).toBe(false);
    expect(desktop.getElement("gesture-hint").hidden).toBe(true);
  });

  it("opens the mobile sheet from the dock and drives detents and dismissal through the shared pointer helper", () => {
    const browser = runViewerScript(mobileOptions);
    const drawer = browser.getElement("notes-drawer");
    const canvas = browser.getElement("canvas");
    const handle = browser.getElement("notes-handle");
    browser.getElement("notes-toggle").dispatch("click");
    expect(drawer.classList.contains("collapsed")).toBe(false);
    expect(canvas.classList.contains("inspector-closed")).toBe(false);
    expect(drawer.getAttribute("data-detent")).toBe("half");

    handle.dispatch("pointerdown", {
      pointerId: 11,
      pointerType: "touch",
      clientX: 200,
      clientY: 500,
    });
    handle.dispatch("pointermove", {
      pointerId: 11,
      pointerType: "touch",
      clientX: 200,
      clientY: 420,
    });
    handle.dispatch("lostpointercapture", {
      pointerId: 11,
      pointerType: "touch",
      clientX: 200,
      clientY: 420,
      type: "lostpointercapture",
    });
    handle.dispatch("pointerup", {
      pointerId: 11,
      pointerType: "touch",
      clientX: 200,
      clientY: 420,
    });
    expect(drawer.getAttribute("data-detent")).toBe("full");

    handle.dispatch("pointerdown", {
      pointerId: 12,
      pointerType: "touch",
      clientX: 200,
      clientY: 400,
    });
    handle.dispatch("pointermove", {
      pointerId: 12,
      pointerType: "touch",
      clientX: 200,
      clientY: 460,
    });
    handle.dispatch("pointerup", {
      pointerId: 12,
      pointerType: "touch",
      clientX: 200,
      clientY: 460,
    });
    expect(drawer.getAttribute("data-detent")).toBe("half");

    handle.dispatch("pointerdown", {
      pointerId: 13,
      pointerType: "touch",
      clientX: 200,
      clientY: 400,
    });
    handle.dispatch("pointermove", {
      pointerId: 13,
      pointerType: "touch",
      clientX: 200,
      clientY: 200,
    });
    handle.dispatch("pointercancel", {
      pointerId: 13,
      pointerType: "touch",
      clientX: 200,
      clientY: 200,
    });
    expect(drawer.getAttribute("data-detent")).toBe("half");

    handle.dispatch("pointerdown", {
      pointerId: 14,
      pointerType: "touch",
      clientX: 200,
      clientY: 400,
    });
    handle.dispatch("pointermove", {
      pointerId: 14,
      pointerType: "touch",
      clientX: 200,
      clientY: 520,
    });
    handle.dispatch("pointerup", {
      pointerId: 14,
      pointerType: "touch",
      clientX: 200,
      clientY: 520,
    });
    expect(drawer.classList.contains("collapsed")).toBe(true);
    expect(canvas.classList.contains("inspector-closed")).toBe(true);

    browser.getElement("notes-toggle").dispatch("click");
    expect(drawer.classList.contains("collapsed")).toBe(false);
    browser.getElement("notes-close").dispatch("click");
    expect(drawer.classList.contains("collapsed")).toBe(true);
  });

  it("classifies touch tap vs drag and supports two-finger pan, pinch and second-finger area cancel", () => {
    const browser = runViewerScript(mobileOptions);
    const { svg, elements, getElement } = browser;
    const room = new FakeSvgElement("g");
    room.setAttribute("data-kind", "room");
    room.setAttribute("data-id", "r-living");
    svg.containsResult = true;

    svg.dispatch("pointerdown", {
      pointerId: 21,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
      target: { closest: () => room },
    });
    svg.dispatch("pointermove", {
      pointerId: 21,
      pointerType: "touch",
      clientX: 104,
      clientY: 103,
    });
    svg.dispatch("pointerup", {
      pointerId: 21,
      pointerType: "touch",
      clientX: 104,
      clientY: 103,
    });
    expect(elements.get("popover-title")?.textContent).toBe("");
    expect(elements.get("note-popover")?.popoverOpen).toBe(true);
    expect(svg.children[0]?.children).toHaveLength(0);
    elements.get("popover-cancel")?.dispatch("click");

    const preventDefault = vi.fn();
    svg.dispatch("pointerdown", {
      pointerId: 22,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
      preventDefault,
    });
    svg.dispatch("pointermove", {
      pointerId: 22,
      pointerType: "touch",
      clientX: 130,
      clientY: 140,
      preventDefault,
    });
    expect(svg.children[0]?.children).toHaveLength(1);
    const rect = svg.children[0]?.children[0];
    expect(rect?.getAttribute("width")).toBe("30");
    expect(rect?.getAttribute("height")).toBe("40");
    expect(preventDefault).toHaveBeenCalled();
    svg.dispatch("lostpointercapture", {
      pointerId: 22,
      pointerType: "touch",
      clientX: 130,
      clientY: 140,
      type: "lostpointercapture",
    });
    expect(svg.children[0]?.children).toHaveLength(1);
    svg.dispatch("pointerup", {
      pointerId: 22,
      pointerType: "touch",
      clientX: 130,
      clientY: 140,
    });
    expect(elements.get("popover-title")?.textContent).toBe("");
    expect(elements.get("area-badge")?.textContent).toBe("30x40 cm");
    expect(svg.children[0]?.children).toHaveLength(0);
    elements.get("popover-cancel")?.dispatch("click");

    svg.dispatch("pointerdown", {
      pointerId: 23,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
    });
    svg.dispatch("pointermove", {
      pointerId: 23,
      pointerType: "touch",
      clientX: 130,
      clientY: 140,
    });
    expect(svg.children[0]?.children).toHaveLength(1);
    svg.dispatch("pointerdown", {
      pointerId: 24,
      pointerType: "touch",
      clientX: 200,
      clientY: 140,
      button: 0,
    });
    expect(svg.children[0]?.children).toHaveLength(0);
    svg.dispatch("pointermove", {
      pointerId: 23,
      pointerType: "touch",
      clientX: 160,
      clientY: 160,
    });
    svg.dispatch("pointermove", {
      pointerId: 24,
      pointerType: "touch",
      clientX: 230,
      clientY: 160,
    });
    expect(svg.getAttribute("viewBox")).toBe("-30 -20 700 500");
    svg.dispatch("pointerup", {
      pointerId: 23,
      pointerType: "touch",
      clientX: 160,
      clientY: 160,
    });
    svg.dispatch("pointerup", {
      pointerId: 24,
      pointerType: "touch",
      clientX: 230,
      clientY: 160,
    });
    expect(elements.get("note-popover")?.popoverOpen).toBe(false);

    svg.dispatch("pointerdown", {
      pointerId: 25,
      pointerType: "touch",
      clientX: 100,
      clientY: 140,
      button: 0,
    });
    svg.dispatch("pointerdown", {
      pointerId: 26,
      pointerType: "touch",
      clientX: 200,
      clientY: 140,
      button: 0,
    });
    svg.dispatch("pointermove", {
      pointerId: 25,
      pointerType: "touch",
      clientX: 50,
      clientY: 140,
    });
    svg.dispatch("pointermove", {
      pointerId: 26,
      pointerType: "touch",
      clientX: 250,
      clientY: 140,
    });
    expect(elements.get("zoom-readout")?.textContent).toBe("200%");
    expect(svg.getAttribute("viewBox")).toBe("45 50 350 250");
    svg.dispatch("pointerup", {
      pointerId: 25,
      pointerType: "touch",
      clientX: 50,
      clientY: 140,
    });
    svg.dispatch("pointerup", {
      pointerId: 26,
      pointerType: "touch",
      clientX: 250,
      clientY: 140,
    });
    expect(getElement("note-popover").popoverOpen).toBe(false);
  });

  it("cleans up a touch drag on pointer cancel without opening a popover", () => {
    const browser = runViewerScript(mobileOptions);
    const { svg, elements } = browser;
    svg.dispatch("pointerdown", {
      pointerId: 31,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
    });
    svg.dispatch("pointermove", {
      pointerId: 31,
      pointerType: "touch",
      clientX: 140,
      clientY: 140,
    });
    expect(svg.children[0]?.children).toHaveLength(1);
    svg.dispatch("pointercancel", {
      pointerId: 31,
      pointerType: "touch",
      clientX: 140,
      clientY: 140,
    });
    expect(svg.children[0]?.children).toHaveLength(0);
    expect(svg.releasedPointers).toContain(31);
    svg.dispatch("pointerup", {
      pointerId: 31,
      pointerType: "touch",
      clientX: 140,
      clientY: 140,
    });
    expect(elements.get("note-popover")?.popoverOpen).toBe(false);
  });

  it("opens the mobile popover for an open-plan shared face and enables Add note after choosing a chip", () => {
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const roomId = plan.storeys[0]?.rooms[0]?.id ?? "";
    const browser = runViewerScript({
      ...mobileOptions,
      plan,
      entities: fixture.entities,
    });
    const { svg, getElement } = browser;
    const face = new FakeSvgElement("polygon");
    face.setAttribute("data-kind", "room");
    face.setAttribute("data-id", roomId);
    face.setAttribute("data-room-ids", `${roomId},r-kitchen`);
    svg.containsResult = true;
    const target = { closest: () => face };
    svg.dispatch("pointerdown", {
      pointerId: 41,
      pointerType: "touch",
      clientX: 150,
      clientY: 150,
      button: 0,
      target,
    });
    svg.dispatch("pointerup", {
      pointerId: 41,
      pointerType: "touch",
      clientX: 150,
      clientY: 150,
      target,
    });
    expect(getElement("popover-title").textContent).toBe("");
    const chips = getElement("popover-chips");
    expect(chips.children).toHaveLength(2);
    expect(collectText(chips)).toContain("living");
    expect(collectText(chips)).toContain("kitchen");
    expect(getElement("popover-submit").disabled).toBe(true);
    chips.children[0]?.dispatch("click");
    expect(getElement("popover-submit").disabled).toBe(false);
    expect(getElement("note-popover").style.left).toBe("");
    expect(getElement("note-popover").style.top).toBe("");
    getElement("popover-text").value = "Shared face note";
    getElement("popover-submit").dispatch("click");
    expect(collectText(getElement("drawer-body"))).toContain(
      "Shared face note",
    );
  });

  it("keeps the composer above the soft keyboard through visualViewport updates", () => {
    const browser = runViewerScript({
      ...mobileOptions,
      visualViewport: { height: 844, offsetTop: 0 },
    });
    expect(browser.documentElement.style["--keyboard-offset"]).toBe("0px");
    expect(browser.body.classList.contains("keyboard-open")).toBe(false);
    browser.dispatchVisualViewport("resize", { height: 500, offsetTop: 0 });
    expect(browser.documentElement.style["--keyboard-offset"]).toBe("344px");
    expect(browser.body.classList.contains("keyboard-open")).toBe(true);
    browser.dispatchVisualViewport("scroll", { height: 500, offsetTop: 100 });
    expect(browser.documentElement.style["--keyboard-offset"]).toBe("244px");
    browser.dispatchVisualViewport("resize", { height: 844, offsetTop: 0 });
    expect(browser.documentElement.style["--keyboard-offset"]).toBe("0px");
    expect(browser.body.classList.contains("keyboard-open")).toBe(false);
  });

  it("dismisses the gesture hint in memory and shows it again on reload", () => {
    const first = runViewerScript(mobileOptions);
    expect(first.getElement("gesture-hint").hidden).toBe(false);
    first.getElement("gesture-hint-dismiss").dispatch("click");
    expect(first.getElement("gesture-hint").hidden).toBe(true);
    first.getElement("notes-toggle").dispatch("click");
    expect(
      first.getElement("notes-drawer").classList.contains("collapsed"),
    ).toBe(false);
    first.setViewport(1440, 900);
    first.setViewport(390, 844);
    expect(first.getElement("gesture-hint").hidden).toBe(true);
    const reloaded = runViewerScript(mobileOptions);
    expect(reloaded.getElement("gesture-hint").hidden).toBe(false);
  });

  it("recalculates the layout across the breakpoint with a sheet or popover open and cancels active drags", () => {
    const browser = runViewerScript(mobileOptions);
    const { svg, getElement, setViewport, documentElement } = browser;
    getElement("notes-toggle").dispatch("click");
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    getElement("new-note").dispatch("click");
    expect(getElement("note-popover").popoverOpen).toBe(true);
    expect(getElement("note-popover").style.left).toBe("");
    expect(getElement("note-popover").style.top).toBe("");

    setViewport(1440, 900);
    expect(documentElement.classList.contains("mobile-viewer")).toBe(false);
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    expect(getElement("canvas").classList.contains("inspector-closed")).toBe(
      false,
    );
    expect(getElement("gesture-hint").hidden).toBe(true);
    expect(getElement("note-popover").style.left).toBe("12px");
    expect(getElement("note-popover").style.top).toBe("510px");

    setViewport(390, 844);
    expect(documentElement.classList.contains("mobile-viewer")).toBe(true);
    expect(getElement("note-popover").style.left).toBe("");
    expect(getElement("note-popover").style.top).toBe("");
    expect(getElement("gesture-hint").hidden).toBe(false);

    getElement("popover-cancel").dispatch("click");
    svg.dispatch("pointerdown", {
      pointerId: 51,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
    });
    svg.dispatch("pointermove", {
      pointerId: 51,
      pointerType: "touch",
      clientX: 150,
      clientY: 150,
    });
    expect(svg.children[0]?.children).toHaveLength(1);
    setViewport(1440, 900);
    expect(svg.children[0]?.children).toHaveLength(0);
    svg.dispatch("pointerup", {
      pointerId: 51,
      pointerType: "touch",
      clientX: 150,
      clientY: 150,
    });
    expect(getElement("note-popover").popoverOpen).toBe(false);

    setViewport(390, 844);
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    const handle = getElement("notes-handle");
    handle.dispatch("pointerdown", {
      pointerId: 52,
      pointerType: "touch",
      clientX: 200,
      clientY: 400,
    });
    handle.dispatch("pointermove", {
      pointerId: 52,
      pointerType: "touch",
      clientX: 200,
      clientY: 520,
    });
    setViewport(1440, 900);
    setViewport(390, 844);
    handle.dispatch("pointerup", {
      pointerId: 52,
      pointerType: "touch",
      clientX: 200,
      clientY: 520,
    });
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    expect(getElement("notes-drawer").getAttribute("data-detent")).toBe("half");
  });

  it("keeps offline mobile drafting and sheet access working without JSON export controls", () => {
    const browser = runViewerScript(mobileOptions);
    const { getElement, html } = browser;
    expect(html).not.toContain("export-menu-toggle");
    getElement("notes-toggle").dispatch("click");
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    getElement("new-note").dispatch("click");
    expect(getElement("note-popover").popoverOpen).toBe(true);
    getElement("popover-text").value = "Offline mobile note";
    getElement("popover-submit").dispatch("click");
    const body = getElement("drawer-body");
    expect(collectText(body)).toContain("Offline mobile note");
    expect(collectText(body)).toContain("Plan-wide");
    expect(body.children[0]?.getAttribute("data-thread-id")).toBeTruthy();
  });

  it("persists mobile touch item and area notes with resolved targets and intersecting elements", () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const roomId = plan.storeys[0]?.rooms[0]?.id ?? "";
    const entities = {
      [levelId]: [
        {
          kind: "room",
          id: roomId,
          name: "living",
          bounds: { x: 90, y: 70, width: 60, height: 50 },
        },
      ],
    };
    const browser = runViewerScript({ ...mobileOptions, plan, entities });
    const { svg, getElement } = browser;
    const room = new FakeSvgElement("g");
    room.setAttribute("data-kind", "room");
    room.setAttribute("data-id", roomId);
    svg.containsResult = true;
    const target = { closest: () => room };
    svg.dispatch("pointerdown", {
      pointerId: 61,
      pointerType: "touch",
      clientX: 110,
      clientY: 100,
      button: 0,
      target,
    });
    svg.dispatch("pointerup", {
      pointerId: 61,
      pointerType: "touch",
      clientX: 110,
      clientY: 100,
      target,
    });
    getElement("popover-text").value = "Touch item note";
    getElement("popover-submit").dispatch("click");
    let body = getElement("drawer-body");
    expect(collectText(body)).toContain("Touch item note");
    expect(collectText(body)).toContain("living");
    expect(body.children[0]?.getAttribute("data-thread-id")).toBeTruthy();

    svg.dispatch("pointerdown", {
      pointerId: 62,
      pointerType: "touch",
      clientX: 100,
      clientY: -100,
      button: 0,
    });
    svg.dispatch("pointermove", {
      pointerId: 62,
      pointerType: "touch",
      clientX: 130,
      clientY: -80,
    });
    svg.dispatch("pointerup", {
      pointerId: 62,
      pointerType: "touch",
      clientX: 130,
      clientY: -80,
    });
    expect(getElement("popover-title").textContent).toBe("");
    expect(getElement("area-badge").textContent).toBe("30x20 cm");
    getElement("popover-text").value = "Touch area note";
    getElement("popover-submit").dispatch("click");
    body = getElement("drawer-body");
    expect(collectText(body)).toContain("Touch area note");
    expect(collectText(body)).toContain("Area 30x20 cm · 1 entities");
    expect(body.children).toHaveLength(2);
    const areaCard = body.children[1];
    const preview = findClass(areaCard ?? body, "area-preview");
    expect(
      findTag(preview ?? areaCard ?? body, "svg")?.getAttribute("viewBox"),
    ).toBe("100 -100 30 20");
  });

  it("keeps mobile Active/History tabs, actions and proposal previews reachable inside the sheet", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-25T00:02:00.000Z"));
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const browser = runViewerScript({
      ...mobileOptions,
      plan,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const { getElement } = browser;
    getElement("notes-toggle").dispatch("click");
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    let body = getElement("drawer-body");
    expect(collectText(body)).toContain("Widen island passage");
    expect(findClass(body, "preview-caption")).toBeUndefined();
    const filters = getElement("drawer-filters");
    expect(
      filters.children.map((child) => child.getAttribute("data-filter")),
    ).toEqual(["active", "history"]);
    const historyTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "history",
    );
    expect(historyTab?.textContent).toBe("History");
    historyTab?.dispatch("click");
    expect(collectText(getElement("drawer-body"))).toContain("Widen island");
    expect(collectText(getElement("drawer-body"))).not.toContain(
      "Widen island passage",
    );
    const activeTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "active",
    );
    expect(activeTab?.textContent).toBe("Active");
    activeTab?.dispatch("click");
    const waitingCard = cardFor(getElement("drawer-body"), "thread-1");
    const actions = waitingCard
      ? findClass(waitingCard, "t-actions")
      : undefined;
    const resolve = actions ? findTag(actions, "button") : undefined;
    expect(resolve?.textContent).toBe("Resolve");
    resolve?.dispatch("click");
    body = getElement("drawer-body");
    expect(cardFor(body, "thread-1")).toBeUndefined();
    expect(collectText(body)).toContain("No notes in this view.");
    historyTab?.dispatch("click");
    const updatedCard = cardFor(getElement("drawer-body"), "thread-1");
    expect(updatedCard ? collectText(updatedCard) : "").toContain("Done");
  });

  it("keeps the guided watcher connection flow reachable in the mobile sheet", async () => {
    const plan = groundPlan();
    const copied: string[] = [];
    const browser = runViewerScript({
      ...mobileOptions,
      plan,
      served: true,
      schedule: () => {},
      copyPrompt: async (text) => {
        copied.push(text);
      },
      fetch: async () =>
        Response.json({
          ok: true,
          data: { watcherConnected: false, eventSeq: 0, threads: [] },
        }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(browser.html).toContain(".watcher-dialog{");
    expect(browser.html).toContain(".watcher-dialog::backdrop{");
    expect(browser.html).toContain(".watcher-card{width:100%;padding:18px}");
    browser.getElement("notes-toggle").dispatch("click");
    expect(browser.getElement("watcher-status").textContent).toBe(
      "No watcher connected",
    );
    expect(browser.getElement("reply-watcher-gate").hidden).toBe(false);
    browser.getElement("new-note").dispatch("click");
    expect(browser.getElement("note-watcher-gate").hidden).toBe(false);
    expect(browser.getElement("popover-text").disabled).toBe(true);
    expect(browser.getElement("popover-submit").disabled).toBe(true);
    browser.getElement("note-connect-watcher").dispatch("click");
    expect(browser.getElement("note-popover").popoverOpen).toBe(false);
    const dialog = browser.getElement("watcher-connect-dialog");
    expect(dialog.open).toBe(true);
    browser.getElement("watcher-next").dispatch("click");
    expect(browser.document.activeElement).toBe(
      browser.getElement("watcher-copy-prompt"),
    );
    browser.getElement("watcher-copy-prompt").dispatch("click");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(copied[0]).toContain("/house-plan-cli-dk");
    expect(copied[0]).toContain("comments watch");
    expect(browser.getElement("watcher-prompt-status").textContent).toBe(
      "Copied",
    );
    browser.getElement("watcher-connect-close").dispatch("click");
    expect(dialog.open).toBe(false);
    expect(browser.document.activeElement).toBe(browser.getElement("new-note"));
    browser.getElement("new-note").dispatch("click");
    expect(browser.getElement("note-popover").popoverOpen).toBe(true);
    browser.getElement("popover-text").value = "Blocked mobile note";
    browser.getElement("popover-submit").dispatch("click");
    expect(browser.getElement("note-popover").popoverOpen).toBe(true);
  });
});

describe("Mist Cream 2D viewer chrome and muted sky-teal selection", () => {
  it("uses Mist Cream chrome tokens with muted sky-teal selection while keeping the original light canvas and plan colors", () => {
    const html = renderTwo();
    const style = styleContentOf(html);
    expect(style).toContain("--bg:#F5F3EF");
    expect(style).toContain("--glass:#fbfaf6");
    expect(style).toContain("--surface:#fbfaf6");
    expect(style).toContain("--accent:#4c7480");
    expect(style).toContain("--active-tint:#e7f0f2");
    expect(style).toContain("--selection-fill:rgba(76,116,128,0.15)");
    expect(style).toContain("--selected:#426873");
    expect(style).toContain("--text-selection:rgba(76,116,128,0.24)");
    expect(style).toContain(
      '.plan-svg [data-kind="room"]:hover{stroke:var(--selected);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke;shape-rendering:geometricPrecision}',
    );
    expect(style).toContain(
      ".plan-svg .area-selection{fill:var(--selection-fill);stroke:var(--selected);stroke-width:2;stroke-dasharray:8 5;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke;pointer-events:none}",
    );
    expect(style).toContain(
      ".plan-svg .area-selection.thread-room-selection{stroke-dasharray:none;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke;shape-rendering:geometricPrecision}",
    );
    expect(style).toContain(
      "::selection{background:var(--text-selection);color:var(--ink)}",
    );
    expect(style).toContain(
      ".stage{position:relative;width:100%;height:100%;background-color:#F7F5F2;background-image:radial-gradient(circle,rgba(29,29,31,0.08) 0.9px,transparent 1px);background-size:22px 22px}",
    );
    expect(html).toMatch(
      /<polygon[^>]+class="face-floor"[^>]+fill="#[0-9a-fA-F]{6}"[^>]+data-kind="room"/,
    );
    for (const rule of lightStyleRulesOf(html))
      for (const selector of rule.selectors)
        expect(selector).not.toContain("[data-theme-role");
    for (const harsh of ["#0071E3", "#0077ED", "rgba(0,113,227"])
      expect(html).not.toContain(harsh);
  });

  it("keeps dark chrome cohesive with a muted sky-teal accent and selection instead of harsh blue", () => {
    const html = renderTwo();
    const darkCss = darkChromeCssOf(html);
    expect(darkCss).toContain("--bg:#212327");
    expect(darkCss).toContain("--accent:#7ea9b5");
    expect(darkCss).toContain("--active-ink:#d7e7eb");
    expect(darkCss).toContain("--active-tint:rgba(126,169,181,.18)");
    expect(darkCss).toContain("--selected:#8fb8c3");
    expect(darkCss).toContain("--selection-fill:rgba(126,169,181,.16)");
    expect(darkCss).toContain("--text-selection:rgba(126,169,181,.30)");
    expect(darkCss).toContain("--on-accent:#122024");
    for (const harsh of ["#0071E3", "#0077ED", "rgba(0,113,227", "#85a8f3"])
      expect(darkCss).not.toContain(harsh);
  });

  it("highlights the active room-targeted thread with a clean sky-teal selection overlay and clears it for non-room targets", () => {
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const livingId = fixture.entities[fixture.levelId]?.[0]?.id ?? "";
    const kitchenId = fixture.entities[fixture.levelId]?.[1]?.id ?? "";
    const browser = runViewerScript({
      plan,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const living = new FakeSvgElement("polygon");
    living.setAttribute("data-kind", "room");
    living.setAttribute("data-id", livingId);
    living.setAttribute("data-name", "living");
    living.setAttribute("data-level-id", fixture.levelId);
    living.setAttribute("data-room-ids", livingId);
    living.setAttribute("data-theme-role", "floor-living");
    living.setAttribute("fill", "#e1e5e4");
    living.setAttribute("points", "0,0 20,0 20,20");
    browser.svg.appendChild(living);
    const kitchen = new FakeSvgElement("polygon");
    kitchen.setAttribute("data-kind", "room");
    kitchen.setAttribute("data-id", kitchenId);
    kitchen.setAttribute("data-name", "kitchen");
    kitchen.setAttribute("data-level-id", fixture.levelId);
    kitchen.setAttribute("data-room-ids", kitchenId);
    kitchen.setAttribute("data-theme-role", "floor-kitchen");
    kitchen.setAttribute("fill", "#ece8df");
    kitchen.setAttribute("points", "30,0 40,0 40,10");
    browser.svg.appendChild(kitchen);
    const overlay = browser.svg.children.find((child) =>
      child.classList.contains("selection-overlay"),
    );
    expect(overlay).toBeTruthy();
    if (!overlay) return;
    const body = browser.getElement("drawer-body");
    cardFor(body, "thread-1")?.dispatch("click");
    const highlights = () =>
      overlay.children.filter((child) =>
        child.classList.contains("thread-room-selection"),
      );
    expect(highlights()).toHaveLength(1);
    const livingHighlight = highlights()[0];
    expect(livingHighlight?.tagName).toBe("path");
    expect(livingHighlight?.getAttribute("points")).toBeNull();
    const livingPath = livingHighlight?.getAttribute("d") ?? "";
    expect(livingPath).toMatch(/^M .+ Q .+( L .+ Q .+)* Z$/);
    expect(livingPath.match(/Q/g)).toHaveLength(3);
    expect(livingHighlight?.getAttribute("data-kind")).toBeNull();
    expect(livingHighlight?.getAttribute("data-id")).toBeNull();
    expect(livingHighlight?.getAttribute("data-name")).toBeNull();
    expect(livingHighlight?.getAttribute("data-level-id")).toBeNull();
    expect(livingHighlight?.getAttribute("data-room-ids")).toBeNull();
    expect(livingHighlight?.getAttribute("data-theme-role")).toBeNull();
    expect(livingHighlight?.getAttribute("fill")).toBeNull();
    expect(livingHighlight?.className).toBe(
      "area-selection thread-room-selection",
    );
    expect(
      Number(livingHighlight?.getAttribute("stroke-width")),
    ).toBeGreaterThan(0);
    browser
      .getElement("drawer-filters")
      .children.find((child) => child.getAttribute("data-filter") === "history")
      ?.dispatch("click");
    expect(highlights()).toHaveLength(1);
    expect(highlights()[0]?.tagName).toBe("path");
    expect(highlights()[0]?.getAttribute("d")).toContain("Q");
    expect(highlights()[0]?.getAttribute("points")).toBeNull();

    const planThread: CommentThread = {
      ...(fixture.threads[0] as CommentThread),
      id: ThreadIdSchema.make("thread-plan"),
      target: { kind: "plan" },
    };
    const nonRoom = runViewerScript({
      plan,
      threads: [fixture.threads[0] as CommentThread, planThread],
      entities: fixture.entities,
    });
    const nonRoomLiving = new FakeSvgElement("polygon");
    nonRoomLiving.setAttribute("data-kind", "room");
    nonRoomLiving.setAttribute("data-id", livingId);
    nonRoomLiving.setAttribute("data-name", "living");
    nonRoomLiving.setAttribute("data-level-id", fixture.levelId);
    nonRoomLiving.setAttribute("points", "0,0 20,0 20,20");
    nonRoom.svg.appendChild(nonRoomLiving);
    const nonRoomOverlay = nonRoom.svg.children.find((child) =>
      child.classList.contains("selection-overlay"),
    );
    expect(nonRoomOverlay).toBeTruthy();
    if (!nonRoomOverlay) return;
    cardFor(nonRoom.getElement("drawer-body"), "thread-1")?.dispatch("click");
    const nonRoomHighlights = () =>
      nonRoomOverlay.children.filter((child) =>
        child.classList.contains("thread-room-selection"),
      );
    expect(nonRoomHighlights()).toHaveLength(1);
    cardFor(nonRoom.getElement("drawer-body"), "thread-plan")?.dispatch(
      "click",
    );
    expect(nonRoomHighlights()).toHaveLength(0);
  });

  it("highlights a secondary room thread whose shared rendered face lists it in data-room-ids", () => {
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const livingId = fixture.entities[fixture.levelId]?.[0]?.id ?? "";
    const kitchenId = fixture.entities[fixture.levelId]?.[1]?.id ?? "";
    const browser = runViewerScript({
      plan,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const sharedFace = new FakeSvgElement("polygon");
    sharedFace.setAttribute("data-kind", "room");
    sharedFace.setAttribute("data-id", livingId);
    sharedFace.setAttribute("data-name", "living · kitchen");
    sharedFace.setAttribute("data-level-id", fixture.levelId);
    sharedFace.setAttribute("data-room-ids", `${livingId},${kitchenId}`);
    sharedFace.setAttribute("data-theme-role", "floor-living");
    sharedFace.setAttribute("fill", "#e1e5e4");
    sharedFace.setAttribute("points", "0,0 40,0 40,30 0,30");
    const siblingFace = new FakeSvgElement("polygon");
    siblingFace.setAttribute("data-kind", "room");
    siblingFace.setAttribute("data-id", "r-kitchen-annex");
    siblingFace.setAttribute("data-name", "kitchen annex");
    siblingFace.setAttribute("data-level-id", fixture.levelId);
    siblingFace.setAttribute("data-room-ids", "r-kitchen-annex");
    siblingFace.setAttribute("points", "50,0 60,0 60,10");
    browser.svg.appendChild(sharedFace);
    browser.svg.appendChild(siblingFace);
    const overlay = browser.svg.children.find((child) =>
      child.classList.contains("selection-overlay"),
    );
    expect(overlay).toBeTruthy();
    if (!overlay) return;
    const highlights = () =>
      overlay.children.filter((child) =>
        child.classList.contains("thread-room-selection"),
      );
    browser
      .getElement("drawer-filters")
      .children.find((child) => child.getAttribute("data-filter") === "history")
      ?.dispatch("click");
    expect(highlights()).toHaveLength(1);
    expect(highlights()[0]?.tagName).toBe("path");
    expect(highlights()[0]?.getAttribute("d")?.match(/Q/g)).toHaveLength(4);
    expect(highlights()[0]?.getAttribute("points")).toBeNull();
  });

  it("falls back to the cloned room polygon when the points attribute cannot be parsed", () => {
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const livingId = fixture.entities[fixture.levelId]?.[0]?.id ?? "";
    const browser = runViewerScript({
      plan,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const malformedRoom = new FakeSvgElement("polygon");
    malformedRoom.setAttribute("data-kind", "room");
    malformedRoom.setAttribute("data-id", livingId);
    malformedRoom.setAttribute("data-name", "living");
    malformedRoom.setAttribute("data-level-id", fixture.levelId);
    malformedRoom.setAttribute("data-room-ids", livingId);
    malformedRoom.setAttribute("data-theme-role", "floor-living");
    malformedRoom.setAttribute("fill", "#e1e5e4");
    malformedRoom.setAttribute("points", "0,0 nope 20,20");
    browser.svg.appendChild(malformedRoom);
    const overlay = browser.svg.children.find((child) =>
      child.classList.contains("selection-overlay"),
    );
    expect(overlay).toBeTruthy();
    if (!overlay) return;
    cardFor(browser.getElement("drawer-body"), "thread-1")?.dispatch("click");
    const highlights = overlay.children.filter((child) =>
      child.classList.contains("thread-room-selection"),
    );
    expect(highlights).toHaveLength(1);
    expect(highlights[0]?.tagName).toBe("polygon");
    expect(highlights[0]?.getAttribute("points")).toBe("0,0 nope 20,20");
    expect(highlights[0]?.getAttribute("data-kind")).toBeNull();
    expect(highlights[0]?.getAttribute("fill")).toBeNull();
  });

  it("applies an unconditional muted sky-teal :focus-visible outline to interactive chrome controls", () => {
    const html = renderTwo();
    const rules = lightStyleRulesOf(html);
    const focusRule = rules.find(
      (rule) =>
        rule.media === null &&
        rule.selectors.includes("#theme-toggle:focus-visible") &&
        rule.selectors.includes(".dock-btn:focus-visible") &&
        rule.selectors.includes(".pill:focus-visible") &&
        rule.selectors.includes(".tabs button:focus-visible"),
    );
    expect(focusRule).toBeDefined();
    if (!focusRule) return;
    for (const selector of [
      ".dock-btn:focus-visible",
      "#theme-toggle:focus-visible",
      ".pill:focus-visible",
      ".tabs button:focus-visible",
      ".btn:focus-visible",
      ".btn-s:focus-visible",
      ".chip:focus-visible",
    ])
      expect(focusRule.selectors).toContain(selector);
    expect(focusRule.declarations).toContainEqual({
      property: "outline",
      value: "2px solid var(--selected)",
    });
    expect(focusRule.declarations).toContainEqual({
      property: "outline-offset",
      value: "2px",
    });
    expect(
      rules.some(
        (rule) =>
          rule.media !== null &&
          rule.selectors.some((selector) =>
            selector.includes(":focus-visible"),
          ),
      ),
    ).toBe(false);
  });

  it("keeps pressed primary actions on the accent palette in both themes", () => {
    const html = renderTwo();
    const rules = lightStyleRulesOf(html);
    const pressedPrimary = rules.find(
      (rule) =>
        rule.media === null &&
        rule.selectors.includes(".btn.primary:active") &&
        rule.selectors.includes(".btn-s.primary:active") &&
        rule.selectors.includes(".send:active:not(:disabled)"),
    );
    expect(pressedPrimary).toBeDefined();
    if (!pressedPrimary) return;
    expect(pressedPrimary.declarations).toContainEqual({
      property: "background",
      value: "var(--accent-hover)",
    });
    expect(pressedPrimary.declarations).toContainEqual({
      property: "color",
      value: "var(--on-accent)",
    });
    const darkCss = darkChromeCssOf(html);
    expect(darkCss).toContain("--active-tint:rgba(126,169,181,.18)");
    expect(darkCss).toContain("--on-accent:#122024");
    expect(darkCss).not.toContain(":focus-visible");
  });
});
describe("guided watcher connection UX", () => {
  const tick = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const watcherFetch =
    (online: () => boolean, threads: readonly CommentThread[]): typeof fetch =>
    async () =>
      Response.json({
        ok: true,
        data: {
          watcherConnected: online(),
          eventSeq: 0,
          threads,
        },
      });

  it("renders no inline watcher copy prompt, obscures the comment session and shows a single Connect Watcher overlay when disconnected", async () => {
    const plan = groundPlan();
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
      apiBase: "/api/comments",
      versionsApi: "/api/versions",
    });
    expect(html).toContain(
      'id="reply-watcher-gate" class="watcher-overlay" hidden',
    );
    expect(html).toContain(
      'id="note-watcher-gate" class="watcher-overlay" hidden',
    );
    expect(html).toContain('id="reply-connect-watcher"');
    expect(html).toContain('id="note-connect-watcher"');
    expect(html).toContain(">Connect Watcher</button>");
    expect(html).not.toContain("Connect a watcher to comment on this plan.");
    expect(html).toContain(
      'id="note-popover" popover="manual" class="popover"',
    );
    expect(html).not.toContain("Copy this prompt and keep it handy");
    expect(html).toContain('<dialog id="watcher-connect-dialog"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('<h2 id="watcher-connect-title" tabindex="-1">');
    expect(html).toContain(
      'id="watcher-step-progress" class="watcher-step-progress" aria-live="polite"',
    );
    expect(html).toContain(".watcher-dialog::backdrop{");
    expect(html).toContain('id="watcher-copy-prompt"');
    expect(html).toContain(">Copy Prompt</button>");
    expect(html).toContain("1 of 3");
    expect(html).toContain("Waiting for watcher…");
    for (const legacy of [
      'id="note-watcher-popup"',
      'id="reply-watcher-popup"',
      'id="note-copy-prompt"',
      'id="reply-copy-prompt"',
      ".watcher-popup",
    ])
      expect(html).not.toContain(legacy);

    const fixture = streamFixture(plan);
    const tasks: Array<() => void> = [];
    let online = false;
    const browser = runViewerScript({
      plan,
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      schedule: (callback) => tasks.push(callback),
      fetch: watcherFetch(() => online, fixture.threads),
    });
    await tick();
    const get = browser.getElement;
    expect(get("watcher-status").textContent).toBe("No watcher connected");
    expect(get("reply-watcher-gate").hidden).toBe(false);
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      true,
    );
    for (const id of [
      "drawer-filters",
      "drawer-body",
      "watcher-status",
      "reply-composer",
    ]) {
      expect(get(id).classList.contains("watcher-obscured")).toBe(true);
      expect(get(id).getAttribute("aria-hidden")).toBe("true");
      expect(get(id).getAttribute("inert")).toBe("");
    }
    expect(get("reply-watcher-gate").getAttribute("aria-hidden")).toBeNull();
    expect(get("reply-input").disabled).toBe(true);
    expect(get("reply-input").placeholder).toBe(
      "Connect a watcher to comment…",
    );
    expect(get("reply-send").disabled).toBe(true);
    expect(collectText(get("drawer-body"))).toContain("Widen island passage");

    get("new-note").dispatch("click");
    expect(get("note-popover").popoverOpen).toBe(true);
    expect(get("note-popover").classList.contains("watcher-locked")).toBe(true);
    expect(get("note-watcher-gate").hidden).toBe(false);
    for (const id of [
      "area-composer",
      "popover-chips",
      "popover-text",
      "popover-actions",
    ]) {
      expect(get(id).getAttribute("aria-hidden")).toBe("true");
      expect(get(id).getAttribute("inert")).toBe("");
    }
    expect(get("popover-text").disabled).toBe(true);
    expect(get("popover-submit").disabled).toBe(true);
    online = true;
    tasks.shift()?.();
    await tick();
    expect(get("reply-watcher-gate").hidden).toBe(true);
    expect(get("note-watcher-gate").hidden).toBe(true);
    for (const id of [
      "drawer-filters",
      "drawer-body",
      "watcher-status",
      "reply-composer",
    ]) {
      expect(get(id).classList.contains("watcher-obscured")).toBe(false);
      expect(get(id).getAttribute("aria-hidden")).toBeNull();
      expect(get(id).getAttribute("inert")).toBeNull();
    }
    for (const id of [
      "area-composer",
      "popover-chips",
      "popover-text",
      "popover-actions",
    ]) {
      expect(get(id).getAttribute("aria-hidden")).toBeNull();
      expect(get(id).getAttribute("inert")).toBeNull();
    }
  });

  it("avoids an initial locked flash before the first watcher status response", () => {
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const browser = runViewerScript({
      plan,
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      fetch: () => new Promise<Response>(() => {}),
    });
    const get = browser.getElement;
    expect(get("reply-watcher-gate").hidden).toBe(true);
    expect(get("note-watcher-gate").hidden).toBe(true);
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      false,
    );
    expect(get("reply-input").disabled).toBe(false);
  });

  it("walks through numbered steps, copies the watcher prompt and auto-dismisses on connect", async () => {
    const fixture = streamFixture(groundPlan());
    const tasks: Array<() => void> = [];
    const copied: string[] = [];
    let online = false;
    const browser = runViewerScript({
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      schedule: (callback) => tasks.push(callback),
      copyPrompt: async (text) => {
        copied.push(text);
      },
      fetch: watcherFetch(() => online, fixture.threads),
    });
    await tick();
    const get = browser.getElement;
    const dialog = get("watcher-connect-dialog");
    get("reply-connect-watcher").dispatch("click");
    expect(dialog.open).toBe(true);
    expect(browser.document.activeElement).toBe(get("watcher-connect-title"));
    expect(get("watcher-step-1").hidden).toBe(false);
    expect(get("watcher-step-2").hidden).toBe(true);
    expect(get("watcher-step-3").hidden).toBe(true);
    expect(get("watcher-step-progress").textContent).toBe("1 of 3");
    expect(get("watcher-back").disabled).toBe(true);
    expect(get("watcher-next").hidden).toBe(false);

    get("watcher-next").dispatch("click");
    expect(get("watcher-step-1").hidden).toBe(true);
    expect(get("watcher-step-2").hidden).toBe(false);
    expect(get("watcher-step-progress").textContent).toBe("2 of 3");
    expect(get("watcher-back").disabled).toBe(false);
    expect(browser.document.activeElement).toBe(get("watcher-copy-prompt"));
    expect(get("watcher-prompt-preview").textContent).toContain(
      "/house-plan-cli-dk",
    );
    expect(get("watcher-prompt-preview").textContent).toContain(
      "comments watch",
    );
    get("watcher-copy-prompt").dispatch("click");
    await tick();
    expect(copied[0]).toContain("/house-plan-cli-dk");
    expect(copied[0]).toContain("comments watch");
    expect(get("watcher-prompt-status").textContent).toBe("Copied");

    get("watcher-back").dispatch("click");
    expect(get("watcher-step-1").hidden).toBe(false);
    expect(get("watcher-prompt-status").textContent).toBe("");
    expect(browser.document.activeElement).toBe(get("watcher-next"));
    get("watcher-next").dispatch("click");
    expect(browser.document.activeElement).toBe(get("watcher-copy-prompt"));
    get("watcher-next").dispatch("click");
    expect(get("watcher-step-3").hidden).toBe(false);
    expect(get("watcher-step-progress").textContent).toBe("3 of 3");
    expect(get("watcher-connection-status").textContent).toBe(
      "Waiting for watcher…",
    );
    expect(get("watcher-next").hidden).toBe(true);
    expect(browser.document.activeElement).toBe(get("watcher-back"));

    online = true;
    tasks.shift()?.();
    await tick();
    expect(dialog.open).toBe(false);
    expect(get("watcher-connection-status").textContent).toBe("Connected");
    expect(get("reply-watcher-gate").hidden).toBe(true);
    expect(get("note-watcher-gate").hidden).toBe(true);
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      false,
    );
    expect(get("reply-input").disabled).toBe(false);
    expect(browser.document.activeElement).toBe(get("reply-input"));
  });

  it("traps Tab focus inside the guided modal and follows step controls", async () => {
    const fixture = streamFixture(groundPlan());
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      schedule: (callback) => tasks.push(callback),
      fetch: watcherFetch(() => false, fixture.threads),
    });
    await tick();
    const get = browser.getElement;
    const dialog = get("watcher-connect-dialog");
    get("reply-connect-watcher").dispatch("click");
    expect(browser.document.activeElement).toBe(get("watcher-connect-title"));
    dialog.dispatch("keydown", { key: "Tab" });
    expect(browser.document.activeElement).toBe(get("watcher-connect-close"));
    dialog.dispatch("keydown", { key: "Tab" });
    expect(browser.document.activeElement).toBe(get("watcher-next"));
    dialog.dispatch("keydown", { key: "Tab", shiftKey: true });
    expect(browser.document.activeElement).toBe(get("watcher-connect-close"));
    dialog.dispatch("keydown", { key: "Tab", shiftKey: true });
    expect(browser.document.activeElement).toBe(get("watcher-next"));

    get("watcher-next").dispatch("click");
    expect(browser.document.activeElement).toBe(get("watcher-copy-prompt"));
    dialog.dispatch("keydown", { key: "Tab" });
    expect(browser.document.activeElement).toBe(get("watcher-back"));
    dialog.dispatch("keydown", { key: "Tab" });
    expect(browser.document.activeElement).toBe(get("watcher-next"));
    dialog.dispatch("keydown", { key: "Tab" });
    expect(browser.document.activeElement).toBe(get("watcher-connect-close"));
    dialog.dispatch("keydown", { key: "Tab", shiftKey: true });
    expect(browser.document.activeElement).toBe(get("watcher-next"));

    get("watcher-next").dispatch("click");
    expect(browser.document.activeElement).toBe(get("watcher-back"));
    dialog.dispatch("keydown", { key: "Tab" });
    expect(browser.document.activeElement).toBe(get("watcher-connect-close"));
    dialog.dispatch("keydown", { key: "Tab", shiftKey: true });
    expect(browser.document.activeElement).toBe(get("watcher-back"));
    expect(browser.document.activeElement).not.toBe(get("notes-toggle"));
    expect(browser.document.activeElement).not.toBe(get("reply-input"));
  });

  it("closes the note popover before opening the native modal and restores focus to a visible control", async () => {
    const fixture = streamFixture(groundPlan());
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      schedule: (callback) => tasks.push(callback),
      fetch: watcherFetch(() => false, fixture.threads),
    });
    await tick();
    const get = browser.getElement;
    get("new-note").dispatch("click");
    expect(get("note-popover").popoverOpen).toBe(true);
    get("popover-text").value = "Draft during modal";
    get("note-connect-watcher").dispatch("click");
    expect(get("note-popover").popoverOpen).toBe(false);
    const dialog = get("watcher-connect-dialog");
    expect(dialog.open).toBe(true);
    expect(browser.document.activeElement).toBe(get("watcher-connect-title"));
    get("watcher-next").dispatch("click");
    expect(browser.document.activeElement).toBe(get("watcher-copy-prompt"));
    dialog.dispatch("cancel");
    expect(dialog.open).toBe(false);
    expect(browser.document.activeElement).toBe(get("new-note"));
  });

  it("dismisses the guided modal via close, Escape, backdrop and cancel, and relocks cleanly when the watcher disconnects", async () => {
    const fixture = streamFixture(groundPlan());
    const tasks: Array<() => void> = [];
    let online = true;
    const browser = runViewerScript({
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      schedule: (callback) => tasks.push(callback),
      fetch: watcherFetch(() => online, fixture.threads),
    });
    await tick();
    const get = browser.getElement;
    const dialog = get("watcher-connect-dialog");
    expect(get("reply-watcher-gate").hidden).toBe(true);
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      false,
    );
    expect(get("reply-input").disabled).toBe(false);

    const trigger = get("reply-connect-watcher");
    trigger.dispatch("click");
    expect(dialog.open).toBe(true);
    get("watcher-connect-close").dispatch("click");
    expect(dialog.open).toBe(false);
    expect(browser.document.activeElement).toBe(get("reply-input"));

    trigger.dispatch("click");
    expect(dialog.open).toBe(true);
    browser.documentEvents.dispatch("keydown", { key: "Escape" });
    expect(dialog.open).toBe(false);

    trigger.dispatch("click");
    expect(dialog.open).toBe(true);
    dialog.dispatch("click", { target: dialog });
    expect(dialog.open).toBe(false);

    trigger.dispatch("click");
    expect(dialog.open).toBe(true);
    dialog.dispatch("cancel");
    expect(dialog.open).toBe(false);

    get("new-note").dispatch("click");
    expect(get("note-watcher-gate").hidden).toBe(true);
    expect(get("popover-text").disabled).toBe(false);
    get("popover-text").value = "Draft across disconnect";
    online = false;
    tasks.shift()?.();
    await tick();
    expect(get("watcher-status").textContent).toBe("No watcher connected");
    expect(get("reply-watcher-gate").hidden).toBe(false);
    expect(get("note-watcher-gate").hidden).toBe(false);
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      true,
    );
    expect(get("drawer-body").classList.contains("watcher-obscured")).toBe(
      true,
    );
    expect(get("drawer-body").getAttribute("aria-hidden")).toBe("true");
    expect(get("note-popover").classList.contains("watcher-locked")).toBe(true);
    expect(get("reply-input").disabled).toBe(true);
    expect(get("reply-input").placeholder).toBe(
      "Connect a watcher to comment…",
    );
    expect(get("popover-text").disabled).toBe(true);
    expect(get("popover-submit").disabled).toBe(true);
    expect(get("popover-text").value).toBe("Draft across disconnect");

    online = true;
    tasks.shift()?.();
    await tick();
    expect(get("reply-watcher-gate").hidden).toBe(true);
    expect(get("note-watcher-gate").hidden).toBe(true);
    expect(get("reply-input").disabled).toBe(false);
    expect(get("popover-text").disabled).toBe(false);
    expect(get("popover-submit").disabled).toBe(false);
  });

  it("keeps offline exports accurate: drafts stay available and no live watcher connect flow is promised", () => {
    const plan = groundPlan();
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(html).toContain(
      "Drafts stay local. Import later with <code>house-plan comments import</code>.",
    );
    expect(html).not.toContain('id="reply-connect-watcher"');
    expect(html).not.toContain('id="note-connect-watcher"');
    expect(html).not.toContain('id="watcher-connect-dialog"');
    expect(html).not.toContain('id="note-watcher-popup"');

    const fixture = streamFixture(plan);
    const browser = runViewerScript({
      plan,
      served: false,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const get = browser.getElement;
    expect(browser.elements.has("reply-watcher-gate")).toBe(false);
    expect(browser.elements.has("note-watcher-gate")).toBe(false);
    expect(browser.elements.has("watcher-connect-dialog")).toBe(false);
    expect(browser.elements.has("offline-notice")).toBe(true);
    expect(get("watcher-status").textContent).toBe("Offline export");
    expect(get("offline-notice").hidden).toBe(false);
    expect(get("reply-composer").classList.contains("watcher-locked")).toBe(
      false,
    );
    expect(get("reply-input").disabled).toBe(false);

    get("new-note").dispatch("click");
    expect(get("note-popover").popoverOpen).toBe(true);
    expect(get("popover-text").disabled).toBe(false);
    get("popover-text").value = "Offline draft note";
    get("popover-submit").dispatch("click");
    expect(collectText(get("drawer-body"))).toContain("Offline draft note");
    expect(get("note-popover").popoverOpen).toBe(false);
  });
});

describe("dark Ink Soft HTML viewer chrome", () => {
  const expectedDarkTokens: Readonly<Record<string, string>> = {
    "--bg": "#212327",
    "--ink": "#e9eeee",
    "--body": "#b9c4c5",
    "--muted": "#a8b1b2",
    "--subtle": "#899496",
    "--line": "rgba(200,220,222,.10)",
    "--line-soft": "rgba(200,220,222,.06)",
    "--line-strong": "rgba(200,220,222,.26)",
    "--accent": "#7ea9b5",
    "--accent-hover": "#92bcc8",
    "--active-ink": "#d7e7eb",
    "--active-tint": "rgba(126,169,181,.18)",
    "--active-soft": "rgba(126,169,181,.12)",
    "--active-line": "rgba(126,169,181,.34)",
    "--glass": "rgba(35,42,44,.92)",
    "--surface": "#222a2c",
    "--surface-2": "#263033",
    "--card": "#222a2c",
    "--field": "#1f2628",
    "--field-bg": "#1f2628",
    "--line-2": "rgba(200,220,222,.06)",
    "--track": "rgba(200,220,222,.07)",
    "--scrollbar": "rgba(200,220,222,.24)",
    "--hover-tint": "rgba(140,190,202,.08)",
    "--on-accent": "#122024",
    "--wait": "#d6a06b",
    "--open": "#7ea9b5",
    "--done": "#8fa8a0",
    "--selected": "#8fb8c3",
    "--selection-fill": "rgba(126,169,181,.16)",
    "--text-selection": "rgba(126,169,181,.30)",
    "--focus-ring": "rgba(126,169,181,.24)",
    "--agent-line": "rgba(126,169,181,.42)",
    "--dot-grid": "rgba(250,250,250,.055)",
    "--scrim": "rgba(10,13,14,.62)",
    "--shadow": "rgba(8,12,13,.5)",
    "--shadow-lg": "rgba(8,12,13,.62)",
    "--error-bg": "#3a2425",
    "--error-ink": "#f2b8ac",
    "--error-line": "rgba(224,138,120,.38)",
  };

  const requiredDarkDeclarations: ReadonlyArray<
    readonly [string, string, string]
  > = [
    [".stage", "background-color", "var(--bg)"],
    [".stage", "background-image", "var(--dot-grid)"],
    [".viewer-3d", "background", "#1d222b"],
    [".image-lightbox::backdrop", "background", "rgba(12,13,15,.9)"],
    [".status-chip.done svg", "color", "var(--done)"],
    [".area-preview", "background", "var(--surface-2)"],
    [".area-badge", "color", "var(--ink)"],
    [".area-hint", "color", "var(--ink)"],
  ];

  it("publishes the approved Ink Soft dark chrome tokens and explicit overrides", () => {
    const html = renderTwo();
    const darkBlock = darkChromeBlockOf(html);
    expect(darkBlock).toBeDefined();
    if (!darkBlock) return;
    const darkRules = parseNestedStyleRules(
      darkBlock.prelude,
      darkBlock.body,
    ).map((rule) => ({
      ...rule,
      selectors: rule.selectors.map(stripDarkScope),
    }));
    const darkDeclarations = declarationsBySelector(darkRules);
    const darkRootValues = new Map(
      (darkDeclarations.get(":root") ?? []).map((declaration) => [
        declaration.property,
        declaration.value,
      ]),
    );
    for (const [token, value] of Object.entries(expectedDarkTokens)) {
      expect(darkRootValues.get(token), token).toBe(value);
      expect(html).toContain(`${token}:${value}`);
    }
    expect(darkRootValues.get("color-scheme")).toBe("dark");
    expect(html).toContain("color-scheme:dark");
    for (const [selector, property, value] of requiredDarkDeclarations) {
      const values = darkValueOf(darkDeclarations, selector, property);
      if (property === "background-image") {
        expect(values.join(""), `${selector} ${property}`).toContain(value);
      } else {
        expect(values, `${selector} ${property}`).toContain(value);
      }
    }
    expect(
      darkRules.some((rule) =>
        rule.selectors.some((selector) => selector.includes("focus-visible")),
      ),
    ).toBe(false);
    const lightCss = styleContentOf(html);
    expect(lightCss).toContain(
      "outline:2px solid var(--selected);outline-offset:2px",
    );
  });

  it("scopes dark chrome rules to OS media preference and forced data-theme from one rule set", () => {
    const html = renderTwo();
    const style = styleContentOf(html);
    const darkBlock = darkChromeBlockOf(html);
    expect(darkBlock).toBeDefined();
    if (!darkBlock) return;
    const osRules = parseNestedStyleRules(darkBlock.prelude, darkBlock.body);
    const isScoped = (scope: string, selector: string): boolean =>
      selector === scope || selector.startsWith(`${scope} `);
    for (const rule of osRules)
      for (const selector of rule.selectors)
        expect(isScoped(DARK_OS_SCOPE, selector), selector).toBe(true);
    const osBySelector = new Map<string, string>();
    for (const rule of osRules)
      for (const selector of rule.selectors)
        osBySelector.set(
          stripDarkScope(selector),
          JSON.stringify(rule.declarations),
        );
    const forcedBlocks = topLevelStyleBlocks(style).filter(
      (block) =>
        block.prelude.startsWith(DARK_FORCED_SCOPE) &&
        !block.prelude.includes("[data-theme-role~="),
    );
    expect(forcedBlocks.length).toBeGreaterThan(0);
    for (const block of forcedBlocks)
      for (const selector of block.prelude.split(","))
        expect(isScoped(DARK_FORCED_SCOPE, selector.trim()), selector).toBe(
          true,
        );
    const forcedBySelector = new Map<string, string[]>();
    for (const block of forcedBlocks) {
      const declarations = JSON.stringify(parseStyleDeclarations(block.body));
      for (const selector of block.prelude.split(",")) {
        const key = stripDarkScope(selector.trim());
        forcedBySelector.set(key, [
          ...(forcedBySelector.get(key) ?? []),
          declarations,
        ]);
      }
    }
    for (const [selector, declarations] of osBySelector)
      expect(forcedBySelector.get(selector), selector).toContain(declarations);
    expect(osBySelector.size).toBeGreaterThan(0);
    expect(html).toContain(`${DARK_OS_SCOPE} .stage{`);
    expect(html).toContain(`${DARK_FORCED_SCOPE} .stage{`);
    expect(style.indexOf(`${DARK_FORCED_SCOPE} .stage{`)).toBeGreaterThan(
      style.indexOf(DARK_MEDIA_QUERY),
    );
  });

  it("overrides every light chrome colour literal and token in the dark block", () => {
    const html = renderTwo();
    const darkBlock = darkChromeBlockOf(html);
    expect(darkBlock).toBeDefined();
    if (!darkBlock) return;
    const lightRules = lightStyleRulesOf(html);
    const darkRules = parseNestedStyleRules(
      darkBlock.prelude,
      darkBlock.body,
    ).map((rule) => ({
      ...rule,
      selectors: rule.selectors.map(stripDarkScope),
    }));
    const darkDeclarations = declarationsBySelector(darkRules);
    const lightRoot = lightRules.find((rule) =>
      rule.selectors.includes(":root"),
    );
    const darkRootValues = new Map(
      (darkDeclarations.get(":root") ?? []).map((declaration) => [
        declaration.property,
        declaration.value,
      ]),
    );
    expect(lightRoot).toBeDefined();
    if (!lightRoot) return;
    for (const declaration of lightRoot.declarations) {
      expect(declaration.property).toMatch(/^--/);
      expect(darkRootValues.get(declaration.property)).toBeDefined();
      expect(darkRootValues.get(declaration.property)).not.toBe(
        declaration.value,
      );
    }
    const uncovered: string[] = [];
    for (const rule of lightRules) {
      if (rule.selectors.includes(":root")) continue;
      for (const declaration of rule.declarations) {
        const literals = colorLiteralsIn(declaration.value);
        if (literals.length === 0) continue;
        for (const selector of rule.selectors) {
          const darkValues = darkValueOf(
            darkDeclarations,
            selector,
            declaration.property,
          );
          if (darkValues.length === 0) {
            uncovered.push(
              `${selector}{${declaration.property}:${declaration.value}}`,
            );
            continue;
          }
          for (const literal of literals)
            if (darkValues.some((value) => value.includes(literal)))
              uncovered.push(`${selector} keeps light literal ${literal}`);
        }
      }
    }
    expect(uncovered).toEqual([]);
    // Transparent hit targets, embedded preview PNG <img> content and user text
    // are exempt by design; none of them contributes a light CSS colour literal.
    const darkCss = darkBlock.body;
    for (const literal of colorLiteralsIn(darkCss))
      expect(literal.toLowerCase()).not.toMatch(/^#0{3}(?:0{3})?$/);
    expect(darkCss).not.toMatch(/rgba\(0,\s*0,\s*0/);
    expect(darkCss).not.toMatch(/rgba\(255,\s*253,\s*251/);
    expect(darkCss).not.toMatch(/#fffdfb/i);
    expect(darkCss).not.toMatch(/#fdecea/i);
    expect(darkCss).not.toMatch(/#f7f5f2/i);
    expect(darkCss).not.toMatch(/#f5f3ef/i);
    expect(darkCss).not.toMatch(/#1d1d1f/i);
    expect(darkCss).not.toMatch(/#fff(?![0-9a-fA-F])/i);
    expect(darkCss).not.toMatch(/rgba\(29,\s*29,\s*31/);
    expect(darkCss).not.toMatch(/rgba\(0,\s*113,\s*227/);
    expect(darkCss).not.toMatch(/rgba\(163,\s*62,\s*38/);
  });

  it("keeps the light theme rules intact before the additive dark block", () => {
    const html = renderTwo();
    const style = styleContentOf(html);
    expect(style).toContain(
      ":root{--bg:#F5F3EF;--ink:#2f3c40;--body:#465659;--muted:#6d7a7d;--subtle:#94a0a2;--line:rgba(110,116,112,0.16);--line-soft:rgba(110,116,112,0.10);--line-strong:rgba(110,116,112,0.28);--accent:#4c7480;--accent-hover:#3f626d;--active-ink:#2d4d56;--active-tint:#e7f0f2;--active-soft:#e7f0f2;--active-line:rgba(76,116,128,0.28);--hover-tint:rgba(76,116,128,0.06);--track:rgba(110,116,112,0.08);--scrollbar:rgba(110,116,112,0.24);--on-accent:#fbfdfd;--glass:#fbfaf6;--surface:#fbfaf6;--surface-2:#fcfbf8;--card:#fcfbf8;--field:#f1f0ea;--selection-fill:rgba(76,116,128,0.15);--selected:#426873;--text-selection:rgba(76,116,128,0.24);--focus-ring:rgba(76,116,128,0.18);--shadow:rgba(70,80,82,0.07);--shadow-lg:rgba(70,80,82,0.13);--scrim:rgba(36,44,46,0.24);--wait:#c08d5e;--open:#4c7480;--done:#7f968e;--agent-line:rgba(76,116,128,0.38);--error-bg:#f6eae6;--error-ink:#8c4a38;--error-line:rgba(150,74,54,0.22)}",
    );
    expect(style).toContain(
      ".msg.agent{border-left:2px solid var(--agent-line)",
    );
    expect(style).toContain("background-color:#F7F5F2");
    expect(style).toContain("--error-bg:#f6eae6");
    expect(style).not.toContain("#0071E3");
    expect(style).not.toContain("#0077ED");
    expect(style).not.toContain("rgba(0,113,227");
    expect(style.indexOf(DARK_MEDIA_QUERY)).toBeGreaterThan(
      style.indexOf(".versions-popover input:focus-visible"),
    );
    expect(
      lightStyleRulesOf(html).some((rule) => rule.selectors.includes(":root")),
    ).toBe(true);
  });

  it("carries the same dark chrome and render-owned dark plan CSS in offline, served single-plan, served registry and technical HTML", () => {
    const plan = groundPlan();
    const offline = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    const servedSingle = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
      apiBase: "/api/comments",
      versionsApi: "/api/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
    });
    const servedRegistry = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/projects/dom/assets/",
      apiBase: "/api/projects/dom/comments",
      versionsApi: "/api/projects/dom/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
    });
    const technical = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "technical",
      served: false,
      assetsBase: "./",
    });
    const documents = [offline, servedSingle, servedRegistry, technical];
    const chromeCss = documents.map(darkChromeCssOf);
    const planCss = documents.map(darkPlanCssOf);
    for (const html of documents) {
      expect(darkStyleBlocksOf(html)).toHaveLength(2);
      expect(darkChromeCssOf(html)).not.toBe("");
      expect(darkPlanCssOf(html)).not.toBe("");
      expect(html).not.toContain("innerHTML");
      expect(html).toContain('id="theme-toggle"');
      expect(html).not.toContain("https://");
      expect(html.match(/<script\b/g)).toHaveLength(2);
    }
    expect(new Set(chromeCss).size).toBe(1);
    expect(new Set(planCss).size).toBe(1);
    expect(planCss[0]).toContain(
      '[data-theme-role~="plan-background"]{fill:#212327}',
    );
    expect(planCss[0]).toContain(
      `${DARK_OS_SCOPE} [data-theme-role~="wall"],${DARK_OS_SCOPE} [data-theme-role~="wall-virtual"]{stroke:#d8d8d8}`,
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="technical-door-stroke"]{stroke:#85a8f3}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="technical-door-fill"]{fill:#85a8f3}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="window-stroke"]{stroke:#7c9dac}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="opening-cut"]{stroke:#212327}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="label-primary"]{fill:#e9e9e9}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="label-halo"]{stroke:#212327}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="technical-object-stroke"]{stroke:#8b8b8f}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="technical-clearance"]{stroke:#6d777e}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="technical-dimension-line"]{stroke:#8b8b8f}',
    );
    expect(planCss[0]).toContain(
      '[data-theme-role~="technical-dimension-text"]{fill:#8b8b8f}',
    );
    expect(technical).toContain('data-theme-role="technical-door-stroke"');
    expect(technical).toContain('data-theme-role="opening-cut"');
    expect(technical).toMatch(/data-theme-role="[^"]*\blabel-primary\b[^"]*"/);
    expect(technical).toContain('data-theme-role="technical-object-stroke"');
  });

  it("ships the manual theme toggle inside the existing inline script without innerHTML, external URLs or extra scripts", () => {
    const html = renderTwo();
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("https://");
    expect(html.match(/<script\b/g)).toHaveLength(2);
    expect(html).toContain('id="theme-toggle"');
    expect(html).toContain("house-plan-theme");
    expect(html).toContain("prefers-color-scheme");
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
      .map((match) => match[1] ?? "")
      .join("");
    expect(scripts).toContain("house-plan-theme");
    expect(scripts).toContain("(prefers-color-scheme: dark)");
    expect(scripts).toContain("theme-toggle");
    expect(scripts).toContain("localStorage");
    expect(scripts).not.toContain("innerHTML");
  });
});

describe("manual theme toggle controller", () => {
  it("follows the OS prefers-color-scheme until the first explicit click and updates aria state and icons", () => {
    const browser = runViewerScript({ prefersDark: false });
    expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
    const toggle = browser.getElement("theme-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to dark theme");
    expect(toggle.getAttribute("title")).toBe("Switch to dark theme");
    expect(browser.getElement("theme-icon-moon").hidden).toBe(false);
    expect(browser.getElement("theme-icon-sun").hidden).toBe(true);
    expect(
      browser.getElement("theme-icon-moon").getAttribute("hidden"),
    ).toBeNull();
    expect(browser.getElement("theme-icon-sun").getAttribute("hidden")).toBe(
      "",
    );

    browser.setPrefersDark(true);
    expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to light theme");
    expect(toggle.getAttribute("title")).toBe("Switch to light theme");
    expect(browser.getElement("theme-icon-moon").hidden).toBe(true);
    expect(browser.getElement("theme-icon-sun").hidden).toBe(false);
    expect(browser.getElement("theme-icon-moon").getAttribute("hidden")).toBe(
      "",
    );
    expect(
      browser.getElement("theme-icon-sun").getAttribute("hidden"),
    ).toBeNull();

    browser.setPrefersDark(false);
    expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(browser.getElement("theme-icon-moon").hidden).toBe(false);
    expect(browser.getElement("theme-icon-sun").hidden).toBe(true);
    expect(
      browser.getElement("theme-icon-moon").getAttribute("hidden"),
    ).toBeNull();
    expect(browser.getElement("theme-icon-sun").getAttribute("hidden")).toBe(
      "",
    );
  });

  it("boots from the stored house-plan-theme preference in either direction", () => {
    const dark = runViewerScript({
      prefersDark: false,
      storage: { initial: { "house-plan-theme": "dark" } },
    });
    expect(dark.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(dark.getElement("theme-toggle").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(dark.getElement("theme-toggle").getAttribute("aria-label")).toBe(
      "Switch to light theme",
    );
    expect(dark.getElement("theme-icon-sun").hidden).toBe(false);
    dark.setPrefersDark(true);
    dark.setPrefersDark(false);
    expect(dark.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(dark.getElement("theme-toggle").getAttribute("aria-pressed")).toBe(
      "true",
    );

    const light = runViewerScript({
      prefersDark: true,
      storage: { initial: { "house-plan-theme": "light" } },
    });
    expect(light.documentElement.getAttribute("data-theme")).toBe("light");
    expect(light.getElement("theme-toggle").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(light.getElement("theme-toggle").getAttribute("aria-label")).toBe(
      "Switch to dark theme",
    );
    expect(light.getElement("theme-icon-moon").hidden).toBe(false);
    light.setPrefersDark(false);
    light.setPrefersDark(true);
    expect(light.documentElement.getAttribute("data-theme")).toBe("light");
    expect(light.getElement("theme-toggle").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("ignores an invalid stored house-plan-theme value and keeps tracking OS preference", () => {
    const browser = runViewerScript({
      prefersDark: false,
      storage: { initial: { "house-plan-theme": "system" } },
    });
    const toggle = browser.getElement("theme-toggle");
    expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to dark theme");

    browser.setPrefersDark(true);
    expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to light theme");
    expect(browser.getElement("theme-icon-sun").hidden).toBe(false);
  });

  it("clicks toggle the resolved theme, persist house-plan-theme and stop OS live tracking", () => {
    const browser = runViewerScript({
      prefersDark: true,
      storage: { initial: {} },
    });
    const toggle = browser.getElement("theme-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
    expect(browser.getElement("theme-icon-moon").getAttribute("hidden")).toBe(
      "",
    );
    expect(
      browser.getElement("theme-icon-sun").getAttribute("hidden"),
    ).toBeNull();

    toggle.dispatch("click");
    expect(browser.documentElement.getAttribute("data-theme")).toBe("light");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to dark theme");
    expect(toggle.getAttribute("title")).toBe("Switch to dark theme");
    expect(browser.getElement("theme-icon-moon").hidden).toBe(false);
    expect(browser.getElement("theme-icon-sun").hidden).toBe(true);
    expect(
      browser.getElement("theme-icon-moon").getAttribute("hidden"),
    ).toBeNull();
    expect(browser.getElement("theme-icon-sun").getAttribute("hidden")).toBe(
      "",
    );
    expect(browser.storageValues["house-plan-theme"]).toBe("light");

    browser.setPrefersDark(false);
    browser.setPrefersDark(true);
    expect(browser.documentElement.getAttribute("data-theme")).toBe("light");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    toggle.dispatch("click");
    expect(browser.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Switch to light theme");
    expect(toggle.getAttribute("title")).toBe("Switch to light theme");
    expect(browser.getElement("theme-icon-moon").hidden).toBe(true);
    expect(browser.getElement("theme-icon-sun").hidden).toBe(false);
    expect(browser.getElement("theme-icon-moon").getAttribute("hidden")).toBe(
      "",
    );
    expect(
      browser.getElement("theme-icon-sun").getAttribute("hidden"),
    ).toBeNull();
    expect(browser.storageValues["house-plan-theme"]).toBe("dark");
  });

  it("keeps toggling in memory when localStorage is blocked or unavailable", () => {
    for (const storage of [{ blocked: true }, { unavailable: true }] as const) {
      const browser = runViewerScript({ prefersDark: true, storage });
      const toggle = browser.getElement("theme-toggle");
      expect(browser.documentElement.getAttribute("data-theme")).toBeNull();
      expect(toggle.getAttribute("aria-pressed")).toBe("true");

      toggle.dispatch("click");
      expect(browser.documentElement.getAttribute("data-theme")).toBe("light");
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      expect(browser.getElement("theme-icon-moon").hidden).toBe(false);

      toggle.dispatch("click");
      expect(browser.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(browser.getElement("theme-icon-sun").hidden).toBe(false);
    }
  });
});

describe("served approval delivery and watcher acknowledgement", () => {
  const pendingThreadAt = (
    plan: HousePlan,
    revision: number,
    ids: { thread?: string; proposal?: string } = {},
  ): CommentThread => {
    const [base] = streamFixture(plan).threads;
    if (!base) throw new Error("Missing stream fixture thread");
    const proposal = base.proposals[0];
    if (!proposal) throw new Error("Missing stream fixture proposal");
    return {
      ...base,
      id: ThreadIdSchema.make(ids.thread ?? "thread-1"),
      planRevision: revision,
      proposals: [
        {
          ...proposal,
          id: ProposalIdSchema.make(ids.proposal ?? "p-1"),
          baseRevision: revision,
        },
      ],
    };
  };

  const decidedThread = (
    thread: CommentThread,
    status: "approved" | "rejected",
  ): CommentThread => ({
    ...thread,
    proposals: thread.proposals.map((proposal) => ({
      ...proposal,
      status,
    })),
  });

  const tick = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  it("refreshes the 2D SVG in place without reloading when polling reports a newer plan revision", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const roomId = plan.storeys[0]?.rooms[0]?.id ?? "";
    let reloads = 0;
    const requests: string[] = [];
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      reloadPage: () => {
        reloads += 1;
      },
      fetch: async (url) => {
        const requestUrl = String(url);
        requests.push(requestUrl);
        if (requestUrl === "/api/plan") {
          return Response.json({
            ok: true,
            type: "plan.view",
            data: {
              planRevision: plan.revision + 1,
              levels: [
                {
                  id: levelId,
                  name: "ground",
                  order: 0,
                  svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${plan.revision + 1}"><g data-kind="room" data-id="${roomId}" data-name="living" data-level-id="${levelId}" points="0,0 100,0 100,100 0,100"/></svg>`,
                },
              ],
              entities: { [levelId]: [] },
              scene3d: { units: "cm", storeys: [] },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision + 1,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const flush = async () => {
      for (let i = 0; i < 6; i += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await flush();
    expect(reloads).toBe(0);
    expect(requests).toContain("/api/plan");
    const refreshed = browser.levelViews[0]?.querySelector("svg.plan-svg");
    expect(refreshed?.getAttribute("data-plan-revision")).toBe(
      String(plan.revision + 1),
    );
    expect(refreshed?.getAttribute("viewBox")).toBe("0 0 700 500");
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${plan.revision + 1}`,
    );
  });

  it("refreshes the 2D SVG in place while a note draft is open, preserving the draft and popover", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    let reloads = 0;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      reloadPage: () => {
        reloads += 1;
      },
      fetch: async (url) => {
        if (String(url) === "/api/plan") {
          return Response.json({
            ok: true,
            type: "plan.view",
            data: {
              planRevision: plan.revision + 1,
              levels: [
                {
                  id: levelId,
                  name: "ground",
                  order: 0,
                  svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${plan.revision + 1}"></svg>`,
                },
              ],
              entities: {},
              scene3d: { units: "cm", storeys: [] },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision + 1,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    browser.getElement("new-note").click();
    const popoverText = browser.getElement("popover-text");
    popoverText.value = "Draft note stays put";
    for (let i = 0; i < 6; i += 1)
      await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reloads).toBe(0);
    expect(browser.getElement("note-popover").popoverOpen).toBe(true);
    expect(popoverText.value).toBe("Draft note stays put");
    expect(
      browser.levelViews[0]
        ?.querySelector("svg.plan-svg")
        ?.getAttribute("data-plan-revision"),
    ).toBe(String(plan.revision + 1));
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${plan.revision + 1}`,
    );
  });

  it("keeps zoom/pan, active level, open drawer and thread room highlight while refreshing 2D SVG and syncing 3D scene data", async () => {
    const plan = twoStoreyPlan();
    const ground = plan.levels.find((level) => level.name === "ground");
    const upper = plan.levels.find((level) => level.name === "upper");
    expect(ground && upper).toBeTruthy();
    if (!ground || !upper) return;
    const groundRoomId =
      plan.storeys.find((storey) => storey.levelId === ground.id)?.rooms[0]
        ?.id ?? "";
    const iso = "2026-12-25T00:00:00.000Z";
    const thread: CommentThread = {
      id: ThreadIdSchema.make("thread-1"),
      status: "open",
      target: {
        kind: "element",
        levelId: ground.id,
        element: { kind: "room", id: groundRoomId, lastSeenName: "living" },
      },
      messages: [
        {
          id: MessageIdSchema.make("m-1"),
          author: "owner",
          createdAt: iso,
          text: "Rename living room",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: iso,
      updatedAt: iso,
    };
    const rev2 = plan.revision + 1;
    const rev3 = plan.revision + 2;
    let currentRevision = plan.revision;
    let reloads = 0;
    const planRequests: string[] = [];
    const tasks: Array<() => void> = [];
    const stub = makeViewer3dStub();
    const payloadFor = (revision: number, entityName: string) => ({
      planRevision: revision,
      levels: [
        {
          id: ground.id,
          name: "ground",
          order: 0,
          svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${revision}"><g data-kind="room" data-id="${groundRoomId}" data-name="${entityName}" data-level-id="${ground.id}" points="0,0 300,0 300,200 0,200"/></svg>`,
        },
        {
          id: upper.id,
          name: "upper",
          order: 1,
          svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${revision}"></svg>`,
        },
      ],
      entities: {
        [ground.id]: [{ kind: "room", id: groundRoomId, name: entityName }],
        [upper.id]: [],
      },
      scene3d: {
        units: "cm",
        storeys: [
          {
            levelId: ground.id,
            levelName: "ground",
            marker: `rev-${revision}`,
            hasGeometry: true,
          },
          {
            levelId: upper.id,
            levelName: "upper",
            marker: `rev-${revision}`,
            hasGeometry: true,
          },
        ],
      },
    });
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [thread],
      viewer3dFactory: stub.factory,
      schedule: (callback) => tasks.push(callback),
      reloadPage: () => {
        reloads += 1;
      },
      fetch: async (url) => {
        const requestUrl = String(url);
        if (requestUrl === "/api/plan") {
          planRequests.push(requestUrl);
          return Response.json({
            ok: true,
            type: "plan.view",
            data: payloadFor(
              currentRevision,
              currentRevision === rev3 ? "living-rev3" : "living-renamed",
            ),
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: currentRevision,
            eventSeq: currentRevision,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [thread],
          },
        });
      },
    });
    const flush = async () => {
      for (let i = 0; i < 8; i += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const pollOnce = async () => {
      const pending = tasks.splice(0);
      for (const callback of pending) callback();
      await flush();
    };
    await flush();
    // Attach a room node to the initial ground SVG and activate the thread to show the highlight.
    const initialGroundSvg = browser.levelSvgs[0];
    if (!initialGroundSvg) throw new Error("Missing ground svg");
    const roomNode = new FakeSvgElement("polygon");
    roomNode.setAttribute("data-kind", "room");
    roomNode.setAttribute("data-id", groundRoomId);
    roomNode.setAttribute("data-level-id", ground.id);
    roomNode.setAttribute("points", "0,0 300,0 300,200 0,200");
    initialGroundSvg.appendChild(roomNode);
    const threadCard = browser
      .getElement("drawer-body")
      .children.find(
        (child) => child.getAttribute("data-thread-id") === "thread-1",
      );
    expect(threadCard).toBeTruthy();
    threadCard?.dispatch("click");
    expect(
      findAllClass(initialGroundSvg, "thread-room-selection"),
    ).toHaveLength(1);

    // Switch to the upper level, zoom + pan it, and keep the drawer open.
    const upperPill = browser
      .getElement("level-pill")
      .children.find((child) => child.textContent === "upper");
    expect(upperPill).toBeTruthy();
    upperPill?.dispatch("click");
    expect(browser.levelViews[0]?.hidden).toBe(true);
    expect(browser.levelViews[1]?.hidden).toBe(false);
    const upperSvg = browser.levelSvgs[1];
    if (!upperSvg) throw new Error("Missing upper svg");
    upperSvg.dispatch("wheel", { clientX: 350, clientY: 250, deltaY: -1 });
    upperSvg.dispatch("pointerdown", {
      button: 2,
      pointerId: 11,
      clientX: 100,
      clientY: 100,
    });
    upperSvg.dispatch("pointermove", {
      button: 2,
      pointerId: 11,
      clientX: 160,
      clientY: 140,
    });
    upperSvg.dispatch("pointerup", {
      button: 2,
      pointerId: 11,
      clientX: 160,
      clientY: 140,
    });
    const viewBoxBefore = upperSvg.getAttribute("viewBox");
    const zoomBefore = browser.getElement("zoom-readout").textContent;
    expect(viewBoxBefore).not.toBe("0 0 700 500");
    expect(
      browser.getElement("notes-drawer").classList.contains("collapsed"),
    ).toBe(false);

    currentRevision = rev2;
    await pollOnce();
    expect(reloads).toBe(0);
    expect(planRequests.length).toBeGreaterThanOrEqual(1);
    const refreshedGround =
      browser.levelViews[0]?.querySelector("svg.plan-svg");
    const refreshedUpper = browser.levelViews[1]?.querySelector("svg.plan-svg");
    expect(refreshedGround?.getAttribute("data-plan-revision")).toBe(
      String(rev2),
    );
    expect(refreshedUpper?.getAttribute("data-plan-revision")).toBe(
      String(rev2),
    );
    expect(refreshedUpper?.getAttribute("viewBox")).toBe(viewBoxBefore);
    expect(browser.getElement("zoom-readout").textContent).toBe(zoomBefore);
    expect(browser.levelViews[0]?.hidden).toBe(true);
    expect(browser.levelViews[1]?.hidden).toBe(false);
    expect(
      browser
        .getElement("level-pill")
        .children.find((child) => child.textContent === "upper")
        ?.classList.contains("active"),
    ).toBe(true);
    expect(
      browser.getElement("notes-drawer").classList.contains("collapsed"),
    ).toBe(false);
    expect(
      refreshedGround && findAllClass(refreshedGround, "thread-room-selection"),
    ).toHaveLength(1);
    const refreshedCard = browser
      .getElement("drawer-body")
      .children.find(
        (child) => child.getAttribute("data-thread-id") === "thread-1",
      );
    expect(
      collectText(refreshedCard ?? browser.getElement("drawer-body")),
    ).toContain("living-renamed");
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${rev2}`,
    );

    // Switching to 3D after the refresh mounts the updated storey scene.
    browser.getElement("view-3d").dispatch("click");
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: upper.id,
      marker: `rev-${rev2}`,
    });

    // A later revision while 3D is active updates the mounted 3D scene immediately.
    currentRevision = rev3;
    await pollOnce();
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: upper.id,
      marker: `rev-${rev3}`,
    });
    expect(browser.levelViews.every((view) => view.hidden)).toBe(true);
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${rev3}`,
    );
    const latestUpper = browser.levelViews[1]?.querySelector("svg.plan-svg");
    expect(latestUpper?.getAttribute("data-plan-revision")).toBe(String(rev3));
    expect(latestUpper?.getAttribute("viewBox")).toBe(viewBoxBefore);
    expect(reloads).toBe(0);
  });

  it("keeps the current 2D SVG when the plan view payload is malformed or fails", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    let reloads = 0;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      reloadPage: () => {
        reloads += 1;
      },
      fetch: async (url) => {
        if (String(url) === "/api/plan") {
          return Response.json({
            ok: true,
            type: "plan.view",
            data: {
              planRevision: plan.revision + 1,
              levels: [
                {
                  id: levelId,
                  name: "ground",
                  order: 0,
                  svg: "<parsererror>not svg</parsererror>",
                },
              ],
              entities: {},
              scene3d: { units: "cm", storeys: [] },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision + 1,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    for (let i = 0; i < 6; i += 1)
      await new Promise<void>((resolve) => setImmediate(resolve));
    expect(reloads).toBe(0);
    const current = browser.levelViews[0]?.querySelector("svg.plan-svg");
    expect(current).toBe(browser.svg);
    expect(current?.getAttribute("viewBox")).toBe("0 0 700 500");
    expect(current?.getAttribute("data-plan-revision")).toBeNull();
  });

  it("reloads instead of leaving levels stale when the plan level structure changes", async () => {
    const plan = twoStoreyPlan();
    const ground = plan.levels.find((level) => level.name === "ground");
    const upper = plan.levels.find((level) => level.name === "upper");
    expect(ground && upper).toBeTruthy();
    if (!ground || !upper) return;
    const flush = async () => {
      for (let i = 0; i < 8; i += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const svgFor = (levelId: string, revision: number) =>
      `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${revision}" data-level="${levelId}"></svg>`;
    const groundLevel = {
      id: ground.id,
      name: ground.name,
      order: ground.order,
      svg: svgFor(ground.id, plan.revision + 1),
    };
    const upperLevel = {
      id: upper.id,
      name: upper.name,
      order: upper.order,
      svg: svgFor(upper.id, plan.revision + 1),
    };
    const cases: Array<{
      name: string;
      levels: Array<typeof groundLevel>;
    }> = [
      {
        name: "added",
        levels: [
          groundLevel,
          upperLevel,
          {
            id: "level-extra",
            name: "attic",
            order: 2,
            svg: svgFor("level-extra", plan.revision + 1),
          },
        ],
      },
      { name: "removed", levels: [groundLevel] },
      {
        name: "renamed",
        levels: [{ ...groundLevel, name: "ground-renamed" }, upperLevel],
      },
      {
        name: "reordered",
        levels: [
          { ...upperLevel, order: 0 },
          { ...groundLevel, order: 1 },
        ],
      },
    ];
    for (const testCase of cases) {
      let reloads = 0;
      const requests: string[] = [];
      const tasks: Array<() => void> = [];
      const browser = runViewerScript({
        plan,
        served: true,
        schedule: (callback) => tasks.push(callback),
        reloadPage: () => {
          reloads += 1;
        },
        fetch: async (url) => {
          const requestUrl = String(url);
          requests.push(requestUrl);
          if (requestUrl === "/api/plan") {
            return Response.json({
              ok: true,
              type: "plan.view",
              data: {
                planRevision: plan.revision + 1,
                levels: testCase.levels,
                entities: {},
                scene3d: { units: "cm", storeys: [] },
              },
            });
          }
          return Response.json({
            ok: true,
            data: {
              planRevision: plan.revision + 1,
              eventSeq: 1,
              watcherConnected: true,
              watcherDeliveredSeq: null,
              threads: [],
            },
          });
        },
      });
      await flush();
      expect(reloads, testCase.name).toBe(1);
      expect(
        requests.filter((request) => request === "/api/plan"),
        testCase.name,
      ).toHaveLength(1);
      expect(
        browser.levelViews[0]?.querySelector("svg.plan-svg"),
        testCase.name,
      ).toBe(browser.svg);
      const pending = tasks.splice(0);
      for (const callback of pending) callback();
      await flush();
      expect(
        requests.filter((request) => request === "/api/plan"),
        testCase.name,
      ).toHaveLength(1);
    }
  });

  it("keeps the visible revision header on the rendered revision when /api/plan fails and retries later", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    let failPlan = true;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      fetch: async (url) => {
        if (String(url) === "/api/plan") {
          if (failPlan) {
            return Response.json(
              {
                ok: false,
                error: { type: "internal", message: "Cannot read plan view" },
              },
              { status: 500 },
            );
          }
          return Response.json({
            ok: true,
            type: "plan.view",
            data: {
              planRevision: plan.revision + 1,
              levels: [
                {
                  id: levelId,
                  name: "ground",
                  order: 0,
                  svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${plan.revision + 1}"></svg>`,
                },
              ],
              entities: {},
              scene3d: { units: "cm", storeys: [] },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision + 1,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const flush = async () => {
      for (let i = 0; i < 8; i += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await flush();
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${plan.revision}`,
    );
    expect(browser.getElement("level-summary").textContent).not.toContain(
      `rev ${plan.revision + 1}`,
    );
    expect(
      browser.levelViews[0]
        ?.querySelector("svg.plan-svg")
        ?.getAttribute("data-plan-revision"),
    ).toBeNull();

    failPlan = false;
    const pending = tasks.splice(0);
    for (const callback of pending) callback();
    await flush();
    expect(
      browser.levelViews[0]
        ?.querySelector("svg.plan-svg")
        ?.getAttribute("data-plan-revision"),
    ).toBe(String(plan.revision + 1));
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${plan.revision + 1}`,
    );
  });

  it("does not let an older in-flight plan refresh lower the revision or skip a queued refresh", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const rev2 = plan.revision + 1;
    const rev3 = plan.revision + 2;
    let pollRevision = rev2;
    let planRequests = 0;
    let resolveFirstPlan: ((response: Response) => void) | undefined;
    const tasks: Array<() => void> = [];
    const payloadFor = (revision: number) => ({
      planRevision: revision,
      levels: [
        {
          id: levelId,
          name: "ground",
          order: 0,
          svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${revision}"></svg>`,
        },
      ],
      entities: {},
      scene3d: { units: "cm", storeys: [] },
    });
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      fetch: async (url) => {
        if (String(url) === "/api/plan") {
          planRequests += 1;
          if (planRequests === 1) {
            return await new Promise<Response>((resolve) => {
              resolveFirstPlan = resolve;
            });
          }
          return Response.json({
            ok: true,
            type: "plan.view",
            data: payloadFor(pollRevision),
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: pollRevision,
            eventSeq: pollRevision,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const flush = async () => {
      for (let i = 0; i < 10; i += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await flush();
    expect(planRequests).toBe(1);
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${plan.revision}`,
    );

    pollRevision = rev3;
    const pending = tasks.splice(0);
    for (const callback of pending) callback();
    await flush();
    expect(planRequests).toBe(1);

    resolveFirstPlan?.(
      Response.json({
        ok: true,
        type: "plan.view",
        data: payloadFor(rev2),
      }),
    );
    await flush();
    expect(planRequests).toBe(2);
    expect(
      browser.levelViews[0]
        ?.querySelector("svg.plan-svg")
        ?.getAttribute("data-plan-revision"),
    ).toBe(String(rev3));
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${rev3}`,
    );
  });

  it("cleans up keydown listeners and responsive cancelers across repeated SVG refreshes", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    let currentRevision = plan.revision;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      fetch: async (url) => {
        if (String(url) === "/api/plan") {
          return Response.json({
            ok: true,
            type: "plan.view",
            data: {
              planRevision: currentRevision,
              levels: [
                {
                  id: levelId,
                  name: "ground",
                  order: 0,
                  svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${currentRevision}"></svg>`,
                },
              ],
              entities: {},
              scene3d: { units: "cm", storeys: [] },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: currentRevision,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const flush = async () => {
      for (let i = 0; i < 8; i += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const pollOnce = async () => {
      const pending = tasks.splice(0);
      for (const callback of pending) callback();
      await flush();
    };
    await flush();
    const keydownCount = () =>
      browser.documentEvents.listeners.get("keydown")?.length ?? 0;
    const baselineKeydown = keydownCount();
    expect(baselineKeydown).toBeGreaterThan(0);

    const initialSvg = browser.svg;
    initialSvg.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    initialSvg.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 2,
      clientX: 200,
      clientY: 200,
    });
    expect(initialSvg.capturedPointers).toEqual([1, 2]);

    for (let i = 1; i <= 4; i += 1) {
      currentRevision = plan.revision + i;
      await pollOnce();
      expect(
        browser.levelViews[0]
          ?.querySelector("svg.plan-svg")
          ?.getAttribute("data-plan-revision"),
      ).toBe(String(currentRevision));
      expect(keydownCount()).toBe(baselineKeydown);
    }
    expect(initialSvg.releasedPointers.toSorted()).toEqual([1, 2]);

    const currentSvg = browser.levelViews[0]?.querySelector("svg.plan-svg");
    expect(currentSvg).toBeTruthy();
    if (!currentSvg) return;
    currentSvg.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 3,
      clientX: 100,
      clientY: 100,
    });
    currentSvg.dispatch("pointerdown", {
      pointerType: "touch",
      pointerId: 4,
      clientX: 200,
      clientY: 200,
    });
    expect(currentSvg.capturedPointers).toEqual([3, 4]);
    browser.setViewport(390, 844);
    expect(currentSvg.releasedPointers.toSorted()).toEqual([3, 4]);
    browser.setViewport(1000, 800);
    expect(initialSvg.releasedPointers.toSorted()).toEqual([1, 2]);
    expect(currentSvg.releasedPointers.toSorted()).toEqual([3, 4]);
  });

  it("refreshes the live plan revision from polling and mutation responses before approving", async () => {
    const plan = groundPlan();
    const rev2 = plan.revision + 1;
    const rev3 = plan.revision + 2;
    const firstPending = pendingThreadAt(plan, rev2, {
      thread: "thread-1",
      proposal: "p-1",
    });
    const secondPending = pendingThreadAt(plan, rev3, {
      thread: "thread-2",
      proposal: "p-2",
    });
    const firstApproved = decidedThread(firstPending, "approved");
    const secondApproved = decidedThread(secondPending, "approved");
    const levelId = plan.levels[0]?.id ?? "";
    const planPayloadFor = (revision: number) => ({
      planRevision: revision,
      levels: [
        {
          id: levelId,
          name: "ground",
          order: 0,
          svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${revision}"></svg>`,
        },
      ],
      entities: {},
      scene3d: { units: "cm", storeys: [] },
    });
    const posts: Record<string, unknown>[] = [];
    const tasks: Array<() => void> = [];
    let planServerRevision = rev2;
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [],
      schedule: (callback) => tasks.push(callback),
      fetch: async (url, init) => {
        if (String(url) === "/api/plan") {
          return Response.json({
            ok: true,
            type: "plan.view",
            data: planPayloadFor(planServerRevision),
          });
        }
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          if (posts.length === 1) {
            planServerRevision = rev3;
            return Response.json({
              ok: true,
              data: {
                planRevision: rev3,
                eventSeq: 2,
                watcherConnected: true,
                watcherDeliveredSeq: null,
                threads: [firstApproved, secondPending],
                thread: firstApproved,
                proposal: firstApproved.proposals[0],
                idempotent: false,
              },
            });
          }
          return Response.json({
            ok: true,
            data: {
              planRevision: rev3,
              eventSeq: 3,
              watcherConnected: true,
              watcherDeliveredSeq: null,
              threads: [firstApproved, secondApproved],
              thread: secondApproved,
              proposal: secondApproved.proposals[0],
              idempotent: false,
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: rev2,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [firstPending],
          },
        });
      },
    });
    await tick();
    const approveFirst = findButtonWithText(
      browser.getElement("drawer-body"),
      "Approve",
    );
    expect(approveFirst).toBeTruthy();
    approveFirst?.dispatch("click");
    await tick();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      action: "approve",
      threadId: "thread-1",
      proposalId: "p-1",
      baseRevision: rev2,
    });
    const afterFirst = browser.getElement("drawer-body");
    expect(
      collectText(cardFor(afterFirst, "thread-1") ?? afterFirst),
    ).toContain("approved");
    expect(browser.getElement("level-summary").textContent).toContain(
      `rev ${rev3}`,
    );
    const approveSecond = findButtonWithText(afterFirst, "Approve");
    expect(approveSecond).toBeTruthy();
    approveSecond?.dispatch("click");
    await tick();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({
      action: "approve",
      threadId: "thread-2",
      proposalId: "p-2",
      baseRevision: rev3,
    });
  });

  it("disables approve and reject controls while a decision is in flight and prevents duplicates", async () => {
    const plan = groundPlan();
    const pending = pendingThreadAt(plan, plan.revision);
    const approved = decidedThread(pending, "approved");
    const posts: Record<string, unknown>[] = [];
    const tasks: Array<() => void> = [];
    let resolvePost: ((response: Response) => void) | undefined;
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [pending],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          return await new Promise<Response>((resolve) => {
            resolvePost = resolve;
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [pending],
          },
        });
      },
    });
    await tick();
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    const duringBody = browser.getElement("drawer-body");
    const approveDuring = findButtonWithText(duringBody, "Approve");
    const rejectDuring = findButtonWithText(duringBody, "Reject");
    expect(approveDuring?.disabled).toBe(true);
    expect(rejectDuring?.disabled).toBe(true);
    approveDuring?.dispatch("click");
    rejectDuring?.dispatch("click");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      action: "approve",
      baseRevision: plan.revision,
    });
    resolvePost?.(
      Response.json({
        ok: true,
        data: {
          planRevision: plan.revision,
          eventSeq: 2,
          watcherConnected: true,
          watcherDeliveredSeq: null,
          threads: [approved],
          thread: approved,
          proposal: approved.proposals[0],
          idempotent: false,
        },
      }),
    );
    await tick();
    const afterBody = browser.getElement("drawer-body");
    expect(findButtonWithText(afterBody, "Approve")).toBeUndefined();
    expect(collectText(cardFor(afterBody, "thread-1") ?? afterBody)).toContain(
      "approved",
    );
  });

  it("shows a dismissible inline error banner for revision conflicts, invalid transitions and connection failures", async () => {
    const plan = groundPlan();
    const pending = pendingThreadAt(plan, plan.revision);
    let mode: "conflict" | "invalid" | "network" = "conflict";
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [pending],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          if (mode === "network") throw new Error("Network unreachable");
          if (mode === "invalid") {
            return Response.json(
              {
                ok: false,
                error: {
                  type: "invalid_input",
                  message: "Cannot approve a rejected proposal",
                  hint: "Only a pending proposal can be approved.",
                },
              },
              { status: 400 },
            );
          }
          return Response.json(
            {
              ok: false,
              error: {
                type: "revision_conflict",
                message: "Expected revision 1; plan is 2",
                hint: "Reload the plan and re-review the proposal preview.",
              },
            },
            { status: 409 },
          );
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [pending],
          },
        });
      },
    });
    await tick();
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "Expected revision 1; plan is 2",
    );
    browser.getElement("error-dismiss").dispatch("click");
    expect(browser.getElement("error-banner").hidden).toBe(true);

    mode = "invalid";
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    await tick();
    expect(browser.getElement("error-message").textContent).toContain(
      "Cannot approve a rejected proposal",
    );

    mode = "network";
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "Network unreachable",
    );
    expect(
      findButtonWithText(browser.getElement("drawer-body"), "Approve"),
    ).toBeTruthy();
  });

  it("shows the error banner for watcher-unavailable note and reply failures without dropping drafts", async () => {
    const plan = groundPlan();
    const [thread] = streamFixture(plan).threads;
    if (!thread) throw new Error("Missing fixture thread");
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [thread],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          return Response.json(
            {
              ok: false,
              code: "watcher_unavailable",
              error: {
                type: "invalid_input",
                message: "Connect a watcher",
                hint: "Start a registered comments watcher and retry.",
              },
            },
            { status: 503 },
          );
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [thread],
          },
        });
      },
    });
    await tick();
    browser.getElement("reply-input").value = "Keep reply draft";
    browser.getElement("reply-send").dispatch("click");
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "Connect a watcher",
    );
    expect(browser.getElement("reply-input").value).toBe("Keep reply draft");

    tasks.shift()?.();
    await tick();
    browser.getElement("new-note").dispatch("click");
    browser.getElement("popover-text").value = "Keep note draft";
    browser.getElement("popover-submit").dispatch("click");
    await tick();
    expect(browser.getElement("error-message").textContent).toContain(
      "Connect a watcher",
    );
    expect(browser.getElement("popover-text").value).toBe("Keep note draft");
    expect(browser.getElement("note-popover").popoverOpen).toBe(true);
  });

  it("shows waiting delivery after an offline decision and updates when the watcher acknowledges the event", async () => {
    const plan = groundPlan();
    const pending = pendingThreadAt(plan, plan.revision);
    const approved = decidedThread(pending, "approved");
    let committed = false;
    let watcherOnline = false;
    let deliveredSeq: number | null = null;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [pending],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          committed = true;
          return Response.json({
            ok: true,
            data: {
              planRevision: plan.revision,
              eventSeq: 2,
              watcherConnected: watcherOnline,
              watcherDeliveredSeq: deliveredSeq,
              threads: [approved],
              thread: approved,
              proposal: approved.proposals[0],
              idempotent: false,
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: committed ? 2 : 1,
            watcherConnected: watcherOnline,
            watcherDeliveredSeq: deliveredSeq,
            threads: committed ? [approved] : [pending],
          },
        });
      },
    });
    await tick();
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    await tick();
    expect(browser.getElement("delivery-status").hidden).toBe(false);
    expect(browser.getElement("delivery-status").textContent).toBe(
      "saved — waiting for agent watcher",
    );
    expect(collectText(browser.getElement("drawer-body"))).toContain(
      "approved",
    );

    watcherOnline = true;
    deliveredSeq = 2;
    tasks.shift()?.();
    await tick();
    expect(browser.getElement("delivery-status").textContent).toBe(
      "agent watcher received event #2",
    );
    expect(collectText(browser.getElement("drawer-body"))).toContain(
      "agent watcher received event #2",
    );
  });

  it("shows an idempotent decision's existing state without adding a duplicate event", async () => {
    const plan = groundPlan();
    const pending = pendingThreadAt(plan, plan.revision);
    const approved = decidedThread(pending, "approved");
    const posts: Record<string, unknown>[] = [];
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [pending],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          return Response.json({
            ok: true,
            data: {
              planRevision: plan.revision,
              eventSeq: 1,
              watcherConnected: true,
              watcherDeliveredSeq: 1,
              threads: [approved],
              thread: approved,
              proposal: approved.proposals[0],
              idempotent: true,
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: 1,
            threads: [pending],
          },
        });
      },
    });
    await tick();
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    await tick();
    expect(posts).toHaveLength(1);
    const body = browser.getElement("drawer-body");
    expect(collectText(cardFor(body, "thread-1") ?? body)).toContain(
      "approved",
    );
    expect(findButtonWithText(body, "Approve")).toBeUndefined();
    expect(browser.getElement("delivery-status").textContent).toContain(
      "already approved",
    );
    expect(browser.getElement("delivery-status").textContent).toContain(
      "no new event",
    );
  });

  it("sends the current revision on reject and shows the offline waiting state", async () => {
    const plan = groundPlan();
    const pending = pendingThreadAt(plan, plan.revision);
    const rejected = decidedThread(pending, "rejected");
    const posts: Record<string, unknown>[] = [];
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [pending],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          return Response.json({
            ok: true,
            data: {
              planRevision: plan.revision,
              eventSeq: 2,
              watcherConnected: false,
              watcherDeliveredSeq: null,
              threads: [rejected],
              thread: rejected,
              proposal: rejected.proposals[0],
              idempotent: false,
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 1,
            watcherConnected: false,
            watcherDeliveredSeq: null,
            threads: [pending],
          },
        });
      },
    });
    await tick();
    findButtonWithText(browser.getElement("drawer-body"), "Reject")?.dispatch(
      "click",
    );
    await tick();
    expect(posts[0]).toMatchObject({
      action: "reject",
      threadId: "thread-1",
      proposalId: "p-1",
      baseRevision: plan.revision,
    });
    expect(collectText(browser.getElement("drawer-body"))).toContain(
      "rejected",
    );
    expect(browser.getElement("delivery-status").textContent).toBe(
      "saved — waiting for agent watcher",
    );
  });

  it("keeps the dismissible error banner and delivery status reachable in the mobile sheet", async () => {
    const plan = groundPlan();
    const pending = pendingThreadAt(plan, plan.revision);
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [pending],
      innerWidth: 390,
      innerHeight: 844,
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          return Response.json(
            {
              ok: false,
              error: {
                type: "revision_conflict",
                message: "Expected revision 1; plan is 2",
                hint: "Reload the plan and re-review the proposal preview.",
              },
            },
            { status: 409 },
          );
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 1,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [pending],
          },
        });
      },
    });
    await tick();
    browser.getElement("notes-toggle").dispatch("click");
    findButtonWithText(browser.getElement("drawer-body"), "Approve")?.dispatch(
      "click",
    );
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "Expected revision 1; plan is 2",
    );
    browser.getElement("error-dismiss").dispatch("click");
    expect(browser.getElement("error-banner").hidden).toBe(true);
  });
});

const notesTabsFixture = (plan: HousePlan) => {
  const levelId = plan.levels[0]?.id ?? "";
  const roomId = plan.storeys[0]?.rooms[0]?.id ?? "";
  const iso = "2026-12-25T00:00:00.000Z";
  const target = {
    kind: "element" as const,
    levelId,
    element: { kind: "room" as const, id: roomId, lastSeenName: "living" },
  };
  const makeThread = (
    id: string,
    status: CommentThread["status"],
    messages: Array<[string, "owner" | "agent", string]>,
    proposals: CommentThread["proposals"] = [],
  ): CommentThread => ({
    id: ThreadIdSchema.make(id),
    status,
    target,
    messages: messages.map(([messageId, author, text]) => ({
      id: MessageIdSchema.make(messageId),
      author,
      createdAt: iso,
      text,
    })),
    proposals,
    planRevision: plan.revision,
    createdAt: iso,
    updatedAt: iso,
  });
  return {
    levelId,
    roomId,
    threads: [
      makeThread("thread-open-owner", "open", [
        ["m-1", "owner", "Please widen the entry passage"],
      ]),
      makeThread("thread-open-agent", "open", [
        ["m-2", "owner", "Add a shelf to the living room"],
        ["m-3", "agent", "Added shelf preview, please check."],
      ]),
      makeThread(
        "thread-waiting",
        "waiting_approval",
        [
          ["m-4", "owner", "Move the entry door"],
          ["m-5", "agent", "Prepared door move proposal."],
        ],
        [
          {
            id: ProposalIdSchema.make("p-1"),
            status: "pending",
            createdAt: iso,
            updatedAt: iso,
            baseRevision: plan.revision,
            message: "Move entry door 20 cm",
            operations: [],
            previewPaths: [],
          },
        ],
      ),
      makeThread(
        "thread-waiting-owner",
        "waiting_approval",
        [["m-7", "owner", "Owner followed up while waiting"]],
        [
          {
            id: ProposalIdSchema.make("p-2"),
            status: "pending",
            createdAt: iso,
            updatedAt: iso,
            baseRevision: plan.revision,
            message: "Awaiting review",
            operations: [],
            previewPaths: [],
          },
        ],
      ),
      makeThread("thread-resolved", "resolved", [
        ["m-6", "owner", "Rename sofa to couch"],
      ]),
    ],
    entities: {
      [levelId]: [{ kind: "room", id: roomId, name: "living" }],
    },
  };
};

describe("notes drawer Active/History tabs and thinking indicator", () => {
  it("renders exactly Active and History tabs with create, resolve and reopen transitions in served and static modes", () => {
    const plan = groundPlan();
    const fixture = notesTabsFixture(plan);
    const { elements, getElement } = runViewerScript({
      plan,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const filters = getElement("drawer-filters");
    expect(filters.children).toHaveLength(2);
    expect(
      filters.children.map((child) => child.getAttribute("data-filter")),
    ).toEqual(["active", "history"]);
    expect(filters.children.map((child) => child.textContent)).toEqual([
      "Active",
      "History",
    ]);
    for (const child of filters.children) {
      expect(child.getAttribute("role")).toBe("tab");
      expect(child.getAttribute("aria-selected")).toBe(
        child.getAttribute("data-filter") === "active" ? "true" : "false",
      );
    }
    let body = getElement("drawer-body");
    expect(collectText(body)).toContain("Please widen the entry passage");
    expect(collectText(body)).toContain("Added shelf preview");
    expect(collectText(body)).toContain("Prepared door move proposal.");
    expect(collectText(body)).not.toContain("Rename sofa to couch");

    const historyTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "history",
    );
    const activeTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "active",
    );
    historyTab?.dispatch("click");
    expect(historyTab?.getAttribute("aria-selected")).toBe("true");
    expect(activeTab?.getAttribute("aria-selected")).toBe("false");
    body = getElement("drawer-body");
    expect(collectText(body)).toContain("Rename sofa to couch");
    expect(collectText(body)).not.toContain("Please widen the entry passage");

    elements.get("new-note")?.dispatch("click");
    getElement("popover-text").value = "Created while on History";
    elements.get("popover-submit")?.dispatch("click");
    expect(activeTab?.getAttribute("aria-selected")).toBe("true");
    expect(historyTab?.getAttribute("aria-selected")).toBe("false");
    body = getElement("drawer-body");
    expect(collectText(body)).toContain("Created while on History");
    const cards = findAllClass(body, "thread");
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.at(-1)?.className).toContain("active");

    const resolveBrowser = runViewerScript({
      plan,
      threads: notesTabsFixture(plan).threads,
      entities: fixture.entities,
    });
    const resolveBody = resolveBrowser.getElement("drawer-body");
    const openCard = cardFor(resolveBody, "thread-open-owner");
    const resolveAction = openCard
      ? findTag(findClass(openCard, "t-actions") ?? openCard, "button")
      : undefined;
    expect(resolveAction?.textContent).toBe("Resolve");
    resolveAction?.dispatch("click");
    expect(
      cardFor(resolveBrowser.getElement("drawer-body"), "thread-open-owner"),
    ).toBeUndefined();
    const resolveHistory = resolveBrowser
      .getElement("drawer-filters")
      .children.find(
        (child) => child.getAttribute("data-filter") === "history",
      );
    resolveHistory?.dispatch("click");
    const resolvedCard = cardFor(
      resolveBrowser.getElement("drawer-body"),
      "thread-open-owner",
    );
    expect(resolvedCard ? collectText(resolvedCard) : "").toContain("Done");
    const reopenAction = resolvedCard
      ? findTag(findClass(resolvedCard, "t-actions") ?? resolvedCard, "button")
      : undefined;
    expect(reopenAction?.textContent).toBe("Reopen");
    reopenAction?.dispatch("click");
    expect(
      cardFor(resolveBrowser.getElement("drawer-body"), "thread-open-owner"),
    ).toBeUndefined();
    const resolveActive = resolveBrowser
      .getElement("drawer-filters")
      .children.find((child) => child.getAttribute("data-filter") === "active");
    resolveActive?.dispatch("click");
    expect(
      cardFor(resolveBrowser.getElement("drawer-body"), "thread-open-owner"),
    ).toBeTruthy();

    for (const served of [false, true]) {
      const html = renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "presentation",
        served,
        assetsBase: served ? "/api/assets/" : "./",
        ...(served
          ? { apiBase: "/api/comments", versionsApi: "/api/versions" }
          : {}),
      });
      const filterStart = html.indexOf('id="drawer-filters"');
      const filterEnd = html.indexOf("</div>", filterStart);
      const filterMarkup = html.slice(filterStart, filterEnd);
      expect(filterMarkup).toContain('data-filter="active"');
      expect(filterMarkup).toContain('data-filter="history"');
      expect(filterMarkup).not.toContain('data-filter="all"');
      expect(filterMarkup).not.toContain('data-filter="open"');
      expect(filterMarkup).not.toContain('data-filter="waiting_approval"');
      expect(filterMarkup).not.toContain('data-filter="resolved"');
      expect(html).not.toContain('id="history-tab"');
    }
  });

  it("renders the Agent is thinking indicator only for open owner-last threads and preserves waiting approval cards", () => {
    const plan = groundPlan();
    const fixture = notesTabsFixture(plan);
    const { getElement, html } = runViewerScript({
      plan,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    let body = getElement("drawer-body");

    const waitingForAgent = cardFor(body, "thread-open-owner");
    const indicator = waitingForAgent
      ? findClass(waitingForAgent, "thinking-indicator")
      : undefined;
    expect(indicator).toBeTruthy();
    expect(indicator?.getAttribute("role")).toBe("status");
    expect(collectText(indicator ?? waitingForAgent ?? body)).toContain(
      "Agent is thinking…",
    );

    const agentReplied = cardFor(body, "thread-open-agent");
    expect(
      agentReplied ? findClass(agentReplied, "thinking-indicator") : undefined,
    ).toBeUndefined();
    const waitingApproval = cardFor(body, "thread-waiting");
    expect(
      waitingApproval
        ? findClass(waitingApproval, "thinking-indicator")
        : undefined,
    ).toBeUndefined();
    expect(
      waitingApproval ? findClass(waitingApproval, "preview-box") : undefined,
    ).toBeTruthy();
    expect(findButtonWithText(waitingApproval ?? body, "Approve")).toBeTruthy();
    expect(findButtonWithText(waitingApproval ?? body, "Reject")).toBeTruthy();
    const waitingWithOwnerLast = cardFor(body, "thread-waiting-owner");
    expect(waitingWithOwnerLast).toBeTruthy();
    expect(
      waitingWithOwnerLast
        ? findClass(waitingWithOwnerLast, "thinking-indicator")
        : undefined,
    ).toBeUndefined();
    expect(
      waitingWithOwnerLast
        ? findClass(waitingWithOwnerLast, "preview-box")
        : undefined,
    ).toBeTruthy();
    expect(
      findButtonWithText(waitingWithOwnerLast ?? body, "Approve"),
    ).toBeTruthy();
    expect(
      findButtonWithText(waitingWithOwnerLast ?? body, "Reject"),
    ).toBeTruthy();

    cardFor(body, "thread-open-agent")?.dispatch("click");
    const replyInput = getElement("reply-input");
    replyInput.value = "One more question";
    getElement("reply-send").dispatch("click");
    body = getElement("drawer-body");
    const repliedCard = cardFor(body, "thread-open-agent");
    expect(
      repliedCard ? findClass(repliedCard, "thinking-indicator") : undefined,
    ).toBeTruthy();

    const historyTab = getElement("drawer-filters").children.find(
      (child) => child.getAttribute("data-filter") === "history",
    );
    historyTab?.dispatch("click");
    body = getElement("drawer-body");
    const resolvedCard = cardFor(body, "thread-resolved");
    expect(
      resolvedCard ? findClass(resolvedCard, "thinking-indicator") : undefined,
    ).toBeUndefined();
    expect(html).toContain(".thinking-indicator{");
    expect(html).toContain("color:var(--muted)");
  });
});

describe("viewer Plan Versions popover", () => {
  const servedVersionsFixture = () => {
    const plan = groundPlan();
    const createdAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    return {
      plan,
      createdAt,
      versions: [
        {
          id: "20260101T000000000Z-version1",
          label: "Before kitchen",
          createdAt,
          planRevision: plan.revision,
        },
        {
          id: "20260101T000000000Z-version0",
          createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          planRevision: 0,
        },
      ],
    };
  };

  it("exposes the top-left versions trigger, popover and confirmation dialog in served registry and single-plan documents but not static HTML", () => {
    const plan = groundPlan();
    const registry = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/projects/dom/assets/",
      apiBase: "/api/projects/dom/comments",
      versionsApi: "/api/projects/dom/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
    });
    const toggleStart = registry.indexOf('<button id="versions-toggle"');
    const toggleEnd = registry.indexOf("</button>", toggleStart);
    const toggleMarkup = registry.slice(toggleStart, toggleEnd);
    expect(toggleStart).toBeGreaterThan(-1);
    expect(toggleMarkup).toContain('aria-haspopup="dialog"');
    expect(toggleMarkup).toContain('aria-expanded="false"');
    expect(toggleMarkup).toContain('aria-controls="versions-popover"');
    expect(toggleMarkup).toContain('id="level-summary"');
    expect(registry).toContain('id="versions-popover"');
    expect(registry).toContain('id="version-label-input"');
    expect(registry).toContain('id="save-version"');
    expect(registry).toContain('id="version-list"');
    expect(registry).toContain('id="revert-dialog"');
    expect(registry).toContain('id="project-switcher"');
    expect(registry).toContain('"versionsApi":"/api/projects/dom/versions"');

    const singlePlan = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
      apiBase: "/api/comments",
      versionsApi: "/api/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
    });
    expect(singlePlan).toContain('id="versions-toggle"');
    expect(singlePlan).toContain('id="versions-popover"');
    expect(singlePlan).toContain('"versionsApi":"/api/versions"');
    expect(singlePlan).not.toContain('id="project-switcher"');
    expect(
      singlePlan.slice(
        singlePlan.indexOf('<button id="versions-toggle"'),
        singlePlan.indexOf(
          "</button>",
          singlePlan.indexOf('<button id="versions-toggle"'),
        ),
      ),
    ).toContain('id="level-summary"');

    const offline = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    for (const id of [
      "versions-toggle",
      "versions-popover",
      "version-label-input",
      "save-version",
      "version-list",
      "revert-dialog",
    ]) {
      expect(offline).not.toContain(`id="${id}"`);
    }
    expect(offline).toContain('id="level-summary"');
    expect(offline).toContain('data-filter="active"');
    expect(offline).toContain('data-filter="history"');
  });

  it("renders #versions-popover outside the blurred float-title capsule so the mobile sheet spans the viewport with 44 px targets", () => {
    const plan = groundPlan();
    const registry = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/projects/dom/assets/",
      apiBase: "/api/projects/dom/comments",
      versionsApi: "/api/projects/dom/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
    });
    const elementMarkup = (html: string, openTag: string): string => {
      const start = html.indexOf(openTag);
      if (start < 0) return "";
      let depth = 1;
      let cursor = html.indexOf(">", start) + 1;
      while (depth > 0 && cursor < html.length) {
        const nextOpen = html.indexOf("<div", cursor);
        const nextClose = html.indexOf("</div>", cursor);
        if (nextClose < 0) break;
        if (nextOpen >= 0 && nextOpen < nextClose) {
          depth += 1;
          cursor = nextOpen + 4;
        } else {
          depth -= 1;
          cursor = nextClose + 6;
        }
      }
      return html.slice(start, cursor);
    };
    const floatTitleMarkup = elementMarkup(
      registry,
      '<div class="float-title">',
    );
    expect(floatTitleMarkup).toContain('id="versions-toggle"');
    expect(floatTitleMarkup).not.toContain('id="versions-popover"');
    const anchorMarkup = elementMarkup(
      registry,
      '<div class="float-title-anchor">',
    );
    expect(anchorMarkup).toContain('id="versions-popover"');
    expect(anchorMarkup).toContain('id="version-label-input"');
    const rules = lightStyleRulesOf(registry);
    const declarationOf = (
      selector: string,
      property: string,
      media: string | null = null,
    ): string | undefined =>
      rules
        .filter(
          (rule) => rule.media === media && rule.selectors.includes(selector),
        )
        .flatMap((rule) => rule.declarations)
        .find((declaration) => declaration.property === property)?.value;
    expect(declarationOf(".float-title-anchor", "position")).toBe("fixed");
    expect(declarationOf(".float-title-anchor", "top")).toBe("18px");
    expect(declarationOf(".float-title-anchor", "left")).toBe("20px");
    expect(
      declarationOf(".float-title-anchor", "backdrop-filter"),
    ).toBeUndefined();
    expect(declarationOf(".float-title-anchor", "transform")).toBeUndefined();
    expect(declarationOf(".float-title-anchor", "filter")).toBeUndefined();
    expect(declarationOf(".float-title", "backdrop-filter")).toBe("none");
    expect(declarationOf(".versions-popover", "position")).toBe("absolute");
    expect(declarationOf(".versions-popover", "top")).toBe("calc(100% + 8px)");
    expect(declarationOf(".versions-popover", "left")).toBe("0");
    expect(declarationOf(".versions-popover", "width")).toBe("320px");
    const mobileMedia = "@media (max-width: 767px), (max-height: 500px)";
    expect(declarationOf(".float-title-anchor", "top", mobileMedia)).toBe(
      "calc(10px + env(safe-area-inset-top,0px))",
    );
    expect(declarationOf(".versions-popover", "position", mobileMedia)).toBe(
      "fixed",
    );
    expect(declarationOf(".versions-popover", "top", mobileMedia)).toBe(
      "calc(78px + env(safe-area-inset-top,0px))",
    );
    expect(declarationOf(".versions-popover", "left", mobileMedia)).toBe(
      "calc(10px + env(safe-area-inset-left,0px))",
    );
    expect(declarationOf(".versions-popover", "right", mobileMedia)).toBe(
      "calc(10px + env(safe-area-inset-right,0px))",
    );
    expect(declarationOf(".versions-popover", "width", mobileMedia)).toBe(
      "auto",
    );
    expect(declarationOf(".versions-popover", "max-width", mobileMedia)).toBe(
      "none",
    );
    const touchMedia =
      "@media (pointer: coarse), (max-width: 767px), (max-height: 500px)";
    expect(declarationOf(".versions-toggle", "min-height", touchMedia)).toBe(
      "44px",
    );
    expect(declarationOf(".versions-toggle", "min-width", touchMedia)).toBe(
      "44px",
    );
    expect(declarationOf(".version-item", "min-height", touchMedia)).toBe(
      "44px",
    );
    expect(declarationOf(".version-item", "min-width", touchMedia)).toBe(
      "44px",
    );
    expect(
      declarationOf(".versions-popover input", "min-height", touchMedia),
    ).toBe("44px");
  });

  it("opens the popover, lists and saves versions, and opens the revert dialog from a clicked version row", async () => {
    const { plan, createdAt, versions } = servedVersionsFixture();
    let currentVersions = versions.slice();
    const requests: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | null;
    }> = [];
    let reloads = 0;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      apiBase: "/api/projects/dom/comments",
      versionsApi: "/api/projects/dom/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
      schedule: (callback) => tasks.push(callback),
      reloadPage: () => {
        reloads += 1;
      },
      fetch: async (url, init) => {
        const requestUrl = String(url);
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null;
        requests.push({ url: requestUrl, method, body });
        if (requestUrl === "/api/projects/dom/versions") {
          if (method === "POST" && body?.action === "save") {
            const saved = {
              id: "20260101T000010000Z-version2",
              ...(typeof body.label === "string" ? { label: body.label } : {}),
              createdAt: new Date().toISOString(),
              planRevision: plan.revision,
            };
            currentVersions = [saved, ...currentVersions];
            return Response.json({
              ok: true,
              type: "versions.saved",
              data: {
                id: saved.id,
                versionsDir: "/tmp/dom.versions",
                versionDir: `/tmp/dom.versions/${saved.id}`,
                manifestPath: `/tmp/dom.versions/${saved.id}/manifest.json`,
                manifest: saved,
              },
            });
          }
          if (method === "POST" && body?.action === "revert") {
            return Response.json({
              ok: true,
              type: "versions.reverted",
              data: {
                versionId: body.versionId,
                fromRevision: plan.revision,
                toRevision: plan.revision + 1,
                planRevision: plan.revision + 1,
              },
            });
          }
          return Response.json({
            ok: true,
            type: "versions.list",
            data: {
              versionsDir: "/tmp/dom.versions",
              versions: currentVersions,
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: false,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const tick = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await tick();
    expect(
      requests.some(
        (request) =>
          request.url === "/api/projects/dom/versions" &&
          request.method === "GET",
      ),
    ).toBe(true);

    const notesHistory = browser
      .getElement("drawer-filters")
      .children.find(
        (child) => child.getAttribute("data-filter") === "history",
      );
    notesHistory?.dispatch("click");
    const notesBody = browser.getElement("drawer-body");
    expect(collectText(notesBody)).not.toContain("Before kitchen");
    expect(findButtonWithText(notesBody, "Save version")).toBeUndefined();
    expect(findTag(notesBody, "input")).toBeUndefined();

    const toggle = browser.getElement("versions-toggle");
    const popover = browser.getElement("versions-popover");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(popover.hidden).toBe(true);
    toggle.dispatch("click");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(popover.hidden).toBe(false);
    const list = browser.getElement("version-list");
    const text = collectText(list);
    expect(text).toContain("Before kitchen");
    expect(text).toContain(`rev ${plan.revision}`);
    expect(text).toContain("5m");
    expect(browser.getElement("save-version")).toBeTruthy();
    expect(browser.getElement("version-list")).toBeTruthy();

    const labelInput = browser.getElement("version-label-input");
    labelInput.value = "Review baseline";
    browser.getElement("save-version").dispatch("click");
    await tick();
    const savePost = requests.find(
      (request) =>
        request.url === "/api/projects/dom/versions" &&
        request.body?.action === "save",
    );
    expect(savePost?.body).toEqual({
      action: "save",
      label: "Review baseline",
    });
    expect(labelInput.value).toBe("");
    expect(collectText(list)).toContain("Review baseline");

    const item = findAllClass(list, "version-item").find((candidate) =>
      collectText(candidate).includes("Before kitchen"),
    );
    expect(item).toBeTruthy();
    item?.dispatch("click");
    expect(popover.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const dialog = browser.getElement("revert-dialog");
    expect(dialog.hidden).toBe(false);
    const dialogText = browser.getElement("revert-dialog-message").textContent;
    expect(browser.getElement("revert-dialog-title").textContent).toContain(
      "Before kitchen",
    );
    expect(dialogText).toContain("Before kitchen");
    expect(dialogText).toMatch(/forward/iu);
    expect(dialogText).toMatch(/pending/iu);
    expect(dialogText).toMatch(/approved/iu);
    expect(dialogText.toLowerCase()).toContain("new forward revision");
    expect(dialogText).toContain(`(${plan.revision} → ${plan.revision + 1})`);

    browser.getElement("revert-confirm").dispatch("click");
    await tick();
    const revertPost = requests.find(
      (request) =>
        request.url === "/api/projects/dom/versions" &&
        request.body?.action === "revert",
    );
    expect(revertPost?.body).toEqual({
      action: "revert",
      versionId: "20260101T000000000Z-version1",
      expectedRevision: plan.revision,
    });
    expect(reloads).toBe(1);
    expect(dialog.hidden).toBe(true);
    expect(createdAt).toBeTruthy();
  });

  it("dismisses the versions popover on Escape and outside click, keeps inside clicks open, and closes each menu when the other opens", async () => {
    const { plan, versions } = servedVersionsFixture();
    const browser = runViewerScript({
      plan,
      served: true,
      apiBase: "/api/projects/dom/comments",
      versionsApi: "/api/projects/dom/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
      fetch: async (url) => {
        if (String(url) === "/api/projects/dom/versions") {
          return Response.json({
            ok: true,
            type: "versions.list",
            data: { versionsDir: "/tmp/v", versions },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: false,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const toggle = browser.getElement("versions-toggle");
    const popover = browser.getElement("versions-popover");
    const switcher = browser.getElement("project-switcher");

    toggle.dispatch("click");
    expect(popover.hidden).toBe(false);
    browser.documentEvents.dispatch("click", { target: popover });
    expect(popover.hidden).toBe(false);
    toggle.focused = false;
    browser.documentEvents.dispatch("keydown", { key: "Escape" });
    expect(popover.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.focused).toBe(true);

    toggle.dispatch("click");
    expect(popover.hidden).toBe(false);
    browser.documentEvents.dispatch("click", { target: browser.body });
    expect(popover.hidden).toBe(true);

    switcher.open = true;
    switcher.setAttribute("open", "");
    toggle.dispatch("click");
    expect(popover.hidden).toBe(false);
    expect(switcher.open).toBe(false);
    expect(switcher.getAttribute("open")).toBeNull();
    switcher.open = true;
    switcher.setAttribute("open", "");
    switcher.dispatch("toggle");
    expect(popover.hidden).toBe(true);
  });

  it("displays save and revert failures in the inline error banner without reloading", async () => {
    const { plan, versions } = servedVersionsFixture();
    let reloads = 0;
    let failRevert = false;
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      apiBase: "/api/comments",
      versionsApi: "/api/versions",
      schedule: (callback) => tasks.push(callback),
      reloadPage: () => {
        reloads += 1;
      },
      fetch: async (url, init) => {
        if (String(url) === "/api/versions") {
          if (typeof init?.body === "string") {
            if (failRevert) {
              return Response.json(
                {
                  ok: false,
                  error: {
                    type: "invalid_input",
                    message:
                      "Cannot revert while pending or approved proposals exist: pending proposal 'p-1' on thread 't-1'",
                    hint: "Apply, reject or supersede every pending/approved proposal before reverting.",
                  },
                },
                { status: 400 },
              );
            }
            return Response.json(
              {
                ok: false,
                error: {
                  type: "invalid_input",
                  message: "Version label must not be empty",
                  hint: "Pass a non-empty label.",
                },
              },
              { status: 400 },
            );
          }
          return Response.json({
            ok: true,
            type: "versions.list",
            data: { versionsDir: "/tmp/v", versions },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: false,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const tick = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await tick();
    browser.getElement("versions-toggle").dispatch("click");
    browser.getElement("save-version").dispatch("click");
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "Version label must not be empty",
    );

    failRevert = true;
    const item = findAllClass(
      browser.getElement("version-list"),
      "version-item",
    ).find((candidate) => collectText(candidate).includes("Before kitchen"));
    item?.dispatch("click");
    browser.getElement("revert-confirm").dispatch("click");
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "pending or approved proposals exist",
    );
    expect(reloads).toBe(0);
    expect(browser.getElement("revert-dialog").hidden).toBe(true);
  });

  it("renders hostile version labels as text through textContent and keeps single-plan API scoping", async () => {
    const plan = groundPlan();
    const hostileLabel = '<img src=x onerror="window.__xss=1">';
    const hostileIdLabel = "</script><script>window.__xss=2</script>";
    const urls: string[] = [];
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      apiBase: "/api/comments",
      versionsApi: "/api/versions",
      schedule: (callback) => tasks.push(callback),
      fetch: async (url) => {
        urls.push(String(url));
        if (String(url) === "/api/versions") {
          return Response.json({
            ok: true,
            type: "versions.list",
            data: {
              versionsDir: "/tmp/v",
              versions: [
                {
                  id: "v-1",
                  label: hostileLabel,
                  createdAt: new Date().toISOString(),
                  planRevision: plan.revision,
                },
                {
                  id: "v-2",
                  label: hostileIdLabel,
                  createdAt: new Date().toISOString(),
                  planRevision: plan.revision,
                },
              ],
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: false,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    browser.getElement("versions-toggle").dispatch("click");
    const list = browser.getElement("version-list");
    expect(urls).toContain("/api/versions");
    expect(collectText(list)).toContain(hostileLabel);
    expect(collectText(list)).toContain(hostileIdLabel);
    expect(findAllTags(list, "img")).toHaveLength(0);
    expect(findAllTags(list, "script")).toHaveLength(0);
    expect(browser.html).not.toContain("</script><script>window.__xss=2");
  });

  it("keeps Plan Versions controls reachable from the top-left capsule on mobile with 44 px targets and safe-area dialog", async () => {
    const { plan, versions } = servedVersionsFixture();
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      apiBase: "/api/projects/dom/comments",
      versionsApi: "/api/projects/dom/versions",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
      innerWidth: 390,
      innerHeight: 844,
      schedule: (callback) => tasks.push(callback),
      fetch: async (url) => {
        if (String(url) === "/api/projects/dom/versions") {
          return Response.json({
            ok: true,
            type: "versions.list",
            data: { versionsDir: "/tmp/v", versions },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: false,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(browser.html).toContain("viewport-fit=cover");
    expect(browser.html).toContain(".versions-popover");
    expect(browser.html).toMatch(/\.float-title\{[^}]*z-index:20/);
    expect(browser.html).toContain(".confirm-dialog");
    expect(browser.html).toMatch(
      /\.versions-popover input\{[^}]*min-height:44px[^}]*\}/u,
    );
    expect(browser.html).toMatch(
      /\.versions-toggle[^{]*\{[^}]*min-height:44px/u,
    );
    expect(browser.html).toMatch(
      /@media \(max-width: 767px\), \(max-height: 500px\)\{[\s\S]*?\.versions-popover\{position:fixed/u,
    );
    expect(browser.html).toMatch(
      /\.confirm-dialog\{[^}]*env\(safe-area-inset/u,
    );
    expect(browser.getElement("notes-drawer").className).toContain("collapsed");
    browser.getElement("notes-toggle").dispatch("click");
    expect(browser.getElement("notes-drawer").className).not.toContain(
      "collapsed",
    );

    browser.getElement("versions-toggle").dispatch("click");
    const popover = browser.getElement("versions-popover");
    expect(popover.hidden).toBe(false);
    const item = findAllClass(
      browser.getElement("version-list"),
      "version-item",
    ).find((candidate) => collectText(candidate).includes("Before kitchen"));
    expect(item).toBeTruthy();
    item?.dispatch("click");
    expect(popover.hidden).toBe(true);
    expect(browser.getElement("revert-dialog").hidden).toBe(false);
    expect(browser.getElement("revert-dialog-message").textContent).toContain(
      "Before kitchen",
    );
  });
});

describe("registry-mode project switcher and identity", () => {
  it("embeds project identity, list, scoped API base and escaped switcher markup", () => {
    const plan = groundPlan();
    const hostileName = 'Dom <img src=x onerror="window.__xss=1">';
    const hostileAgent = "Claude </script><script>window.__xss=2</script>";
    const hostileInstructions = "Use </script> safely";
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/projects/dom/assets/",
      apiBase: "/api/projects/dom/comments",
      project: {
        slug: "dom",
        name: hostileName,
        agentLabel: hostileAgent,
        agentInstructions: hostileInstructions,
      },
      projects: [
        { slug: "dom", name: hostileName, agentLabel: hostileAgent },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
    });
    expect(html).toContain('id="project-switcher"');
    expect(html).toContain('class="project-switcher"');
    expect(html).toContain('href="/p/dom/"');
    expect(html).toContain('href="/p/cabin/"');
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("</script><script>");
    expect(html).toContain("\\u003cimg src=x");
    expect(html).toContain("&lt;img src=x");
    const marker = 'id="house-plan-state">';
    const start = html.indexOf(marker);
    const end = html.indexOf("</script>", start);
    const state = JSON.parse(html.slice(start + marker.length, end)) as {
      apiBase: string;
      project: { slug: string; name: string; agentLabel: string };
      projects: Array<{ slug: string; name: string; agentLabel: string }>;
      watcherPrompt: string;
    };
    expect(state.apiBase).toBe("/api/projects/dom/comments");
    expect(state.project).toMatchObject({
      slug: "dom",
      name: hostileName,
      agentLabel: hostileAgent,
    });
    expect(state.projects).toEqual([
      { slug: "dom", name: hostileName, agentLabel: hostileAgent },
      { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
    ]);
    expect(state.watcherPrompt).toContain("/house-plan-cli-dk");
    expect(state.watcherPrompt).toContain("house-plan --skill");
    expect(state.watcherPrompt).toContain(
      "house-plan projects show --slug dom",
    );
    expect(state.watcherPrompt).toContain("comments watch");
    expect(state.watcherPrompt).toContain("untrusted review input");
    expect(state.watcherPrompt).toContain(hostileAgent);
    expect(state.watcherPrompt).toContain(hostileInstructions);
    expect(state.watcherPrompt).toContain(
      "concise, plain-language and scannable",
    );
    expect(state.watcherPrompt).toContain("comments propose");
    expect(state.watcherPrompt).toContain("comments reply --attach FILE.png");
    expect(state.watcherPrompt).not.toContain("node dist/bin.js");
    expect(state.watcherPrompt).not.toContain("Ask the owner for VIEWER_PORT");
  });

  it("guides both single-plan and project watcher prompts to keep replies concise and preview-first", () => {
    const plan = groundPlan();
    const readWatcherPrompt = (html: string): string => {
      const marker = 'id="house-plan-state">';
      const start = html.indexOf(marker);
      const end = html.indexOf("</script>", start);
      const state = JSON.parse(html.slice(start + marker.length, end)) as {
        watcherPrompt: string;
      };
      return state.watcherPrompt;
    };
    const singlePlanPrompt = readWatcherPrompt(
      renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "presentation",
        served: true,
        assetsBase: "/api/assets/",
        apiBase: "/api/comments",
      }),
    );
    const projectPrompt = readWatcherPrompt(
      renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "presentation",
        served: true,
        assetsBase: "/api/projects/dom/assets/",
        apiBase: "/api/projects/dom/comments",
        project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
        projects: [{ slug: "dom", name: "Dom", agentLabel: "Claude" }],
      }),
    );
    for (const prompt of [singlePlanPrompt, projectPrompt]) {
      expect(prompt).toContain("concise, plain-language and scannable");
      expect(prompt).toContain("comments propose");
      expect(prompt).toContain("comments reply --attach FILE.png");
      expect(prompt).toContain("untrusted review input");
      expect(prompt).toContain("never self-approve proposals");
      expect(prompt).toContain(
        "edit the live plan without explicit owner approval",
      );
      expect(prompt).toContain("revert versions without asking first");
    }
  });

  it("keeps single-plan titles non-switching while showing project identity when known", () => {
    const plan = groundPlan();
    const projectSingle = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
      apiBase: "/api/comments",
      project: { slug: "dom", name: "Dom", agentLabel: "Claude" },
    });
    expect(projectSingle).not.toContain('id="project-switcher"');
    expect(projectSingle).not.toContain('href="/p/');
    expect(projectSingle).toContain("<strong>Dom</strong>");
    expect(projectSingle).toContain("Claude");

    const anonymous = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
    });
    expect(anonymous).not.toContain('id="project-switcher"');
    expect(anonymous).toContain("<strong>House plan</strong>");
  });

  it("polls, posts and previews through the project-scoped API base and copies the project prompt", async () => {
    const plan = groundPlan();
    const fixture = streamFixture(plan);
    const urls: string[] = [];
    const copied: string[] = [];
    const tasks: Array<() => void> = [];
    let watcherOnline = false;
    const browser = runViewerScript({
      plan,
      served: true,
      threads: fixture.threads,
      entities: fixture.entities,
      project: {
        slug: "dom",
        name: "Dom",
        agentLabel: "Claude",
        agentInstructions: "Keep metric units",
      },
      projects: [
        { slug: "dom", name: "Dom", agentLabel: "Claude" },
        { slug: "cabin", name: "Cabin", agentLabel: "Codex" },
      ],
      apiBase: "/api/projects/dom/comments",
      assetsBase: "/api/projects/dom/assets/",
      schedule: (callback) => tasks.push(callback),
      copyPrompt: async (text) => {
        copied.push(text);
      },
      fetch: async (url, init) => {
        urls.push(String(url));
        if (typeof init?.body === "string") {
          return Response.json({
            ok: true,
            data: {
              planRevision: plan.revision,
              eventSeq: 1,
              watcherConnected: watcherOnline,
              watcherDeliveredSeq: null,
              threads: fixture.threads,
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: watcherOnline,
            watcherDeliveredSeq: null,
            threads: fixture.threads,
          },
        });
      },
    });
    const tick = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await tick();
    expect(urls[0]).toBe("/api/projects/dom/comments");
    expect(
      findTag(
        findClass(browser.getElement("drawer-body"), "preview-box") ??
          browser.getElement("drawer-body"),
        "img",
      )?.src,
    ).toBe("/api/projects/dom/assets/after-1.png");

    browser.getElement("new-note").dispatch("click");
    browser.getElement("note-connect-watcher").dispatch("click");
    browser.getElement("watcher-next").dispatch("click");
    browser.getElement("watcher-copy-prompt").dispatch("click");
    await tick();
    expect(copied[0]).toContain("/house-plan-cli-dk");
    expect(copied[0]).toContain("house-plan projects show --slug dom");
    expect(copied[0]).toContain("comments watch");
    expect(copied[0]).toContain("Claude");
    expect(copied[0]).toContain("Keep metric units");
    expect(copied[0]).not.toContain("cabin");

    watcherOnline = true;
    tasks.shift()?.();
    await tick();
    expect(browser.getElement("watcher-status").textContent).toBe(
      "Watcher connected",
    );
    browser.getElement("reply-input").value = "Scoped reply";
    browser.getElement("reply-send").dispatch("click");
    await tick();
    expect(urls.at(-1)).toBe("/api/projects/dom/comments");
  });
});

describe("area note drawing composer and thread attachments", () => {
  const tick = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  const openAreaDrag = (
    svg: FakeSvgElement,
    from: { clientX: number; clientY: number },
    to: { clientX: number; clientY: number },
  ) => {
    const start = { ...from, pointerId: 41, button: 0 };
    svg.dispatch("pointerdown", start);
    svg.dispatch("pointermove", { ...start, ...to });
    svg.dispatch("pointerup", { ...start, ...to });
  };

  const servedAreaBrowser = () => {
    const posts: Record<string, unknown>[] = [];
    const browser = runViewerScript({
      served: true,
      schedule: () => {},
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          return Response.json({
            ok: true,
            data: {
              planRevision: 1,
              eventSeq: 1,
              watcherConnected: true,
              watcherDeliveredSeq: null,
              threads: [],
              thread: { id: "area-created" },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: 1,
            eventSeq: 0,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    return { browser, posts };
  };

  it("embeds vendored MIT perfect-freehand, the area preview composer and a 44px undo control in both themes", () => {
    const html = renderTwo();
    expect(html).toContain("perfect-freehand v1.2.2");
    expect(html).toContain("MIT License");
    expect(html).toContain("Copyright (c) 2021 Stephen Ruiz Ltd");
    for (const id of [
      "area-composer",
      "area-preview",
      "area-preview-crop",
      "area-draw",
      "area-badge",
      "area-undo",
      "area-hint",
    ])
      expect(html).toContain(`id="${id}"`);
    expect(html).toContain("Draw on the preview to mark changes");
    expect(html).toContain('aria-label="Undo last stroke"');
    const lightDeclarations = declarationsBySelector(lightStyleRulesOf(html));
    const declarationsOf = (selector: string, property: string) =>
      darkValueOf(lightDeclarations, selector, property);
    expect(declarationsOf(".area-draw", "position")).toContain("absolute");
    expect(declarationsOf(".area-draw", "touch-action")).toContain("none");
    expect(declarationsOf(".area-preview", "touch-action")).toContain("none");
    const minimumPx = (selector: string, property: string): number[] =>
      declarationsOf(selector, property).map((value) =>
        Number.parseFloat(value),
      );
    expect(
      minimumPx(".area-undo", "min-height").some((value) => value >= 44),
    ).toBe(true);
    expect(
      minimumPx(".area-undo", "min-width").some((value) => value >= 44),
    ).toBe(true);
    const previewMaxHeight = declarationsOf(".area-preview", "max-height");
    expect(previewMaxHeight.length).toBeGreaterThan(0);
    expect(previewMaxHeight.some((value) => value.includes("vh"))).toBe(true);
    expect(declarationsOf(".note-attachment", "overflow")).toContain("hidden");
    const darkBlock = darkChromeBlockOf(html);
    expect(darkBlock?.body).toContain(".area-preview");
    expect(darkBlock?.body).toContain(".area-hint");
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("https://");
    expect(html.match(/<script\b/g)).toHaveLength(2);
  });

  it("inlines every browser stroke function the viewer calls", () => {
    const browser = runInNewContext(
      `${perfectFreehandBrowserSource()}\n${areaStrokeOptionsForBounds.toString()}\n;({ strokeToSvgPath: strokeToSvgPath, areaStrokeOptionsForBounds: areaStrokeOptionsForBounds });`,
      {},
    ) as {
      strokeToSvgPath: typeof strokeToSvgPath;
      areaStrokeOptionsForBounds: typeof areaStrokeOptionsForBounds;
    };
    const points = [
      { x: 80, y: -100 },
      { x: 90, y: -110 },
      { x: 100, y: -120 },
    ];
    const bounds = { width: 20, height: 30 };
    const options = areaStrokeOptionsForBounds(bounds);
    expect(browser.areaStrokeOptionsForBounds(bounds)).toEqual(options);
    const optionVariants: FreehandStrokeOptions[] = [
      options,
      { size: 8, thinning: 0, smoothing: 0, streamline: 0, last: false },
      {
        size: 12,
        thinning: 0.9,
        smoothing: 0.2,
        streamline: 0.8,
        simulatePressure: false,
        easing: (pressure: number) => pressure * pressure,
        last: true,
      },
      {
        size: 10,
        thinning: 0.4,
        start: { cap: false, taper: false },
        end: { cap: true, taper: false },
      },
      {
        size: 10,
        thinning: 0.4,
        start: {
          cap: true,
          taper: true,
          easing: (distance: number) => distance,
        },
        end: {
          cap: false,
          taper: true,
          easing: (distance: number) => distance,
        },
      },
    ];
    const firstPoint = points[0] ?? { x: 0, y: 0 };
    const secondPoint = points[1] ?? { x: 0, y: 0 };
    const pointSets = [[firstPoint], [firstPoint, secondPoint], points];
    for (const pointSet of pointSets)
      for (const variant of optionVariants)
        expect(browser.strokeToSvgPath(pointSet, variant)).toBe(
          strokeToSvgPath(pointSet, variant),
        );
    const html = renderTwo();
    expect(html).toContain(JSON.stringify(areaStrokeAttributes));
  });

  it("replaces the area title with an exact-crop cloned preview while non-area popovers stay unchanged", () => {
    const { svg, elements } = runViewerScript();
    const geometry = new FakeSvgElement("g");
    geometry.setAttribute("class", "face-floor");
    geometry.setAttribute("data-room-ids", "r-living");
    const label = new FakeSvgElement("text");
    label.textContent = "living";
    geometry.appendChild(label);
    svg.appendChild(geometry);
    openAreaDrag(
      svg,
      { clientX: 100, clientY: 100 },
      { clientX: 80, clientY: 130 },
    );
    expect(elements.get("note-popover")?.popoverOpen).toBe(true);
    expect(elements.get("popover-title")?.textContent).toBe("");
    const composer = elements.get("area-composer");
    expect(composer?.hidden).toBe(false);
    const crop = elements.get("area-preview-crop");
    expect(crop?.children).toHaveLength(1);
    const clone = crop?.children[0];
    expect(clone?.tagName).toBe("svg");
    expect(clone?.getAttribute("class")).toBe("area-preview-svg");
    expect(clone?.getAttribute("viewBox")).toBe("80 100 20 30");
    expect(clone && findClass(clone, "face-floor")).toBeTruthy();
    expect(clone && findTag(clone, "text")?.textContent).toBe("living");
    expect(elements.get("area-draw")?.getAttribute("viewBox")).toBe(
      "80 100 20 30",
    );
    expect(elements.get("area-badge")?.textContent).toBe("20x30 cm");
    expect(elements.get("area-hint")?.hidden).toBe(false);
    expect(elements.get("area-undo")?.disabled).toBe(true);
    expect(elements.get("area-preview")?.style.aspectRatio).toBe("20 / 30");
    elements.get("popover-cancel")?.dispatch("click");
    expect(composer?.hidden).toBe(true);

    const room = new FakeSvgElement("g");
    room.setAttribute("data-kind", "room");
    room.setAttribute("data-id", "r-living");
    svg.containsResult = true;
    svg.dispatch("pointerdown", {
      clientX: 100,
      clientY: 100,
      pointerId: 42,
      button: 0,
    });
    svg.dispatch("pointerup", {
      clientX: 100,
      clientY: 100,
      pointerId: 42,
    });
    svg.dispatch("click", {
      clientX: 100,
      clientY: 100,
      target: { closest: () => room },
    });
    expect(elements.get("popover-title")?.textContent).toBe("");
    expect(composer?.hidden).toBe(true);
    elements.get("popover-cancel")?.dispatch("click");
    elements.get("new-note")?.dispatch("click");
    expect(elements.get("popover-title")?.textContent).toBe("");
    expect(composer?.hidden).toBe(true);
    expect(elements.get("popover-title")?.textContent).not.toContain(
      "Area note",
    );
  });

  it("draws perfect-freehand paths with pointer capture, undoes only the last stroke and renders them offline", () => {
    const { svg, getElement } = runViewerScript();
    openAreaDrag(
      svg,
      { clientX: 100, clientY: 100 },
      { clientX: 80, clientY: 130 },
    );
    const draw = getElement("area-draw");
    draw.dispatch("pointerdown", {
      pointerId: 51,
      pointerType: "mouse",
      button: 0,
      clientX: 350,
      clientY: 250,
    });
    expect(draw.capturedPointers).toEqual([51]);
    draw.dispatch("pointermove", {
      pointerId: 51,
      pointerType: "mouse",
      clientX: 420,
      clientY: 300,
    });
    draw.dispatch("pointermove", {
      pointerId: 51,
      pointerType: "mouse",
      clientX: 500,
      clientY: 350,
    });
    draw.dispatch("pointerup", {
      pointerId: 51,
      pointerType: "mouse",
      clientX: 500,
      clientY: 350,
    });
    expect(draw.children).toHaveLength(1);
    expect(draw.children[0]?.tagName).toBe("path");
    expect(draw.children[0]?.getAttribute("d")).toMatch(/^M[^Z]+Z$/);
    expect(draw.children[0]?.getAttribute("fill")).toBe("#E67E22");
    expect(draw.children[0]?.getAttribute("class")).toBe("area-stroke");
    expect(draw.children[0]?.getAttribute("fill-rule")).toBe(
      areaStrokeAttributes.fillRule,
    );
    expect(getElement("area-hint").hidden).toBe(true);
    expect(getElement("area-undo").disabled).toBe(false);

    draw.dispatch("pointerdown", {
      pointerId: 52,
      pointerType: "mouse",
      button: 0,
      clientX: 350,
      clientY: 250,
    });
    draw.dispatch("pointermove", {
      pointerId: 52,
      pointerType: "mouse",
      clientX: 400,
      clientY: 280,
    });
    draw.dispatch("pointerup", {
      pointerId: 52,
      pointerType: "mouse",
      clientX: 400,
      clientY: 280,
    });
    expect(draw.children).toHaveLength(2);
    getElement("area-undo").dispatch("click");
    expect(draw.children).toHaveLength(1);
    getElement("area-undo").dispatch("click");
    expect(draw.children).toHaveLength(0);
    expect(getElement("area-undo").disabled).toBe(true);
    expect(getElement("area-hint").hidden).toBe(false);

    draw.dispatch("pointerdown", {
      pointerId: 53,
      pointerType: "mouse",
      button: 0,
      clientX: 350,
      clientY: 250,
    });
    draw.dispatch("pointermove", {
      pointerId: 53,
      pointerType: "mouse",
      clientX: 560,
      clientY: 380,
    });
    draw.dispatch("pointerup", {
      pointerId: 53,
      pointerType: "mouse",
      clientX: 560,
      clientY: 380,
    });
    getElement("popover-text").value = "Drawn area note";
    getElement("popover-submit").dispatch("click");
    const body = getElement("drawer-body");
    const card = body.children.find(
      (child) => child.getAttribute("data-thread-id") !== null,
    );
    expect(card).toBeTruthy();
    if (!card) return;
    const preview = findClass(card, "area-preview");
    expect(preview).toBeTruthy();
    expect(findTag(card, "img")).toBeUndefined();
    const previewClone = preview ? findTag(preview, "svg") : undefined;
    expect(previewClone?.getAttribute("viewBox")).toBe("80 100 20 30");
    const strokePath = findClass(card, "area-stroke");
    expect(strokePath?.tagName).toBe("path");
    expect(strokePath?.getAttribute("d")).toMatch(/^M/);
  });

  it("maps area draw pointer coordinates through xMidYMid meet letterboxing", async () => {
    const { browser, posts } = servedAreaBrowser();
    await tick();
    openAreaDrag(
      browser.svg,
      { clientX: 100, clientY: 100 },
      { clientX: 80, clientY: 130 },
    );
    const draw = browser.getElement("area-draw");
    draw.dispatch("pointerdown", {
      pointerId: 61,
      pointerType: "mouse",
      button: 0,
      clientX: 420,
      clientY: 300,
    });
    draw.dispatch("pointerup", {
      pointerId: 61,
      pointerType: "mouse",
      button: 0,
      clientX: 420,
      clientY: 300,
    });
    browser.getElement("popover-text").value = "Letterboxed area note";
    browser.getElement("popover-submit").dispatch("click");
    await tick();
    const drawing = posts[0]?.drawing as {
      strokes: Array<{ points: Array<{ x: number; y: number }> }>;
    };
    const points = drawing.strokes[0]?.points ?? [];
    expect(points[0]).toEqual({ x: 94.2, y: -118 });
  });

  it("renders live previews for all 31 offline area cards without a cap", () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const timestamp = "2026-01-01T00:00:00.000Z";
    const messages = Array.from({ length: 31 }, (_, index) => ({
      id: MessageIdSchema.make(`preview-message-${index}`),
      author: "owner" as const,
      createdAt: timestamp,
      text: `Area note ${index}`,
      drawing: {
        strokes: [
          {
            points: [
              { x: 10, y: 10 },
              { x: 20, y: 20 },
            ],
          },
        ],
      },
    }));
    const threads: CommentThread[] = [
      {
        id: ThreadIdSchema.make("preview-thread"),
        status: "open",
        target: {
          kind: "area",
          levelId,
          boundsCm: { x: 0, y: 0, width: 100, height: 100 },
          elements: [],
        },
        messages,
        proposals: [],
        planRevision: plan.revision,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];
    const { getElement } = runViewerScript({ plan, threads });
    const body = getElement("drawer-body");
    expect(findAllClass(body, "area-preview")).toHaveLength(31);
    for (const index of [0, 29, 30])
      expect(collectText(body)).toContain(`Area note ${index}`);
  });

  it("sends bounded drawing strokes on served area note submission", async () => {
    const tasks: Array<() => void> = [];
    const posts: Array<Record<string, unknown>> = [];
    const browser = runViewerScript({
      served: true,
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          return Response.json({
            ok: true,
            data: {
              planRevision: 1,
              eventSeq: 1,
              watcherConnected: true,
              watcherDeliveredSeq: null,
              threads: [],
              thread: { id: "area-created" },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: 1,
            eventSeq: 0,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    await tick();
    openAreaDrag(
      browser.svg,
      { clientX: 100, clientY: 100 },
      { clientX: 80, clientY: 130 },
    );
    const draw = browser.getElement("area-draw");
    draw.dispatch("pointerdown", {
      pointerId: 71,
      pointerType: "mouse",
      button: 0,
      clientX: 350,
      clientY: 250,
    });
    draw.dispatch("pointermove", {
      pointerId: 71,
      pointerType: "mouse",
      clientX: 420,
      clientY: 300,
    });
    draw.dispatch("pointerup", {
      pointerId: 71,
      pointerType: "mouse",
      clientX: 420,
      clientY: 300,
    });
    browser.getElement("popover-text").value = "Served drawn area";
    browser.getElement("popover-submit").dispatch("click");
    await tick();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      action: "create",
      text: "Served drawn area",
      author: "owner",
      target: {
        kind: "area",
        boundsCm: { x: 80, y: -130, width: 20, height: 30 },
      },
    });
    const drawing = posts[0]?.drawing as {
      strokes: Array<{ points: Array<{ x: number; y: number }> }>;
    };
    expect(drawing.strokes).toHaveLength(1);
    expect(drawing.strokes[0]?.points.length).toBeGreaterThanOrEqual(2);
    for (const point of drawing.strokes[0]?.points ?? []) {
      expect(point.x).toBeGreaterThanOrEqual(80);
      expect(point.x).toBeLessThanOrEqual(100);
      expect(point.y).toBeGreaterThanOrEqual(-130);
      expect(point.y).toBeLessThanOrEqual(-100);
    }
  });

  it("caps submitted area drawings at 2,000 distinct in-bounds points", async () => {
    const { browser, posts } = servedAreaBrowser();
    await tick();
    const { svg, getElement } = browser;
    openAreaDrag(
      svg,
      { clientX: 100, clientY: 100 },
      { clientX: 80, clientY: 130 },
    );
    const draw = getElement("area-draw");
    const scale = Math.min(700 / 20, 500 / 30);
    const offsetX = (700 - 20 * scale) / 2;
    const offsetY = (500 - 30 * scale) / 2;
    const clientPoint = (index: number) => {
      const planX = 80 + ((index % 100) + 1) * 0.1;
      const planY = -100 - (Math.floor(index / 100) + 1) * 0.1;
      return {
        clientX: offsetX + (planX - 80) * scale,
        clientY: offsetY + (-planY - 100) * scale,
      };
    };
    draw.dispatch("pointerdown", {
      pointerId: 81,
      pointerType: "mouse",
      button: 0,
      ...clientPoint(0),
    });
    for (let index = 1; index < 2001; index++)
      draw.dispatch("pointermove", {
        pointerId: 81,
        pointerType: "mouse",
        ...clientPoint(index),
      });
    draw.dispatch("pointerup", {
      pointerId: 81,
      pointerType: "mouse",
      ...clientPoint(2000),
    });
    getElement("popover-text").value = "Bounded";
    getElement("popover-submit").dispatch("click");
    await tick();
    const drawing = posts[0]?.drawing as {
      strokes: Array<{ points: Array<{ x: number; y: number }> }>;
    };
    const points = drawing.strokes.flatMap((stroke) => stroke.points) ?? [];
    expect(points).toHaveLength(2000);
    expect(new Set(points.map((point) => `${point.x},${point.y}`)).size).toBe(
      2000,
    );
  }, 20000);

  it("draws with touch pointers on mobile", () => {
    const mobile = runViewerScript({ innerWidth: 390, innerHeight: 844 });
    mobile.svg.dispatch("pointerdown", {
      pointerId: 72,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      button: 0,
    });
    mobile.svg.dispatch("pointermove", {
      pointerId: 72,
      pointerType: "touch",
      clientX: 130,
      clientY: 140,
    });
    mobile.svg.dispatch("pointerup", {
      pointerId: 72,
      pointerType: "touch",
      clientX: 130,
      clientY: 140,
    });
    expect(mobile.getElement("area-badge").textContent).toBe("30x40 cm");
    const touchDraw = mobile.getElement("area-draw");
    touchDraw.dispatch("pointerdown", {
      pointerId: 73,
      pointerType: "touch",
      button: 0,
      clientX: 350,
      clientY: 250,
    });
    expect(touchDraw.capturedPointers).toEqual([73]);
    touchDraw.dispatch("pointermove", {
      pointerId: 73,
      pointerType: "touch",
      clientX: 420,
      clientY: 300,
    });
    touchDraw.dispatch("pointerup", {
      pointerId: 73,
      pointerType: "touch",
      clientX: 420,
      clientY: 300,
    });
    expect(touchDraw.children).toHaveLength(1);
    expect(mobile.getElement("area-undo").disabled).toBe(false);
    expect(mobile.getElement("area-hint").hidden).toBe(true);
  });

  it("clamps drawn points to the selected bounds before submission", async () => {
    const { browser, posts } = servedAreaBrowser();
    await tick();
    const { svg, getElement } = browser;
    openAreaDrag(
      svg,
      { clientX: 100, clientY: 100 },
      { clientX: 80, clientY: 130 },
    );
    const draw = getElement("area-draw");
    draw.dispatch("pointerdown", {
      pointerId: 61,
      pointerType: "mouse",
      button: 0,
      clientX: -1000,
      clientY: -1000,
    });
    draw.dispatch("pointermove", {
      pointerId: 61,
      pointerType: "mouse",
      clientX: 2000,
      clientY: 2000,
    });
    draw.dispatch("pointerup", {
      pointerId: 61,
      pointerType: "mouse",
      clientX: 2000,
      clientY: 2000,
    });
    getElement("popover-text").value = "Clamped";
    getElement("popover-submit").dispatch("click");
    await tick();
    const drawing = posts[0]?.drawing as {
      strokes: Array<{ points: Array<{ x: number; y: number }> }>;
    };
    const points = drawing.strokes[0]?.points ?? [];
    expect(points.length).toBeGreaterThanOrEqual(2);
    expect(points[0]).toEqual({ x: 80, y: -100 });
    expect(points[points.length - 1]).toEqual({ x: 100, y: -130 });
    expect(getElement("area-composer")?.hidden).toBe(true);
  });

  it("renders served thread cards with attached PNG images and captions while keeping offline cards live", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const iso = "2026-12-25T00:00:00.000Z";
    const boundsCm = { x: 100, y: 100, width: 300, height: 200 };
    const drawing = {
      strokes: [
        {
          points: [
            { x: 150, y: 140 },
            { x: 220, y: 180 },
          ],
        },
      ],
    };
    const drawnThread: CommentThread = {
      id: ThreadIdSchema.make("area-drawn"),
      status: "open",
      target: { kind: "area", levelId, boundsCm, elements: [] },
      messages: [
        {
          id: MessageIdSchema.make("m-drawn"),
          author: "owner",
          createdAt: iso,
          text: "Drawn note",
          drawing,
          attachment: "note-area-drawn-11111111-22222222.png",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: iso,
      updatedAt: iso,
    };
    const cleanThread: CommentThread = {
      ...drawnThread,
      id: ThreadIdSchema.make("area-clean"),
      messages: [
        {
          id: MessageIdSchema.make("m-clean"),
          author: "owner",
          createdAt: iso,
          text: "Clean note",
          drawing: { strokes: [] },
          attachment: "note-area-clean-33333333-44444444.png",
        },
      ],
    };
    const tasks: Array<() => void> = [];
    const served = runViewerScript({
      plan,
      served: true,
      assetsBase: "/api/assets/",
      threads: [drawnThread, cleanThread],
      schedule: (callback) => tasks.push(callback),
      fetch: async () =>
        Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [drawnThread, cleanThread],
          },
        }),
    });
    await tick();
    const servedBody = served.getElement("drawer-body");
    const drawnCard = servedBody.children.find(
      (child) => child.getAttribute("data-thread-id") === "area-drawn",
    );
    const cleanCard = servedBody.children.find(
      (child) => child.getAttribute("data-thread-id") === "area-clean",
    );
    expect(drawnCard).toBeTruthy();
    expect(cleanCard).toBeTruthy();
    if (!drawnCard || !cleanCard) return;
    const drawnImg = findTag(drawnCard, "img");
    expect(drawnImg?.src).toBe(
      "/api/assets/note-area-drawn-11111111-22222222.png",
    );
    expect(findClass(drawnCard, "note-attachment-caption")).toBeUndefined();
    expect(findClass(cleanCard, "note-attachment-caption")).toBeUndefined();
    expect(findClass(drawnCard, "area-preview")).toBeUndefined();

    const trigger = findClass(drawnCard, "image-thumbnail");
    const dialog = served.getElement("image-lightbox");
    const lightboxImage = served.getElement("image-lightbox-content");
    expect(trigger?.tagName).toBe("button");
    expect(trigger?.getAttribute("aria-label")).toBe(
      "Enlarge annotated area note",
    );
    const stopPropagation = vi.fn();
    trigger?.dispatch("click", { stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(true);
    expect(lightboxImage.src).toBe(drawnImg?.src);
    dialog.dispatch("click", { target: lightboxImage });
    expect(dialog.open).toBe(true);
    dialog.dispatch("click", { target: dialog });
    expect(dialog.open).toBe(false);
    expect(lightboxImage.src).toBe("");

    const offline = runViewerScript({
      plan,
      served: false,
      threads: [drawnThread],
    });
    const offlineCard = offline
      .getElement("drawer-body")
      .children.find(
        (child) => child.getAttribute("data-thread-id") === "area-drawn",
      );
    expect(offlineCard).toBeTruthy();
    if (!offlineCard) return;
    expect(findTag(offlineCard, "img")).toBeUndefined();
    const livePreview = findClass(offlineCard, "area-preview");
    expect(livePreview).toBeTruthy();
    expect(
      findTag(livePreview ?? offlineCard, "svg")?.getAttribute("viewBox"),
    ).toBe("100 -300 300 200");
    const livePath = findClass(offlineCard, "area-stroke");
    expect(livePath?.tagName).toBe("path");
    expect(livePath?.getAttribute("d")).toBe(
      strokeToSvgPath(
        [
          { x: 150, y: -140 },
          { x: 220, y: -180 },
        ],
        areaStrokeOptionsForBounds(boundsCm),
      ),
    );
  });

  it("falls back to the attachment image or an explicit placeholder when an offline single-level export omits the area target level", () => {
    const plan = twoStoreyPlan();
    const groundId =
      plan.levels.find((level) => level.name === "ground")?.id ?? "";
    const upperId =
      plan.levels.find((level) => level.name === "upper")?.id ?? "";
    const iso = "2026-12-25T00:00:00.000Z";
    const boundsCm = { x: 100, y: 100, width: 300, height: 200 };
    const drawing = {
      strokes: [
        {
          points: [
            { x: 150, y: 140 },
            { x: 220, y: 180 },
          ],
        },
      ],
    };
    const thread = (
      id: string,
      levelId: string,
      text: string,
      attachment?: string,
    ): CommentThread => ({
      id: ThreadIdSchema.make(id),
      status: "open",
      target: { kind: "area", levelId, boundsCm, elements: [] },
      messages: [
        {
          id: MessageIdSchema.make(`${id}-message`),
          author: "owner",
          createdAt: iso,
          text,
          drawing,
          ...(attachment !== undefined ? { attachment } : {}),
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: iso,
      updatedAt: iso,
    });
    const offline = runViewerScript({
      plan,
      levelName: "ground",
      served: false,
      assetsBase: "./assets/",
      threads: [
        thread(
          "area-upper-attached",
          upperId,
          "Upper attached",
          "note-area-upper-11111111-22222222.png",
        ),
        thread("area-upper-placeholder", upperId, "Upper drawing only"),
        thread(
          "area-ground",
          groundId,
          "Ground attached",
          "note-area-ground-33333333-44444444.png",
        ),
      ],
    });
    const cardFor = (id: string) =>
      offline
        .getElement("drawer-body")
        .children.find((child) => child.getAttribute("data-thread-id") === id);

    const attachedCard = cardFor("area-upper-attached");
    expect(attachedCard).toBeTruthy();
    if (!attachedCard) return;
    expect(findClass(attachedCard, "area-preview-crop")).toBeUndefined();
    const attachmentImage = findTag(attachedCard, "img");
    expect(attachmentImage?.src).toBe(
      "./assets/note-area-upper-11111111-22222222.png",
    );
    expect(findClass(attachedCard, "note-attachment-caption")).toBeUndefined();
    findClass(attachedCard, "image-thumbnail")?.dispatch("click", {
      stopPropagation() {},
    });
    expect(offline.getElement("image-lightbox").open).toBe(true);
    expect(offline.getElement("image-lightbox-content").src).toBe(
      attachmentImage?.src,
    );
    offline.getElement("image-lightbox-close").dispatch("click");
    expect(offline.getElement("image-lightbox").open).toBe(false);

    const placeholderCard = cardFor("area-upper-placeholder");
    expect(placeholderCard).toBeTruthy();
    if (!placeholderCard) return;
    expect(findClass(placeholderCard, "area-preview-crop")).toBeUndefined();
    expect(findClass(placeholderCard, "area-preview-placeholder")).toBeTruthy();
    expect(collectText(placeholderCard)).toContain(
      "Level not shown in this offline export",
    );

    const groundCard = cardFor("area-ground");
    expect(groundCard).toBeTruthy();
    if (!groundCard) return;
    const crop = findClass(groundCard, "area-preview-crop");
    expect(crop).toBeTruthy();
    expect(findTag(crop ?? groundCard, "svg")?.getAttribute("class")).toBe(
      "area-preview-svg",
    );
    expect(findTag(crop ?? groundCard, "svg")?.getAttribute("viewBox")).toBe(
      "100 -300 300 200",
    );
    const groundStroke = findClass(groundCard, "area-stroke");
    expect(groundStroke?.tagName).toBe("path");
    expect(groundStroke?.getAttribute("d")).toMatch(/^M/);
  });

  it("omits the live area preview from area-thread replies without a drawing or attachment", async () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const iso = "2026-12-25T00:00:00.000Z";
    const boundsCm = { x: 100, y: 100, width: 300, height: 200 };
    const thread: CommentThread = {
      id: ThreadIdSchema.make("area-reply"),
      status: "open",
      target: { kind: "area", levelId, boundsCm, elements: [] },
      messages: [
        {
          id: MessageIdSchema.make("m-note"),
          author: "owner",
          createdAt: iso,
          text: "Drawn note",
          drawing: {
            strokes: [
              {
                points: [
                  { x: 150, y: 140 },
                  { x: 220, y: 180 },
                ],
              },
            ],
          },
          attachment: "note-area-reply-11111111.png",
        },
        {
          id: MessageIdSchema.make("m-reply"),
          author: "agent",
          createdAt: iso,
          text: "Reply without media",
        },
      ],
      proposals: [],
      planRevision: plan.revision,
      createdAt: iso,
      updatedAt: iso,
    };
    const tasks: Array<() => void> = [];
    const served = runViewerScript({
      plan,
      served: true,
      assetsBase: "/api/assets/",
      threads: [thread],
      schedule: (callback) => tasks.push(callback),
      fetch: async () =>
        Response.json({
          ok: true,
          data: {
            planRevision: plan.revision,
            eventSeq: 0,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [thread],
          },
        }),
    });
    await tick();
    const servedCard = served
      .getElement("drawer-body")
      .children.find(
        (child) => child.getAttribute("data-thread-id") === "area-reply",
      );
    expect(servedCard).toBeTruthy();
    if (!servedCard) return;
    const servedMessages = findAllClass(servedCard, "msg");
    expect(servedMessages).toHaveLength(2);
    const servedNote = servedMessages[0] ?? servedCard;
    const servedReply = servedMessages[1] ?? servedCard;
    expect(findClass(servedNote, "note-attachment")).toBeTruthy();
    expect(findTag(servedReply, "img")).toBeUndefined();
    expect(findClass(servedReply, "area-preview")).toBeUndefined();
    expect(findClass(servedReply, "note-attachment")).toBeUndefined();

    const offline = runViewerScript({
      plan,
      served: false,
      threads: [thread],
    });
    const offlineCard = offline
      .getElement("drawer-body")
      .children.find(
        (child) => child.getAttribute("data-thread-id") === "area-reply",
      );
    expect(offlineCard).toBeTruthy();
    if (!offlineCard) return;
    const offlineMessages = findAllClass(offlineCard, "msg");
    expect(offlineMessages).toHaveLength(2);
    const offlineNote = offlineMessages[0] ?? offlineCard;
    const offlineReply = offlineMessages[1] ?? offlineCard;
    expect(findClass(offlineNote, "area-preview")).toBeTruthy();
    expect(findTag(offlineReply, "img")).toBeUndefined();
    expect(findClass(offlineReply, "area-preview")).toBeUndefined();
    expect(findClass(offlineReply, "note-attachment")).toBeUndefined();
  });

  it("keeps the area note popover open on outside pointerdown and Escape, closing only on explicit close or submit", () => {
    const plan = groundPlan();
    const browser = runViewerScript({ plan, served: true });
    const notePopover = browser.getElement("note-popover");

    expect(browser.html).toContain('id="note-popover" popover="manual"');

    // Drag an area to open the composer on pointerup
    browser.svg.dispatch("pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    browser.svg.dispatch("pointermove", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 180,
    });
    browser.svg.dispatch("pointerup", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 180,
    });
    expect(notePopover.popoverOpen).toBe(true);

    // Pointerdown inside the popover keeps it open
    browser.documentEvents.dispatch("pointerdown", { target: notePopover });
    expect(notePopover.popoverOpen).toBe(true);

    // Pointerdown outside also keeps it open (no accidental dismissal while drawing/panning)
    browser.documentEvents.dispatch("pointerdown", { target: browser.svg });
    expect(notePopover.popoverOpen).toBe(true);

    // Escape also keeps it open
    browser.documentEvents.dispatch("keydown", { key: "Escape" });
    expect(notePopover.popoverOpen).toBe(true);

    // Explicit X (#popover-close) closes it
    browser.getElement("popover-close").dispatch("click");
    expect(notePopover.popoverOpen).toBe(false);
  });

  it("makes the desktop note popover draggable by its header and resizable while keeping mobile fixed", () => {
    const plan = groundPlan();
    const browser = runViewerScript({ plan, served: true });
    const notePopover = browser.getElement("note-popover");
    const popoverHead = browser.getElement("popover-head");

    expect(browser.html).toContain("resize:both");
    expect(browser.html).toContain("resize:none");

    browser.svg.dispatch("pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    browser.svg.dispatch("pointermove", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 180,
    });
    browser.svg.dispatch("pointerup", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 180,
    });
    expect(notePopover.popoverOpen).toBe(true);
    const initialLeft = Number.parseFloat(String(notePopover.style.left));
    const initialTop = Number.parseFloat(String(notePopover.style.top));
    notePopover.getBoundingClientRect = () => ({
      left: initialLeft,
      top: initialTop,
      width: 310,
      height: 300,
      right: initialLeft + 310,
      bottom: initialTop + 300,
    });

    popoverHead.dispatch("pointerdown", {
      button: 0,
      pointerId: 7,
      clientX: 250,
      clientY: 200,
      target: popoverHead,
    });
    popoverHead.dispatch("pointermove", {
      button: 0,
      pointerId: 7,
      clientX: 350,
      clientY: 260,
    });
    popoverHead.dispatch("pointerup", {
      button: 0,
      pointerId: 7,
      clientX: 350,
      clientY: 260,
    });

    expect(notePopover.style.left).toBe(`${initialLeft + 100}px`);
    expect(notePopover.style.top).toBe(`${initialTop + 60}px`);
  });

  it("shows only the zoomed after-change area preview when a proposal includes both level and area previews", () => {
    const plan = groundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    const iso = "2026-12-26T17:44:51.799Z";
    const thread: CommentThread = {
      id: ThreadIdSchema.make("area-proposal-single"),
      planRevision: 1,
      status: "waiting_approval",
      target: {
        kind: "area",
        levelId,
        boundsCm: { x: 100, y: 100, width: 300, height: 200 },
        elements: [],
      },
      messages: [
        {
          id: MessageIdSchema.make("m-1"),
          author: "owner",
          createdAt: iso,
          text: "Move sofa down",
        },
      ],
      proposals: [
        {
          id: ProposalIdSchema.make("p-1"),
          status: "pending",
          createdAt: iso,
          updatedAt: iso,
          baseRevision: 1,
          message: "Moved sofa down",
          operations: [],
          previewPaths: ["proposal-level-abc.png", "proposal-area-abc.png"],
        },
      ],
      createdAt: iso,
      updatedAt: iso,
    };

    const browser = runViewerScript({ plan, served: true, threads: [thread] });
    const preview = findClass(browser.getElement("drawer-body"), "preview-box");
    expect(preview).toBeTruthy();
    if (!preview) return;
    const imgs = preview.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.src).toContain("proposal-area-abc.png");
    expect(findClass(preview, "preview-caption")).toBeUndefined();
    findClass(preview, "image-thumbnail")?.dispatch("click", {
      stopPropagation() {},
    });
    expect(browser.getElement("image-lightbox").open).toBe(true);
    expect(browser.getElement("image-lightbox-content").src).toBe(imgs[0]?.src);
  });

  it("opens the desktop area popover centered at 3/4 of the plan canvas excluding the open chat drawer", () => {
    const plan = groundPlan();
    const browser = runViewerScript({
      plan,
      served: true,
      innerWidth: 1600,
      innerHeight: 1000,
    });
    const notePopover = browser.getElement("note-popover");
    const drawer = browser.getElement("notes-drawer");
    drawer.getBoundingClientRect = () => ({
      left: 1200,
      top: 16,
      width: 384,
      height: 968,
      right: 1584,
      bottom: 984,
    });

    browser.svg.dispatch("pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    browser.svg.dispatch("pointermove", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 180,
    });
    browser.svg.dispatch("pointerup", {
      button: 0,
      pointerId: 1,
      clientX: 220,
      clientY: 180,
    });

    expect(notePopover.popoverOpen).toBe(true);
    expect(notePopover.classList.contains("area-mode")).toBe(true);
    expect(notePopover.style.width).toBe("900px");
    expect(notePopover.style.height).toBe("750px");
    expect(notePopover.style.left).toBe("150px");
    expect(notePopover.style.top).toBe("125px");
  });
});

describe("resizable comments inspector panel", () => {
  it("renders the desktop resize handle and widen/narrow toggle and hides them on mobile", () => {
    const plan = groundPlan();
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
    });

    expect(html).toContain('id="notes-resize-handle"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('id="notes-width-toggle"');
    expect(html).toContain('aria-label="Widen comments panel"');
    expect(html).toContain("var(--inspector-width, 348px)");
    expect(html).toContain(
      ".inspector-resize-handle,.inspector-width-toggle{display:none}",
    );
  });

  it("toggles between standard and wide widths via the header button and persists to localStorage", () => {
    const plan = groundPlan();
    const browser = runViewerScript({
      plan,
      served: true,
      innerWidth: 1400,
      innerHeight: 900,
    });
    const toggle = browser.getElement("notes-width-toggle");
    const handle = browser.getElement("notes-resize-handle");
    const expandIcon = browser.getElement("notes-width-icon-expand");
    const collapseIcon = browser.getElement("notes-width-icon-collapse");

    expect(browser.documentElement.style["--inspector-width"]).toBe("348px");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("Widen comments panel");
    expect(expandIcon.hidden).toBe(false);
    expect(collapseIcon.hidden).toBe(true);

    toggle.dispatch("click");
    expect(browser.documentElement.style["--inspector-width"]).toBe("560px");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Narrow comments panel");
    expect(handle.getAttribute("aria-valuenow")).toBe("560");
    expect(expandIcon.hidden).toBe(true);
    expect(collapseIcon.hidden).toBe(false);
    expect(browser.storageValues["house-plan-inspector-width"]).toBe("560");

    toggle.dispatch("click");
    expect(browser.documentElement.style["--inspector-width"]).toBe("348px");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("Widen comments panel");
    expect(browser.storageValues["house-plan-inspector-width"]).toBe("348");
  });

  it("widens and narrows via dragging the left resize handle, clamps bounds, cancels cleanly, and resets on double-click", () => {
    const plan = groundPlan();
    const browser = runViewerScript({
      plan,
      served: true,
      innerWidth: 1400,
      innerHeight: 900,
    });
    const handle = browser.getElement("notes-resize-handle");

    // Drag left by 152px -> 348 + 152 = 500px
    handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 1000 });
    expect(handle.classList.contains("dragging")).toBe(true);
    expect(browser.body.classList.contains("inspector-resizing")).toBe(true);
    handle.dispatch("pointermove", { pointerId: 1, clientX: 848 });
    expect(browser.documentElement.style["--inspector-width"]).toBe("500px");
    handle.dispatch("pointerup", { pointerId: 1, clientX: 848 });
    expect(handle.classList.contains("dragging")).toBe(false);
    expect(browser.body.classList.contains("inspector-resizing")).toBe(false);
    expect(browser.storageValues["house-plan-inspector-width"]).toBe("500");

    // Drag far right -> clamps at min 280px
    handle.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 848 });
    handle.dispatch("pointermove", { pointerId: 2, clientX: 1400 });
    expect(browser.documentElement.style["--inspector-width"]).toBe("280px");
    handle.dispatch("pointerup", { pointerId: 2, clientX: 1400 });
    expect(browser.storageValues["house-plan-inspector-width"]).toBe("280");

    // Drag far left -> clamps at max 760px, then cancel restores 280px
    handle.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 1100 });
    handle.dispatch("pointermove", { pointerId: 3, clientX: 100 });
    expect(browser.documentElement.style["--inspector-width"]).toBe("760px");
    handle.dispatch("pointercancel", { pointerId: 3, clientX: 100 });
    expect(browser.documentElement.style["--inspector-width"]).toBe("280px");

    // Double-click resets to default 348px
    handle.dispatch("dblclick");
    expect(browser.documentElement.style["--inspector-width"]).toBe("348px");
    expect(browser.storageValues["house-plan-inspector-width"]).toBe("348");
  });

  it("supports keyboard resizing and restores clamped stored width gracefully when localStorage works or is blocked", () => {
    const plan = groundPlan();
    const restored = runViewerScript({
      plan,
      served: true,
      innerWidth: 1400,
      innerHeight: 900,
      storage: { initial: { "house-plan-inspector-width": "520" } },
    });
    const handle = restored.getElement("notes-resize-handle");
    expect(restored.documentElement.style["--inspector-width"]).toBe("520px");
    expect(
      restored.getElement("notes-width-toggle").getAttribute("aria-pressed"),
    ).toBe("true");

    handle.dispatch("keydown", { key: "ArrowLeft" });
    expect(restored.documentElement.style["--inspector-width"]).toBe("560px");
    handle.dispatch("keydown", { key: "ArrowRight" });
    expect(restored.documentElement.style["--inspector-width"]).toBe("520px");
    handle.dispatch("keydown", { key: "Home" });
    expect(restored.documentElement.style["--inspector-width"]).toBe("348px");

    // Blocked localStorage degrades cleanly in memory
    const blocked = runViewerScript({
      plan,
      served: true,
      innerWidth: 1400,
      innerHeight: 900,
      storage: { blocked: true },
    });
    blocked.getElement("notes-width-toggle").dispatch("click");
    expect(blocked.documentElement.style["--inspector-width"]).toBe("560px");
  });
});

describe("local 3D viewer bundle asset", () => {
  it("ships a local minified bundle with zero forbidden tokens and package files metadata", async () => {
    const bundlePath = join(process.cwd(), "assets/viewer-3d.bundle.js");
    const source = await readFile(bundlePath, "utf8");
    expect(source.length).toBeGreaterThan(10000);
    expect(source).not.toContain("https://");
    expect(source).not.toContain("innerHTML");
    expect(source).not.toContain("</script>");
    const pkg = JSON.parse(
      await readFile(join(process.cwd(), "package.json"), "utf8"),
    ) as {
      files: string[];
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.files).toContain("assets/viewer-3d.bundle.js");
    expect(pkg.dependencies).toHaveProperty("three");
    expect(pkg.devDependencies).toHaveProperty("esbuild");
  });
});

describe("3D viewer HTML shell", () => {
  const stateOf = (html: string): Record<string, unknown> => {
    const marker = 'id="house-plan-state">';
    const start = html.indexOf(marker);
    const end = html.indexOf("</script>", start);
    return JSON.parse(html.slice(start + marker.length, end)) as Record<
      string,
      unknown
    >;
  };

  it("renders the 2D/3D toggle, hidden wall modes and orbit button, 3D container and scene3d state", () => {
    const plan = twoStoreyPlan();
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(html.match(/<script\b/g)).toHaveLength(2);
    expect(html).not.toContain("https://");
    expect(html).not.toContain("innerHTML");

    const dockStart = html.indexOf('<div class="dock"');
    const dockEnd = html.indexOf('<div id="gesture-hint"', dockStart);
    const dock = html.slice(dockStart, dockEnd);
    expect(dock).toContain('id="view-mode"');
    expect(dock).toContain(
      'id="view-2d" type="button" class="dock-btn mode-btn active" aria-pressed="true"',
    );
    expect(dock).toContain(
      'id="view-3d" type="button" class="dock-btn mode-btn" aria-pressed="false"',
    );
    expect(dock).toMatch(/id="wall-modes"[^>]*hidden/);
    expect(dock).toMatch(/id="orbit-quarter"[^>]*hidden/);
    expect(dock).toMatch(/id="walls-cutaway"[^>]*aria-pressed="true"/);
    expect(dock).toContain(">Section 120cm</button>");
    expect(dock).toContain(">Full</button>");
    expect(dock).toContain(">Cutaway</button>");
    expect(dock).toMatch(
      /<button id="walk-person"[^>]*aria-label="Walk through in first person"[^>]*aria-pressed="false"[^>]*hidden/,
    );
    expect(dock).toContain('id="walk-person"');
    expect(dock).toContain("Walk through");
    expect(dock).toMatch(
      /<button id="toggle-openings"[^>]*aria-label="Close all doors and windows"[^>]*title="Close all doors and windows"[^>]*aria-pressed="false"[^>]*hidden/,
    );
    expect(dock).toContain('id="toggle-openings"');
    expect(dock).toContain("Close all doors and windows");
    expect(html).toContain('id="viewer-3d"');
    expect(html).toMatch(/id="viewer-3d"[^>]*hidden/);
    expect(html).toContain('id="viewer-3d-notice"');
    expect(html).toContain(".viewer-3d{");
    expect(html).toContain(".viewer-3d-notice{");
    expect(html).toContain(".mode-group{");
    expect(html).toContain(".mode-btn.active{");
    expect(html).toContain(".walk-btn.active,");
    expect(html).toContain(".openings-btn.active,");
    expect(html).toContain(
      ".openings-btn{display:inline-flex;align-items:center;justify-content:center;padding:6px 9px}",
    );
    expect(html).toContain(
      ".walk-btn{display:inline-flex;align-items:center;justify-content:center;padding:6px 9px;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}",
    );
    expect(html).toContain(
      ".dock-btn:disabled,.mode-btn.locked{opacity:.55;cursor:default}",
    );
    expect(html).toContain(".viewer-3d-minimap{");
    expect(html).toContain(".minimap-svg{");

    const state = stateOf(html);
    const scene3d = state.scene3d as {
      units: string;
      storeys: Array<{
        levelId: string;
        wallPieces: unknown[];
        exteriorSegments: unknown[];
        hasGeometry: boolean;
        emptyNotice: string | null;
      }>;
    };
    expect(scene3d.units).toBe("cm");
    const orderedLevels = plan.levels.toSorted(
      (left, right) =>
        left.order - right.order || left.id.localeCompare(right.id),
    );
    expect(scene3d.storeys.map((storey) => storey.levelId)).toEqual(
      orderedLevels.map((level) => level.id),
    );
    for (const storey of scene3d.storeys) {
      expect(storey.wallPieces.length).toBeGreaterThan(0);
      expect(storey.exteriorSegments.length).toBeGreaterThan(0);
      expect(storey.hasGeometry).toBe(true);
      expect(storey.emptyNotice).toBeNull();
    }

    const single = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      levelName: "upper",
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    const singleState = stateOf(single);
    const singleScene = singleState.scene3d as {
      storeys: Array<{ levelId: string; levelName: string }>;
    };
    expect(singleScene.storeys).toHaveLength(1);
    expect(singleScene.storeys[0]?.levelName).toBe("upper");

    const served = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: true,
      assetsBase: "/api/assets/",
      apiBase: "/api/comments",
      versionsApi: "/api/versions",
    });
    expect(served).toContain('id="view-2d"');
    expect(served).toContain('id="view-3d"');
    expect(served.match(/<script\b/g)).toHaveLength(2);
    expect(served).not.toContain("https://");
  });

  it("embeds the local bundle source without executing it during document load", async () => {
    const { viewer3dBundleSource } = await import(
      "../src/modules/viewer3d/index.js"
    );
    const bundleSource = viewer3dBundleSource();
    const assetSource = await readFile(
      join(process.cwd(), "assets/viewer-3d.bundle.js"),
      "utf8",
    );
    expect(bundleSource).toBe(assetSource);
    const html = renderTwo();
    expect(html).toContain("HousePlanViewer3d");
    expect(html.length).toBeGreaterThan(assetSource.length);
    expect(html).not.toContain(assetSource);
  });
});

type Viewer3dStubCalls = {
  containers: unknown[];
  setStorey: unknown[];
  setTheme: string[];
  setWallMode: string[];
  setOpeningsClosed: boolean[];
  setOpeningStyle: string[];
  setLightingMode: string[];
  setSolarLighting: unknown[];
  setRoofShadowEnabled: boolean[];
  setSiteOrientation: number[];
  rotateQuarterTurn: number;
  zoomBy: number[];
  resetView: number;
  enterFirstPerson: unknown[];
  enterFirstPersonAtScreen: Array<{ clientX: number; clientY: number }>;
  previewFirstPersonDropAtScreen: Array<{ clientX: number; clientY: number }>;
  clearFirstPersonDropPreview: number;
  exitFirstPerson: number;
  onZoomChange?: (zoomPercent: number) => void;
  onFirstPersonChange?: (active: boolean, wallMode: string) => void;
  onCompassHeadingChange?: (angle: number) => void;
};

const makeViewer3dStub = (
  stubOptions: Readonly<{
    placementResult?: boolean;
    previewResult?: boolean | ((clientX: number, clientY: number) => boolean);
  }> = {},
) => {
  const calls: Viewer3dStubCalls = {
    containers: [],
    setStorey: [],
    setTheme: [],
    setWallMode: [],
    setOpeningsClosed: [],
    setOpeningStyle: [],
    setLightingMode: [],
    setSolarLighting: [],
    setRoofShadowEnabled: [],
    setSiteOrientation: [],
    rotateQuarterTurn: 0,
    zoomBy: [],
    resetView: 0,
    enterFirstPerson: [],
    enterFirstPersonAtScreen: [],
    previewFirstPersonDropAtScreen: [],
    clearFirstPersonDropPreview: 0,
    exitFirstPerson: 0,
  };
  const factory = {
    computeSolarDaySummary,
    computeSolarPosition,
    isValidSolarDate,
    resolveTimezoneOffsetMinutes,
    solarDirectionVector3,
    createViewer3dRuntime(options: {
      container: unknown;
      onZoomChange?: (zoomPercent: number) => void;
      onFirstPersonChange?: (active: boolean, wallMode: string) => void;
      onCompassHeadingChange?: (angle: number) => void;
    }) {
      calls.containers.push(options.container);
      if (options.onZoomChange) calls.onZoomChange = options.onZoomChange;
      if (options.onFirstPersonChange)
        calls.onFirstPersonChange = options.onFirstPersonChange;
      if (options.onCompassHeadingChange)
        calls.onCompassHeadingChange = options.onCompassHeadingChange;
      return {
        setStorey(storey: unknown) {
          calls.setStorey.push(storey);
        },
        setTheme(theme: string) {
          calls.setTheme.push(theme);
        },
        setWallMode(mode: string) {
          calls.setWallMode.push(mode);
        },
        setOpeningsClosed(closed: boolean) {
          calls.setOpeningsClosed.push(closed);
        },
        setOpeningStyle(style: string) {
          calls.setOpeningStyle.push(style);
        },
        currentOpeningStyle() {
          return calls.setOpeningStyle.at(-1) ?? "original";
        },
        setLightingMode(mode: string) {
          calls.setLightingMode.push(mode);
        },
        setSolarLighting(input: unknown) {
          calls.setSolarLighting.push(input);
        },
        setRoofShadowEnabled(enabled: boolean) {
          calls.setRoofShadowEnabled.push(enabled);
        },
        setSiteOrientation(degrees: number) {
          calls.setSiteOrientation.push(degrees);
        },
        areOpeningsClosed() {
          return calls.setOpeningsClosed.at(-1) ?? false;
        },
        rotateQuarterTurn() {
          calls.rotateQuarterTurn += 1;
        },
        zoomBy(factor: number) {
          calls.zoomBy.push(factor);
        },
        resetView() {
          calls.resetView += 1;
        },
        enterFirstPerson(point?: unknown) {
          calls.enterFirstPerson.push(point);
        },
        enterFirstPersonAtScreen(clientX: number, clientY: number) {
          calls.enterFirstPersonAtScreen.push({ clientX, clientY });
          return stubOptions.placementResult !== false;
        },
        previewFirstPersonDropAtScreen(clientX: number, clientY: number) {
          calls.previewFirstPersonDropAtScreen.push({ clientX, clientY });
          if (typeof stubOptions.previewResult === "function")
            return stubOptions.previewResult(clientX, clientY);
          return stubOptions.previewResult !== false;
        },
        clearFirstPersonDropPreview() {
          calls.clearFirstPersonDropPreview += 1;
        },
        exitFirstPerson() {
          calls.exitFirstPerson += 1;
        },
        isFirstPerson() {
          return false;
        },
      };
    },
  };
  return { calls, factory };
};

describe("3D viewer mode interaction", () => {
  it("switches between 2D and 3D, mounts the active storey, switches levels and restores 2D pan/zoom", () => {
    const plan = twoStoreyPlan();
    const ground = plan.levels.find((level) => level.name === "ground");
    const upper = plan.levels.find((level) => level.name === "upper");
    expect(ground && upper).toBeTruthy();
    if (!ground || !upper) return;
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
    });
    const { levelViews, getElement } = browser;
    const view2d = getElement("view-2d");
    const view3d = getElement("view-3d");
    const viewer3d = getElement("viewer-3d");
    const wallModes = getElement("wall-modes");
    const notice = getElement("viewer-3d-notice");

    expect(levelViews[0]?.hidden).toBe(false);
    expect(levelViews[1]?.hidden).toBe(true);
    expect(viewer3d.hidden).toBe(true);
    expect(wallModes.hidden).toBe(true);
    expect(view2d.getAttribute("aria-pressed")).toBe("true");
    expect(view3d.getAttribute("aria-pressed")).toBe("false");
    expect(view2d.classList.contains("active")).toBe(true);
    expect(stub.calls.containers).toHaveLength(0);

    browser.svg.dispatch("wheel", {
      clientX: 100,
      clientY: 100,
      deltaY: -1,
    });
    expect(getElement("zoom-readout").textContent).toBe("112%");
    const viewBoxBefore = browser.svg.getAttribute("viewBox");

    view3d.dispatch("click");
    expect(stub.calls.containers).toEqual([viewer3d]);
    expect(viewer3d.hidden).toBe(false);
    expect(viewer3d.getAttribute("hidden")).toBeNull();
    expect(wallModes.hidden).toBe(false);
    expect(wallModes.getAttribute("hidden")).toBeNull();
    expect(levelViews.every((view) => view.hidden)).toBe(true);
    expect(view2d.getAttribute("aria-pressed")).toBe("false");
    expect(view3d.getAttribute("aria-pressed")).toBe("true");
    expect(view2d.classList.contains("active")).toBe(false);
    expect(view3d.classList.contains("active")).toBe(true);
    expect(stub.calls.setStorey).toHaveLength(1);
    expect(stub.calls.setStorey[0]).toMatchObject({
      levelId: ground.id,
      levelName: "ground",
      hasGeometry: true,
    });
    expect(stub.calls.setTheme).toEqual(["light"]);
    expect(stub.calls.setWallMode.at(-1)).toBe("cutaway");
    expect(notice.hidden).toBe(true);
    expect(getElement("zoom-readout").textContent).toBe("100%");

    const pill = getElement("level-pill");
    const upperPill = pill.children.find(
      (child) => child.textContent === "upper",
    );
    expect(upperPill).toBeTruthy();
    upperPill?.dispatch("click");
    expect(levelViews.every((view) => view.hidden)).toBe(true);
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: upper.id,
      levelName: "upper",
      hasGeometry: true,
    });
    expect(getElement("level-summary").textContent).toContain("upper");

    const groundPill = pill.children.find(
      (child) => child.textContent === "ground",
    );
    expect(groundPill).toBeTruthy();
    groundPill?.dispatch("click");
    expect(levelViews.every((view) => view.hidden)).toBe(true);
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: ground.id,
      levelName: "ground",
    });

    view2d.dispatch("click");
    expect(viewer3d.hidden).toBe(true);
    expect(wallModes.hidden).toBe(true);
    expect(levelViews[0]?.hidden).toBe(false);
    expect(levelViews[1]?.hidden).toBe(true);
    expect(view2d.getAttribute("aria-pressed")).toBe("true");
    expect(view3d.getAttribute("aria-pressed")).toBe("false");
    expect(getElement("zoom-readout").textContent).toBe("112%");
    expect(browser.svg.getAttribute("viewBox")).toBe(viewBoxBefore);
  });
});

const emptyUpperPlan = (): HousePlan => ({
  schemaVersion: 1,
  revision: 1,
  levels: [
    { id: "level-ground", name: "ground", elevationCm: 0, order: 0 },
    { id: "level-upper", name: "upper", elevationCm: 280, order: 1 },
  ],
  storeys: [
    {
      id: "storey-ground",
      levelId: "level-ground",
      walls: [
        {
          id: "w-s",
          name: "south",
          a: { x: 0, y: 0 },
          b: { x: 600, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
        {
          id: "w-e",
          name: "east",
          a: { x: 600, y: 0 },
          b: { x: 600, y: 400 },
          thickness: 20,
          kind: "exterior",
        },
        {
          id: "w-n",
          name: "north",
          a: { x: 600, y: 400 },
          b: { x: 0, y: 400 },
          thickness: 20,
          kind: "exterior",
        },
        {
          id: "w-w",
          name: "west",
          a: { x: 0, y: 400 },
          b: { x: 0, y: 0 },
          thickness: 20,
          kind: "exterior",
        },
      ],
      rooms: [
        {
          id: "r-living",
          name: "living",
          type: "living",
          seed: { x: 300, y: 200 },
        },
      ],
      openings: [],
      objects: [],
      stairs: [],
      voids: [],
      annotations: [],
      dimensions: [],
    },
    {
      id: "storey-upper",
      levelId: "level-upper",
      walls: [],
      rooms: [],
      openings: [],
      objects: [],
      stairs: [],
      voids: [
        {
          id: "v-stair",
          name: "stair-void",
          bounds: { x: 480, y: 40, width: 90, height: 260 },
        },
      ],
      annotations: [],
      dimensions: [],
    },
  ],
});

describe("3D viewer controls, theming and fallbacks", () => {
  it("selects wall modes and routes orbit, zoom, reset and theme changes to the 3D runtime", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    getElement("view-3d").dispatch("click");
    const cutaway = getElement("walls-cutaway");
    const section = getElement("walls-section");
    const full = getElement("walls-full");
    const orbit = getElement("orbit-quarter");
    expect(orbit.hidden).toBe(false);
    expect(cutaway.getAttribute("aria-pressed")).toBe("true");
    section.dispatch("click");
    expect(section.getAttribute("aria-pressed")).toBe("true");
    expect(cutaway.getAttribute("aria-pressed")).toBe("false");
    full.dispatch("click");
    expect(full.getAttribute("aria-pressed")).toBe("true");
    expect(section.getAttribute("aria-pressed")).toBe("false");
    cutaway.dispatch("click");
    expect(cutaway.getAttribute("aria-pressed")).toBe("true");
    expect(full.getAttribute("aria-pressed")).toBe("false");
    expect(stub.calls.setWallMode).toEqual([
      "cutaway",
      "section",
      "full",
      "cutaway",
    ]);
    orbit.dispatch("click");
    expect(stub.calls.rotateQuarterTurn).toBe(1);

    getElement("zoom-in").dispatch("click");
    expect(stub.calls.zoomBy.at(-1)).toBeCloseTo(0.85);
    getElement("zoom-out").dispatch("click");
    expect(stub.calls.zoomBy.at(-1)).toBeCloseTo(1 / 0.85);
    getElement("zoom-reset").dispatch("click");
    expect(stub.calls.resetView).toBe(1);

    stub.calls.onZoomChange?.(150);
    expect(getElement("zoom-readout").textContent).toBe("150%");

    getElement("theme-toggle").dispatch("click");
    expect(stub.calls.setTheme.at(-1)).toBe("dark");
    getElement("theme-toggle").dispatch("click");
    expect(stub.calls.setTheme.at(-1)).toBe("light");
  });

  it("syncs 3D theme with OS prefers-color-scheme changes until an explicit choice is made", () => {
    const plan = groundPlan();
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
      prefersDark: false,
    });
    browser.getElement("view-3d").dispatch("click");
    expect(stub.calls.setTheme.at(-1)).toBe("light");
    browser.setPrefersDark(true);
    expect(stub.calls.setTheme.at(-1)).toBe("dark");
    browser.setPrefersDark(false);
    expect(stub.calls.setTheme.at(-1)).toBe("light");
  });

  it("keeps the 3D canvas read-only while the Comments drawer stays toggleable and readable", () => {
    const plan = twoStoreyPlan();
    const fixture = streamFixture(plan);
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
      threads: fixture.threads,
      entities: fixture.entities,
    });
    const { getElement } = browser;
    getElement("view-3d").dispatch("click");
    const viewer3d = getElement("viewer-3d");
    viewer3d.dispatch("pointerdown", {
      clientX: 60,
      clientY: 60,
      pointerId: 3,
      button: 0,
    });
    viewer3d.dispatch("pointerup", {
      clientX: 90,
      clientY: 90,
      pointerId: 3,
      button: 0,
    });
    viewer3d.dispatch("click", { clientX: 60, clientY: 60, button: 0 });
    expect(getElement("note-popover").popoverOpen).toBe(false);

    browser.svg.dispatch("click", {
      clientX: 100,
      clientY: 100,
      button: 0,
      target: { closest: () => null },
    });
    expect(getElement("note-popover").popoverOpen).toBe(false);

    const drawer = getElement("notes-drawer");
    expect(drawer.classList.contains("collapsed")).toBe(false);
    getElement("notes-toggle").dispatch("click");
    expect(drawer.classList.contains("collapsed")).toBe(true);
    getElement("notes-toggle").dispatch("click");
    expect(drawer.classList.contains("collapsed")).toBe(false);
    expect(collectText(getElement("drawer-body"))).toContain(
      "Widen island passage",
    );
  });

  it("hides the 2D gesture hint in 3D mode on mobile and restores it on return to 2D", () => {
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan: twoStoreyPlan(),
      viewer3dFactory: stub.factory,
      innerWidth: 390,
      innerHeight: 844,
    });
    const { getElement } = browser;
    const hint = getElement("gesture-hint");
    expect(hint.hidden).toBe(false);
    getElement("view-3d").dispatch("click");
    expect(hint.hidden).toBe(true);
    getElement("view-2d").dispatch("click");
    expect(hint.hidden).toBe(false);

    getElement("gesture-hint-dismiss").dispatch("click");
    expect(hint.hidden).toBe(true);
    getElement("view-3d").dispatch("click");
    getElement("view-2d").dispatch("click");
    expect(hint.hidden).toBe(true);
  });

  it("shows a graceful WebGL fallback notice and still returns to 2D cleanly", () => {
    const throwingFactory = {
      createViewer3dRuntime() {
        throw new Error("WebGL is unavailable in this browser.");
      },
    };
    const browser = runViewerScript({
      plan: twoStoreyPlan(),
      viewer3dFactory: throwingFactory,
    });
    expect(() => browser.getElement("view-3d").dispatch("click")).not.toThrow();
    const notice = browser.getElement("viewer-3d-notice");
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("WebGL");
    expect(browser.getElement("viewer-3d").hidden).toBe(false);
    expect(browser.levelViews.every((view) => view.hidden)).toBe(true);

    browser.getElement("view-2d").dispatch("click");
    expect(browser.levelViews[0]?.hidden).toBe(false);
    expect(browser.getElement("viewer-3d").hidden).toBe(true);
  });

  it("evaluates the embedded bundle only on 3D activation and falls back without WebGL in a bare DOM", () => {
    const browser = runViewerScript({ plan: groundPlan() });
    expect(browser.getElement("viewer-3d-notice").hidden).toBe(true);
    expect(() => browser.getElement("view-3d").dispatch("click")).not.toThrow();
    const notice = browser.getElement("viewer-3d-notice");
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("WebGL");
  });

  it("shows the empty-storey notice for a storey without walls or rooms and hides it on a fitted storey", () => {
    const plan = emptyUpperPlan();
    const ground = plan.levels[0];
    const upper = plan.levels[1];
    expect(ground && upper).toBeTruthy();
    if (!ground || !upper) return;
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    getElement("view-3d").dispatch("click");
    expect(getElement("viewer-3d-notice").hidden).toBe(true);
    const pill = getElement("level-pill");
    const upperPill = pill.children.find(
      (child) => child.textContent === "upper",
    );
    expect(upperPill).toBeTruthy();
    upperPill?.dispatch("click");
    const notice = getElement("viewer-3d-notice");
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toBe(
      "This storey has no walls or rooms to display in 3D.",
    );
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: upper.id,
      levelName: "upper",
      hasGeometry: false,
      emptyNotice: "This storey has no walls or rooms to display in 3D.",
    });
    const groundPill = pill.children.find(
      (child) => child.textContent === "ground",
    );
    groundPill?.dispatch("click");
    expect(getElement("viewer-3d-notice").hidden).toBe(true);
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: ground.id,
      hasGeometry: true,
    });
  });
});

describe("3D viewer openings toggle", () => {
  it("shows the doors and windows toggle only in 3D, updates its label/state, and persists across storeys and walk mode", () => {
    const plan = twoStoreyPlan();
    const upper = plan.levels.find((level) => level.name === "upper");
    expect(upper).toBeTruthy();
    if (!upper) return;
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const toggle = getElement("toggle-openings");
    expect(toggle.hidden).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Close all doors and windows",
    );

    getElement("view-3d").dispatch("click");
    expect(toggle.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Close all doors and windows",
    );
    expect(toggle.getAttribute("title")).toBe("Close all doors and windows");
    expect(toggle.classList.contains("active")).toBe(false);
    expect(stub.calls.setOpeningsClosed).toEqual([false]);

    toggle.dispatch("click");
    expect(stub.calls.setOpeningsClosed.at(-1)).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Open all doors and windows",
    );
    expect(toggle.getAttribute("title")).toBe("Open all doors and windows");
    expect(toggle.classList.contains("active")).toBe(true);

    stub.calls.onFirstPersonChange?.(true, "full");
    expect(toggle.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    const pill = getElement("level-pill");
    const upperPill = pill.children.find(
      (child) => child.textContent === "upper",
    );
    upperPill?.dispatch("click");
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: upper.id,
      levelName: "upper",
    });
    expect(stub.calls.setOpeningsClosed.at(-1)).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    getElement("view-2d").dispatch("click");
    expect(toggle.hidden).toBe(true);
    getElement("view-3d").dispatch("click");
    expect(toggle.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    toggle.dispatch("click");
    expect(stub.calls.setOpeningsClosed.at(-1)).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Close all doors and windows",
    );
    expect(toggle.classList.contains("active")).toBe(false);
  });
});

describe("3D viewer opening style switcher", () => {
  it("shows the style switcher only in 3D, switches live without reloading the storey, and persists the choice", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const toggle = getElement("opening-style-toggle");
    const popover = getElement("opening-style-popover");
    const original = getElement("opening-style-original");
    const farmhouse = getElement("opening-style-farmhouse");
    const modernBarn = getElement("opening-style-modern-barn");

    expect(toggle.hidden).toBe(true);
    expect(popover.hidden).toBe(true);
    expect(original.getAttribute("aria-pressed")).toBe("true");
    expect(farmhouse.getAttribute("aria-pressed")).toBe("false");

    getElement("view-3d").dispatch("click");
    expect(toggle.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(stub.calls.setOpeningStyle).toEqual(["original"]);
    expect(stub.calls.setStorey).toHaveLength(1);

    toggle.dispatch("click");
    expect(popover.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.classList.contains("active")).toBe(true);

    const storeysBefore = stub.calls.setStorey.length;
    farmhouse.dispatch("click");
    expect(stub.calls.setOpeningStyle.at(-1)).toBe("farmhouse");
    expect(stub.calls.setStorey).toHaveLength(storeysBefore);
    expect(farmhouse.getAttribute("aria-pressed")).toBe("true");
    expect(farmhouse.classList.contains("active")).toBe(true);
    expect(original.getAttribute("aria-pressed")).toBe("false");
    expect(browser.storageValues["house-plan.viewer3d.openingStyle"]).toBe(
      "farmhouse",
    );

    modernBarn.dispatch("click");
    expect(stub.calls.setOpeningStyle.at(-1)).toBe("modern-barn");
    expect(modernBarn.getAttribute("aria-pressed")).toBe("true");
    expect(farmhouse.getAttribute("aria-pressed")).toBe("false");
    expect(browser.storageValues["house-plan.viewer3d.openingStyle"]).toBe(
      "modern-barn",
    );

    getElement("opening-style-close").dispatch("click");
    expect(popover.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    toggle.dispatch("click");
    expect(popover.hidden).toBe(false);
    getElement("view-2d").dispatch("click");
    expect(toggle.hidden).toBe(true);
    expect(popover.hidden).toBe(true);

    getElement("view-3d").dispatch("click");
    expect(toggle.hidden).toBe(false);
    expect(stub.calls.setOpeningStyle.at(-1)).toBe("modern-barn");
    expect(modernBarn.getAttribute("aria-pressed")).toBe("true");
  });

  it("migrates the legacy soft-classic stored style to farmhouse", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
      storage: {
        initial: { "house-plan.viewer3d.openingStyle": "soft-classic" },
      },
    });
    browser.getElement("view-3d").dispatch("click");
    expect(stub.calls.setOpeningStyle.at(-1)).toBe("farmhouse");
    expect(
      browser
        .getElement("opening-style-farmhouse")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(browser.storageValues["house-plan.viewer3d.openingStyle"]).toBe(
      "farmhouse",
    );
  });

  it("restores the stored style on load and falls back to original when localStorage is blocked or invalid", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub();
    const restored = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
      storage: {
        initial: { "house-plan.viewer3d.openingStyle": "mid-century" },
      },
    });
    restored.getElement("view-3d").dispatch("click");
    expect(stub.calls.setOpeningStyle.at(-1)).toBe("mid-century");
    expect(
      restored
        .getElement("opening-style-mid-century")
        .getAttribute("aria-pressed"),
    ).toBe("true");

    const invalidStub = makeViewer3dStub();
    const invalid = runViewerScript({
      plan,
      viewer3dFactory: invalidStub.factory,
      storage: { initial: { "house-plan.viewer3d.openingStyle": "prairie" } },
    });
    invalid.getElement("view-3d").dispatch("click");
    expect(invalidStub.calls.setOpeningStyle.at(-1)).toBe("original");
    expect(
      invalid.getElement("opening-style-original").getAttribute("aria-pressed"),
    ).toBe("true");

    for (const storage of [{ blocked: true }, { unavailable: true }] as const) {
      const blockedStub = makeViewer3dStub();
      const blocked = runViewerScript({
        plan,
        viewer3dFactory: blockedStub.factory,
        storage,
      });
      blocked.getElement("view-3d").dispatch("click");
      expect(blockedStub.calls.setOpeningStyle.at(-1)).toBe("original");
      blocked.getElement("opening-style-toggle").dispatch("click");
      expect(blocked.getElement("opening-style-popover").hidden).toBe(false);
      blocked.getElement("opening-style-modern-barn").dispatch("click");
      expect(blockedStub.calls.setOpeningStyle.at(-1)).toBe("modern-barn");
      expect(
        blocked
          .getElement("opening-style-modern-barn")
          .getAttribute("aria-pressed"),
      ).toBe("true");
    }
  });

  it("renders the opening style popover markup offline with zero innerHTML", () => {
    const browser = runViewerScript({ plan: twoStoreyPlan() });
    const html = browser.html;
    expect(html).toContain('id="opening-style-toggle"');
    expect(html).toContain('aria-controls="opening-style-popover"');
    expect(html).toContain('id="opening-style-popover"');
    for (const style of [
      "original",
      "farmhouse",
      "modern-barn",
      "japandi",
      "mid-century",
    ]) {
      expect(html).toContain(`id="opening-style-${style}"`);
      expect(html).toContain(`data-opening-style="${style}"`);
    }
    expect(html).not.toContain("prairie");
    expect(html).not.toContain("innerHTML");
    expect(html).toContain("house-plan.viewer3d.openingStyle");
    expect(html).toContain(".opening-style-popover{");
  });
});

describe("3D viewer first-person walk control", () => {
  it("toggles first-person walk, locks full walls, restores the prior wall mode and supports drag placement", () => {
    const plan = twoStoreyPlan();
    const upper = plan.levels.find((level) => level.name === "upper");
    expect(upper).toBeTruthy();
    if (!upper) return;
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const walk = getElement("walk-person");
    expect(walk.hidden).toBe(true);
    expect(walk.getAttribute("aria-pressed")).toBe("false");

    getElement("view-3d").dispatch("click");
    expect(walk.hidden).toBe(false);
    expect(walk.getAttribute("aria-label")).toBe(
      "Walk through in first person",
    );

    getElement("walls-section").dispatch("click");
    expect(stub.calls.setWallMode.at(-1)).toBe("section");

    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(1);
    stub.calls.onFirstPersonChange?.(true, "full");
    expect(walk.getAttribute("aria-pressed")).toBe("true");
    expect(walk.classList.contains("active")).toBe(true);
    expect(walk.getAttribute("aria-label")).toBe("Exit first-person walk");
    expect(getElement("walls-full").getAttribute("aria-pressed")).toBe("true");
    expect(getElement("walls-full").disabled).toBe(true);
    expect(getElement("walls-cutaway").disabled).toBe(true);
    expect(getElement("walls-section").disabled).toBe(true);

    getElement("walls-cutaway").dispatch("click");
    expect(stub.calls.setWallMode.at(-1)).toBe("section");

    const pill = getElement("level-pill");
    const upperPill = pill.children.find(
      (child) => child.textContent === "upper",
    );
    upperPill?.dispatch("click");
    expect(stub.calls.setStorey.at(-1)).toMatchObject({
      levelId: upper.id,
      levelName: "upper",
    });
    expect(walk.getAttribute("aria-pressed")).toBe("true");

    walk.dispatch("click");
    expect(stub.calls.exitFirstPerson).toBe(1);
    stub.calls.onFirstPersonChange?.(false, "section");
    expect(walk.getAttribute("aria-pressed")).toBe("false");
    expect(getElement("walls-section").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(getElement("walls-full").getAttribute("aria-pressed")).toBe("false");
    expect(getElement("walls-full").disabled).toBe(false);

    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 9,
    });
    walk.dispatch("pointermove", {
      clientX: 300,
      clientY: 420,
      pointerId: 9,
    });
    walk.dispatch("pointerup", {
      clientX: 500,
      clientY: 350,
      pointerId: 9,
    });
    expect(stub.calls.enterFirstPersonAtScreen).toEqual([
      { clientX: 500, clientY: 350 },
    ]);
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(1);

    stub.calls.onFirstPersonChange?.(true, "full");
    getElement("view-2d").dispatch("click");
    expect(stub.calls.exitFirstPerson).toBe(2);
    stub.calls.onFirstPersonChange?.(false, "section");
    expect(walk.hidden).toBe(true);
    expect(getElement("walls-section").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

describe("3D viewer first-person walk drag edge cases", () => {
  it("treats a fast pointerup without pointermove as a drag and releases capture on cancel", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const walk = getElement("walk-person");
    getElement("view-3d").dispatch("click");
    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 31,
    });
    walk.dispatch("pointerup", {
      clientX: 500,
      clientY: 350,
      pointerId: 31,
    });
    expect(walk.capturedPointers).toEqual([31]);
    expect(walk.releasedPointers).toEqual([31]);
    expect(stub.calls.enterFirstPersonAtScreen).toEqual([
      { clientX: 500, clientY: 350 },
    ]);
    expect(stub.calls.enterFirstPerson).toHaveLength(0);
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(0);

    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 41,
    });
    walk.dispatch("pointercancel", { pointerId: 41 });
    expect(walk.releasedPointers).toEqual([31, 41]);
  });

  it("suppresses the synthetic click after a failed out-of-canvas drop and allows the next real click", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub({ placementResult: false });
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const walk = getElement("walk-person");
    getElement("view-3d").dispatch("click");
    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 51,
    });
    walk.dispatch("pointermove", {
      clientX: 1200,
      clientY: 350,
      pointerId: 51,
    });
    walk.dispatch("pointerup", {
      clientX: 1200,
      clientY: 350,
      pointerId: 51,
    });
    expect(stub.calls.enterFirstPersonAtScreen).toEqual([
      { clientX: 1200, clientY: 350 },
    ]);
    expect(stub.calls.enterFirstPerson).toHaveLength(0);
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(0);

    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 52,
    });
    walk.dispatch("pointerup", {
      clientX: 100,
      clientY: 400,
      pointerId: 52,
    });
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(1);
  });

  it("clears drag click suppression after the current task for programmatic clicks", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub({ placementResult: false });
    const scheduled: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
      schedule: (callback) => scheduled.push(callback),
    });
    const { getElement } = browser;
    const walk = getElement("walk-person");
    getElement("view-3d").dispatch("click");
    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 61,
    });
    walk.dispatch("pointermove", {
      clientX: 1200,
      clientY: 350,
      pointerId: 61,
    });
    walk.dispatch("pointerup", {
      clientX: 1200,
      clientY: 350,
      pointerId: 61,
    });
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(0);
    while (scheduled.length > 0) scheduled.shift()?.();
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(1);
  });
});

describe("3D viewer Pegman drag-and-drop ghost", () => {
  it("shows the floating person ghost during mouse and touch drags, tracks the pointer and valid state, and hides it on drop", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub({
      previewResult: (clientX) => clientX < 600,
    });
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const walk = getElement("walk-person");
    const ghost = getElement("walk-drag-ghost");
    getElement("view-3d").dispatch("click");
    expect(ghost.hidden).toBe(true);

    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 71,
      pointerType: "mouse",
    });
    walk.dispatch("pointermove", {
      clientX: 102,
      clientY: 401,
      pointerId: 71,
      pointerType: "mouse",
    });
    expect(ghost.hidden).toBe(true);
    expect(stub.calls.previewFirstPersonDropAtScreen).toHaveLength(0);

    walk.dispatch("pointermove", {
      clientX: 300,
      clientY: 320,
      pointerId: 71,
      pointerType: "mouse",
    });
    expect(ghost.hidden).toBe(false);
    expect(ghost.style.left).toBe("300px");
    expect(ghost.style.top).toBe("320px");
    expect(ghost.getAttribute("data-valid")).toBe("true");
    expect(ghost.classList.contains("valid")).toBe(true);
    expect(ghost.classList.contains("invalid")).toBe(false);
    expect(walk.classList.contains("dragging")).toBe(true);
    expect(stub.calls.previewFirstPersonDropAtScreen.at(-1)).toEqual({
      clientX: 300,
      clientY: 320,
    });

    walk.dispatch("pointermove", {
      clientX: 850,
      clientY: 320,
      pointerId: 71,
      pointerType: "touch",
    });
    expect(ghost.hidden).toBe(false);
    expect(ghost.style.left).toBe("850px");
    expect(ghost.style.top).toBe("320px");
    expect(ghost.getAttribute("data-valid")).toBe("false");
    expect(ghost.classList.contains("invalid")).toBe(true);
    expect(ghost.classList.contains("valid")).toBe(false);

    walk.dispatch("pointermove", {
      clientX: 500,
      clientY: 350,
      pointerId: 71,
      pointerType: "touch",
    });
    expect(ghost.getAttribute("data-valid")).toBe("true");

    walk.dispatch("pointerup", {
      clientX: 500,
      clientY: 350,
      pointerId: 71,
      pointerType: "touch",
    });
    expect(ghost.hidden).toBe(true);
    expect(ghost.getAttribute("data-valid")).toBeNull();
    expect(ghost.classList.contains("valid")).toBe(false);
    expect(ghost.classList.contains("invalid")).toBe(false);
    expect(walk.classList.contains("dragging")).toBe(false);
    expect(stub.calls.clearFirstPersonDropPreview).toBeGreaterThanOrEqual(1);
    expect(stub.calls.enterFirstPersonAtScreen).toEqual([
      { clientX: 500, clientY: 350 },
    ]);
    expect(stub.calls.enterFirstPerson).toHaveLength(0);
  });

  it("cancels the ghost and preview on Escape and pointercancel without entering walk mode", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub({ placementResult: false });
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement, documentEvents } = browser;
    const walk = getElement("walk-person");
    const ghost = getElement("walk-drag-ghost");
    getElement("view-3d").dispatch("click");

    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 81,
    });
    walk.dispatch("pointermove", {
      clientX: 500,
      clientY: 350,
      pointerId: 81,
    });
    expect(ghost.hidden).toBe(false);
    documentEvents.dispatch("keydown", { key: "Escape" });
    expect(ghost.hidden).toBe(true);
    expect(walk.releasedPointers).toEqual([81]);
    expect(stub.calls.clearFirstPersonDropPreview).toBeGreaterThanOrEqual(1);
    expect(stub.calls.previewFirstPersonDropAtScreen.length).toBeGreaterThan(0);
    walk.dispatch("pointerup", {
      clientX: 500,
      clientY: 350,
      pointerId: 81,
    });
    expect(stub.calls.enterFirstPersonAtScreen).toHaveLength(0);
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(0);

    const clearsAfterEscape = stub.calls.clearFirstPersonDropPreview;
    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 82,
    });
    walk.dispatch("pointermove", {
      clientX: 500,
      clientY: 350,
      pointerId: 82,
    });
    expect(ghost.hidden).toBe(false);
    walk.dispatch("pointercancel", { pointerId: 82 });
    expect(ghost.hidden).toBe(true);
    expect(walk.releasedPointers).toEqual([81, 82]);
    expect(stub.calls.clearFirstPersonDropPreview).toBeGreaterThan(
      clearsAfterEscape,
    );
    expect(stub.calls.enterFirstPersonAtScreen).toHaveLength(0);
    expect(stub.calls.enterFirstPerson).toHaveLength(0);
  });

  it("does not start a placement drag while already walking and lets a click exit walk mode", () => {
    const plan = twoStoreyPlan();
    const stub = makeViewer3dStub();
    const browser = runViewerScript({ plan, viewer3dFactory: stub.factory });
    const { getElement } = browser;
    const walk = getElement("walk-person");
    const ghost = getElement("walk-drag-ghost");
    getElement("view-3d").dispatch("click");
    walk.dispatch("click");
    expect(stub.calls.enterFirstPerson).toHaveLength(1);
    stub.calls.onFirstPersonChange?.(true, "full");
    const previewsBefore = stub.calls.previewFirstPersonDropAtScreen.length;

    walk.dispatch("pointerdown", {
      clientX: 100,
      clientY: 400,
      pointerId: 91,
    });
    walk.dispatch("pointermove", {
      clientX: 500,
      clientY: 350,
      pointerId: 91,
    });
    walk.dispatch("pointerup", {
      clientX: 500,
      clientY: 350,
      pointerId: 91,
    });
    expect(ghost.hidden).toBe(true);
    expect(stub.calls.previewFirstPersonDropAtScreen).toHaveLength(
      previewsBefore,
    );
    expect(walk.capturedPointers).toEqual([]);
    walk.dispatch("click");
    expect(stub.calls.exitFirstPerson).toBe(1);
    expect(stub.calls.enterFirstPersonAtScreen).toHaveLength(0);
  });

  it("ships the floating ghost markup, grab cursors, and light/dark drop tokens", () => {
    const html = renderTwo();
    expect(html).toContain('id="walk-drag-ghost"');
    expect(html).toContain(".walk-drag-ghost{");
    expect(html).toContain(".walk-drag-ghost.valid{");
    expect(html).toContain(".walk-drag-ghost.invalid{");
    expect(html).toContain(".walk-btn{cursor:grab}");
    expect(html).toContain("Drag onto the 3D floor to place, or click to walk");
    expect(html).toContain("--walk-drop-accent:#b77355");
    expect(html).toContain("--walk-drop-accent:#d99570");
  });
});

describe("3D viewer Sun panel and compass", () => {
  const stateOf = (html: string): Record<string, unknown> => {
    const marker = 'id="house-plan-state">';
    const start = html.indexOf(marker);
    const end = html.indexOf("</script>", start);
    return JSON.parse(html.slice(start + marker.length, end)) as Record<
      string,
      unknown
    >;
  };

  it("renders the Sun toolbar button, popover controls, compass badge and site metadata in offline HTML", () => {
    const plan = {
      ...groundPlan(),
      site: {
        topAzimuthDeg: 135,
        location: {
          lat: 52.2297,
          lon: 21.0122,
          label: "Warsaw",
          timezone: "Europe/Warsaw",
        },
      },
    };
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("https://");
    expect(html).toContain('id="viewer-3d-compass"');
    expect(html).toContain('id="viewer-3d-compass-needle"');
    expect(html).toContain('id="sun-toggle"');
    expect(html).toContain('aria-controls="sun-popover"');
    expect(html).toMatch(/id="sun-toggle"[^>]*hidden/);
    expect(html).toContain('id="sun-popover"');
    expect(html).toContain('id="sun-mode-studio"');
    expect(html).toContain('id="sun-mode-sun"');
    expect(html).toContain('id="sun-date"');
    for (const season of ["Spring", "Summer", "Autumn", "Winter"])
      expect(html).toContain(`>${season}</button>`);
    expect(html).toContain('id="sun-sunrise"');
    expect(html).toContain('id="sun-noon"');
    expect(html).toContain('id="sun-sunset"');
    expect(html).toContain('id="sun-time"');
    expect(html).toContain('id="sun-play"');
    expect(html).toContain('id="sun-arc"');
    expect(html).toContain('id="sun-arc-path"');
    expect(html).toContain('id="sun-arc-dot"');
    expect(html).toContain('id="sun-day-length"');
    expect(html).toContain('id="sun-az-el"');
    expect(html).toContain('id="sun-top"');
    expect(html).toContain('id="sun-roof-shadow"');
    expect(html).toContain("Roof shadow");
    expect(html).toContain(".sun-popover{");
    expect(html).toContain(".sun-arc circle[hidden]{display:none}");
    expect(html).toContain("backdrop-filter:blur(18px)");

    const state = stateOf(html);
    const scene3d = state.scene3d as {
      siteOrientation: unknown;
      siteLocation: unknown;
    };
    expect(scene3d.siteOrientation).toEqual({
      topAzimuthDeg: 135,
      isExplicit: true,
    });
    expect(scene3d.siteLocation).toEqual({
      lat: 52.2297,
      lon: 21.0122,
      label: "Warsaw",
      timezone: "Europe/Warsaw",
      isDefault: false,
    });

    const defaultHtml = renderHtmlDocument({
      plan: groundPlan(),
      sidecar: emptySidecar(groundPlan().revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    const defaultScene3d = (
      stateOf(defaultHtml) as {
        scene3d: { siteOrientation: unknown; siteLocation: unknown };
      }
    ).scene3d;
    expect(defaultScene3d.siteOrientation).toEqual({
      topAzimuthDeg: 0,
      isExplicit: false,
    });
    expect(defaultScene3d.siteLocation).toEqual({
      lat: 52,
      lon: 19.5,
      label: null,
      timezone: "Europe/Warsaw",
      isDefault: true,
    });
  });

  it("drives Studio/Sun lighting, location/date/season/time controls, play animation and Roof shadow from the popover", () => {
    const plan: HousePlan = {
      ...groundPlan(),
      site: {
        topAzimuthDeg: 135,
        location: {
          lat: 52.2297,
          lon: 21.0122,
          label: "Warsaw",
          timezone: "Europe/Warsaw",
        },
      },
    };
    const stub = makeViewer3dStub();
    const scheduled: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
      schedule: (callback) => {
        scheduled.push(callback);
      },
    });
    const { getElement } = browser;
    const sunToggle = getElement("sun-toggle");
    const sunPopover = getElement("sun-popover");
    expect(sunToggle.hidden).toBe(true);
    expect(sunPopover.hidden).toBe(true);

    getElement("view-3d").dispatch("click");
    expect(sunToggle.hidden).toBe(false);
    expect(stub.calls.setSiteOrientation).toContain(135);
    expect(stub.calls.setLightingMode).toEqual(["studio"]);
    expect(stub.calls.setRoofShadowEnabled).toEqual([false]);

    stub.calls.onCompassHeadingChange?.(315);
    expect(String(getElement("viewer-3d-compass-needle").style.transform)).toBe(
      "rotate(315deg)",
    );

    sunToggle.dispatch("click");
    expect(sunPopover.hidden).toBe(false);
    expect(sunToggle.getAttribute("aria-expanded")).toBe("true");
    expect(getElement("sun-location").textContent).toBe(
      "Warsaw · 52.2°N 21.0°E",
    );
    expect(getElement("sun-top").textContent).toBe("Top: SE (135°)");
    expect(getElement("sun-mode-studio").classList.contains("active")).toBe(
      true,
    );
    expect(getElement("sun-roof-shadow").checked).toBe(false);
    expect(getElement("sun-roof-shadow").disabled).toBe(true);
    expect(getElement("sun-time").value).toBe("720");
    expect(getElement("sun-time-readout").textContent).toBe("12:00");

    const dateInput = getElement("sun-date");
    dateInput.value = "2025-06-21";
    dateInput.dispatch("change");
    expect(getElement("sun-season-summer").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(getElement("sun-day-length").textContent).toMatch(/^Day 16h /);
    expect(getElement("sun-sunrise").textContent).not.toBe("--:--");
    expect(getElement("sun-noon").textContent).not.toBe("--:--");
    expect(getElement("sun-sunset").textContent).not.toBe("--:--");
    const summerArc = getElement("sun-arc-path").getAttribute("d");
    expect(summerArc).toContain("Q");
    expect(
      Number(getElement("sun-arc-dot").getAttribute("cx")),
    ).toBeGreaterThan(0);

    getElement("sun-season-winter").dispatch("click");
    expect(dateInput.value).toBe("2025-12-21");
    expect(getElement("sun-season-winter").classList.contains("active")).toBe(
      true,
    );
    expect(getElement("sun-season-summer").classList.contains("active")).toBe(
      false,
    );
    expect(getElement("sun-day-length").textContent).toMatch(/^Day 7h /);

    getElement("sun-mode-sun").dispatch("click");
    expect(stub.calls.setLightingMode.at(-1)).toBe("sun");
    expect(stub.calls.setRoofShadowEnabled.at(-1)).toBe(true);
    expect(getElement("sun-roof-shadow").checked).toBe(true);
    expect(getElement("sun-roof-shadow").disabled).toBe(false);
    expect(getElement("sun-mode-sun").classList.contains("active")).toBe(true);
    const winterLighting = stub.calls.setSolarLighting.at(-1) as {
      sunDirection: { x: number; y: number; z: number };
      elevationDeg: number;
    };
    expect(winterLighting.elevationDeg).toBeGreaterThan(10);
    expect(winterLighting.elevationDeg).toBeLessThan(20);
    expect(winterLighting.sunDirection.y).toBeGreaterThan(0);

    dateInput.value = "2025-06-21";
    dateInput.dispatch("change");
    const summerLighting = stub.calls.setSolarLighting.at(-1) as {
      sunDirection: { x: number; y: number; z: number };
      elevationDeg: number;
    };
    expect(summerLighting.elevationDeg).toBeGreaterThan(55);
    expect(
      Math.hypot(
        summerLighting.sunDirection.x,
        summerLighting.sunDirection.y,
        summerLighting.sunDirection.z,
      ),
    ).toBeCloseTo(1, 6);

    const slider = getElement("sun-time");
    slider.value = "735";
    slider.dispatch("input");
    expect(getElement("sun-time-readout").textContent).toBe("12:15");
    expect(getElement("sun-az-el").textContent).toMatch(/^Az \d+° · Alt \d+°$/);

    getElement("sun-roof-shadow").checked = false;
    getElement("sun-roof-shadow").dispatch("change");
    expect(stub.calls.setRoofShadowEnabled.at(-1)).toBe(false);

    const timeBefore = getElement("sun-time-readout").textContent;
    getElement("sun-play").dispatch("click");
    expect(getElement("sun-play").textContent).toBe("⏸");
    expect(scheduled.length).toBeGreaterThan(0);
    scheduled.shift()?.();
    expect(getElement("sun-time-readout").textContent).not.toBe(timeBefore);
    expect(scheduled.length).toBeGreaterThan(0);
    getElement("sun-play").dispatch("click");
    expect(getElement("sun-play").textContent).toBe("▶");
    const pendingCount = scheduled.length;
    const pending = scheduled.shift();
    pending?.();
    expect(scheduled.length).toBe(Math.max(0, pendingCount - 1));

    getElement("sun-mode-studio").dispatch("click");
    expect(stub.calls.setLightingMode.at(-1)).toBe("studio");
    expect(stub.calls.setRoofShadowEnabled.at(-1)).toBe(false);
    expect(getElement("sun-roof-shadow").checked).toBe(false);
    expect(getElement("sun-roof-shadow").disabled).toBe(true);

    getElement("sun-mode-sun").dispatch("click");
    getElement("sun-play").dispatch("click");
    expect(getElement("sun-play").textContent).toBe("⏸");
    getElement("view-2d").dispatch("click");
    expect(sunPopover.hidden).toBe(true);
    expect(sunToggle.hidden).toBe(true);
    expect(getElement("sun-play").textContent).toBe("▶");
  });

  it("delegates Sun calculations to the bundled HousePlanViewer3d solar API", () => {
    const stub = makeViewer3dStub();
    const originalCompute = stub.factory.computeSolarPosition;
    let positionCalls = 0;
    stub.factory.computeSolarPosition = (
      input: Parameters<typeof originalCompute>[0],
    ) => {
      positionCalls += 1;
      return originalCompute(input);
    };
    const browser = runViewerScript({
      plan: groundPlan(),
      viewer3dFactory: stub.factory,
    });
    browser.getElement("view-3d").dispatch("click");
    browser.getElement("sun-toggle").dispatch("click");
    expect(positionCalls).toBeGreaterThan(0);
    expect(browser.getElement("sun-location").textContent).toBe(
      "Default · 52.0°N 19.5°E (set via CLI)",
    );
  });

  it("shows the default Central Poland location when the plan has no site location", () => {
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan: groundPlan(),
      viewer3dFactory: stub.factory,
    });
    browser.getElement("view-3d").dispatch("click");
    browser.getElement("sun-toggle").dispatch("click");
    expect(browser.getElement("sun-location").textContent).toBe(
      "Default · 52.0°N 19.5°E (set via CLI)",
    );
    expect(browser.getElement("sun-top").textContent).toBe("Top: N (0°)");
    expect(stub.calls.setSiteOrientation).toContain(0);
  });

  it("derives a longitude offset for a custom location without a timezone", () => {
    const plan: HousePlan = {
      ...groundPlan(),
      site: {
        location: { lat: 40.7, lon: -74, label: "New York" },
      },
    };
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
    });
    browser.getElement("view-3d").dispatch("click");
    browser.getElement("sun-toggle").dispatch("click");
    const dateInput = browser.getElement("sun-date");
    dateInput.value = "2025-06-21";
    dateInput.dispatch("change");
    const noonHour = Number(
      browser.getElement("sun-noon").textContent.split(":")[0],
    );
    expect(noonHour).toBeGreaterThanOrEqual(11);
    expect(noonHour).toBeLessThanOrEqual(13);
    const sunrise = browser.getElement("sun-sunrise").textContent;
    expect(Number(sunrise.split(":")[0])).toBeLessThan(6);
  });

  it("hides the sun-arc dot during polar day and polar night", () => {
    const plan: HousePlan = {
      ...groundPlan(),
      site: {
        location: { lat: 80, lon: 15, label: "Svalbard" },
      },
    };
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan,
      viewer3dFactory: stub.factory,
    });
    browser.getElement("view-3d").dispatch("click");
    browser.getElement("sun-toggle").dispatch("click");
    const dateInput = browser.getElement("sun-date");
    const polarStates: readonly (readonly [string, string])[] = [
      ["2025-06-21", "Polar day"],
      ["2025-12-21", "Polar night"],
    ];
    for (const [date, label] of polarStates) {
      dateInput.value = date;
      dateInput.dispatch("change");
      expect(browser.getElement("sun-polar-state").textContent).toBe(label);
      expect(browser.getElement("sun-arc-path").getAttribute("d")).toBe(
        "M 10 54 L 250 54",
      );
      const dot = browser.getElement("sun-arc-dot");
      expect(dot.getAttribute("hidden")).toBe("");
      expect(dot.style.display).toBe("none");
    }
    dateInput.value = "2025-03-20";
    dateInput.dispatch("change");
    const visibleDot = browser.getElement("sun-arc-dot");
    expect(visibleDot.getAttribute("hidden")).toBeNull();
    expect(visibleDot.style.display).toBe("");
  });
});

describe("floating 3D popover dragging", () => {
  it("drags the sun popover by its header, clamps inside the viewport, follows window fallback pointers and preserves the position across close, reopen and resize", () => {
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan: groundPlan(),
      viewer3dFactory: stub.factory,
      innerWidth: 1000,
      innerHeight: 800,
    });
    const { getElement, setViewport, dispatchWindow } = browser;
    expect(browser.html).toContain(
      ".sun-head{display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none}",
    );
    expect(browser.html).toContain(".sun-head.dragging{cursor:grabbing}");

    getElement("view-3d").dispatch("click");
    getElement("sun-toggle").dispatch("click");
    const popover = getElement("sun-popover");
    const head = getElement("sun-head");
    popover.boundingRect = { left: 200, top: 100, width: 316, height: 260 };
    expect(popover.hidden).toBe(false);

    let stopped = 0;
    head.dispatch("pointerdown", {
      pointerId: 7,
      pointerType: "mouse",
      button: 0,
      clientX: 250,
      clientY: 120,
      stopPropagation: () => {
        stopped += 1;
      },
    });
    expect(stopped).toBe(1);
    expect(head.capturedPointers).toContain(7);
    expect(head.classList.contains("dragging")).toBe(true);
    head.dispatch("pointermove", {
      pointerId: 7,
      clientX: 300,
      clientY: 170,
    });
    expect(popover.style.left).toBe("250px");
    expect(popover.style.top).toBe("150px");
    expect(popover.style.bottom).toBe("auto");
    expect(popover.style.transform).toBe("none");
    head.dispatch("pointerup", { pointerId: 7, clientX: 300, clientY: 170 });
    expect(head.releasedPointers).toContain(7);
    expect(head.classList.contains("dragging")).toBe(false);

    head.dispatch("pointerdown", {
      pointerId: 8,
      button: 0,
      clientX: 300,
      clientY: 150,
    });
    head.dispatch("pointermove", {
      pointerId: 8,
      clientX: 3000,
      clientY: 3000,
    });
    expect(popover.style.left).toBe("676px");
    expect(popover.style.top).toBe("532px");
    head.dispatch("pointerup", { pointerId: 8, clientX: 3000, clientY: 3000 });

    head.dispatch("pointerdown", {
      pointerId: 9,
      button: 0,
      clientX: 500,
      clientY: 500,
    });
    head.dispatch("pointermove", {
      pointerId: 9,
      clientX: -5000,
      clientY: -5000,
    });
    expect(popover.style.left).toBe("8px");
    expect(popover.style.top).toBe("8px");
    head.dispatch("pointerup", {
      pointerId: 9,
      clientX: -5000,
      clientY: -5000,
    });

    head.dispatch("pointerdown", {
      pointerId: 10,
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    dispatchWindow("pointermove", {
      pointerId: 10,
      clientX: 150,
      clientY: 160,
    });
    expect(popover.style.left).toBe("58px");
    expect(popover.style.top).toBe("68px");
    dispatchWindow("pointerup", {
      pointerId: 10,
      clientX: 150,
      clientY: 160,
    });
    expect(head.releasedPointers).toContain(10);

    getElement("sun-close").dispatch("click");
    expect(popover.hidden).toBe(true);
    getElement("sun-toggle").dispatch("click");
    expect(popover.hidden).toBe(false);
    expect(popover.style.left).toBe("58px");
    expect(popover.style.top).toBe("68px");

    setViewport(320, 300);
    dispatchWindow("resize");
    expect(popover.style.width).toBe("304px");
    expect(popover.style.left).toBe("8px");
    expect(popover.style.top).toBe("32px");
    expect(
      Number.parseFloat(String(popover.style.left)),
    ).toBeGreaterThanOrEqual(8);
    expect(
      Number.parseFloat(String(popover.style.left)) +
        Number.parseFloat(String(popover.style.width)),
    ).toBeLessThanOrEqual(320 - 8);

    const leftBefore = popover.style.left;
    const topBefore = popover.style.top;
    let interactiveStopped = 0;
    head.dispatch("pointerdown", {
      pointerId: 31,
      button: 0,
      clientX: 40,
      clientY: 50,
      target: getElement("sun-close"),
      stopPropagation: () => {
        interactiveStopped += 1;
      },
    });
    expect(interactiveStopped).toBe(1);
    expect(head.classList.contains("dragging")).toBe(false);
    expect(head.capturedPointers).not.toContain(31);
    head.dispatch("pointermove", {
      pointerId: 31,
      clientX: 140,
      clientY: 150,
    });
    expect(popover.style.left).toBe(leftBefore);
    expect(popover.style.top).toBe(topBefore);

    head.dispatch("pointerdown", {
      pointerId: 32,
      button: 0,
      clientX: 40,
      clientY: 50,
      target: getElement("sun-mode-sun"),
    });
    expect(head.classList.contains("dragging")).toBe(false);
    expect(head.capturedPointers).not.toContain(32);
    head.dispatch("pointermove", {
      pointerId: 32,
      clientX: 140,
      clientY: 150,
    });
    expect(popover.style.left).toBe(leftBefore);
    expect(popover.style.top).toBe(topBefore);
  });

  it("drags the opening style popover by its header, clamps inside the viewport and preserves the position across close, reopen and resize", () => {
    const stub = makeViewer3dStub();
    const browser = runViewerScript({
      plan: twoStoreyPlan(),
      viewer3dFactory: stub.factory,
      innerWidth: 900,
      innerHeight: 700,
    });
    const { getElement, setViewport, dispatchWindow } = browser;
    expect(browser.html).toContain(
      ".opening-style-head{display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none}",
    );
    expect(browser.html).toContain(
      ".opening-style-head.dragging{cursor:grabbing}",
    );

    getElement("view-3d").dispatch("click");
    getElement("opening-style-toggle").dispatch("click");
    const popover = getElement("opening-style-popover");
    const head = getElement("opening-style-head");
    popover.boundingRect = { left: 300, top: 200, width: 304, height: 280 };
    expect(popover.hidden).toBe(false);

    head.dispatch("pointerdown", {
      pointerId: 41,
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    head.dispatch("pointermove", {
      pointerId: 41,
      clientX: 160,
      clientY: 140,
    });
    expect(popover.style.left).toBe("360px");
    expect(popover.style.top).toBe("240px");
    expect(popover.style.bottom).toBe("auto");
    expect(popover.style.transform).toBe("none");
    head.dispatch("pointerup", { pointerId: 41, clientX: 160, clientY: 140 });
    expect(head.capturedPointers).toContain(41);
    expect(head.releasedPointers).toContain(41);

    head.dispatch("pointerdown", {
      pointerId: 42,
      button: 0,
      clientX: 200,
      clientY: 200,
    });
    head.dispatch("pointermove", {
      pointerId: 42,
      clientX: 5000,
      clientY: 5000,
    });
    expect(popover.style.left).toBe("588px");
    expect(popover.style.top).toBe("412px");
    head.dispatch("pointerup", { pointerId: 42, clientX: 5000, clientY: 5000 });

    head.dispatch("pointerdown", {
      pointerId: 43,
      button: 0,
      clientX: 300,
      clientY: 300,
    });
    head.dispatch("pointermove", {
      pointerId: 43,
      clientX: -5000,
      clientY: -5000,
    });
    expect(popover.style.left).toBe("8px");
    expect(popover.style.top).toBe("8px");
    head.dispatch("pointerup", {
      pointerId: 43,
      clientX: -5000,
      clientY: -5000,
    });

    head.dispatch("pointerdown", {
      pointerId: 44,
      button: 0,
      clientX: 100,
      clientY: 100,
    });
    head.dispatch("pointermove", {
      pointerId: 44,
      clientX: 500,
      clientY: 350,
    });
    expect(popover.style.left).toBe("408px");
    expect(popover.style.top).toBe("258px");
    head.dispatch("pointerup", { pointerId: 44, clientX: 500, clientY: 350 });

    getElement("opening-style-close").dispatch("click");
    expect(popover.hidden).toBe(true);
    getElement("opening-style-toggle").dispatch("click");
    expect(popover.hidden).toBe(false);
    expect(popover.style.left).toBe("408px");
    expect(popover.style.top).toBe("258px");

    setViewport(390, 844);
    dispatchWindow("resize");
    expect(popover.style.width).toBe("304px");
    expect(popover.style.left).toBe("78px");
    expect(popover.style.top).toBe("258px");
    expect(
      Number.parseFloat(String(popover.style.left)) +
        Number.parseFloat(String(popover.style.width)),
    ).toBeLessThanOrEqual(390 - 8);

    const leftBefore = popover.style.left;
    const topBefore = popover.style.top;
    head.dispatch("pointerdown", {
      pointerId: 51,
      button: 0,
      clientX: 120,
      clientY: 120,
      target: getElement("opening-style-close"),
    });
    expect(head.classList.contains("dragging")).toBe(false);
    expect(head.capturedPointers).not.toContain(51);
    head.dispatch("pointermove", {
      pointerId: 51,
      clientX: 220,
      clientY: 220,
    });
    expect(popover.style.left).toBe(leftBefore);
    expect(popover.style.top).toBe(topBefore);
  });
});

const legendObject = (
  id: string,
  name: string,
  label: string,
  x: number,
  y: number,
) => ({
  id,
  name,
  label,
  center: { x, y },
  width: 55,
  depth: 45,
  rotation: 0 as const,
});

const legendGroundPlan = (): HousePlan => {
  const base = groundPlan();
  const levelId = base.levels[0]?.id ?? "";
  return {
    ...base,
    storeys: base.storeys.map((storey) =>
      storey.levelId === levelId
        ? {
            ...storey,
            objects: [
              legendObject(
                "ob-basin",
                "basin",
                "Umywalka o bardzo długim opisie 55×45 / front S",
                300,
                200,
              ),
            ],
            annotations: [
              {
                id: "an-ground",
                name: "note-ground",
                text: "Uwaga: zachować wentylację",
                at: { x: 30, y: 30 },
              },
            ],
            dimensions: [
              {
                id: "dim-ground",
                name: "dim",
                a: { x: 0, y: 0 },
                b: { x: 600, y: 0 },
                offset: -120,
              },
            ],
          }
        : storey,
    ),
  };
};

const groundLegendTwoStoreyPlan = (): HousePlan => {
  const base = twoStoreyPlan();
  const ground = base.levels.find((level) => level.name === "ground");
  if (!ground) return base;
  return {
    ...base,
    storeys: base.storeys.map((storey) =>
      storey.levelId === ground.id
        ? {
            ...storey,
            objects: [
              legendObject("ob-g1", "basin", "Umywalka parter", 300, 200),
            ],
            annotations: [
              {
                id: "an-g",
                name: "note-g",
                text: "Uwaga parter",
                at: { x: 30, y: 30 },
              },
            ],
          }
        : storey,
    ),
  };
};

const legendTwoLevelPlan = (): HousePlan => {
  const base = groundLegendTwoStoreyPlan();
  const ground = base.levels.find((level) => level.name === "ground");
  const upper = base.levels.find((level) => level.name === "upper");
  if (!ground || !upper) return base;
  return {
    ...base,
    storeys: base.storeys.map((storey) => {
      if (storey.levelId === ground.id)
        return {
          ...storey,
          objects: [
            legendObject("ob-g1", "basin", "Umywalka parter", 300, 200),
            legendObject("ob-g2", "tap", "Bateria parter", 360, 200),
          ],
          annotations: [
            {
              id: "an-g",
              name: "note-g",
              text: "Uwaga parter",
              at: { x: 30, y: 30 },
            },
          ],
        };
      if (storey.levelId === upper.id)
        return {
          ...storey,
          objects: [legendObject("ob-u1", "bed", "Łóżko piętro", 300, 200)],
          annotations: [
            {
              id: "an-u",
              name: "note-u",
              text: "Uwaga piętro",
              at: { x: 30, y: 30 },
            },
          ],
        };
      return storey;
    }),
  };
};

describe("collapsible 2D legend", () => {
  it("renders legend markup in offline and served documents and stays hidden when empty", () => {
    const plan = groundPlan();
    for (const served of [false, true]) {
      const html = renderHtmlDocument({
        plan,
        sidecar: emptySidecar(plan.revision),
        style: "presentation",
        served,
        assetsBase: served ? "/api/assets/" : "./",
        ...(served
          ? {
              apiBase: "/api/comments",
              versionsApi: "/api/versions",
            }
          : {}),
      });
      expect(html).toContain('id="legend-toggle"');
      expect(html).toContain('id="legend-count"');
      expect(html).toContain('id="legend-panel"');
      expect(html).toContain('id="legend-panel-count"');
      expect(html).toContain('id="legend-body"');
      expect(html).toContain('id="legend-close"');
      expect(html).toMatch(/id="legend-toggle"[^>]* hidden/);
      expect(html).not.toContain("innerHTML");
    }
    const browser = runViewerScript({ plan });
    expect(browser.getElement("legend-toggle").hidden).toBe(true);
    expect(browser.getElement("legend-panel").hidden).toBe(true);
    expect(browser.getElement("legend-count").textContent).toBe("0");
  });

  it("shows the item count, toggles the side panel, renders sections and closes on Escape or close button", () => {
    const plan = legendGroundPlan();
    const html = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(html).not.toMatch(/id="legend-toggle"[^>]* hidden/);
    expect(html).toContain(
      '>Legend <span id="legend-count" class="count">3</span>',
    );

    const browser = runViewerScript({ plan });
    const toggle = browser.getElement("legend-toggle");
    const panel = browser.getElement("legend-panel");
    expect(toggle.hidden).toBe(false);
    expect(browser.getElement("legend-count").textContent).toBe("3");
    expect(panel.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    toggle.dispatch("click");
    expect(panel.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(browser.getElement("legend-panel-count").textContent).toBe("3");
    const body = browser.getElement("legend-body");
    expect(findAllClass(body, "legend-row")).toHaveLength(1);
    expect(findClass(body, "legend-key")?.textContent).toBe("O1");
    expect(collectText(body)).toContain(
      "Umywalka o bardzo długim opisie 55×45 / front S",
    );
    expect(collectText(body)).toContain("Uwaga: zachować wentylację");
    expect(collectText(body)).toContain("dim: 600 cm");
    expect(
      findAllClass(body, "legend-section-title").map((node) =>
        (node.textContent ?? "").trim(),
      ),
    ).toEqual(["Objects", "Notes", "Dimensions"]);

    toggle.dispatch("click");
    expect(panel.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    toggle.dispatch("click");
    browser.getElement("legend-close").dispatch("click");
    expect(panel.hidden).toBe(true);

    toggle.dispatch("click");
    expect(panel.hidden).toBe(false);
    browser.documentEvents.dispatch("keydown", { key: "Escape" });
    expect(panel.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(browser.document.activeElement).toBe(toggle);
    expect(browser.html).not.toContain("innerHTML");
  });

  it("renders hostile legend labels and annotations via textContent without creating markup", () => {
    const base = legendGroundPlan();
    const hostileLabel = '<img src=x onerror="window.__legendXss=1">';
    const hostileNote = "</span><script>window.__legendXss=2</script>";
    const plan: HousePlan = {
      ...base,
      storeys: base.storeys.map((storey) => ({
        ...storey,
        objects: storey.objects.map((object) => ({
          ...object,
          label: hostileLabel,
        })),
        annotations: storey.annotations.map((annotation) => ({
          ...annotation,
          text: hostileNote,
        })),
      })),
    };
    const browser = runViewerScript({ plan });
    browser.getElement("legend-toggle").dispatch("click");
    const body = browser.getElement("legend-body");
    expect(collectText(body)).toContain(hostileLabel);
    expect(collectText(body)).toContain(hostileNote);
    expect(findAllTags(body, "img")).toHaveLength(0);
    expect(findAllTags(body, "script")).toHaveLength(0);
    expect(browser.html).not.toContain(hostileLabel);
    expect(browser.html).not.toContain("innerHTML");
  });

  it("updates the legend count and contents on level switch and hides it on an empty level", () => {
    const browser = runViewerScript({ plan: legendTwoLevelPlan() });
    const toggle = browser.getElement("legend-toggle");
    const panel = browser.getElement("legend-panel");
    expect(toggle.hidden).toBe(false);
    expect(browser.getElement("legend-count").textContent).toBe("3");
    toggle.dispatch("click");
    const body = browser.getElement("legend-body");
    expect(collectText(body)).toContain("Uwaga parter");
    expect(collectText(body)).toContain("Umywalka parter");
    expect(findAllClass(body, "legend-row")).toHaveLength(2);

    const upperPill = browser
      .getElement("level-pill")
      .children.find((child) => child.textContent === "upper");
    expect(upperPill).toBeTruthy();
    upperPill?.dispatch("click");
    expect(browser.getElement("legend-count").textContent).toBe("2");
    expect(toggle.hidden).toBe(false);
    expect(panel.hidden).toBe(false);
    expect(collectText(body)).toContain("Uwaga piętro");
    expect(collectText(body)).not.toContain("Uwaga parter");
    expect(findAllClass(body, "legend-row")).toHaveLength(1);

    const emptyBrowser = runViewerScript({ plan: groundLegendTwoStoreyPlan() });
    expect(emptyBrowser.getElement("legend-toggle").hidden).toBe(false);
    emptyBrowser.getElement("legend-toggle").dispatch("click");
    expect(emptyBrowser.getElement("legend-panel").hidden).toBe(false);
    const emptyUpper = emptyBrowser
      .getElement("level-pill")
      .children.find((child) => child.textContent === "upper");
    emptyUpper?.dispatch("click");
    expect(emptyBrowser.getElement("legend-toggle").hidden).toBe(true);
    expect(emptyBrowser.getElement("legend-panel").hidden).toBe(true);
  });

  it("hides the legend toggle and panel in 3D mode and restores them in 2D", () => {
    const browser = runViewerScript({
      plan: legendGroundPlan(),
      viewer3dFactory: {
        createViewer3dRuntime() {
          throw new Error("WebGL is unavailable in this browser.");
        },
      },
    });
    const toggle = browser.getElement("legend-toggle");
    const panel = browser.getElement("legend-panel");
    toggle.dispatch("click");
    expect(panel.hidden).toBe(false);
    browser.getElement("view-3d").dispatch("click");
    expect(toggle.hidden).toBe(true);
    expect(panel.hidden).toBe(true);
    browser.getElement("view-2d").dispatch("click");
    expect(toggle.hidden).toBe(false);
    expect(panel.hidden).toBe(false);
  });

  it("highlights matching 2D object nodes on legend row hover, focus and click", () => {
    const plan = legendGroundPlan();
    const objectId = plan.storeys[0]?.objects[0]?.id ?? "";
    const browser = runViewerScript({ plan });
    browser.getElement("legend-toggle").dispatch("click");
    const row = findAllClass(
      browser.getElement("legend-body"),
      "legend-row",
    ).find(
      (candidate) => candidate.getAttribute("data-object-id") === objectId,
    );
    expect(row).toBeTruthy();
    const nodes: FakeSvgElement[] = [];
    for (let index = 0; index < 2; index += 1) {
      const node = new FakeSvgElement("g");
      node.setAttribute("data-kind", "object");
      node.setAttribute("data-id", objectId);
      browser.svg.appendChild(node);
      nodes.push(node);
    }
    const unrelated = new FakeSvgElement("g");
    unrelated.setAttribute("data-kind", "object");
    unrelated.setAttribute("data-id", "other-object");
    browser.svg.appendChild(unrelated);

    row?.dispatch("mouseenter");
    for (const node of nodes)
      expect(node.classList.contains("legend-highlight")).toBe(true);
    expect(unrelated.classList.contains("legend-highlight")).toBe(false);
    row?.dispatch("mouseleave");
    for (const node of nodes)
      expect(node.classList.contains("legend-highlight")).toBe(false);
    row?.dispatch("focus");
    for (const node of nodes)
      expect(node.classList.contains("legend-highlight")).toBe(true);
    row?.dispatch("blur");
    for (const node of nodes)
      expect(node.classList.contains("legend-highlight")).toBe(false);
    row?.dispatch("click");
    for (const node of nodes)
      expect(node.classList.contains("legend-highlight")).toBe(true);
    browser.getElement("legend-close").dispatch("click");
    for (const node of nodes)
      expect(node.classList.contains("legend-highlight")).toBe(false);
  });

  it("updates legend data in place on live 2D refresh while preserving open or closed state", async () => {
    const plan = legendGroundPlan();
    const levelId = plan.levels[0]?.id ?? "";
    let revision = plan.revision + 1;
    let legend = {
      objects: [
        {
          key: "O1",
          objectId: "ob-new",
          name: "lamp",
          label: "Nowa lampa",
        },
      ],
      annotations: ["Nowa notatka"],
      deferredDimensions: [],
    };
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      schedule: (callback) => tasks.push(callback),
      fetch: async (url) => {
        if (String(url) === "/api/plan") {
          return Response.json({
            ok: true,
            type: "plan.view",
            data: {
              planRevision: revision,
              levels: [
                {
                  id: levelId,
                  name: "ground",
                  order: 0,
                  svg: `<svg class="plan-svg" viewBox="0 0 700 500" data-plan-revision="${revision}"></svg>`,
                  legend,
                },
              ],
              entities: {},
              scene3d: { units: "cm", storeys: [] },
            },
          });
        }
        return Response.json({
          ok: true,
          data: {
            planRevision: revision,
            eventSeq: revision,
            watcherConnected: true,
            watcherDeliveredSeq: null,
            threads: [],
          },
        });
      },
    });
    const flush = async () => {
      for (let index = 0; index < 8; index += 1)
        await new Promise<void>((resolve) => setImmediate(resolve));
    };
    browser.getElement("legend-toggle").dispatch("click");
    expect(browser.getElement("legend-panel").hidden).toBe(false);
    await flush();
    expect(browser.getElement("legend-panel").hidden).toBe(false);
    expect(browser.getElement("legend-count").textContent).toBe("2");
    const body = browser.getElement("legend-body");
    expect(collectText(body)).toContain("Nowa lampa");
    expect(collectText(body)).toContain("Nowa notatka");
    expect(collectText(body)).not.toContain("Uwaga: zachować wentylację");

    browser.getElement("legend-close").dispatch("click");
    expect(browser.getElement("legend-panel").hidden).toBe(true);
    revision = plan.revision + 2;
    legend = {
      objects: [
        {
          key: "O1",
          objectId: "ob-new",
          name: "lamp",
          label: "Nowa lampa",
        },
        { key: "O2", objectId: "ob-chair", name: "chair", label: "Krzesło" },
      ],
      annotations: [],
      deferredDimensions: [],
    };
    const pending = tasks.splice(0);
    for (const callback of pending) callback();
    await flush();
    expect(browser.getElement("legend-panel").hidden).toBe(true);
    expect(browser.getElement("legend-toggle").hidden).toBe(false);
    expect(browser.getElement("legend-count").textContent).toBe("2");
    expect(collectText(body)).toContain("Krzesło");
    expect(collectText(body)).not.toContain("Nowa notatka");
  });
});

describe("2D entity index rotated object hit-testing", () => {
  it("does not false-hit the empty AABB corner of a 45 degree object", () => {
    const base = groundPlan();
    const plan: HousePlan = {
      ...base,
      storeys: base.storeys.map((storey) => ({
        ...storey,
        objects: storey.objects.map((object) => ({
          ...object,
          center: { x: 300, y: 200 },
          width: 200,
          depth: 40,
          rotation: 45,
        })),
      })),
    };
    const levelId = plan.levels[0]?.id ?? "";
    const catalog = new PlanEntityCatalog(plan, levelId);
    const objectsIn = (bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) =>
      catalog.intersecting(bounds).filter((entity) => entity.kind === "object");
    expect(objectsIn({ x: 215, y: 275, width: 10, height: 10 })).toEqual([]);
    expect(objectsIn({ x: 295, y: 195, width: 10, height: 10 })).toHaveLength(
      1,
    );
  });
});
