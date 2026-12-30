export const viewerPlanRefreshScript = `  var planRefreshInFlight = false;
  var planRefreshQueued = false;

  function planApiUrl(){
    return state.planApi || "/api/plan";
  }
  function parsePlanSvgMarkup(markup){
    if (typeof DOMParser !== "function") return null;
    try {
      var parsed = new DOMParser().parseFromString(String(markup || ""), "image/svg+xml");
      if (!parsed || !parsed.documentElement) return null;
      if (typeof parsed.getElementsByTagName === "function" && parsed.getElementsByTagName("parsererror").length > 0) return null;
      var root = parsed.documentElement;
      var tag = String(root.localName || root.tagName || "").toLowerCase();
      if (tag !== "svg") return null;
      return root;
    } catch (error) {
      warnIgnored("plan svg parse", error);
      return null;
    }
  }
  function adoptPlanSvgNode(node){
    if (typeof document.importNode === "function") return document.importNode(node, true);
    return node;
  }
  function replacePlanSvg(svg, nextSvg, levelView){
    if (svg && svg.parentNode && typeof svg.parentNode.replaceChild === "function") {
      svg.parentNode.replaceChild(nextSvg, svg);
      return true;
    }
    if (svg && typeof levelView.removeChild === "function" && typeof levelView.appendChild === "function") {
      levelView.removeChild(svg);
      levelView.appendChild(nextSvg);
      return true;
    }
    return false;
  }
  function preservedViewBox(previous, nextState){
    var nextInitial = nextState.initial;
    var freshBox = { x: nextInitial.x, y: nextInitial.y, width: nextInitial.width, height: nextInitial.height };
    if (!previous) return freshBox;
    var oldInitial = previous.initial || previous.box;
    var untouched = previous.box.x === oldInitial.x && previous.box.y === oldInitial.y && previous.box.width === oldInitial.width && previous.box.height === oldInitial.height;
    if (untouched) return freshBox;
    var zoom = oldInitial.width / previous.box.width;
    if (!isFinite(zoom) || zoom <= 0) return freshBox;
    var centerX = previous.box.x + previous.box.width / 2;
    var centerY = previous.box.y + previous.box.height / 2;
    var width = nextInitial.width / zoom;
    var height = width * (nextInitial.height / nextInitial.width);
    return { x: centerX - width / 2, y: centerY - height / 2, width: width, height: height };
  }
  function refreshLevelViewSvg(levelView, levelPayload){
    if (!levelView || !levelPayload) return false;
    var levelId = typeof levelView.getAttribute === "function" ? levelView.getAttribute("data-level-id") : null;
    if (!levelId) return false;
    var currentSvg = typeof levelView.querySelector === "function" ? levelView.querySelector("svg.plan-svg") : null;
    var root = parsePlanSvgMarkup(levelPayload.svg);
    if (!root) return false;
    var nextSvg = adoptPlanSvgNode(root);
    var previousState = svgStates[levelId] || null;
    if (!replacePlanSvg(currentSvg, nextSvg, levelView)) return false;
    if (previousState && typeof previousState.cleanup === "function") previousState.cleanup();
    nextSvg.setAttribute("data-initial-viewbox", String(nextSvg.getAttribute("viewBox") || ""));
    setupSvg(nextSvg, levelId);
    var nextState = svgStates[levelId];
    var restored = preservedViewBox(previousState, nextState);
    nextState.box.x = restored.x;
    nextState.box.y = restored.y;
    nextState.box.width = restored.width;
    nextState.box.height = restored.height;
    applyViewBox(nextSvg, nextState);
    return true;
  }
  function updateEntityLookup(entities){
    entitiesByLevel = entities && typeof entities === "object" ? entities : {};
    lookup = {};
    Object.keys(entitiesByLevel).forEach(function(levelId){
      (entitiesByLevel[levelId] || []).forEach(function(entity){
        lookup[lookupKey(levelId, entity.kind, entity.id)] = entity;
      });
    });
  }
  function updateStoreyScenes(scene3d){
    if (!scene3d || !Array.isArray(scene3d.storeys)) return;
    var nextScenes = {};
    scene3d.storeys.forEach(function(storey){
      if (storey && storey.levelId) nextScenes[storey.levelId] = storey;
    });
    storeyScenesByLevel = nextScenes;
    state.scene3d = scene3d;
    if (typeof sunSyncSite === "function") sunSyncSite(app.viewMode === "3d");
  }
  function levelStructureMatches(levels){
    var current = state.levels || [];
    if (levels.length !== current.length) return false;
    for (var i = 0; i < levels.length; i++) {
      var next = levels[i];
      var existing = current[i];
      if (!next || !existing) return false;
      if (next.id !== existing.id || next.name !== existing.name || next.order !== existing.order) return false;
    }
    return true;
  }
  function reloadForLevelStructureChange(payload){
    state.planRevision = Math.max(state.planRevision || 0, payload.planRevision);
    app.planRevision = Math.max(app.planRevision || 0, payload.planRevision);
    app.renderedPlanRevision = payload.planRevision;
    if (window.location && typeof window.location.reload === "function") window.location.reload();
    return true;
  }
  function applyPlanViewPayload(payload){
    if (!payload || typeof payload.planRevision !== "number" || !Array.isArray(payload.levels)) return false;
    if (payload.planRevision <= app.renderedPlanRevision) return false;
    if (!levelStructureMatches(payload.levels)) return reloadForLevelStructureChange(payload);
    var levelViews = document.querySelectorAll(".level-view");
    var levelsById = {};
    payload.levels.forEach(function(level){ if (level && level.id) levelsById[level.id] = level; });
    var updated = 0;
    for (var i = 0; i < levelViews.length; i++) {
      var view = levelViews[i];
      var levelId = view && typeof view.getAttribute === "function" ? view.getAttribute("data-level-id") : null;
      var levelPayload = levelId ? levelsById[levelId] : null;
      if (levelPayload && refreshLevelViewSvg(view, levelPayload)) updated += 1;
    }
    if (updated === 0) return false;
    updateEntityLookup(payload.entities);
    updateStoreyScenes(payload.scene3d);
    updateLevelLegends(payload.levels);
    updateLegend();
    state.planRevision = Math.max(state.planRevision || 0, payload.planRevision);
    app.planRevision = Math.max(app.planRevision || 0, payload.planRevision);
    app.renderedPlanRevision = payload.planRevision;
    updateLevelSummary();
    if (app.viewMode === "3d") {
      Array.prototype.forEach.call(document.querySelectorAll(".level-view"), function(view){ view.hidden = true; });
      applyViewer3dStorey();
    } else {
      showActiveLevelViews();
    }
    renderDrawer();
    updateZoomReadout();
    return true;
  }
  async function requestPlanRefresh(){
    if (state.served !== true) return;
    if (planRefreshInFlight) { planRefreshQueued = true; return; }
    planRefreshInFlight = true;
    try {
      var response = await fetch(planApiUrl(), { signal: AbortSignal.timeout(2500) });
      var body = await response.json();
      if (!response.ok || !body || body.ok !== true) throw new Error("Cannot read plan view");
      applyPlanViewPayload(body.data);
    } catch (error) {
      warnIgnored("plan refresh", error);
    } finally {
      planRefreshInFlight = false;
      if (planRefreshQueued) {
        planRefreshQueued = false;
        if (state.planRevision > app.renderedPlanRevision) requestPlanRefresh();
      }
    }
  }
`;
