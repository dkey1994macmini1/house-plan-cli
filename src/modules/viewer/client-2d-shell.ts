import {
  maxAreaDrawingPoints,
  maxAreaDrawingStrokes,
} from "./area-drawing-limits.js";
import {
  areaStrokeAttributes,
  areaStrokeOptionsForBounds,
} from "./area-stroke.js";

export const viewerShellScript = `
(function(){
  "use strict";
  var stateNode = document.getElementById("house-plan-state");
  var state = JSON.parse(stateNode ? stateNode.textContent : "{}");
  var lookup = {};
  var entitiesByLevel = state.entities || {};
  function lookupKey(levelId, kind, id){ return levelId + ":" + kind + ":" + id; }
  Object.keys(entitiesByLevel).forEach(function(levelId){
    (entitiesByLevel[levelId] || []).forEach(function(entity){
      lookup[lookupKey(levelId, entity.kind, entity.id)] = entity;
    });
  });
  var app = {
    filter: "active",
    viewMode: "2d",
    zoom3dPercent: 100,
    wallMode: "cutaway",
    walking: false,
    openingsClosed: false,
    activeLevelId: state.levels && state.levels.length ? state.levels[0].id : null,
    activeThreadId: null,
    threads: Array.isArray(state.threads) ? state.threads.slice() : [],
    eventSeq: state.eventSeq || 0,
    planRevision: state.planRevision || 0,
    renderedPlanRevision: state.planRevision || 0,
    dirty: false
  };
  var svgStates = {};
  var pendingTarget = null;
  var MOBILE_MEDIA_QUERY = "(max-width: 767px), (max-height: 500px)";
  var TOUCH_SLOP = 10;
  var isMobile = false;
  var AREA_STROKE_ATTRS = ${JSON.stringify(areaStrokeAttributes)};
  ${areaStrokeOptionsForBounds.toString()}
  var AREA_MAX_POINTS = ${maxAreaDrawingPoints};
  var AREA_MAX_STROKES = ${maxAreaDrawingStrokes};
  var mobileQuery = null;
  var sheetDetent = "half";
  var hintDismissed = false;
  var popoverAnchor = null;
  var popoverCustomPosition = false;
  var suppressClickUntil = 0;
  var responsiveCancelers = [];
  var floatingPopoverDragControllers = [];
  var FLOATING_POPOVER_MARGIN = 8;
  var THEME_STORAGE_KEY = "house-plan-theme";
  var DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";
  var themePreference = null;
  var darkQuery = null;
  var INSPECTOR_WIDTH_STORAGE_KEY = "house-plan-inspector-width";
  var DEFAULT_INSPECTOR_WIDTH = 348;
  var WIDE_INSPECTOR_WIDTH = 560;
  var MIN_INSPECTOR_WIDTH = 280;
  var MAX_INSPECTOR_WIDTH = 760;
  var INSPECTOR_WIDE_THRESHOLD = 440;
  var INSPECTOR_WIDTH_STEP = 40;
  var inspectorWidth = DEFAULT_INSPECTOR_WIDTH;

  function createPointerTracker(){
    var active = {};
    return {
      add: function(id, info){ active[String(id)] = info; },
      get: function(id){ return active[String(id)] || null; },
      remove: function(id){ var key = String(id); var found = active[key] || null; delete active[key]; return found; },
      count: function(){ return Object.keys(active).length; },
      each: function(callback){ Object.keys(active).forEach(function(key){ callback(active[key]); }); },
      clear: function(){ active = {}; }
    };
  }
  function cancelEvent(event){
    if (event && typeof event.preventDefault === "function") event.preventDefault();
  }
  function capturePointer(target, pointerId){
    if (!target) return false;
    try { target.setPointerCapture(pointerId); return true; } catch (error) { warnIgnored("pointer capture", error); return false; }
  }
  function releasePointer(target, pointerId){
    if (!target) return;
    try { target.releasePointerCapture(pointerId); } catch (error) { warnIgnored("pointer release", error); }
  }
  function viewportDimensions(){
    var vw = Number(window.innerWidth);
    var vh = Number(window.innerHeight);
    var root = document.documentElement;
    if ((!isFinite(vw) || vw <= 0) && root) vw = Number(root.clientWidth) || 0;
    if ((!isFinite(vh) || vh <= 0) && root) vh = Number(root.clientHeight) || 0;
    return {
      width: isFinite(vw) && vw > 0 ? vw : 1280,
      height: isFinite(vh) && vh > 0 ? vh : 800
    };
  }
  function isInteractiveDragTarget(target, head){
    var node = target;
    while (node && node !== head) {
      var tag = String(node.tagName || node.nodeName || node.localName || "").toLowerCase();
      if (tag === "button" || tag === "input" || tag === "select" || tag === "a" || tag === "textarea") return true;
      if (node.getAttribute && node.getAttribute("role") === "button") return true;
      node = node.parentNode;
    }
    return false;
  }
  function floatingPopoverSize(popover){
    if (!popover || typeof popover.getBoundingClientRect !== "function") return { left: NaN, top: NaN, width: 0, height: 0 };
    try {
      var rect = popover.getBoundingClientRect();
      if (!rect) return { left: NaN, top: NaN, width: 0, height: 0 };
      return {
        left: typeof rect.left === "number" && isFinite(rect.left) ? rect.left : NaN,
        top: typeof rect.top === "number" && isFinite(rect.top) ? rect.top : NaN,
        width: typeof rect.width === "number" && isFinite(rect.width) && rect.width > 0 ? rect.width : 0,
        height: typeof rect.height === "number" && isFinite(rect.height) && rect.height > 0 ? rect.height : 0
      };
    } catch (error) {
      warnIgnored("popover measure", error);
      return { left: NaN, top: NaN, width: 0, height: 0 };
    }
  }
  function setupFloatingPopoverDrag(popover, head, options){
    if (!popover || !head) return null;
    var opts = options || {};
    var fallbackWidth = opts.width || 316;
    var position = null;
    var preferredWidth = 0;
    var measuredHeight = 0;
    var drag = null;
    var windowListenersAttached = false;
    function clampToViewport(left, top, width, height){
      var vp = viewportDimensions();
      var maxWidth = Math.max(0, vp.width - FLOATING_POPOVER_MARGIN * 2);
      var maxHeight = Math.max(0, vp.height - FLOATING_POPOVER_MARGIN * 2);
      var clampedWidth = Math.max(0, Math.min(width > 0 ? width : maxWidth, maxWidth));
      var clampedHeight = height > 0 ? Math.min(height, maxHeight) : 0;
      var maxLeft = Math.max(FLOATING_POPOVER_MARGIN, vp.width - clampedWidth - FLOATING_POPOVER_MARGIN);
      var maxTop = Math.max(FLOATING_POPOVER_MARGIN, vp.height - clampedHeight - FLOATING_POPOVER_MARGIN);
      var nextLeft = Math.min(Math.max(FLOATING_POPOVER_MARGIN, left), maxLeft);
      var nextTop = Math.min(Math.max(FLOATING_POPOVER_MARGIN, top), maxTop);
      return { left: Math.round(nextLeft), top: Math.round(nextTop), width: Math.round(clampedWidth) };
    }
    function applyPosition(left, top){
      var size = floatingPopoverSize(popover);
      if (!preferredWidth) preferredWidth = size.width || opts.width || fallbackWidth;
      var vp = viewportDimensions();
      var maxWidth = Math.max(0, vp.width - FLOATING_POPOVER_MARGIN * 2);
      var width = preferredWidth > 0 ? Math.min(preferredWidth, maxWidth) : (size.width > 0 ? Math.min(size.width, maxWidth) : fallbackWidth);
      popover.style.width = Math.round(width) + "px";
      var remeasured = floatingPopoverSize(popover);
      var height = remeasured.height > 0 ? remeasured.height : (size.height > 0 ? size.height : measuredHeight);
      if (height > 0) measuredHeight = height;
      var clamped = clampToViewport(left, top, width, height);
      popover.style.left = clamped.left + "px";
      popover.style.top = clamped.top + "px";
      popover.style.right = "auto";
      popover.style.bottom = "auto";
      popover.style.transform = "none";
      position = { left: clamped.left, top: clamped.top };
      return clamped;
    }
    function startPositionFromCurrentState(){
      var size = floatingPopoverSize(popover);
      if (!preferredWidth) preferredWidth = size.width || opts.width || fallbackWidth;
      if (!measuredHeight && size.height > 0) measuredHeight = size.height;
      var inlineLeft = parseFloat(popover.style && popover.style.left);
      var inlineTop = parseFloat(popover.style && popover.style.top);
      if (isFinite(inlineLeft) && isFinite(inlineTop)) return { left: inlineLeft, top: inlineTop };
      return {
        left: isFinite(size.left) ? size.left : FLOATING_POPOVER_MARGIN,
        top: isFinite(size.top) ? size.top : FLOATING_POPOVER_MARGIN
      };
    }
    function activeDragFor(event){
      if (!drag) return null;
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      return pointerId === drag.pointerId ? drag : null;
    }
    function onPointerMove(event){
      var current = activeDragFor(event);
      if (!current) return;
      if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      cancelEvent(event);
      if (event && current.lastMoveEvent === event) return;
      current.lastMoveEvent = event;
      var clientX = event && typeof event.clientX === "number" ? event.clientX : current.startX;
      var clientY = event && typeof event.clientY === "number" ? event.clientY : current.startY;
      applyPosition(current.startLeft + (clientX - current.startX), current.startTop + (clientY - current.startY));
    }
    function attachWindowDragListeners(){
      if (windowListenersAttached || typeof window.addEventListener !== "function") return;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishDrag);
      window.addEventListener("pointercancel", finishDrag);
      windowListenersAttached = true;
    }
    function detachWindowDragListeners(){
      if (!windowListenersAttached) return;
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
      }
      windowListenersAttached = false;
    }
    function finishDrag(event){
      if (!drag) return;
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      if (pointerId !== drag.pointerId) return;
      var finished = drag;
      drag = null;
      if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      if (finished.captured) releasePointer(head, finished.pointerId);
      if (head.classList) head.classList.remove("dragging");
      detachWindowDragListeners();
    }
    function beginDrag(event){
      if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      if (isInteractiveDragTarget(event && event.target, head)) return;
      if (event && event.button !== undefined && event.button !== 0) return;
      if (drag) return;
      cancelEvent(event);
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      var startX = event && typeof event.clientX === "number" ? event.clientX : 0;
      var startY = event && typeof event.clientY === "number" ? event.clientY : 0;
      var start = position ? { left: position.left, top: position.top } : startPositionFromCurrentState();
      var captured = capturePointer(head, pointerId);
      drag = { pointerId: pointerId, startX: startX, startY: startY, startLeft: start.left, startTop: start.top, captured: captured, lastMoveEvent: null };
      if (head.classList) head.classList.add("dragging");
      attachWindowDragListeners();
    }
    function restorePosition(){
      if (!position) return null;
      return applyPosition(position.left, position.top);
    }
    head.addEventListener("pointerdown", beginDrag);
    head.addEventListener("pointermove", onPointerMove);
    head.addEventListener("pointerup", finishDrag);
    head.addEventListener("pointercancel", finishDrag);
    head.addEventListener("lostpointercapture", finishDrag);
    var controller = {
      restore: restorePosition,
      reclamp: restorePosition,
      isDragging: function(){ return !!drag; }
    };
    floatingPopoverDragControllers.push(controller);
    return controller;
  }
  function reclampFloatingPopovers(){
    floatingPopoverDragControllers.forEach(function(controller){
      try { controller.reclamp(); } catch (error) { warnIgnored("popover clamp", error); }
    });
  }
  function isTouchPointer(event){ return !!event && event.pointerType === "touch"; }
  function mobileMediaQuery(){
    if (typeof window.matchMedia !== "function") return null;
    return window.matchMedia(MOBILE_MEDIA_QUERY);
  }
  function evaluateMobileLayout(){
    if (!mobileQuery) mobileQuery = mobileMediaQuery();
    isMobile = !!(mobileQuery && mobileQuery.matches === true);
    return isMobile;
  }
  function setSheetOpen(open){
    var drawer = document.getElementById("notes-drawer");
    var stage = document.getElementById("canvas");
    if (drawer) drawer.classList.toggle("collapsed", !open);
    if (stage) stage.classList.toggle("inspector-closed", !open);
  }
  function isSheetOpen(){
    var drawer = document.getElementById("notes-drawer");
    return drawer ? !drawer.classList.contains("collapsed") : false;
  }
  function setSheetDetent(detent){
    sheetDetent = detent || "half";
    var drawer = document.getElementById("notes-drawer");
    if (drawer) drawer.setAttribute("data-detent", sheetDetent);
  }
  function updateGestureHint(){
    var hint = document.getElementById("gesture-hint");
    if (!hint) return;
    var show = isMobile && !hintDismissed && app.viewMode !== "3d";
    if (show) { hint.hidden = false; hint.removeAttribute("hidden"); }
    else { hint.hidden = true; hint.setAttribute("hidden", ""); }
  }
  function desktopCanvasWidth(vw){
    var drawer = document.getElementById("notes-drawer");
    if (!drawer || !isSheetOpen()) return vw;
    if (typeof drawer.getBoundingClientRect === "function") {
      var rect = drawer.getBoundingClientRect();
      if (rect && typeof rect.left === "number" && rect.left > 0 && rect.left < vw) return rect.left;
    }
    return Math.max(320, vw - (inspectorWidth + 28));
  }
  function placePopover(){
    if (!popover) return;
    if (isMobile) {
      popover.style.left = "";
      popover.style.top = "";
      popover.style.width = "";
      popover.style.height = "";
      return;
    }
    var isArea = !!(pendingTarget && pendingTarget.kind === "area");
    if (isArea && !popoverCustomPosition) {
      var vw = window.innerWidth || 1280;
      var vh = window.innerHeight || 800;
      var canvasWidth = desktopCanvasWidth(vw);
      var width = Math.round(Math.min(Math.max(360, canvasWidth * 0.75), Math.max(320, canvasWidth - 48)));
      var height = Math.round(Math.min(Math.max(360, vh * 0.75), Math.max(320, vh - 80)));
      var centeredLeft = Math.max(12, Math.round((canvasWidth - width) / 2));
      var centeredTop = Math.max(12, Math.round((vh - height) / 2));
      popover.style.width = width + "px";
      popover.style.height = height + "px";
      popover.style.left = centeredLeft + "px";
      popover.style.top = centeredTop + "px";
      popoverAnchor = { x: centeredLeft - 10, y: centeredTop - 10 };
      return;
    }
    if (!isArea) {
      popover.style.width = "";
      popover.style.height = "";
    }
    if (!popoverAnchor) return;
    var left = Math.min(Math.max(12, popoverAnchor.x + 10), Math.max(12, window.innerWidth - 334));
    var top = Math.min(Math.max(12, popoverAnchor.y + 10), Math.max(12, window.innerHeight - 300));
    popover.style.left = left + "px";
    popover.style.top = top + "px";
  }
  function repositionPopover(){ if (noteOpen) placePopover(); }
  function setRootStyle(name, value){
    var root = document.documentElement;
    if (root && root.style && typeof root.style.setProperty === "function") root.style.setProperty(name, value);
  }
  function keyboardOffset(){
    var vv = window.visualViewport;
    if (!vv || typeof vv.height !== "number") return 0;
    var layoutHeight = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    if (layoutHeight <= 0) return 0;
    var visibleBottom = (vv.offsetTop || 0) + vv.height;
    var offset = Math.round(layoutHeight - visibleBottom);
    return offset > 0 ? offset : 0;
  }
  function applyVisualViewport(){
    var offset = isMobile ? keyboardOffset() : 0;
    setRootStyle("--keyboard-offset", offset + "px");
    var body = document.body;
    if (body && body.classList) body.classList.toggle("keyboard-open", offset > 0);
  }
  function readStoredTheme(){
    try {
      var value = window.localStorage.getItem(THEME_STORAGE_KEY);
      return value === "light" || value === "dark" ? value : null;
    } catch (error) { warnIgnored("theme storage read", error); return null; }
  }
  function writeStoredTheme(value){
    try { window.localStorage.setItem(THEME_STORAGE_KEY, value); }
    catch (error) { warnIgnored("theme storage write", error); }
  }
  function prefersDarkQuery(){
    if (typeof window.matchMedia !== "function") return null;
    if (!darkQuery) darkQuery = window.matchMedia(DARK_MEDIA_QUERY);
    return darkQuery;
  }
  function resolvedTheme(){
    if (themePreference === "light" || themePreference === "dark") return themePreference;
    var query = prefersDarkQuery();
    return query && query.matches === true ? "dark" : "light";
  }
  function setNodeHidden(node, hidden){
    if (!node) return;
    node.hidden = hidden;
    if (hidden) node.setAttribute("hidden", "");
    else node.removeAttribute("hidden");
  }
  function updateThemeControl(){
    var dark = resolvedTheme() === "dark";
    var toggle = document.getElementById("theme-toggle");
    if (toggle) {
      toggle.setAttribute("aria-pressed", dark ? "true" : "false");
      var label = dark ? "Switch to light theme" : "Switch to dark theme";
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("title", label);
    }
    setNodeHidden(document.getElementById("theme-icon-moon"), dark);
    setNodeHidden(document.getElementById("theme-icon-sun"), !dark);
  }
  function onSystemThemeChange(){
    if (themePreference !== null) return;
    updateThemeControl();
    applyViewer3dTheme();
  }
  function trackSystemTheme(){
    var query = prefersDarkQuery();
    if (!query) return;
    if (typeof query.addEventListener === "function") query.addEventListener("change", onSystemThemeChange);
    else if (typeof query.addListener === "function") query.addListener(onSystemThemeChange);
  }
  function toggleTheme(){
    var next = resolvedTheme() === "dark" ? "light" : "dark";
    themePreference = next;
    var root = document.documentElement;
    if (root) root.setAttribute("data-theme", next);
    writeStoredTheme(next);
    updateThemeControl();
    applyViewer3dTheme();
  }
  function initTheme(){
    themePreference = readStoredTheme();
    var root = document.documentElement;
    if (themePreference !== null && root) root.setAttribute("data-theme", themePreference);
    updateThemeControl();
    if (themePreference === null) trackSystemTheme();
  }
  function maxInspectorWidth(){
    var vw = window.innerWidth || 1280;
    return Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, Math.round(vw - 260)));
  }
  function clampInspectorWidth(width){
    var n = Number(width);
    if (!isFinite(n)) return DEFAULT_INSPECTOR_WIDTH;
    return Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxInspectorWidth(), Math.round(n)));
  }
  function readStoredInspectorWidth(){
    try {
      var raw = window.localStorage.getItem(INSPECTOR_WIDTH_STORAGE_KEY);
      if (raw === null || raw === "") return null;
      var parsed = Number(raw);
      return isFinite(parsed) ? parsed : null;
    } catch (error) { warnIgnored("inspector width read", error); return null; }
  }
  function writeStoredInspectorWidth(value){
    try { window.localStorage.setItem(INSPECTOR_WIDTH_STORAGE_KEY, String(value)); }
    catch (error) { warnIgnored("inspector width write", error); }
  }
  function updateInspectorWidthControls(){
    var maxW = maxInspectorWidth();
    var handle = document.getElementById("notes-resize-handle");
    if (handle) {
      handle.setAttribute("aria-valuemin", String(MIN_INSPECTOR_WIDTH));
      handle.setAttribute("aria-valuemax", String(maxW));
      handle.setAttribute("aria-valuenow", String(inspectorWidth));
    }
    var wide = inspectorWidth >= INSPECTOR_WIDE_THRESHOLD;
    var toggle = document.getElementById("notes-width-toggle");
    if (toggle) {
      toggle.setAttribute("aria-pressed", wide ? "true" : "false");
      var label = wide ? "Narrow comments panel" : "Widen comments panel";
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("title", label);
    }
    setNodeHidden(document.getElementById("notes-width-icon-expand"), wide);
    setNodeHidden(document.getElementById("notes-width-icon-collapse"), !wide);
  }
  function applyInspectorWidth(width, persist){
    inspectorWidth = clampInspectorWidth(width);
    setRootStyle("--inspector-width", inspectorWidth + "px");
    if (persist) writeStoredInspectorWidth(inspectorWidth);
    updateInspectorWidthControls();
    repositionPopover();
  }
  function toggleInspectorWidth(){
    var target = inspectorWidth >= INSPECTOR_WIDE_THRESHOLD ? DEFAULT_INSPECTOR_WIDTH : WIDE_INSPECTOR_WIDTH;
    applyInspectorWidth(target, true);
  }
  function initInspectorWidth(){
    var stored = readStoredInspectorWidth();
    applyInspectorWidth(stored !== null ? stored : DEFAULT_INSPECTOR_WIDTH, false);
  }
  function setupInspectorResize(handle){
    var drag = null;
    function endDrag(restore){
      if (!drag) return;
      var finished = drag;
      drag = null;
      if (handle.classList) handle.classList.remove("dragging");
      if (document.body && document.body.classList) document.body.classList.remove("inspector-resizing");
      if (finished.captured) releasePointer(handle, finished.pointerId);
      if (restore) applyInspectorWidth(finished.startWidth, false);
      else applyInspectorWidth(inspectorWidth, true);
    }
    handle.addEventListener("pointerdown", function(event){
      if (isMobile) return;
      if (event && event.button !== undefined && event.button !== 0) return;
      cancelEvent(event);
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      var startX = event && typeof event.clientX === "number" ? event.clientX : 0;
      var captured = capturePointer(handle, pointerId);
      drag = { pointerId: pointerId, startX: startX, startWidth: inspectorWidth, captured: captured };
      if (handle.classList) handle.classList.add("dragging");
      if (document.body && document.body.classList) document.body.classList.add("inspector-resizing");
    });
    handle.addEventListener("pointermove", function(event){
      if (!drag) return;
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      if (pointerId !== drag.pointerId) return;
      cancelEvent(event);
      var clientX = event && typeof event.clientX === "number" ? event.clientX : drag.startX;
      applyInspectorWidth(drag.startWidth + (drag.startX - clientX), false);
    });
    handle.addEventListener("pointerup", function(event){
      if (!drag) return;
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      if (pointerId !== drag.pointerId) return;
      endDrag(false);
    });
    handle.addEventListener("pointercancel", function(event){
      if (!drag) return;
      var pointerId = event && event.pointerId !== undefined ? event.pointerId : 1;
      if (pointerId !== drag.pointerId) return;
      endDrag(true);
    });
    handle.addEventListener("dblclick", function(){
      if (isMobile) return;
      applyInspectorWidth(DEFAULT_INSPECTOR_WIDTH, true);
    });
    handle.addEventListener("keydown", function(event){
      if (isMobile || !event) return;
      if (event.key === "ArrowLeft") { cancelEvent(event); applyInspectorWidth(inspectorWidth + INSPECTOR_WIDTH_STEP, true); }
      else if (event.key === "ArrowRight") { cancelEvent(event); applyInspectorWidth(inspectorWidth - INSPECTOR_WIDTH_STEP, true); }
      else if (event.key === "Home") { cancelEvent(event); applyInspectorWidth(DEFAULT_INSPECTOR_WIDTH, true); }
    });
    responsiveCancelers.push(function(){ endDrag(true); });
  }
  function cancelResponsiveGestures(){
    responsiveCancelers.forEach(function(cancel){
      try { cancel(); } catch (error) { warnIgnored("gesture cancel", error); }
    });
  }
  function applyResponsiveLayout(fromChange){
    evaluateMobileLayout();
    var root = document.documentElement;
    if (root && root.classList) root.classList.toggle("mobile-viewer", isMobile);
    if (!fromChange) {
      if (isMobile) { setSheetOpen(false); setSheetDetent("half"); }
      else setSheetOpen(true);
    } else {
      if (isMobile) setSheetDetent(sheetDetent || "half");
      else setSheetOpen(true);
      cancelResponsiveGestures();
    }
    setSheetDetent(sheetDetent);
    updateGestureHint();
    repositionPopover();
    applyVisualViewport();
    reclampFloatingPopovers();
  }
  function wireResponsive(){
    mobileQuery = mobileMediaQuery();
    if (mobileQuery && typeof mobileQuery.addEventListener === "function") {
      mobileQuery.addEventListener("change", function(){ applyResponsiveLayout(true); });
    }
    var vv = window.visualViewport;
    if (vv && typeof vv.addEventListener === "function") {
      vv.addEventListener("resize", applyVisualViewport);
      vv.addEventListener("scroll", applyVisualViewport);
    }
    if (typeof window.addEventListener === "function") {
      window.addEventListener("resize", function(){ applyInspectorWidth(inspectorWidth, false); reclampFloatingPopovers(); });
    }
    evaluateMobileLayout();
    applyResponsiveLayout(false);
  }
  function setupSheetHandle(handle){
    var tracker = createPointerTracker();
    var drag = null;
    var SHEET_DISMISS_DISTANCE = 90;
    var SHEET_DETENT_STEP = 40;
    function allowPointer(event){ return !event || event.pointerType === undefined || event.pointerType === "touch"; }
    function settleSheetSwipe(deltaY){
      if (deltaY >= SHEET_DISMISS_DISTANCE) { setSheetOpen(false); setSheetDetent("half"); return; }
      if (deltaY <= -SHEET_DETENT_STEP) { setSheetDetent("full"); return; }
      if (deltaY >= SHEET_DETENT_STEP) {
        if (sheetDetent === "full") setSheetDetent("half");
        else { setSheetOpen(false); setSheetDetent("half"); }
      }
    }
    function beginSheetHandleDrag(event){
      if (!isMobile || !allowPointer(event)) return;
      if (isTouchPointer(event)) cancelEvent(event);
      if (tracker.count() > 0) return;
      tracker.add(event.pointerId, { pointerId: event.pointerId, clientY: event.clientY });
      drag = { pointerId: event.pointerId, startY: event.clientY, moved: false, captured: false };
    }
    function continueSheetHandleDrag(event){
      var info = tracker.get(event.pointerId);
      if (!info || !drag) return;
      if (isTouchPointer(event)) cancelEvent(event);
      info.clientY = event.clientY;
      if (!drag.moved && Math.abs(event.clientY - drag.startY) > 4) {
        drag.moved = true;
        drag.captured = capturePointer(handle, event.pointerId);
      }
    }
    function finishSheetHandleDrag(event, cancelled){
      var info = tracker.remove(event.pointerId);
      if (!info) return;
      var finished = drag && drag.pointerId === event.pointerId ? drag : null;
      drag = null;
      if (finished && finished.captured) releasePointer(handle, finished.pointerId);
      if (cancelled || !finished) return;
      settleSheetSwipe(event.clientY - finished.startY);
    }
    handle.addEventListener("pointerdown", beginSheetHandleDrag);
    handle.addEventListener("pointermove", continueSheetHandleDrag);
    handle.addEventListener("pointerup", function(event){ finishSheetHandleDrag(event, false); });
    handle.addEventListener("pointercancel", function(event){ finishSheetHandleDrag(event, true); });
    responsiveCancelers.push(function(){ tracker.clear(); drag = null; });
  }

  function make(tag, className, text){
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function warnIgnored(context, error){
    if (window.console && typeof window.console.warn === "function") window.console.warn(context, error);
  }
  function button(label, onClick, className){
    var node = make("button", className);
    node.type = "button";
    node.textContent = label;
    if (onClick) node.addEventListener("click", onClick);
    return node;
  }
  function relativeTime(value){
    var then = Date.parse(String(value || ""));
    if (!isFinite(then)) return "";
    var diff = Date.now() - then;
    if (diff < 0) diff = 0;
    var minutes = Math.floor(diff / 60000);
    if (minutes < 1) return "now";
    if (minutes < 60) return minutes + "m";
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + "h";
    var days = Math.floor(hours / 24);
    return days + "d";
  }
  var threadStatusPresentation = {
    open: { label: "Open", dot: "dot open", tone: "open", done: false },
    waiting_approval: { label: "Waiting", dot: "dot", tone: "waiting", done: false },
    resolved: { label: "Done", dot: "dot done", tone: "done", done: true }
  };
  function statusPresentation(status){
    return threadStatusPresentation[status] || threadStatusPresentation.open;
  }
  function statusLabel(status){
    return statusPresentation(status).label;
  }
  function dotClass(status){
    return statusPresentation(status).dot;
  }
  function parseViewBox(value){
    var parts = String(value || "0 0 100 100").trim().split(/\\s+/).map(Number);
    if (parts.length !== 4 || parts.some(function(v){ return !isFinite(v); })) return { x: 0, y: 0, width: 100, height: 100 };
    return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
  }
  function activeSvg(){
    var view = document.querySelector('.level-view[data-level-id="' + cssEscape(app.activeLevelId || "") + '"]');
    return view ? view.querySelector("svg.plan-svg") : null;
  }
  function cssEscape(value){
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/["\\\\]/g, "\\\\$&");
  }
  function viewBoxNumber(value){ return String(Math.round(value * 1000) / 1000); }
  function applyViewBox(svg, st){
    var b = st.box;
    svg.setAttribute("viewBox", viewBoxNumber(b.x) + " " + viewBoxNumber(b.y) + " " + viewBoxNumber(b.width) + " " + viewBoxNumber(b.height));
    updateZoomReadout();
  }
  function updateZoomReadout(){
    var node = document.getElementById("zoom-readout");
    if (!node) return;
    if (app.viewMode === "3d") {
      node.textContent = Math.round(app.zoom3dPercent || 100) + "%";
      return;
    }
    var st = svgStates[app.activeLevelId];
    if (!st) return;
    node.textContent = Math.round((st.baseWidth / st.box.width) * 100) + "%";
  }
  function zoomBy(factor, anchor){
    var id = app.activeLevelId;
    var st = svgStates[id];
    var svg = activeSvg();
    if (!st || !svg) return;
    var b = st.box;
    var px = anchor ? anchor.x : b.x + b.width / 2;
    var py = anchor ? anchor.y : b.y + b.height / 2;
    var newWidth = b.width * factor;
    var newHeight = b.height * factor;
    if (newWidth < 1 || newWidth > st.baseWidth * 40) return;
    b.x = px - (px - b.x) * (newWidth / b.width);
    b.y = py - (py - b.y) * (newHeight / b.height);
    b.width = newWidth;
    b.height = newHeight;
    applyViewBox(svg, st);
  }
  function svgPoint(svg, event){
    var pt = svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    var ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    var out = pt.matrixTransform(ctm.inverse());
    return { x: out.x, y: out.y };
  }
  function currentStrokeWidth(levelId){
    var st = svgStates[levelId];
    return st ? Math.max(2, st.box.width / 250) : 3;
  }
  function roomNodeMatchesId(node, roomId){
    if (!node) return false;
    if (node.getAttribute("data-id") === roomId) return true;
    var roomIds = node.getAttribute("data-room-ids");
    if (!roomIds) return false;
    var ids = roomIds.split(",");
    for (var i = 0; i < ids.length; i++) {
      if (ids[i].trim() === roomId) return true;
    }
    return false;
  }
  function findRoomElement(svg, roomId){
    if (!svg || typeof svg.querySelectorAll !== "function") return null;
    var nodes = svg.querySelectorAll("[data-kind]");
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node && node.getAttribute("data-kind") === "room" && roomNodeMatchesId(node, roomId)) return node;
    }
    return null;
  }
  function clearThreadRoomHighlight(){
    Object.keys(svgStates).forEach(function(levelId){
      var st = svgStates[levelId];
      if (!st || !st.highlight) return;
      var node = st.highlight;
      st.highlight = null;
      if (node.parentNode && typeof node.parentNode.removeChild === "function") {
        try { node.parentNode.removeChild(node); } catch (error) { warnIgnored("highlight remove", error); }
      }
    });
  }
  function activeThreadRoomTarget(){
    var thread = activeThread();
    if (!thread || !thread.target || thread.target.kind !== "element") return null;
    var element = thread.target.element;
    if (!element || element.kind !== "room" || !thread.target.levelId) return null;
    return { levelId: thread.target.levelId, roomId: element.id };
  }
  function parseRoomPolygonPoints(points){
    if (typeof points !== "string") return null;
    var tokens = points.trim().split(/[\\s,]+/).filter(function(token){ return token.length > 0; });
    if (tokens.length < 6 || tokens.length % 2 !== 0) return null;
    var parsed = [];
    for (var i = 0; i < tokens.length; i += 2) {
      var x = Number(tokens[i]);
      var y = Number(tokens[i + 1]);
      if (!isFinite(x) || !isFinite(y)) return null;
      var previous = parsed[parsed.length - 1];
      if (previous && previous.x === x && previous.y === y) continue;
      parsed.push({ x: x, y: y });
    }
    var first = parsed[0];
    var last = parsed[parsed.length - 1];
    if (parsed.length > 1 && first.x === last.x && first.y === last.y) parsed.pop();
    return parsed.length >= 3 ? parsed : null;
  }
  function roundedPolygonPath(points, cornerRadius){
    var count = points.length;
    if (count < 3) return null;
    var path = "";
    for (var i = 0; i < count; i++) {
      var previous = points[(i - 1 + count) % count];
      var current = points[i];
      var next = points[(i + 1) % count];
      var incomingX = current.x - previous.x;
      var incomingY = current.y - previous.y;
      var outgoingX = next.x - current.x;
      var outgoingY = next.y - current.y;
      var incomingLength = Math.sqrt(incomingX * incomingX + incomingY * incomingY);
      var outgoingLength = Math.sqrt(outgoingX * outgoingX + outgoingY * outgoingY);
      if (incomingLength === 0 || outgoingLength === 0) return null;
      var radius = Math.min(cornerRadius, 0.35 * Math.min(incomingLength, outgoingLength));
      var startX = current.x - (incomingX / incomingLength) * radius;
      var startY = current.y - (incomingY / incomingLength) * radius;
      var endX = current.x + (outgoingX / outgoingLength) * radius;
      var endY = current.y + (outgoingY / outgoingLength) * radius;
      path += (i === 0 ? "M " : " L ") + viewBoxNumber(startX) + " " + viewBoxNumber(startY);
      path += " Q " + viewBoxNumber(current.x) + " " + viewBoxNumber(current.y) + " " + viewBoxNumber(endX) + " " + viewBoxNumber(endY);
    }
    return path + " Z";
  }
  function createThreadRoomHighlight(room, st){
    var strokeWidth = String(Math.max(2, st.box.width / 250) * 1.15);
    var points = parseRoomPolygonPoints(room.getAttribute("points"));
    var pathData = points ? roundedPolygonPath(points, 16) : null;
    if (pathData) {
      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", pathData);
      path.setAttribute("class", "area-selection thread-room-selection");
      path.setAttribute("stroke-width", strokeWidth);
      return path;
    }
    var highlight = room.cloneNode(false);
    ["data-kind", "data-id", "data-name", "data-level-id", "data-room-ids", "data-theme-role", "fill"].forEach(function(attribute){ highlight.removeAttribute(attribute); });
    highlight.setAttribute("class", "area-selection thread-room-selection");
    highlight.setAttribute("stroke-width", strokeWidth);
    return highlight;
  }
  function updateThreadRoomHighlight(){
    clearThreadRoomHighlight();
    var target = activeThreadRoomTarget();
    if (!target) return;
    var st = svgStates[target.levelId];
    var svg = planSvgForLevel(target.levelId);
    if (!st || !st.overlay || !svg) return;
    var room = findRoomElement(svg, target.roomId);
    if (!room || typeof room.cloneNode !== "function") return;
    var highlight = createThreadRoomHighlight(room, st);
    st.overlay.appendChild(highlight);
    st.highlight = highlight;
  }

  function rectangleBetween(start, end){
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y)
    };
  }
  function areaBoundsCm(rectangle){
    var left = Math.round(rectangle.x * 10);
    var right = Math.round((rectangle.x + rectangle.width) * 10);
    var bottom = Math.round(-(rectangle.y + rectangle.height) * 10);
    var top = Math.round(-rectangle.y * 10);
    return { x: left / 10, y: bottom / 10, width: (right - left) / 10, height: (top - bottom) / 10 };
  }
  function areaViewBoxFor(boundsCm){
    return viewBoxNumber(boundsCm.x) + " " + viewBoxNumber(-(boundsCm.y + boundsCm.height)) + " " + viewBoxNumber(boundsCm.width) + " " + viewBoxNumber(boundsCm.height);
  }
  function areaBadgeText(boundsCm){
    return Math.round(boundsCm.width) + "x" + Math.round(boundsCm.height) + " cm";
  }
  function planSvgForLevel(levelId){
    var view = document.querySelector('.level-view[data-level-id="' + cssEscape(levelId) + '"]');
    return view ? view.querySelector("svg.plan-svg") : null;
  }
  function stripSelectionOverlays(svg){
    if (!svg || typeof svg.querySelectorAll !== "function") return;
    var overlays = svg.querySelectorAll(".selection-overlay, .area-selection");
    for (var i = overlays.length - 1; i >= 0; i--) {
      var node = overlays[i];
      if (node && node.parentNode && typeof node.parentNode.removeChild === "function") node.parentNode.removeChild(node);
    }
  }
  function areaPreviewSvg(levelId, boundsCm){
    var source = planSvgForLevel(levelId);
    if (!source || typeof source.cloneNode !== "function") return null;
    var clone = source.cloneNode(true);
    clone.setAttribute("class", "area-preview-svg");
    clone.removeAttribute("data-initial-viewbox");
    clone.setAttribute("viewBox", areaViewBoxFor(boundsCm));
    clone.setAttribute("preserveAspectRatio", "xMidYMid meet");
    clone.setAttribute("aria-hidden", "true");
    stripSelectionOverlays(clone);
    return clone;
  }
  function renderAreaStrokes(overlay, strokes, boundsCm){
    if (!overlay) return;
    overlay.textContent = "";
    if (!Array.isArray(strokes) || strokes.length === 0) return;
    var options = areaStrokeOptionsForBounds(boundsCm);
    for (var i = 0; i < strokes.length; i++) {
      var points = strokes[i] && Array.isArray(strokes[i].points) ? strokes[i].points : [];
      var svgPoints = points.map(function(point){ return { x: point.x, y: -point.y }; });
      var pathData = strokeToSvgPath(svgPoints, options);
      if (!pathData) continue;
      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", pathData);
      path.setAttribute("class", AREA_STROKE_ATTRS.className);
      path.setAttribute("fill", AREA_STROKE_ATTRS.fill);
      path.setAttribute("fill-rule", AREA_STROKE_ATTRS.fillRule);
      overlay.appendChild(path);
    }
  }
  function clampedDrawingCoordinate(value, minimum, maximum){
    var rounded = Math.round(value * 10) / 10;
    return Math.min(maximum, Math.max(minimum, rounded));
  }
  function areaPointFromEvent(drawSvg, event, boundsCm){
    var point = svgPoint(drawSvg, event);
    var planX = point.x;
    var planY = -point.y;
    return {
      x: clampedDrawingCoordinate(planX, boundsCm.x, boundsCm.x + boundsCm.width),
      y: clampedDrawingCoordinate(planY, boundsCm.y, boundsCm.y + boundsCm.height)
    };
  }

`;
