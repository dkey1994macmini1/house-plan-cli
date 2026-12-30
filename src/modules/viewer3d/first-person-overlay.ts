import {
  type FirstPersonPose,
  interiorFloorPoint,
  miniMapPointerToWorld,
  miniMapProjectionFor,
  miniMapProjectionForFraming,
  viewConeForPose,
} from "./first-person.js";
import type {
  HorizontalPoint,
  SceneFraming3d,
  Storey3dScene,
} from "./model.js";

const svgNamespace = "http://www.w3.org/2000/svg";
const miniMapDisplayWidthPx = 220;
const miniMapMinHeightPx = 120;
const miniMapMaxHeightPx = 260;
const initialMiniMapFraming: SceneFraming3d = {
  min: { x: 0, y: 0, z: 0 },
  max: { x: 100, y: 100, z: 100 },
  center: { x: 50, y: 50, z: 50 },
  radiusCm: 100,
};

export type FirstPersonOverlayOptions = Readonly<{
  container: HTMLElement;
  onPositionChange: (point: HorizontalPoint) => void;
  onExit: () => void;
}>;

export type FirstPersonOverlay = Readonly<{
  show: (storey: Storey3dScene, pose: FirstPersonPose) => void;
  hide: () => void;
  updatePose: (pose: FirstPersonPose) => void;
  isVisible: () => boolean;
}>;

const createElement = (tagName: string): HTMLElement =>
  document.createElement(tagName) as HTMLElement;

const createSvgElement = <T extends Element>(tagName: string): T =>
  document.createElementNS(svgNamespace, tagName) as unknown as T;

const clearChildren = (node: Element): void => {
  while (node.firstChild) node.removeChild(node.firstChild);
};

const createSvgRect = (
  parent: Element,
  className: string,
  x: number,
  z: number,
  width: number,
  depth: number,
): void => {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(z) ||
    !Number.isFinite(width) ||
    !Number.isFinite(depth) ||
    width <= 0 ||
    depth <= 0
  )
    return;
  const rect = createSvgElement<SVGRectElement>("rect");
  rect.setAttribute("class", className);
  rect.setAttribute("x", String(x));
  rect.setAttribute("y", String(z));
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", String(depth));
  parent.appendChild(rect);
};

export const createFirstPersonOverlay = (
  options: FirstPersonOverlayOptions,
): FirstPersonOverlay => {
  const element = createElement("div");
  element.id = "viewer-3d-minimap";
  element.className = "viewer-3d-minimap";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "First-person walk mini-map");
  element.hidden = true;
  element.setAttribute("hidden", "");

  const header = createElement("div");
  header.className = "minimap-head";
  const title = createElement("span");
  title.className = "minimap-title";
  title.textContent = "Walk mode";
  const exitButton = createElement("button");
  exitButton.id = "walk-exit";
  exitButton.className = "minimap-exit";
  exitButton.setAttribute("type", "button");
  exitButton.setAttribute("aria-label", "Exit first-person walk");
  exitButton.textContent = "Exit walk";
  exitButton.addEventListener("click", (event) => {
    if (event && typeof event.stopPropagation === "function")
      event.stopPropagation();
    options.onExit();
  });
  header.appendChild(title);
  header.appendChild(exitButton);

  const svg = createSvgElement<SVGSVGElement>("svg");
  svg.setAttribute("class", "minimap-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Floor plan mini-map with person position");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("width", String(miniMapDisplayWidthPx));
  const roomsGroup = createSvgElement<SVGGElement>("g");
  roomsGroup.setAttribute("class", "minimap-rooms");
  const wallsGroup = createSvgElement<SVGGElement>("g");
  wallsGroup.setAttribute("class", "minimap-walls");
  const openingsGroup = createSvgElement<SVGGElement>("g");
  openingsGroup.setAttribute("class", "minimap-openings");
  const personGroup = createSvgElement<SVGGElement>("g");
  personGroup.setAttribute("class", "minimap-person");
  const cone = createSvgElement<SVGPolygonElement>("polygon");
  cone.setAttribute("class", "minimap-fov");
  const pin = createSvgElement<SVGCircleElement>("circle");
  pin.setAttribute("class", "minimap-person-pin");
  const pinCore = createSvgElement<SVGCircleElement>("circle");
  pinCore.setAttribute("class", "minimap-person-core");
  personGroup.appendChild(cone);
  personGroup.appendChild(pin);
  personGroup.appendChild(pinCore);
  svg.appendChild(roomsGroup);
  svg.appendChild(wallsGroup);
  svg.appendChild(openingsGroup);
  svg.appendChild(personGroup);

  element.appendChild(header);
  element.appendChild(svg);
  options.container.appendChild(element);

  let currentStorey: Storey3dScene | null = null;
  let currentProjection = miniMapProjectionForFraming(initialMiniMapFraming);
  let visible = false;
  let dragging = false;
  let activePointerId: number | null = null;

  const drawPersonPose = (pose: FirstPersonPose): void => {
    const span = Math.max(currentProjection.width, currentProjection.depth);
    const pinRadius = Math.max(span * 0.034, 2);
    const coneLength = span * 0.3;
    const conePoints = viewConeForPose(pose, coneLength)
      .map((point) => `${point.x.toFixed(1)},${point.z.toFixed(1)}`)
      .join(" ");
    cone.setAttribute("points", conePoints);
    pin.setAttribute("cx", String(pose.x));
    pin.setAttribute("cy", String(pose.z));
    pin.setAttribute("r", String(pinRadius));
    pinCore.setAttribute("cx", String(pose.x));
    pinCore.setAttribute("cy", String(pose.z));
    pinCore.setAttribute("r", String(pinRadius * 0.38));
  };

  const renderStorey = (storey: Storey3dScene): void => {
    currentStorey = storey;
    currentProjection = miniMapProjectionFor(storey);
    clearChildren(roomsGroup);
    clearChildren(wallsGroup);
    clearChildren(openingsGroup);
    const { minX, minZ, width, depth } = currentProjection;
    svg.setAttribute("viewBox", `${minX} ${minZ} ${width} ${depth}`);
    const height = Math.max(
      miniMapMinHeightPx,
      Math.min(
        miniMapMaxHeightPx,
        Math.round((miniMapDisplayWidthPx * depth) / width),
      ),
    );
    svg.setAttribute("height", String(height));
    svg.setAttribute(
      "aria-label",
      `Floor plan mini-map for ${storey.levelName || "this floor"}`,
    );
    title.textContent = storey.levelName
      ? `Walk mode · ${storey.levelName}`
      : "Walk mode";
    for (const floor of storey.floors)
      createSvgRect(
        roomsGroup,
        `minimap-room minimap-floor-${floor.finish}`,
        floor.x,
        floor.z,
        floor.width,
        floor.depth,
      );
    for (const wall of storey.wallPieces) {
      const { min, max } = wall.bounds;
      createSvgRect(
        wallsGroup,
        `minimap-wall minimap-wall-${wall.wallKind}`,
        min.x,
        min.z,
        max.x - min.x,
        max.z - min.z,
      );
    }
    for (const door of storey.doors) {
      const { min, max } = door.openingBounds;
      createSvgRect(
        openingsGroup,
        "minimap-door",
        min.x,
        min.z,
        max.x - min.x,
        max.z - min.z,
      );
    }
  };

  const worldPointFromPointer = (
    event: Record<string, unknown> & {
      clientX?: number;
      clientY?: number;
    },
  ): HorizontalPoint | null => {
    if (!currentStorey) return null;
    const rect =
      typeof svg.getBoundingClientRect === "function"
        ? svg.getBoundingClientRect()
        : null;
    if (!rect) return null;
    const raw = miniMapPointerToWorld(
      currentProjection,
      rect,
      Number(event.clientX ?? Number.NaN),
      Number(event.clientY ?? Number.NaN),
    );
    return raw ? interiorFloorPoint(currentStorey, raw) : null;
  };

  const moveToPointer = (
    event: Record<string, unknown> & { clientX?: number; clientY?: number },
  ): void => {
    const point = worldPointFromPointer(event);
    if (point) options.onPositionChange(point);
  };

  svg.addEventListener("pointerdown", (event) => {
    const pointerEvent = event as unknown as Record<string, unknown> & {
      clientX?: number;
      clientY?: number;
      pointerId?: number;
    };
    if (!currentStorey) return;
    if (typeof pointerEvent.preventDefault === "function")
      pointerEvent.preventDefault();
    if (typeof pointerEvent.stopPropagation === "function")
      pointerEvent.stopPropagation();
    dragging = true;
    activePointerId =
      typeof pointerEvent.pointerId === "number"
        ? pointerEvent.pointerId
        : null;
    if (
      activePointerId !== null &&
      typeof svg.setPointerCapture === "function"
    ) {
      try {
        svg.setPointerCapture(activePointerId);
      } catch {
        // Pointer capture is an optional browser enhancement.
      }
    }
    moveToPointer(pointerEvent);
  });

  svg.addEventListener("pointermove", (event) => {
    const pointerEvent = event as unknown as Record<string, unknown> & {
      clientX?: number;
      clientY?: number;
      pointerId?: number;
      preventDefault?: () => void;
    };
    if (!dragging) return;
    if (
      activePointerId !== null &&
      typeof pointerEvent.pointerId === "number" &&
      pointerEvent.pointerId !== activePointerId
    )
      return;
    if (typeof pointerEvent.preventDefault === "function")
      pointerEvent.preventDefault();
    moveToPointer(pointerEvent);
  });

  const endDrag = (event: Event): void => {
    if (!dragging) return;
    const pointerEvent = event as unknown as Record<string, unknown> & {
      pointerId?: number;
    };
    const pointerId = pointerEvent.pointerId;
    if (
      activePointerId !== null &&
      typeof pointerId === "number" &&
      pointerId !== activePointerId
    )
      return;
    if (
      activePointerId !== null &&
      typeof svg.releasePointerCapture === "function"
    ) {
      try {
        svg.releasePointerCapture(activePointerId);
      } catch {
        // Pointer capture may already be released.
      }
    }
    dragging = false;
    activePointerId = null;
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);

  return {
    show(storey, pose) {
      renderStorey(storey);
      drawPersonPose(pose);
      visible = true;
      element.hidden = false;
      element.removeAttribute("hidden");
    },
    hide() {
      visible = false;
      dragging = false;
      activePointerId = null;
      element.hidden = true;
      element.setAttribute("hidden", "");
    },
    updatePose(pose) {
      if (!visible) return;
      drawPersonPose(pose);
    },
    isVisible() {
      return visible;
    },
  };
};
