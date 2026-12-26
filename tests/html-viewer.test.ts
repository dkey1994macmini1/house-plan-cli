import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  disabled = false;
  hidden = true;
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
  levelView: FakeSvgElement | null = null;
  clickNode: FakeSvgElement | null = null;
  containsResult = false;
  queryResult: FakeSvgElement | null = null;
  popoverOpen = false;
  constructor(readonly tagName: string) {}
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
    return {
      inverse: () => ({
        apply: (screenX: number, screenY: number) => ({
          x: box.x + ((screenX - rect.left) / rect.width) * box.width,
          y: box.y + ((screenY - rect.top) / rect.height) * box.height,
        }),
      }),
    };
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
  }> = {},
) => {
  const plan = options.plan ?? groundPlan();
  const html = renderHtmlDocument({
    plan,
    sidecar: emptySidecar(plan.revision),
    style: "presentation",
    served: options.served ?? false,
    assetsBase: options.assetsBase ?? "./",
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
  const state = {
    ...embeddedState,
    planRevision: plan.revision,
    served: options.served ?? false,
    assetsBase: options.assetsBase ?? "./",
    ...(options.apiBase !== undefined ? { apiBase: options.apiBase } : {}),
    levels: plan.levels.map((level) => ({
      id: level.id,
      name: level.name,
      order: level.order,
    })),
    entities: options.entities ?? {},
    threads: options.threads ?? [],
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
    "new-note",
    "zoom-in",
    "zoom-out",
    "zoom-reset",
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
    "export-menu-toggle",
    "export-menu",
    "reply-input",
    "reply-send",
    "export-fallback",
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
    "note-watcher-popup",
    "reply-watcher-popup",
    "watcher-status",
    "note-copy-prompt",
    "note-prompt-status",
    "reply-copy-prompt",
    "reply-prompt-status",
    "notes-handle",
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
  ]) {
    const element = new FakeSvgElement("div");
    element.setAttribute("id", id);
    elements.set(id, element);
  }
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
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: (tagName: string) => new FakeSvgElement(tagName),
    createElementNS: (_namespace: string, tagName: string) =>
      new FakeSvgElement(tagName),
    querySelector: (selector: string) =>
      selector.startsWith(".level-view") ? view : null,
    querySelectorAll: (selector: string) =>
      selector === ".plan-svg" ? [svg] : [],
    execCommand: () => true,
    addEventListener: documentEvents.addEventListener.bind(documentEvents),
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
  const windowStub: {
    CSS: undefined;
    console: typeof console;
    innerWidth: number;
    innerHeight: number;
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
  return {
    svg,
    levelId,
    html,
    elements,
    getElement,
    documentEvents,
    documentElement,
    body,
    setViewport,
    setPrefersDark,
    storageValues,
    dispatchVisualViewport,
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
    expect(html).toContain("--ink:#1D1D1F");
    expect(html).toContain("--muted:#6E6E73");
    expect(html).toContain("--subtle:#86868B");
    expect(html).toContain("--line:rgba(29,29,31,0.09)");
    expect(html).toContain("--accent:#0071E3");
    expect(html).toContain("--glass:rgba(255,253,251,0.82)");
    expect(html).toContain("background-color:#F7F5F2");
    expect(html).not.toContain("topbar");
    expect(html).toContain('class="float-title"');
    expect(html).toContain('id="level-summary"');
    expect(html).toContain('class="dock"');
    expect(html).toContain('class="inspector"');
    expect(html).toContain("backdrop-filter:blur(24px)");
    expect(html).toContain("border-radius:18px");
    expect(html).toContain(
      ".msg.agent{border-left:2px solid rgba(0,113,227,0.22)",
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

  it("includes selection tools, zoom, popover, floating inspector, composer and export menu controls", () => {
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
      "export-menu-toggle",
      "export-menu",
      "copy-json",
      "download-json",
      "reply-input",
      "reply-send",
      "export-fallback",
      "webhook-status",
    ])
      expect(html).toContain(`id="${id}"`);
    expect(html).not.toContain('aria-label="Selection mode"');
    expect(html).toContain('popover="auto"');
    expect(html).toContain("showPopover");
    expect(html).toContain("textContent");
    expect(html).not.toContain("innerHTML");
    expect(html).toContain("data-room-ids=");
    expect(html).toContain('id="export-menu" class="menu" data-open="false"');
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
      ".theme-toggle{display:inline-flex;align-items:center;justify-content:center;padding:6px}",
    );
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
    const copied: string[] = [];
    const [firstThread] = streamFixture(groundPlan()).threads;
    if (!firstThread) throw new Error("Missing test thread");
    const browser = runViewerScript({
      served: true,
      threads: [firstThread],
      schedule: (callback) => tasks.push(callback),
      copyPrompt: async (text) => {
        copied.push(text);
      },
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
    get("new-note").dispatch("click");
    expect(get("note-watcher-popup").hidden).toBe(false);
    get("note-copy-prompt").dispatch("click");
    await tick();
    expect(copied[0]).toContain(
      "comments watch --plan PLAN_FILE --since CURSOR --register-port VIEWER_PORT",
    );
    expect(copied[0]).toContain("versions save --plan PLAN_FILE");
    expect(copied[0]).toContain("versions list --plan PLAN_FILE");
    expect(copied[0]).toContain("versions show --plan PLAN_FILE --version ID");
    expect(copied[0]).toContain(
      "versions revert --plan PLAN_FILE --version ID --expected-revision REVISION",
    );
    expect(get("note-prompt-status").textContent).toBe("Copied");
    get("popover-text").value = "Draft note";
    get("popover-submit").dispatch("click");
    expect(posts).toHaveLength(0);

    connected = true;
    tasks.shift()?.();
    await tick();
    expect(get("note-watcher-popup").hidden).toBe(true);
    get("popover-submit").dispatch("click");
    await tick();
    expect(get("note-watcher-popup").hidden).toBe(false);
    expect(get("popover-text").value).toBe("Draft note");
    expect(get("note-popover").popoverOpen).toBe(true);

    get("reply-input").dispatch("focus");
    expect(get("reply-watcher-popup").hidden).toBe(false);
    get("reply-input").value = "Draft reply";
    get("reply-send").dispatch("click");
    expect(posts).toHaveLength(1);
    expect(get("reply-input").value).toBe("Draft reply");

    rejectWrites = false;
    tasks.shift()?.();
    await tick();
    expect(get("watcher-status").textContent).toBe("Watcher connected");
    get("reply-send").dispatch("click");
    await tick();
    expect(posts[1]).toMatchObject({ action: "reply", text: "Draft reply" });
    expect(get("reply-input").value).toBe("");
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
    const { svg, levelId, elements, getElement } = runViewerScript();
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
    expect(elements.get("popover-title")?.textContent).toBe("room note");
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
    expect(svg.getAttribute("viewBox")).toBe("0 0 700 500");

    svg.dispatch("pointerup", end);
    svg.dispatch("click", click);
    expect(elements.get("popover-title")?.textContent).toBe(
      "Area note (20x30 cm)",
    );
    expect(svg.children[0]?.children).toHaveLength(0);
    getElement("popover-text").value = "Area feedback";
    elements.get("popover-submit")?.dispatch("click");
    expect(collectText(getElement("drawer-body"))).toContain("Area feedback");

    elements.get("copy-json")?.dispatch("click");
    expect(
      JSON.parse(getElement("export-fallback").value).threads[0].target,
    ).toEqual({
      kind: "area",
      levelId,
      boundsCm: { x: 80, y: -130, width: 20, height: 30 },
      elements: [],
    });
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

  it("creates and exports a plan note from the Notes panel with no selection", () => {
    const { elements, getElement } = runViewerScript();
    elements.get("new-note")?.dispatch("click");
    expect(elements.get("note-popover")?.popoverOpen).toBe(true);
    getElement("popover-text").value = "Review the whole plan";
    elements.get("popover-submit")?.dispatch("click");
    expect(collectText(getElement("drawer-body"))).toContain(
      "Review the whole plan",
    );
    elements.get("copy-json")?.dispatch("click");
    expect(
      JSON.parse(getElement("export-fallback").value).threads[0].target,
    ).toEqual({ kind: "plan" });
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
    expect(streamText).toContain("Done");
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
      "You · 2m",
    ]);
    expect(findClass(body, "t-head")?.getAttribute("title")).toBe(
      "Waiting · 2m",
    );
    const preview = findClass(body, "preview-box");
    expect(preview).toBeTruthy();
    if (!preview) return;
    expect(findTag(preview, "img")?.src).toBe("./after-1.png");
    const previewText = collectText(preview);
    expect(previewText).toContain("Shift door");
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
      ".thread{display:flex;flex-direction:column;gap:9px;cursor:pointer;border-radius:12px;padding:12px 14px;",
    );
    expect(html).toContain(".preview-box{margin-left:0;");
    expect(html).toContain(
      ".t-actions{display:flex;align-items:center;gap:8px}",
    );
    expect(html).not.toContain('class="who"');
    expect(html).toContain(".status-chip.done{color:#1E8E3E}");
    expect(html).toContain(
      ".btn-s.secondary{background:#FFFDFB;border:1px solid rgba(29,29,31,0.18);color:var(--ink)}",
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
    const resolvedCard = cardFor(body, "thread-2");
    expect(waitingCard && resolvedCard).toBeTruthy();
    if (!waitingCard || !resolvedCard) return;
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
    expect(html).toContain(".send{width:30px;height:30px;");
    expect(html).toContain(
      "display:inline-flex;align-items:center;justify-content:center",
    );
    expect(html).toContain(
      ".send:disabled{background:rgba(29,29,31,0.16);color:#fff;opacity:1;cursor:default}",
    );
  });

  it("routes the single composer reply to the selected active thread", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-25T00:02:00.000Z"));
    const fixture = streamFixture(groundPlan());
    const { elements } = runViewerScript({
      threads: fixture.threads,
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

  it("toggles the export menu and copies JSON offline", () => {
    const { elements } = runViewerScript();
    const menu = elements.get("export-menu");
    const toggle = elements.get("export-menu-toggle");
    expect(menu && toggle).toBeTruthy();
    if (!menu || !toggle) return;
    expect(menu.getAttribute("data-open")).toBe("false");
    toggle.dispatch("click");
    expect(menu.getAttribute("data-open")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    toggle.dispatch("click");
    expect(menu.getAttribute("data-open")).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.dispatch("click");
    elements.get("copy-json")?.dispatch("click");
    expect(menu.getAttribute("data-open")).toBe("false");
    expect(elements.get("webhook-status")?.textContent).toBe("JSON copied");
    expect(elements.get("export-fallback")?.value).toContain("schemaVersion");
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
      ".dock-btn,.pill,.tabs button,.chip,.btn,.btn-s,.menu-item,.more,.send{min-height:44px;min-width:44px}",
    );
    expect(html).toContain(
      "max-height:calc(70vh - var(--keyboard-offset,0px))",
    );
    expect(html).toContain(
      "bottom:calc(72px + env(safe-area-inset-bottom,0px) + var(--keyboard-offset,0px))",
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
      ".inspector{position:fixed;top:18px;right:18px;bottom:18px;z-index:10;width:348px;",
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
      cssTopOffsetPx(html, "float-title") + TITLE_CAPSULE_HEIGHT_WITH_PILLS;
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
    expect(elements.get("popover-title")?.textContent).toBe("room note");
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
    expect(elements.get("popover-title")?.textContent).toBe(
      "Area note (30x40 cm)",
    );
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
    expect(getElement("popover-title").textContent).toBe("room note");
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

  it("keeps offline mobile drafting, sheet access and JSON export working", () => {
    const browser = runViewerScript(mobileOptions);
    const { getElement } = browser;
    getElement("notes-toggle").dispatch("click");
    expect(getElement("notes-drawer").classList.contains("collapsed")).toBe(
      false,
    );
    getElement("new-note").dispatch("click");
    expect(getElement("note-popover").popoverOpen).toBe(true);
    getElement("popover-text").value = "Offline mobile note";
    getElement("popover-submit").dispatch("click");
    expect(collectText(getElement("drawer-body"))).toContain(
      "Offline mobile note",
    );
    getElement("export-menu-toggle").dispatch("click");
    expect(getElement("export-menu").getAttribute("data-open")).toBe("true");
    getElement("copy-json").dispatch("click");
    expect(getElement("webhook-status").textContent).toBe("JSON copied");
    const exported = JSON.parse(getElement("export-fallback").value) as {
      threads: { messages: { text: string }[] }[];
    };
    expect(exported.threads[0]?.messages[0]?.text).toBe("Offline mobile note");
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
    getElement("copy-json").dispatch("click");
    let exported = JSON.parse(getElement("export-fallback").value) as {
      threads: { target: Record<string, unknown> }[];
    };
    expect(exported.threads[0]?.target).toEqual({
      kind: "element",
      levelId,
      element: { kind: "room", id: roomId, lastSeenName: "living" },
    });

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
    expect(getElement("popover-title").textContent).toBe(
      "Area note (30x20 cm)",
    );
    getElement("popover-text").value = "Touch area note";
    getElement("popover-submit").dispatch("click");
    getElement("copy-json").dispatch("click");
    exported = JSON.parse(getElement("export-fallback").value) as {
      threads: { target: Record<string, unknown> }[];
    };
    const areaTarget = exported.threads[1]?.target;
    expect(areaTarget).toMatchObject({
      kind: "area",
      boundsCm: { x: 100, y: 80, width: 30, height: 20 },
      elements: [{ kind: "room", id: roomId, lastSeenName: "living" }],
    });
  });

  it("keeps mobile thread filters, actions and proposal previews reachable inside the sheet", () => {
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
    const body = getElement("drawer-body");
    expect(collectText(body)).toContain("Widen island passage");
    expect(collectText(body)).toContain("Shift door");
    const filters = getElement("drawer-filters");
    const doneTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "resolved",
    );
    expect(doneTab).toBeTruthy();
    doneTab?.dispatch("click");
    expect(collectText(getElement("drawer-body"))).toContain("Widen island");
    expect(collectText(getElement("drawer-body"))).not.toContain(
      "Widen island passage",
    );
    const allTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "all",
    );
    allTab?.dispatch("click");
    const waitingCard = cardFor(getElement("drawer-body"), "thread-1");
    const actions = waitingCard
      ? findClass(waitingCard, "t-actions")
      : undefined;
    const resolve = actions ? findTag(actions, "button") : undefined;
    expect(resolve?.textContent).toBe("Resolve");
    resolve?.dispatch("click");
    const updatedCard = cardFor(getElement("drawer-body"), "thread-1");
    expect(updatedCard ? collectText(updatedCard) : "").toContain("Done");
  });

  it("keeps the watcher notice and Copy prompt reachable in the mobile sheet", async () => {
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
    browser.getElement("notes-toggle").dispatch("click");
    expect(browser.getElement("watcher-status").textContent).toBe(
      "No watcher connected",
    );
    browser.getElement("new-note").dispatch("click");
    expect(browser.getElement("note-watcher-popup").hidden).toBe(false);
    browser.getElement("note-copy-prompt").dispatch("click");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(copied[0]).toContain("comments watch --plan PLAN_FILE");
    expect(browser.getElement("note-prompt-status").textContent).toBe("Copied");
    browser.getElement("popover-text").value = "Blocked mobile note";
    browser.getElement("popover-submit").dispatch("click");
    expect(browser.getElement("note-popover").popoverOpen).toBe(true);
  });
});

describe("dark Ink Soft HTML viewer chrome", () => {
  const expectedDarkTokens: Readonly<Record<string, string>> = {
    "--bg": "#212327",
    "--ink": "#efefef",
    "--muted": "#a7a7aa",
    "--subtle": "#8b8b8f",
    "--line": "rgba(250,250,250,.08)",
    "--accent": "#fafafa",
    "--glass": "rgba(36,38,43,.86)",
    "--surface": "#24262b",
    "--surface-2": "#27292d",
    "--card": "#232529",
    "--field-bg": "#222428",
    "--line-2": "rgba(250,250,250,.05)",
    "--hover-tint": "rgba(250,250,250,.055)",
    "--active-tint": "rgba(250,250,250,.07)",
    "--on-accent": "#181a1e",
    "--wait": "#e1aa5d",
    "--open": "#85a8f3",
    "--done": "#6d777e",
    "--selected": "#fafafa",
    "--selection-fill": "rgba(250,250,250,.045)",
    "--dot-grid": "rgba(250,250,250,.055)",
    "--scrim": "rgba(12,13,15,.6)",
    "--shadow": "rgba(24,26,30,.55)",
    "--error-bg": "#3a2425",
    "--error-ink": "#f2b8ac",
    "--error-line": "rgba(224,138,120,.38)",
  };

  const requiredDarkDeclarations: ReadonlyArray<
    readonly [string, string, string]
  > = [
    [".stage", "background-color", "var(--bg)"],
    [".stage", "background-image", "var(--dot-grid)"],
    ['.plan-svg [data-kind="room"]:hover', "stroke", "var(--selected)"],
    [".plan-svg .area-selection", "fill", "var(--selection-fill)"],
    [".plan-svg .area-selection", "stroke", "var(--selected)"],
    [".float-title", "box-shadow", "0 4px 20px var(--shadow)"],
    [".project-menu", "background", "var(--surface)"],
    [".project-option:hover", "background", "var(--hover-tint)"],
    [".project-option.active", "background", "var(--active-tint)"],
    [".level-pills", "background", "var(--hover-tint)"],
    [".level-pills .pill.active", "background", "var(--active-tint)"],
    [".level-pills .pill.active", "color", "var(--ink)"],
    [".dock", "box-shadow", "0 8px 30px var(--shadow)"],
    [".inspector", "background", "var(--glass)"],
    [".inspector", "box-shadow", "0 12px 40px var(--shadow)"],
    [".menu", "background", "var(--surface)"],
    [".menu-item:hover", "background", "var(--hover-tint)"],
    [".thread:hover", "background", "var(--hover-tint)"],
    [".thread.active", "background", "var(--surface-2)"],
    [".dot", "background", "var(--wait)"],
    [".dot.open", "background", "var(--open)"],
    [".dot.done", "background", "var(--done)"],
    [".msg.agent", "border-left", "2px solid rgba(133,168,243,.35)"],
    [".preview-box", "background", "var(--card)"],
    [".btn-s.primary", "background", "var(--accent)"],
    [".btn-s.primary", "color", "var(--on-accent)"],
    [".btn-s.ghost", "background", "var(--hover-tint)"],
    [".btn-s.secondary", "background", "var(--surface)"],
    [".btn-s.secondary", "border", "1px solid var(--line)"],
    [".btn-s.secondary:hover", "background", "var(--surface-2)"],
    [".btn-s.secondary:hover", "border-color", "rgba(250,250,250,.28)"],
    [".status-chip.done", "color", "var(--muted)"],
    [".status-chip.done svg", "color", "var(--done)"],
    [".badge.error", "color", "var(--error-ink)"],
    [".error-banner", "border", "1px solid var(--error-line)"],
    [".error-banner", "background", "var(--error-bg)"],
    [".error-banner", "color", "var(--error-ink)"],
    [".delivery-status", "background", "var(--surface)"],
    [".history-panel input", "background", "var(--field-bg)"],
    [".version-item", "background", "var(--card)"],
    [".confirm-dialog", "background", "var(--scrim)"],
    [".confirm-card", "background", "var(--card)"],
    [".confirm-card", "box-shadow", "0 18px 50px var(--shadow)"],
    [".composer", "background", "var(--surface)"],
    [".composer input", "background", "var(--field-bg)"],
    [".watcher-popup", "background", "var(--card)"],
    [".send", "background", "var(--accent)"],
    [".send", "color", "var(--on-accent)"],
    [".send:disabled", "background", "rgba(250,250,250,.14)"],
    [".send:disabled", "color", "var(--subtle)"],
    [".popover", "background", "var(--glass)"],
    [".popover", "box-shadow", "0 12px 40px var(--shadow)"],
    [".chip", "background", "var(--surface)"],
    [".chip.active", "background", "var(--accent)"],
    [".chip.active", "color", "var(--on-accent)"],
    [".popover textarea", "background", "var(--field-bg)"],
    [".btn", "background", "var(--surface)"],
    [".btn:hover", "border-color", "rgba(250,250,250,.28)"],
    [".btn.primary", "color", "var(--on-accent)"],
    [".gesture-hint", "box-shadow", "0 6px 24px var(--shadow)"],
    [".sheet-handle span", "background", "rgba(250,250,250,.22)"],
    [".dock-btn:active", "background", "rgba(250,250,250,.08)"],
    [".send:active", "background", "rgba(250,250,250,.08)"],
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
      ".send:focus-visible{outline:2px solid var(--accent);outline-offset:2px}",
    );
    expect(lightCss).toContain(
      "outline:2px solid var(--accent);outline-offset:2px",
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
      ":root{--bg:#F5F3EF;--ink:#1D1D1F;--muted:#6E6E73;--subtle:#86868B;--line:rgba(29,29,31,0.09);--accent:#0071E3;--glass:rgba(255,253,251,0.82)}",
    );
    expect(style).toContain(
      ".msg.agent{border-left:2px solid rgba(0,113,227,0.22)",
    );
    expect(style).toContain("background-color:#F7F5F2");
    expect(style).toContain("background:#FDECEA");
    expect(style.indexOf(DARK_MEDIA_QUERY)).toBeGreaterThan(
      style.indexOf(".history-panel input:focus-visible"),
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
    const posts: Record<string, unknown>[] = [];
    const tasks: Array<() => void> = [];
    const browser = runViewerScript({
      plan,
      served: true,
      threads: [],
      schedule: (callback) => tasks.push(callback),
      fetch: async (_url, init) => {
        if (typeof init?.body === "string") {
          posts.push(JSON.parse(init.body) as Record<string, unknown>);
          if (posts.length === 1) {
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

describe("viewer History/Versions panel", () => {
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

  it("exposes the History tab, versions API base and confirmation dialog in served registry and single-plan documents", () => {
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
    expect(registry).toContain('data-filter="history"');
    expect(registry).toContain("History");
    expect(registry).toContain('id="revert-dialog"');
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
    expect(singlePlan).toContain('data-filter="history"');
    expect(singlePlan).toContain('"versionsApi":"/api/versions"');
    expect(singlePlan).not.toContain('id="project-switcher"');

    const offline = renderHtmlDocument({
      plan,
      sidecar: emptySidecar(plan.revision),
      style: "presentation",
      served: false,
      assetsBase: "./",
    });
    expect(offline).not.toContain('data-filter="history"');
    expect(offline).not.toContain('id="revert-dialog"');
  });

  it("lists versions, saves with an optional label, confirms revert and reloads after success", async () => {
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
    const filters = browser.getElement("drawer-filters");
    const historyTab = filters.children.find(
      (child) => child.getAttribute("data-filter") === "history",
    );
    expect(historyTab?.textContent).toBe("History");
    historyTab?.dispatch("click");
    const body = browser.getElement("drawer-body");
    const text = collectText(body);
    expect(text).toContain("Before kitchen");
    expect(text).toContain(`rev ${plan.revision}`);
    expect(text).toContain("5m");
    expect(findButtonWithText(body, "Save version")).toBeTruthy();

    const labelInput = findTag(body, "input");
    expect(labelInput).toBeTruthy();
    if (labelInput) labelInput.value = "Review baseline";
    findButtonWithText(body, "Save version")?.dispatch("click");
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
    expect(collectText(browser.getElement("drawer-body"))).toContain(
      "Review baseline",
    );

    const item = findAllClass(
      browser.getElement("drawer-body"),
      "version-item",
    ).find((candidate) => collectText(candidate).includes("Before kitchen"));
    expect(item).toBeTruthy();
    findButtonWithText(item ?? body, "Revert")?.dispatch("click");
    const dialog = browser.getElement("revert-dialog");
    expect(dialog.hidden).toBe(false);
    const dialogText = browser.getElement("revert-dialog-message").textContent;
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
    browser
      .getElement("drawer-filters")
      .children.find((child) => child.getAttribute("data-filter") === "history")
      ?.dispatch("click");
    findButtonWithText(
      browser.getElement("drawer-body"),
      "Save version",
    )?.dispatch("click");
    await tick();
    expect(browser.getElement("error-banner").hidden).toBe(false);
    expect(browser.getElement("error-message").textContent).toContain(
      "Version label must not be empty",
    );

    failRevert = true;
    const item = findAllClass(
      browser.getElement("drawer-body"),
      "version-item",
    ).find((candidate) => collectText(candidate).includes("Before kitchen"));
    findButtonWithText(
      item ?? browser.getElement("drawer-body"),
      "Revert",
    )?.dispatch("click");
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
    browser
      .getElement("drawer-filters")
      .children.find((child) => child.getAttribute("data-filter") === "history")
      ?.dispatch("click");
    const body = browser.getElement("drawer-body");
    expect(urls).toContain("/api/versions");
    expect(collectText(body)).toContain(hostileLabel);
    expect(collectText(body)).toContain(hostileIdLabel);
    expect(findAllTags(body, "img")).toHaveLength(0);
    expect(findAllTags(body, "script")).toHaveLength(0);
    expect(browser.html).not.toContain("</script><script>window.__xss=2");
  });

  it("keeps History/Versions controls reachable in the mobile sheet with 44 px targets and safe-area dialog", async () => {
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
    expect(browser.html).toContain(".history-panel");
    expect(browser.html).toContain(".confirm-dialog");
    expect(browser.html).toMatch(
      /\.history-panel input\{[^}]*min-height:44px[^}]*\}/u,
    );
    expect(browser.html).toMatch(
      /\.confirm-dialog\{[^}]*env\(safe-area-inset/u,
    );
    expect(browser.getElement("notes-drawer").className).toContain("collapsed");
    browser.getElement("notes-toggle").dispatch("click");
    expect(browser.getElement("notes-drawer").className).not.toContain(
      "collapsed",
    );
    const historyTab = browser
      .getElement("drawer-filters")
      .children.find(
        (child) => child.getAttribute("data-filter") === "history",
      );
    expect(historyTab?.textContent).toBe("History");
    historyTab?.dispatch("click");
    const body = browser.getElement("drawer-body");
    expect(findButtonWithText(body, "Save version")).toBeTruthy();
    expect(findTag(body, "input")).toBeTruthy();
    const item = findAllClass(body, "version-item").find((candidate) =>
      collectText(candidate).includes("Before kitchen"),
    );
    expect(item).toBeTruthy();
    findButtonWithText(item ?? body, "Revert")?.dispatch("click");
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
    expect(state.watcherPrompt).toContain(
      "comments watch --project dom --registry REGISTRY_FILE --since CURSOR --register-port VIEWER_PORT",
    );
    expect(state.watcherPrompt).toContain(
      "versions save --project dom --registry REGISTRY_FILE",
    );
    expect(state.watcherPrompt).toContain(
      "versions list --project dom --registry REGISTRY_FILE",
    );
    expect(state.watcherPrompt).toContain(
      "versions show --project dom --registry REGISTRY_FILE --version ID",
    );
    expect(state.watcherPrompt).toContain(
      "versions revert --project dom --registry REGISTRY_FILE --version ID --expected-revision REVISION",
    );
    expect(state.watcherPrompt).toContain(hostileAgent);
    expect(state.watcherPrompt).toContain(hostileInstructions);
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
    browser.getElement("note-copy-prompt").dispatch("click");
    await tick();
    expect(copied[0]).toContain(
      "comments watch --project dom --registry REGISTRY_FILE --since CURSOR --register-port VIEWER_PORT",
    );
    expect(copied[0]).toContain(
      "versions revert --project dom --registry REGISTRY_FILE --version ID --expected-revision REVISION",
    );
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
