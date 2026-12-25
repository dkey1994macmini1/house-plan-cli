import type { HousePlan } from "../plan/index.js";
import { guardedWriteFile } from "../render/artifact-fs.js";
import { escapeXml } from "../render/plan-graphics.js";
import type { AreaMode, RenderStyle } from "../render/render-options.js";
import { UnknownLevelError } from "../render/render-service.js";
import { renderSvg } from "../render/svg-renderer.js";
import type { CommentSidecar } from "./model.js";
import { buildEntityIndex } from "./targeting.js";
import { browserTransitionScript } from "./transitions.js";

export type RenderHtmlInput = Readonly<{
  plan: HousePlan;
  sidecar: CommentSidecar;
  /** Render a single storey when set; otherwise every storey is tabbed. */
  levelName?: string;
  style: RenderStyle;
  areaMode?: AreaMode;
  served: boolean;
  /** URL prefix for preview PNG assets (`/api/assets/` when served, relative path for file://). */
  assetsBase: string;
}>;

export type RenderHtmlFileInput = RenderHtmlInput &
  Readonly<{
    outPath: string;
    sidecarPath: string;
    protectedInputs: readonly string[];
    overwrite: boolean;
  }>;

export type RenderHtmlResult = Readonly<{
  path: string;
  format: "html";
  levels: readonly string[];
  level?: string;
  sidecar: string;
  threads: number;
}>;

const scopeSvgIds = (svg: string, prefix: string): string =>
  svg
    .replaceAll('id="void-hatch"', `id="${prefix}-void-hatch"`)
    .replaceAll("url(#void-hatch)", `url(#${prefix}-void-hatch)`)
    .replaceAll('id="terrace-grid"', `id="${prefix}-terrace-grid"`)
    .replaceAll("url(#terrace-grid)", `url(#${prefix}-terrace-grid)`);

/** Escape every character that could close the JSON script element or break line parsing. */
export const escapeJsonForScript = (value: unknown): string =>
  JSON.stringify(value)
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

const viewerCss = `
:root{--page:#F1EEE9;--canvas:#F8F6F2;--card:#FFFDFB;--ink:#171513;--muted:#625E58;--line:#DCD8D2;--accent:#1553E8}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:var(--page);color:var(--ink);font-family:ui-sans-serif,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px}
.shell{display:flex;flex-direction:column;height:100%}
.topbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--page)}
.brand{font-weight:600;letter-spacing:-0.01em;margin-right:auto}
.brand .muted{font-weight:400;color:var(--muted);font-size:12px;margin-left:8px}
.pill-group{display:inline-flex;align-items:center;gap:2px;background:var(--card);border:1px solid var(--line);border-radius:999px;padding:3px}
.pill{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;padding:6px 12px;border-radius:999px;cursor:pointer}
.pill:hover{color:var(--ink)}
.pill.active{background:var(--accent);color:#fff}
.zoom-readout{min-width:46px;text-align:center;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.workspace{display:flex;flex:1;min-height:0}
.canvas{position:relative;flex:1;min-width:0;background-color:var(--canvas);background-image:radial-gradient(circle,#DCD8D2 1px,transparent 1.2px);background-size:18px 18px}
.level-view{position:absolute;inset:0;padding:18px;display:flex;align-items:center;justify-content:center}
.level-view[hidden]{display:none}
.plan-svg{width:100%;height:100%;max-width:100%;max-height:100%;user-select:none;touch-action:none;cursor:crosshair}
.plan-svg [data-kind]{cursor:pointer}
.plan-svg [data-kind="room"]:hover{stroke:#1553E8;stroke-width:3}
.plan-svg .opening:hover *{filter:brightness(0.9)}
.plan-svg .hit-stroke{pointer-events:stroke}
.plan-svg .area-selection{fill:rgba(21,83,232,0.12);stroke:#1553E8;stroke-dasharray:8 5;pointer-events:none}
.plan-svg .selection-overlay{pointer-events:none}
.plan-svg #room-labels,.plan-svg #dimensions,.plan-svg #annotations,.plan-svg #header,.plan-svg #notes{pointer-events:none}
.drawer{width:370px;max-width:45vw;border-left:1px solid var(--line);background:var(--page);display:flex;flex-direction:column;min-height:0}
.drawer.collapsed{display:none}
.drawer-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--line)}
.drawer-head h2{font-size:14px;margin:0;margin-right:auto}
.drawer-filters{display:flex;flex-wrap:wrap;gap:6px;padding:10px 14px 4px}
.drawer-body{overflow-y:auto;padding:10px 14px;display:flex;flex-direction:column;gap:10px;flex:1}
.drawer-foot{display:flex;flex-wrap:wrap;gap:8px;padding:10px 14px;border-top:1px solid var(--line);align-items:center}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px;box-shadow:0 1px 2px rgba(23,21,19,0.05);display:flex;flex-direction:column;gap:8px}
.card-head{display:flex;align-items:flex-start;gap:8px}
.card-title{font-weight:600;font-size:13px;margin-right:auto;word-break:break-word}
.muted{color:var(--muted)}
.small{font-size:12px}
.status{display:inline-block;border-radius:999px;padding:2px 8px;font-size:11px;font-weight:600;white-space:nowrap;border:1px solid var(--line);background:#fff;color:var(--muted)}
.status.open{color:#1553E8;border-color:#c9d7fb;background:#eef3ff}
.status.waiting_approval{color:#8a5a00;border-color:#f0dba8;background:#fff7e2}
.status.resolved{color:#2f6b3a;border-color:#c7e2cc;background:#eef8f0}
.status.pending{color:#8a5a00;border-color:#f0dba8;background:#fff7e2}
.status.approved{color:#1553E8;border-color:#c9d7fb;background:#eef3ff}
.status.applied,.status.rejected,.status.superseded{color:var(--muted)}
.messages{display:flex;flex-direction:column;gap:8px}
.message{background:var(--page);border-radius:9px;padding:8px 10px;border:1px solid transparent}
.message.agent{background:#fff;border-color:var(--line)}
.message-meta{font-size:11px;color:var(--muted);margin-bottom:3px;display:flex;gap:6px}
.message-text{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.4}
.proposal{border:1px solid var(--line);border-radius:10px;padding:10px;background:#fff;display:flex;flex-direction:column;gap:8px}
.proposal img{max-width:100%;height:auto;border-radius:8px;border:1px solid var(--line);background:#fff}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.btn{border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit;font-size:12px;padding:6px 10px;border-radius:8px;cursor:pointer}
.btn:hover{border-color:#b9b4ac}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn:disabled{opacity:.55;cursor:default}
.reply-row{display:flex;gap:6px;margin-top:2px}
.reply-row input{flex:1;min-width:0;font:inherit;font-size:13px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink)}
.popover{position:fixed;inset:auto;margin:0;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);box-shadow:0 12px 32px rgba(23,21,19,0.2);width:310px;max-width:calc(100vw - 24px);padding:12px;font-family:inherit}
.popover::backdrop{background:transparent}
.popover-body{display:flex;flex-direction:column;gap:8px}
.popover-head{display:flex;align-items:center;gap:8px}
.popover-head strong{font-size:13px;margin-right:auto;word-break:break-word}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{border:1px solid var(--line);background:#fff;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}
.chip.active{background:var(--accent);border-color:var(--accent);color:#fff}
.popover textarea{width:100%;font:inherit;font-size:13px;padding:8px;border:1px solid var(--line);border-radius:8px;resize:vertical;background:#fff;color:var(--ink)}
.badge{font-size:11px;color:var(--muted);margin-left:auto}
.badge.error{color:#a33e26}
.empty{color:var(--muted);font-size:13px;padding:8px 2px}
`;

const viewerCoreScript = `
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
    mode: "element",
    filter: "all",
    activeLevelId: state.levels && state.levels.length ? state.levels[0].id : null,
    threads: Array.isArray(state.threads) ? state.threads.slice() : [],
    eventSeq: state.eventSeq || 0,
    dirty: false
  };
  var svgStates = {};
  var pendingTarget = null;
  var suppressClick = false;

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
  function applyViewBox(svg, st){
    var b = st.box;
    svg.setAttribute("viewBox", b.x + " " + b.y + " " + b.width + " " + b.height);
    updateZoomReadout();
  }
  function updateZoomReadout(){
    var node = document.getElementById("zoom-readout");
    var st = svgStates[app.activeLevelId];
    if (!node || !st) return;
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

  function setupSvg(svg, levelId){
    var initial = parseViewBox(svg.getAttribute("viewBox"));
    var st = { baseWidth: initial.width, box: { x: initial.x, y: initial.y, width: initial.width, height: initial.height } };
    svgStates[levelId] = st;
    var overlay = document.createElementNS("http://www.w3.org/2000/svg", "g");
    overlay.setAttribute("class", "selection-overlay");
    svg.appendChild(overlay);
    var drag = null;

    svg.addEventListener("wheel", function(event){
      event.preventDefault();
      var factor = event.deltaY > 0 ? 1.12 : 0.89;
      zoomBy(factor, svgPoint(svg, event));
    }, { passive: false });

    function capturePointer(dragState){
      if (dragState.captured) return;
      dragState.captured = true;
      try { svg.setPointerCapture(dragState.pointerId); } catch (error) { warnIgnored("pointer capture", error); }
    }

    svg.addEventListener("pointerdown", function(event){
      if (event.button !== 0) return;
      var start = svgPoint(svg, event);
      suppressClick = false;
      if (app.mode === "area") {
        var rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("class", "area-selection");
        rect.setAttribute("stroke-width", String(currentStrokeWidth(levelId)));
        overlay.appendChild(rect);
        drag = { type: "area", start: start, rect: rect, levelId: levelId, svg: svg, pointerId: event.pointerId, captured: false };
        capturePointer(drag);
      } else {
        drag = { type: "pan", startClientX: event.clientX, startClientY: event.clientY, box: { x: st.box.x, y: st.box.y, width: st.box.width, height: st.box.height }, moved: false, svg: svg, levelId: levelId, pointerId: event.pointerId, captured: false };
      }
    });

    svg.addEventListener("pointermove", function(event){
      if (!drag) return;
      if (drag.type === "pan") {
        var dx = event.clientX - drag.startClientX;
        var dy = event.clientY - drag.startClientY;
        if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
        if (!drag.moved) return;
        capturePointer(drag);
        var rect0 = svg.getBoundingClientRect();
        if (rect0.width > 0 && rect0.height > 0) {
          st.box.x = drag.box.x - (dx / rect0.width) * drag.box.width;
          st.box.y = drag.box.y - (dy / rect0.height) * drag.box.height;
          applyViewBox(svg, st);
        }
        return;
      }
      var current = svgPoint(svg, event);
      var x = Math.min(drag.start.x, current.x);
      var y = Math.min(drag.start.y, current.y);
      var w = Math.abs(current.x - drag.start.x);
      var h = Math.abs(current.y - drag.start.y);
      drag.rect.setAttribute("x", String(x));
      drag.rect.setAttribute("y", String(y));
      drag.rect.setAttribute("width", String(w));
      drag.rect.setAttribute("height", String(h));
    });

    function finishDrag(event){
      if (!drag) return;
      var active = drag;
      drag = null;
      if (active.captured) {
        try { svg.releasePointerCapture(active.pointerId); } catch (error) { warnIgnored("pointer release", error); }
      }
      if (active.type === "pan") {
        if (active.moved) suppressClick = true;
        return;
      }
      var current = svgPoint(svg, event);
      var x1 = Math.min(active.start.x, current.x);
      var x2 = Math.max(active.start.x, current.x);
      var y1 = Math.min(active.start.y, current.y);
      var y2 = Math.max(active.start.y, current.y);
      if (Math.abs(x2 - x1) < 8 || Math.abs(y2 - y1) < 8) {
        if (active.rect.parentNode) active.rect.parentNode.removeChild(active.rect);
        return;
      }
      var boundsCm = { x: Math.round(x1 * 10) / 10, y: Math.round(-y2 * 10) / 10, width: Math.round((x2 - x1) * 10) / 10, height: Math.round((y2 - y1) * 10) / 10 };
      openAreaPopover(event.clientX, event.clientY, active.levelId, boundsCm);
    }
    svg.addEventListener("pointerup", finishDrag);
    svg.addEventListener("pointercancel", function(event){
      if (drag && drag.rect && drag.rect.parentNode) drag.rect.parentNode.removeChild(drag.rect);
      drag = null;
    });

    svg.addEventListener("click", function(event){
      if (suppressClick) { suppressClick = false; return; }
      if (app.mode !== "element") return;
      var node = event.target && event.target.closest ? event.target.closest("[data-kind]") : null;
      if (!node || !svg.contains(node)) return;
      openElementPopover(event.clientX, event.clientY, node, levelId);
    });
    applyViewBox(svg, st);
  }

  function entityBoundsOverlap(a, b){
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }
  function intersectEntities(levelId, bounds){
    var list = entitiesByLevel[levelId] || [];
    return list.filter(function(entity){ return entityBoundsOverlap(entity.bounds, bounds); });
  }
  function currentName(levelId, kind, id){
    var hit = lookup[lookupKey(levelId, kind, id)];
    return hit ? hit.name : null;
  }
  function elementTarget(levelId, kind, id){
    var hit = lookup[lookupKey(levelId, kind, id)];
    return { kind: kind, id: id, lastSeenName: hit ? hit.name : "(unknown)" };
  }

`;
const viewerPopoverScript = `  var popover = document.getElementById("note-popover");
  var popoverTitle = document.getElementById("popover-title");
  var popoverChips = document.getElementById("popover-chips");
  var popoverText = document.getElementById("popover-text");
  var popoverSubmit = document.getElementById("popover-submit");

  function openPopoverAt(x, y){
    var left = Math.min(Math.max(12, x + 10), Math.max(12, window.innerWidth - 334));
    var top = Math.min(Math.max(12, y + 10), Math.max(12, window.innerHeight - 300));
    popover.style.left = left + "px";
    popover.style.top = top + "px";
    popoverText.value = "";
    if (typeof popover.showPopover === "function") {
      try { popover.showPopover(); } catch (error) { warnIgnored("popover show", error); popover.setAttribute("open", ""); }
    } else {
      popover.setAttribute("open", "");
    }
    popoverText.focus();
  }
  function closePopover(){
    pendingTarget = null;
    if (typeof popover.hidePopover === "function") {
      try { popover.hidePopover(); } catch (error) { warnIgnored("popover hide", error); popover.removeAttribute("open"); }
    } else {
      popover.removeAttribute("open");
    }
  }
  function openElementPopover(x, y, node, levelId){
    popoverChips.textContent = "";
    var kind = node.getAttribute("data-kind");
    var id = node.getAttribute("data-id");
    var rawRoomIds = node.getAttribute("data-room-ids");
    var levelIdAttr = node.getAttribute("data-level-id") || levelId;
    popoverTitle.textContent = kind + " note";
    if (kind === "room" && rawRoomIds && rawRoomIds.split(",").length > 1) {
      var roomIds = rawRoomIds.split(",").filter(Boolean);
      pendingTarget = null;
      roomIds.forEach(function(roomId){
        var name = currentName(levelIdAttr, "room", roomId) || roomId;
        var chip = button(name, function(){
          Array.prototype.forEach.call(popoverChips.children, function(child){ child.classList.remove("active"); });
          chip.classList.add("active");
          pendingTarget = { kind: "element", levelId: levelIdAttr, elementKind: "room", elementId: roomId };
          popoverSubmit.disabled = false;
        }, "chip");
        popoverChips.appendChild(chip);
      });
      popoverSubmit.disabled = true;
    } else {
      pendingTarget = { kind: "element", levelId: levelIdAttr, elementKind: kind, elementId: id };
      popoverSubmit.disabled = false;
    }
    openPopoverAt(x, y);
  }
  function openAreaPopover(x, y, levelId, boundsCm){
    popoverChips.textContent = "";
    pendingTarget = { kind: "area", levelId: levelId, boundsCm: boundsCm };
    popoverTitle.textContent = "Area note (" + Math.round(boundsCm.width) + "x" + Math.round(boundsCm.height) + " cm)";
    popoverSubmit.disabled = false;
    openPopoverAt(x, y);
  }

`;
const viewerThreadScript = `  function setStatus(message, isError){
    var badge = document.getElementById("webhook-status");
    if (!badge) return;
    badge.textContent = message;
    badge.className = isError ? "badge error" : "badge";
  }
  function showDelivery(delivery){
    if (!delivery || !delivery.attempted) { setStatus("", false); return; }
    setStatus(delivery.ok ? "Webhook delivered" : "Webhook failed", !delivery.ok);
  }
  async function apiPost(payload){
    var response = await fetch("/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    var body = null;
    try { body = await response.json(); } catch (error) { warnIgnored("response JSON", error); }
    if (!response.ok || !body || body.ok !== true) {
      var message = body && body.error ? body.error.message : ("Request failed (" + response.status + ")");
      setStatus(message, true);
      throw new Error(message);
    }
    var data = body.data || {};
    if (Array.isArray(data.threads)) app.threads = data.threads;
    if (typeof data.eventSeq === "number") app.eventSeq = data.eventSeq;
    if (data.webhookDelivery) showDelivery(data.webhookDelivery);
    renderDrawer();
    return data;
  }

  function localWebhook(event){
    if (!state.webhookUrl) return;
    setStatus("Sending webhook...", false);
    var envelope = { schemaVersion: 1, type: "comment.event", planRevision: state.planRevision, event: event };
    fetch(state.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope)
    }).then(function(response){
      setStatus(response.ok ? "Webhook delivered" : ("Webhook failed (" + response.status + ")"), !response.ok);
    }).catch(function(error){
      warnIgnored("webhook delivery", error);
      setStatus("Webhook offline", true);
    });
  }
  function reportRequestFailure(error){
    warnIgnored("comments request", error);
    setStatus(error && error.message ? error.message : "Request failed", true);
  }
  function markDirty(){
    app.dirty = true;
    renderDrawer();
  }
  function findThread(threadId){
    for (var i = 0; i < app.threads.length; i++) if (app.threads[i].id === threadId) return app.threads[i];
    return null;
  }
  function nextEvent(type, threadId, extra){
    app.eventSeq += 1;
    var event = { seq: app.eventSeq, type: type, threadId: threadId, createdAt: new Date().toISOString(), planRevision: state.planRevision };
    if (extra) Object.keys(extra).forEach(function(k){ event[k] = extra[k]; });
    return event;
  }

  async function submitNewThread(){
    if (!pendingTarget) return;
    var text = popoverText.value;
    if (!text || !text.trim()) { popoverText.focus(); return; }
    var target = pendingTarget;
    closePopover();
    if (state.served) {
      var payloadTarget;
      if (target.kind === "area") {
        payloadTarget = { kind: "area", levelId: target.levelId, boundsCm: target.boundsCm };
      } else {
        payloadTarget = { kind: "element", levelId: target.levelId, elementKind: target.elementKind, elementId: target.elementId };
      }
      try {
        await apiPost({ action: "create", target: payloadTarget, text: text, author: "owner" });
      } catch (error) { reportRequestFailure(error); }
      return;
    }
    var now = new Date().toISOString();
    var message = { id: uuid(), author: "owner", createdAt: now, text: text };
    var storedTarget;
    if (target.kind === "area") {
      storedTarget = { kind: "area", levelId: target.levelId, boundsCm: target.boundsCm, elements: intersectEntities(target.levelId, target.boundsCm).map(function(entity){ return { kind: entity.kind, id: entity.id, lastSeenName: entity.name }; }) };
    } else {
      storedTarget = { kind: "element", levelId: target.levelId, element: elementTarget(target.levelId, target.elementKind, target.elementId) };
    }
    var thread = { id: uuid(), status: "open", target: storedTarget, messages: [message], proposals: [], planRevision: state.planRevision, createdAt: now, updatedAt: now };
    app.threads.push(thread);
    localWebhook(nextEvent("thread.created", thread.id, { messageId: message.id, actor: "owner" }));
    markDirty();
  }

  function uuid(){
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "t-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  async function replyToThread(threadId, text){
    if (!text || !text.trim()) return;
    if (state.served) {
      try { await apiPost({ action: "reply", threadId: threadId, text: text, author: "owner" }); } catch (error) { reportRequestFailure(error); }
      return;
    }
    var thread = findThread(threadId);
    if (!thread) return;
    var now = new Date().toISOString();
    var message = { id: uuid(), author: "owner", createdAt: now, text: text };
    thread.messages = thread.messages.concat([message]);
    thread.updatedAt = now;
    localWebhook(nextEvent("thread.replied", threadId, { messageId: message.id, actor: "owner" }));
    markDirty();
  }
  function replaceThread(threadId, nextThread){
    app.threads = app.threads.map(function(thread){ return thread.id === threadId ? nextThread : thread; });
  }
  ${browserTransitionScript()}
  async function decide(threadId, proposalId, decision){
    if (state.served) {
      try {
        var payload = { action: decision, threadId: threadId, proposalId: proposalId };
        if (decision === "approve") payload.baseRevision = state.planRevision;
        await apiPost(payload);
      } catch (error) { reportRequestFailure(error); }
      return;
    }
    var thread = findThread(threadId);
    if (!thread) return;
    var updated = transitionProposalOffline(thread, proposalId, decision, new Date().toISOString());
    if (!updated) return;
    replaceThread(threadId, updated);
    localWebhook(nextEvent(decision === "approve" ? "proposal.approved" : "proposal.rejected", threadId, { proposalId: proposalId, actor: "owner" }));
    markDirty();
  }
  async function changeStatus(threadId, action){
    if (state.served) {
      try { await apiPost({ action: action, threadId: threadId, actor: "owner" }); } catch (error) { reportRequestFailure(error); }
      return;
    }
    var thread = findThread(threadId);
    if (!thread) return;
    var updated = transitionThreadStatusOffline(thread, action, new Date().toISOString());
    if (!updated) return;
    replaceThread(threadId, updated);
    localWebhook(nextEvent(action === "resolve" ? "thread.resolved" : "thread.reopened", threadId, { actor: "owner" }));
    markDirty();
  }

  function resolvedTargetLabel(thread){
    var target = thread.target;
    if (target.kind === "area") {
      var count = Array.isArray(target.currentElements) ? target.currentElements.length : target.elements.length;
      return "Area " + Math.round(target.boundsCm.width) + "x" + Math.round(target.boundsCm.height) + " cm - " + count + " entities";
    }
    var element = target.element;
    var live = currentName(target.levelId, element.kind, element.id);
    return element.kind + ": " + (live !== null ? live : (element.lastSeenName + " (orphaned)"));
  }
  function previewSrc(filename){
    if (!/^[A-Za-z0-9._-]+.png$/.test(String(filename || ""))) return "";
    if (state.served) return "/api/assets/" + encodeURIComponent(filename);
    return String(state.assetsBase || "") + filename;
  }
  function renderMessage(message){
    var row = make("div", "message " + (message.author === "agent" ? "agent" : "owner"));
    var meta = make("div", "message-meta");
    meta.appendChild(make("span", "", message.author));
    meta.appendChild(make("span", "", message.createdAt || ""));
    row.appendChild(meta);
    row.appendChild(make("div", "message-text", message.text));
    return row;
  }
  function renderMessages(thread){
    var messages = make("div", "messages");
    (thread.messages || []).forEach(function(message){
      messages.appendChild(renderMessage(message));
    });
    return messages;
  }
  function renderProposal(thread, proposal){
    var box = make("div", "proposal");
    var phead = make("div", "card-head");
    phead.appendChild(make("div", "card-title", proposal.message || "Proposal"));
    phead.appendChild(make("span", "status " + proposal.status, proposal.status));
    box.appendChild(phead);
    box.appendChild(make("div", "muted small", "Base revision " + proposal.baseRevision + (proposal.appliedRevision !== undefined ? " - applied in rev " + proposal.appliedRevision : "")));
    (proposal.previewPaths || []).forEach(function(filename){
      var src = previewSrc(filename);
      if (!src) return;
      var img = make("img");
      img.alt = "After-change preview";
      img.src = src;
      box.appendChild(img);
    });
    if (proposal.status === "pending") {
      var actions = make("div", "row");
      actions.appendChild(button("Approve", function(){ decide(thread.id, proposal.id, "approve"); }, "btn primary"));
      actions.appendChild(button("Reject", function(){ decide(thread.id, proposal.id, "reject"); }, "btn"));
      box.appendChild(actions);
    }
    return box;
  }
  function renderProposals(thread){
    var boxes = [];
    (thread.proposals || []).forEach(function(proposal){
      boxes.push(renderProposal(thread, proposal));
    });
    return boxes;
  }
  function renderReplyRow(thread){
    var replyRow = make("div", "reply-row");
    var input = make("input");
    input.type = "text";
    input.placeholder = "Write a reply...";
    input.setAttribute("aria-label", "Reply");
    replyRow.appendChild(input);
    replyRow.appendChild(button("Reply", function(){ var text = input.value; input.value = ""; replyToThread(thread.id, text); }, "btn"));
    return replyRow;
  }
  function renderStatusRow(thread){
    var statusRow = make("div", "row");
    statusRow.appendChild(button(thread.status === "resolved" ? "Reopen" : "Resolve", function(){ changeStatus(thread.id, thread.status === "resolved" ? "reopen" : "resolve"); }, "btn"));
    return statusRow;
  }
  function renderThreadCard(thread){
    var card = make("article", "card");
    var head = make("div", "card-head");
    head.appendChild(make("div", "card-title", resolvedTargetLabel(thread)));
    head.appendChild(make("span", "status " + thread.status, thread.status));
    card.appendChild(head);
    card.appendChild(make("div", "muted small", (thread.target.levelId || "") + " - plan rev " + thread.planRevision));
    card.appendChild(renderMessages(thread));
    renderProposals(thread).forEach(function(box){ card.appendChild(box); });
    card.appendChild(renderReplyRow(thread));
    card.appendChild(renderStatusRow(thread));
    return card;
  }

`;
const viewerExportScript = `  function filteredThreads(){
    if (app.filter === "all") return app.threads;
    return app.threads.filter(function(thread){ return thread.status === app.filter; });
  }
  function renderDrawer(){
    var body = document.getElementById("drawer-body");
    var count = document.getElementById("notes-count");
    if (count) count.textContent = String(app.threads.length);
    if (!body) return;
    body.textContent = "";
    var threads = filteredThreads();
    if (threads.length === 0) {
      body.appendChild(make("div", "empty", "No notes in this view."));
      return;
    }
    threads.forEach(function(thread){ body.appendChild(renderThreadCard(thread)); });
  }

  function exportPayload(){
    return JSON.stringify({ schemaVersion: 1, threads: app.threads }, null, 2);
  }
  function copyJson(){
    var text = exportPayload();
    function fallback(){
      var area = document.getElementById("export-fallback");
      if (!area) return;
      area.value = text;
      area.focus();
      area.select();
      try { document.execCommand("copy"); setStatus("JSON copied", false); } catch (error) { warnIgnored("clipboard fallback", error); setStatus("Select the JSON and copy manually", false); }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(function(){ setStatus("JSON copied", false); }, fallback);
    } else {
      fallback();
    }
  }
  function downloadJson(){
    var blob = new Blob([exportPayload()], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = "comments.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
    setStatus("JSON downloaded", false);
  }

`;
const viewerInitScript = `  function wireLevels(){
    var pill = document.getElementById("level-pill");
    if (!pill) return;
    pill.textContent = "";
    (state.levels || []).forEach(function(level){
      var node = button(level.name, function(){
        app.activeLevelId = level.id;
        Array.prototype.forEach.call(pill.children, function(child){ child.classList.toggle("active", child.getAttribute("data-level-id") === level.id); });
        Array.prototype.forEach.call(document.querySelectorAll(".level-view"), function(view){
          view.hidden = view.getAttribute("data-level-id") !== level.id;
        });
        updateZoomReadout();
      }, "pill");
      node.setAttribute("data-level-id", level.id);
      if (level.id === app.activeLevelId) node.classList.add("active");
      pill.appendChild(node);
    });
    if ((state.levels || []).length <= 1 && pill.parentNode) pill.parentNode.removeChild(pill);
  }
  function wireControls(){
    var modeElement = document.getElementById("mode-element");
    var modeArea = document.getElementById("mode-area");
    function setMode(mode){
      app.mode = mode;
      if (modeElement) modeElement.classList.toggle("active", mode === "element");
      if (modeArea) modeArea.classList.toggle("active", mode === "area");
      Object.keys(svgStates).forEach(function(levelId){
        var view = document.querySelector('.level-view[data-level-id="' + cssEscape(levelId) + '"]');
        var svg = view ? view.querySelector("svg.plan-svg") : null;
        if (svg) svg.style.cursor = mode === "area" ? "crosshair" : "grab";
      });
    }
    if (modeElement) modeElement.addEventListener("click", function(){ setMode("element"); });
    if (modeArea) modeArea.addEventListener("click", function(){ setMode("area"); });
    var zoomIn = document.getElementById("zoom-in");
    var zoomOut = document.getElementById("zoom-out");
    var zoomReset = document.getElementById("zoom-reset");
    if (zoomIn) zoomIn.addEventListener("click", function(){ zoomBy(0.85); });
    if (zoomOut) zoomOut.addEventListener("click", function(){ zoomBy(1 / 0.85); });
    if (zoomReset) zoomReset.addEventListener("click", function(){
      var st = svgStates[app.activeLevelId];
      var svg = activeSvg();
      if (!st || !svg) return;
      var initial = parseViewBox(svg.getAttribute("data-initial-viewbox") || svg.getAttribute("viewBox"));
      st.box.x = initial.x; st.box.y = initial.y;
      st.box.width = st.baseWidth; st.box.height = st.baseWidth * (initial.height / initial.width);
      applyViewBox(svg, st);
    });
    var notesToggle = document.getElementById("notes-toggle");
    var drawer = document.getElementById("notes-drawer");
    if (notesToggle && drawer) notesToggle.addEventListener("click", function(){ drawer.classList.toggle("collapsed"); });
    var filters = document.getElementById("drawer-filters");
    if (filters) {
      ["all", "open", "waiting_approval", "resolved"].forEach(function(filter){
        var label = filter === "all" ? "All" : (filter === "waiting_approval" ? "Waiting" : (filter === "open" ? "Open" : "Resolved"));
        var node = button(label, function(){
          app.filter = filter;
          Array.prototype.forEach.call(filters.children, function(child){ child.classList.toggle("active", child.getAttribute("data-filter") === filter); });
          renderDrawer();
        }, "pill" + (filter === "all" ? " active" : ""));
        node.setAttribute("data-filter", filter);
        filters.appendChild(node);
      });
    }
    var copyBtn = document.getElementById("copy-json");
    var downloadBtn = document.getElementById("download-json");
    if (copyBtn) copyBtn.addEventListener("click", copyJson);
    if (downloadBtn) downloadBtn.addEventListener("click", downloadJson);
    var closeBtn = document.getElementById("popover-close");
    var cancelBtn = document.getElementById("popover-cancel");
    if (closeBtn) closeBtn.addEventListener("click", closePopover);
    if (cancelBtn) cancelBtn.addEventListener("click", closePopover);
    if (popoverSubmit) popoverSubmit.addEventListener("click", submitNewThread);
  }

  function init(){
    wireLevels();
    wireControls();
    Array.prototype.forEach.call(document.querySelectorAll(".plan-svg"), function(svg){
      var view = svg.closest(".level-view");
      var levelId = view ? view.getAttribute("data-level-id") : null;
      if (levelId) {
        svg.setAttribute("data-initial-viewbox", svg.getAttribute("viewBox"));
        setupSvg(svg, levelId);
      }
    });
    var active = document.querySelector(".level-view:not([hidden])");
    if (active) app.activeLevelId = active.getAttribute("data-level-id");
    renderDrawer();
    updateZoomReadout();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();`;
const viewerScript = [
  viewerCoreScript,
  viewerPopoverScript,
  viewerThreadScript,
  viewerExportScript,
  viewerInitScript,
].join("\n");

const renderLevelView = (
  level: { id: string; name: string },
  svg: string,
  active: boolean,
): string =>
  `<div class="level-view" data-level-id="${escapeXml(level.id)}"${active ? "" : " hidden"}>${svg}</div>`;

export const renderHtmlDocument = (input: RenderHtmlInput): string => {
  const orderedLevels = input.plan.levels.toSorted(
    (left, right) =>
      left.order - right.order ||
      left.id.localeCompare(right.id) ||
      left.name.localeCompare(right.name),
  );
  const includedLevels =
    input.levelName !== undefined
      ? orderedLevels.filter((level) => level.name === input.levelName)
      : orderedLevels;
  if (includedLevels.length === 0)
    throw new UnknownLevelError(input.levelName ?? "(none)");
  const entityIndex = buildEntityIndex(input.plan);
  const filteredEntityIndex: Record<string, unknown> = {};
  const views: string[] = [];
  const levelState: { id: string; name: string; order: number }[] = [];
  includedLevels.forEach((level, index) => {
    const storey = input.plan.storeys.find(
      (candidate) => candidate.levelId === level.id,
    );
    if (!storey) throw new UnknownLevelError(level.name);
    const svg = scopeSvgIds(
      renderSvg(input.plan, storey, input.style, input.areaMode ?? "axis", {
        interactive: true,
      }),
      `lv${index}`,
    ).replace(/^<svg\s/, '<svg class="plan-svg" ');
    views.push(renderLevelView(level, svg, index === 0));
    levelState.push({ id: level.id, name: level.name, order: level.order });
    filteredEntityIndex[level.id] = entityIndex[level.id] ?? [];
  });
  const state = {
    planRevision: input.plan.revision,
    served: input.served,
    assetsBase: input.assetsBase,
    webhookUrl: input.sidecar.webhook?.url ?? null,
    levels: levelState,
    entities: filteredEntityIndex,
    threads: input.sidecar.threads,
    eventSeq: input.sidecar.eventSeq,
  };
  const levelButtons = levelState
    .map(
      (level) =>
        `<button type="button" class="pill${level.id === levelState[0]?.id ? " active" : ""}" data-level-id="${escapeXml(level.id)}">${escapeXml(level.name)}</button>`,
    )
    .join("");
  const singleLevel = input.levelName !== undefined || levelState.length <= 1;
  return `<!doctype html>
<html lang="en" data-house-plan-viewer="1">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>House plan comments</title>
<style>${viewerCss}</style>
</head>
<body>
<div class="shell" data-house-plan-viewer="1">
<header class="topbar">
<div class="brand">House plan <span class="muted">revision ${input.plan.revision}</span></div>
${singleLevel ? "" : `<div id="level-pill" class="pill-group" role="tablist" aria-label="Levels">${levelButtons}</div>`}
<div class="toolbar pill-group" role="group" aria-label="Selection mode">
<button id="mode-element" type="button" class="pill active">Select element</button>
<button id="mode-area" type="button" class="pill">Select area</button>
</div>
<div id="zoom-pill" class="pill-group" role="group" aria-label="Zoom">
<button id="zoom-out" type="button" class="pill" aria-label="Zoom out">-</button>
<span id="zoom-readout" class="zoom-readout">100%</span>
<button id="zoom-in" type="button" class="pill" aria-label="Zoom in">+</button>
<button id="zoom-reset" type="button" class="pill">Reset</button>
</div>
<button id="notes-toggle" type="button" class="pill">Notes <span id="notes-count" class="muted">0</span></button>
</header>
<main class="workspace">
<section id="canvas" class="canvas" aria-label="Plan canvas">
${views.join("")}
</section>
<aside id="notes-drawer" class="drawer" aria-label="Notes">
<div class="drawer-head"><h2>Notes</h2></div>
<div id="drawer-filters" class="drawer-filters" role="group" aria-label="Filter notes"></div>
<div id="drawer-body" class="drawer-body"></div>
<div class="drawer-foot">
<button id="copy-json" type="button" class="btn">Copy JSON</button>
<button id="download-json" type="button" class="btn">Download JSON</button>
<span id="webhook-status" class="badge"></span>
</div>
<textarea id="export-fallback" class="muted small" rows="2" aria-label="Exported JSON fallback" style="display:none"></textarea>
</aside>
</main>
</div>
<div id="note-popover" popover="auto" class="popover" aria-label="New note">
<div class="popover-body">
<div class="popover-head"><strong id="popover-title"></strong><button id="popover-close" type="button" class="btn" aria-label="Close">x</button></div>
<div id="popover-chips" class="chips"></div>
<textarea id="popover-text" rows="3" placeholder="Write a note about this area..."></textarea>
<div class="row"><button id="popover-submit" type="button" class="btn primary">Add note</button><button id="popover-cancel" type="button" class="btn">Cancel</button></div>
</div>
</div>
<script type="application/json" id="house-plan-state">${escapeJsonForScript(state)}</script>
<script>${viewerScript}</script>
</body>
</html>
`;
};

export const renderHtmlToFile = async (
  input: RenderHtmlFileInput,
): Promise<RenderHtmlResult> => {
  const html = renderHtmlDocument(input);
  await guardedWriteFile(input.outPath, html, {
    protect: input.protectedInputs,
    overwrite: input.overwrite,
  });
  const includedLevels =
    input.levelName !== undefined
      ? [input.levelName]
      : input.plan.levels
          .toSorted(
            (left, right) =>
              left.order - right.order || left.id.localeCompare(right.id),
          )
          .map((level) => level.name);
  return {
    path: input.outPath,
    format: "html",
    levels: includedLevels,
    ...(input.levelName !== undefined ? { level: input.levelName } : {}),
    sidecar: input.sidecarPath,
    threads: input.sidecar.threads.length,
  };
};
