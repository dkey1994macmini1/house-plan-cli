import { escapeJsonForScript } from "./escape.js";
import { viewerOpeningStyleConfig, viewerSiteConfig } from "./viewer-config.js";

export const viewer3dScript = (
  bundleSource: string,
): string => `  var VIEWER_3D_BUNDLE_SOURCE = ${escapeJsonForScript(bundleSource)};
  var VIEWER_SITE_CONFIG = ${escapeJsonForScript(viewerSiteConfig)};
  var viewer3dRuntime = null;
  var viewer3dFactoryCache = null;
  var viewer3dFactoryResolved = false;
  var suppressNextWalkClick = false;
  var walkDrag = null;
  var storeyScenesByLevel = {};
  (state.scene3d && Array.isArray(state.scene3d.storeys) ? state.scene3d.storeys : []).forEach(function(storey){
    if (storey && storey.levelId) storeyScenesByLevel[storey.levelId] = storey;
  });
  var OPENING_STYLE_STORAGE_KEY = "house-plan.viewer3d.openingStyle";
  var OPENING_STYLE_DEFAULT = ${escapeJsonForScript(viewerOpeningStyleConfig.defaultStyle)};
  var OPENING_STYLE_IDS = ${escapeJsonForScript(viewerOpeningStyleConfig.styles)};
  var OPENING_STYLE_ALIASES = ${escapeJsonForScript(viewerOpeningStyleConfig.aliases)};
  var openingStylePopoverOpen = false;
  var openingStylePopoverDragController = null;

  function isOpeningStyleId(value){
    return typeof value === "string" && OPENING_STYLE_IDS.indexOf(value) !== -1;
  }

  function normalizeOpeningStyleId(value){
    if (typeof value !== "string") return null;
    if (Object.prototype.hasOwnProperty.call(OPENING_STYLE_ALIASES, value)) return OPENING_STYLE_ALIASES[value];
    return isOpeningStyleId(value) ? value : null;
  }

  function readStoredOpeningStyle(){
    try {
      var raw = window.localStorage.getItem(OPENING_STYLE_STORAGE_KEY);
      var normalized = normalizeOpeningStyleId(raw);
      if (normalized === null) return OPENING_STYLE_DEFAULT;
      if (normalized !== raw) writeStoredOpeningStyle(normalized);
      return normalized;
    } catch (error) {
      warnIgnored("opening style storage read", error);
      return OPENING_STYLE_DEFAULT;
    }
  }

  function writeStoredOpeningStyle(value){
    try { window.localStorage.setItem(OPENING_STYLE_STORAGE_KEY, value); }
    catch (error) { warnIgnored("opening style storage write", error); }
  }

  app.openingStyle = readStoredOpeningStyle();

  function setOpeningStylePopoverOpen(open){
    openingStylePopoverOpen = !!open;
    setNodeHidden(document.getElementById("opening-style-popover"), !openingStylePopoverOpen);
    var toggle = document.getElementById("opening-style-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", openingStylePopoverOpen ? "true" : "false");
      if (toggle.classList) toggle.classList.toggle("active", openingStylePopoverOpen);
    }
    if (openingStylePopoverOpen && openingStylePopoverDragController) openingStylePopoverDragController.restore();
  }

  function updateOpeningStyleControls(){
    var activeStyle = isOpeningStyleId(app.openingStyle) ? app.openingStyle : OPENING_STYLE_DEFAULT;
    OPENING_STYLE_IDS.forEach(function(style){
      var button = document.getElementById("opening-style-" + style);
      if (!button) return;
      var active = style === activeStyle;
      button.setAttribute("aria-pressed", active ? "true" : "false");
      if (button.classList) button.classList.toggle("active", active);
    });
    var toggle = document.getElementById("opening-style-toggle");
    if (toggle) {
      var label = "3D opening style";
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("title", label);
    }
  }

  function applyOpeningStyleToRuntime(){
    if (viewer3dRuntime && typeof viewer3dRuntime.setOpeningStyle === "function") {
      viewer3dRuntime.setOpeningStyle(app.openingStyle);
    }
  }

  function setOpeningStyle(style){
    var normalized = normalizeOpeningStyleId(style);
    var next = normalized === null ? OPENING_STYLE_DEFAULT : normalized;
    app.openingStyle = next;
    writeStoredOpeningStyle(next);
    updateOpeningStyleControls();
    applyOpeningStyleToRuntime();
  }

  function wireOpeningStylePanel(){
    openingStylePopoverDragController = setupFloatingPopoverDrag(document.getElementById("opening-style-popover"), document.getElementById("opening-style-head"), { width: 304 });
    var toggle = document.getElementById("opening-style-toggle");
    if (toggle) toggle.addEventListener("click", function(){ setOpeningStylePopoverOpen(!openingStylePopoverOpen); });
    var closeButton = document.getElementById("opening-style-close");
    if (closeButton) closeButton.addEventListener("click", function(){ setOpeningStylePopoverOpen(false); });
    OPENING_STYLE_IDS.forEach(function(style){
      var option = document.getElementById("opening-style-" + style);
      if (!option) return;
      option.addEventListener("click", function(){ setOpeningStyle(style); });
    });
    document.addEventListener("keydown", function(event){
      if (!openingStylePopoverOpen) return;
      if (event && event.key === "Escape") setOpeningStylePopoverOpen(false);
    });
    updateOpeningStyleControls();
  }

  function storeySceneFor(levelId){
    return storeyScenesByLevel[levelId] || null;
  }

  function setViewer3dNotice(message){
    var notice = document.getElementById("viewer-3d-notice");
    if (!notice) return;
    if (message) {
      notice.textContent = message;
      setNodeHidden(notice, false);
    } else {
      notice.textContent = "";
      setNodeHidden(notice, true);
    }
  }

  function showActiveLevelViews(){
    Array.prototype.forEach.call(document.querySelectorAll(".level-view"), function(view){
      view.hidden = view.getAttribute("data-level-id") !== app.activeLevelId;
    });
  }

  function zoomViewer3dBy(factor){
    if (viewer3dRuntime && typeof viewer3dRuntime.zoomBy === "function") viewer3dRuntime.zoomBy(factor);
  }

  function resetViewer3d(){
    if (viewer3dRuntime && typeof viewer3dRuntime.resetView === "function") viewer3dRuntime.resetView();
  }

  function setWallMode(mode){
    if (app.walking) return;
    app.wallMode = mode;
    updateViewModeControls();
    if (viewer3dRuntime) viewer3dRuntime.setWallMode(mode);
  }

  function handleFirstPersonChange(active, wallMode){
    app.walking = !!active;
    if (wallMode) app.wallMode = wallMode;
    if (app.walking) cancelWalkDrag(false);
    var walkBtn = document.getElementById("walk-person");
    if (walkBtn) {
      walkBtn.setAttribute("aria-pressed", app.walking ? "true" : "false");
      walkBtn.setAttribute("aria-label", app.walking ? "Exit first-person walk" : "Walk through in first person");
      walkBtn.setAttribute("title", app.walking ? "Exit walk (Esc)" : "Drag onto the 3D floor to place, or click to walk");
      if (walkBtn.classList) walkBtn.classList.toggle("active", app.walking);
    }
    updateViewModeControls();
  }

  function setOpeningsClosed(closed){
    app.openingsClosed = !!closed;
    updateViewModeControls();
    if (viewer3dRuntime && typeof viewer3dRuntime.setOpeningsClosed === "function") {
      viewer3dRuntime.setOpeningsClosed(app.openingsClosed);
    }
  }

  function toggleOpenings(){
    setOpeningsClosed(!app.openingsClosed);
  }

  function toggleWalk(){
    var runtime = viewer3dRuntime || ensureViewer3dRuntime();
    if (!runtime) return;
    if (app.walking) {
      if (typeof runtime.exitFirstPerson === "function") runtime.exitFirstPerson();
      return;
    }
    if (typeof runtime.enterFirstPerson === "function") runtime.enterFirstPerson();
  }

  function walkDragGhost(){
    return document.getElementById("walk-drag-ghost");
  }

  function showWalkDragGhost(clientX, clientY, valid){
    var ghost = walkDragGhost();
    if (!ghost) return;
    ghost.style.left = clientX + "px";
    ghost.style.top = clientY + "px";
    ghost.setAttribute("data-valid", valid ? "true" : "false");
    if (ghost.classList) {
      ghost.classList.toggle("valid", !!valid);
      ghost.classList.toggle("invalid", !valid);
    }
    setNodeHidden(ghost, false);
  }

  function hideWalkDragGhost(){
    var ghost = walkDragGhost();
    if (!ghost) return;
    setNodeHidden(ghost, true);
    if (ghost.classList) {
      ghost.classList.remove("valid");
      ghost.classList.remove("invalid");
    }
    ghost.removeAttribute("data-valid");
  }

  function previewWalkDrop(runtime, clientX, clientY){
    if (!runtime || typeof runtime.previewFirstPersonDropAtScreen !== "function") return false;
    return runtime.previewFirstPersonDropAtScreen(clientX, clientY) === true;
  }

  function clearWalkDropPreview(runtime){
    if (runtime && typeof runtime.clearFirstPersonDropPreview === "function") runtime.clearFirstPersonDropPreview();
  }

  function removeWalkDragClass(){
    var walkBtn = document.getElementById("walk-person");
    if (walkBtn && walkBtn.classList) walkBtn.classList.remove("dragging");
  }

  function suppressWalkClickOnce(){
    suppressNextWalkClick = true;
    setTimeout(function(){ suppressNextWalkClick = false; }, 0);
  }

  function cancelWalkDrag(suppressClick){
    if (!walkDrag) return;
    var pointerId = walkDrag.pointerId;
    var dragging = walkDrag.dragging;
    walkDrag = null;
    var walkBtn = document.getElementById("walk-person");
    if (walkBtn && pointerId !== undefined) releasePointer(walkBtn, pointerId);
    removeWalkDragClass();
    hideWalkDragGhost();
    clearWalkDropPreview(viewer3dRuntime || ensureViewer3dRuntime());
    if (suppressClick || dragging) suppressWalkClickOnce();
  }

  function wireWalkPersonControl(){
    var walkBtn = document.getElementById("walk-person");
    if (!walkBtn) return;
    walkBtn.addEventListener("pointerdown", function(event){
      if (!event || app.viewMode !== "3d") return;
      if (app.walking) return;
      suppressNextWalkClick = false;
      cancelEvent(event);
      var startX = typeof event.clientX === "number" ? event.clientX : 0;
      var startY = typeof event.clientY === "number" ? event.clientY : 0;
      walkDrag = { pointerId: event.pointerId, startX: startX, startY: startY, dragging: false };
      if (event.pointerId !== undefined) capturePointer(walkBtn, event.pointerId);
    });
    walkBtn.addEventListener("pointermove", function(event){
      if (!walkDrag || !event || event.pointerId !== walkDrag.pointerId) return;
      cancelEvent(event);
      var clientX = typeof event.clientX === "number" ? event.clientX : walkDrag.startX;
      var clientY = typeof event.clientY === "number" ? event.clientY : walkDrag.startY;
      var dx = clientX - walkDrag.startX;
      var dy = clientY - walkDrag.startY;
      if (!walkDrag.dragging && Math.sqrt(dx * dx + dy * dy) > 6) {
        walkDrag.dragging = true;
        if (walkBtn.classList) walkBtn.classList.add("dragging");
      }
      if (!walkDrag.dragging) return;
      var runtime = viewer3dRuntime || ensureViewer3dRuntime();
      var valid = previewWalkDrop(runtime, clientX, clientY);
      showWalkDragGhost(clientX, clientY, valid);
    });
    walkBtn.addEventListener("pointerup", function(event){
      if (!walkDrag || !event || event.pointerId !== walkDrag.pointerId) return;
      var pointerId = walkDrag.pointerId;
      var clientX = typeof event.clientX === "number" ? event.clientX : walkDrag.startX;
      var clientY = typeof event.clientY === "number" ? event.clientY : walkDrag.startY;
      var dx = clientX - walkDrag.startX;
      var dy = clientY - walkDrag.startY;
      var wasDragging = walkDrag.dragging || Math.sqrt(dx * dx + dy * dy) > 6;
      walkDrag = null;
      removeWalkDragClass();
      hideWalkDragGhost();
      if (pointerId !== undefined) releasePointer(walkBtn, pointerId);
      var runtime = viewer3dRuntime || ensureViewer3dRuntime();
      clearWalkDropPreview(runtime);
      if (!wasDragging) return;
      suppressWalkClickOnce();
      if (app.walking) return;
      if (!runtime || typeof runtime.enterFirstPersonAtScreen !== "function") return;
      runtime.enterFirstPersonAtScreen(clientX, clientY);
    });
    walkBtn.addEventListener("pointercancel", function(){
      cancelWalkDrag(false);
    });
    document.addEventListener("keydown", function(event){
      if (!walkDrag || !event) return;
      if (event.key !== "Escape" && event.code !== "Escape") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      cancelWalkDrag(true);
    });
    walkBtn.addEventListener("click", function(){
      if (suppressNextWalkClick) {
        suppressNextWalkClick = false;
        return;
      }
      toggleWalk();
    });
  }

  function applyViewer3dTheme(){
    if (viewer3dRuntime && typeof viewer3dRuntime.setTheme === "function") viewer3dRuntime.setTheme(resolvedTheme());
  }

  function updateViewModeControls(){
    var view2d = document.getElementById("view-2d");
    var view3d = document.getElementById("view-3d");
    var is3d = app.viewMode === "3d";
    if (view2d) {
      view2d.setAttribute("aria-pressed", is3d ? "false" : "true");
      if (view2d.classList) view2d.classList.toggle("active", !is3d);
    }
    if (view3d) {
      view3d.setAttribute("aria-pressed", is3d ? "true" : "false");
      if (view3d.classList) view3d.classList.toggle("active", is3d);
    }
    setNodeHidden(document.getElementById("wall-modes"), !is3d);
    setNodeHidden(document.getElementById("orbit-quarter"), !is3d);
    var walkBtn = document.getElementById("walk-person");
    setNodeHidden(walkBtn, !is3d);
    var openingsBtn = document.getElementById("toggle-openings");
    setNodeHidden(openingsBtn, !is3d);
    setNodeHidden(document.getElementById("sun-toggle"), !is3d);
    setNodeHidden(document.getElementById("opening-style-toggle"), !is3d);
    if (!is3d) setOpeningStylePopoverOpen(false);
    var openingsClosed = app.openingsClosed === true;
    if (openingsBtn) {
      openingsBtn.setAttribute("aria-pressed", openingsClosed ? "true" : "false");
      var openingsLabel = openingsClosed ? "Open all doors and windows" : "Close all doors and windows";
      openingsBtn.setAttribute("aria-label", openingsLabel);
      openingsBtn.setAttribute("title", openingsLabel);
      if (openingsBtn.classList) openingsBtn.classList.toggle("active", openingsClosed);
    }
    var walking = is3d && app.walking === true;
    if (walkBtn) {
      walkBtn.setAttribute("aria-pressed", walking ? "true" : "false");
      walkBtn.setAttribute("aria-label", walking ? "Exit first-person walk" : "Walk through in first person");
      walkBtn.setAttribute("title", walking ? "Exit walk (Esc)" : "Drag onto the 3D floor to place, or click to walk");
      if (walkBtn.classList) walkBtn.classList.toggle("active", walking);
    }
    ["cutaway", "section", "full"].forEach(function(mode){
      var button = document.getElementById("walls-" + mode);
      if (!button) return;
      var active = app.wallMode === mode;
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.disabled = walking;
      if (button.classList) {
        button.classList.toggle("active", active);
        button.classList.toggle("locked", walking);
      }
    });
  }

  function loadViewer3dFactory(){
    if (viewer3dFactoryResolved) return viewer3dFactoryCache;
    viewer3dFactoryResolved = true;
    try {
      if (typeof HousePlanViewer3d !== "undefined" && HousePlanViewer3d && typeof HousePlanViewer3d.createViewer3dRuntime === "function") {
        viewer3dFactoryCache = HousePlanViewer3d;
        return viewer3dFactoryCache;
      }
      if (!VIEWER_3D_BUNDLE_SOURCE) return null;
      var evaluateBundle = new Function(VIEWER_3D_BUNDLE_SOURCE + "\\nreturn HousePlanViewer3d;");
      var loaded = evaluateBundle();
      if (loaded && typeof loaded.createViewer3dRuntime === "function") viewer3dFactoryCache = loaded;
    } catch (error) {
      warnIgnored("3d runtime load", error);
    }
    return viewer3dFactoryCache;
  }

  function ensureViewer3dRuntime(){
    if (viewer3dRuntime) return viewer3dRuntime;
    var container = document.getElementById("viewer-3d");
    if (!container) return null;
    var factory = loadViewer3dFactory();
    if (!factory) {
      setViewer3dNotice("3D view is unavailable in this browser.");
      return null;
    }
    try {
      viewer3dRuntime = factory.createViewer3dRuntime({
        container: container,
        onZoomChange: function(percent){
          app.zoom3dPercent = percent;
          updateZoomReadout();
        },
        onFirstPersonChange: function(active, wallMode){
          handleFirstPersonChange(active, wallMode);
        },
        onCompassHeadingChange: function(angle){
          applyCompassHeading(angle);
        }
      });
      sunResetRuntimeKey();
    } catch (error) {
      warnIgnored("3d runtime init", error);
      viewer3dRuntime = null;
      setViewer3dNotice("3D view requires WebGL, which is unavailable in this browser.");
    }
    return viewer3dRuntime;
  }

  function applyViewer3dStorey(){
    var runtime = ensureViewer3dRuntime();
    if (!runtime) return;
    var storey = storeySceneFor(app.activeLevelId);
    if (!storey) {
      setViewer3dNotice("No 3D scene is available for this level.");
      return;
    }
    runtime.setTheme(resolvedTheme());
    if (typeof runtime.setOpeningStyle === "function") runtime.setOpeningStyle(app.openingStyle);
    runtime.setWallMode(app.wallMode);
    if (typeof runtime.setOpeningsClosed === "function") runtime.setOpeningsClosed(app.openingsClosed === true);
    runtime.setStorey(storey);
    if (storey.hasGeometry === false || storey.emptyNotice) {
      setViewer3dNotice(storey.emptyNotice || "This storey has no walls or rooms to display in 3D.");
    } else {
      setViewer3dNotice("");
    }
    sunSyncSite(true);
    updateZoomReadout();
  }

  function setViewMode(mode){
    var nextMode = mode === "3d" ? "3d" : "2d";
    if (app.viewMode === nextMode) {
      updateViewModeControls();
      return;
    }
    cancelWalkDrag(false);
    if (nextMode === "2d") clearWalkDropPreview(viewer3dRuntime);
    if (nextMode === "2d" && app.walking && viewer3dRuntime && typeof viewer3dRuntime.exitFirstPerson === "function") {
      viewer3dRuntime.exitFirstPerson();
    }
    app.viewMode = nextMode;
    updateViewModeControls();
    updateLegend();
    updateGestureHint();
    var viewer3d = document.getElementById("viewer-3d");
    if (nextMode === "3d") {
      Array.prototype.forEach.call(document.querySelectorAll(".level-view"), function(view){ view.hidden = true; });
      setNodeHidden(viewer3d, false);
      applyViewer3dStorey();
    } else {
      stopSunPlayback();
      if (sunState.open) setSunPopoverOpen(false);
      setNodeHidden(viewer3d, true);
      showActiveLevelViews();
      updateZoomReadout();
    }
  }

  function solarApi(){
    var factory = viewer3dFactoryCache;
    if (!factory || typeof factory.computeSolarPosition !== "function" || typeof factory.computeSolarDaySummary !== "function" || typeof factory.resolveTimezoneOffsetMinutes !== "function" || typeof factory.solarDirectionVector3 !== "function" || typeof factory.isValidSolarDate !== "function") return null;
    return factory;
  }
  function solarClamp(value, min, max){ return Math.min(max, Math.max(min, value)); }
  function solarMod360(value){ return ((value % 360) + 360) % 360; }
  function solarPad(value){ return (value < 10 ? "0" : "") + value; }
  function solarFormatMinutes(minutes){
    if (minutes === null || minutes === undefined || !isFinite(minutes)) return "--:--";
    var total = ((Math.round(minutes) % 1440) + 1440) % 1440;
    return solarPad(Math.floor(total / 60)) + ":" + solarPad(total % 60);
  }
  function solarFormatDuration(minutes){
    var total = Math.max(0, Math.round(minutes));
    return Math.floor(total / 60) + "h " + solarPad(total % 60) + "m";
  }
  function solarCompassLabel(degrees){
    var labels = VIEWER_SITE_CONFIG.cardinalDirections;
    return labels[Math.round(solarMod360(degrees) / 45) % labels.length];
  }
  function solarFormatDegrees(degrees){
    return Number.isInteger(degrees) ? String(degrees) : String(Math.round(degrees * 10) / 10);
  }
  function solarToday(){
    var now = new Date();
    return now.getFullYear() + "-" + solarPad(now.getMonth() + 1) + "-" + solarPad(now.getDate());
  }
  var sunState = { open: false, mode: "studio", date: "", minutes: 720, playing: false, roofShadow: true, timer: null };
  var sunRuntimeKey = "";
  var sunPopoverDragController = null;

  function sunSite(){
    var scene = state.scene3d || {};
    var orientation = scene.siteOrientation || {};
    var location = scene.siteLocation || {};
    return {
      topAzimuthDeg: typeof orientation.topAzimuthDeg === "number" && isFinite(orientation.topAzimuthDeg) ? orientation.topAzimuthDeg : 0,
      isExplicit: orientation.isExplicit === true,
      lat: typeof location.lat === "number" && isFinite(location.lat) ? location.lat : VIEWER_SITE_CONFIG.defaultSiteLocation.lat,
      lon: typeof location.lon === "number" && isFinite(location.lon) ? location.lon : VIEWER_SITE_CONFIG.defaultSiteLocation.lon,
      label: typeof location.label === "string" && location.label.length > 0 ? location.label : null,
      timezone: typeof location.timezone === "string" && location.timezone.length > 0 ? location.timezone : null,
      isDefault: location.isDefault === true
    };
  }
  function sunSetText(id, text){
    var element = document.getElementById(id);
    if (element) element.textContent = text;
  }
  function sunCoordinatesLabel(site){
    var latText = Math.abs(site.lat).toFixed(1) + "°" + (site.lat >= 0 ? "N" : "S");
    var lonText = Math.abs(site.lon).toFixed(1) + "°" + (site.lon >= 0 ? "E" : "W");
    return latText + " " + lonText;
  }
  function sunRender(){
    var api = solarApi();
    if (!api) return;
    if (!sunState.date || !api.isValidSolarDate(sunState.date)) sunState.date = solarToday();
    var site = sunSite();
    var offset = api.resolveTimezoneOffsetMinutes(site.timezone, sunState.date, { lon: site.lon, isDefault: site.isDefault });
    var summary = api.computeSolarDaySummary({ lat: site.lat, lon: site.lon, date: sunState.date, timezoneOffsetMinutes: offset });
    var position = api.computeSolarPosition({ lat: site.lat, lon: site.lon, date: sunState.date, minutesOfDay: sunState.minutes, timezoneOffsetMinutes: offset });
    var coordinates = sunCoordinatesLabel(site);
    var locationLabel = site.isDefault ? "Default · " + coordinates + " (set via CLI)" : (site.label ? site.label + " · " + coordinates : coordinates);
    sunSetText("sun-location", locationLabel);
    var dateInput = document.getElementById("sun-date");
    if (dateInput && dateInput.value !== sunState.date) dateInput.value = sunState.date;
    var timeSlider = document.getElementById("sun-time");
    if (timeSlider && String(timeSlider.value) !== String(sunState.minutes)) timeSlider.value = String(sunState.minutes);
    sunSetText("sun-time-readout", solarFormatMinutes(sunState.minutes));
    sunSetText("sun-sunrise", summary.polarState === "normal" ? solarFormatMinutes(summary.sunriseMinutes) : (summary.polarState === "polar-day" ? "Polar day" : "Polar night"));
    sunSetText("sun-noon", solarFormatMinutes(summary.solarNoonMinutes));
    sunSetText("sun-sunset", summary.polarState === "normal" ? solarFormatMinutes(summary.sunsetMinutes) : (summary.polarState === "polar-day" ? "Polar day" : "Polar night"));
    sunSetText("sun-polar-state", summary.polarState === "normal" ? "" : (summary.polarState === "polar-day" ? "Polar day" : "Polar night"));
    sunSetText("sun-day-length", "Day " + solarFormatDuration(summary.dayLengthMinutes));
    var az = Math.round(solarMod360(position.azimuthDeg)) % 360;
    sunSetText("sun-az-el", "Az " + az + "° · Alt " + Math.round(position.elevationDeg) + "°");
    sunSetText("sun-top", "Top: " + solarCompassLabel(site.topAzimuthDeg) + " (" + solarFormatDegrees(site.topAzimuthDeg) + "°)");
    var arcPath = document.getElementById("sun-arc-path");
    if (arcPath) arcPath.setAttribute("d", summary.polarState === "normal" ? "M 10 54 Q 130 -16 250 54" : "M 10 54 L 250 54");
    var arcDot = document.getElementById("sun-arc-dot");
    if (arcDot) {
      if (summary.polarState === "normal" && summary.sunriseMinutes !== null && summary.sunsetMinutes !== null) {
        var t = solarClamp((sunState.minutes - summary.sunriseMinutes) / Math.max(1, summary.sunsetMinutes - summary.sunriseMinutes), 0, 1);
        var mt = 1 - t;
        var dotX = mt * mt * 10 + 2 * mt * t * 130 + t * t * 250;
        var dotY = mt * mt * 54 + 2 * mt * t * (-16) + t * t * 54;
        arcDot.setAttribute("cx", String(Math.round(dotX * 100) / 100));
        arcDot.setAttribute("cy", String(Math.round(dotY * 100) / 100));
        arcDot.removeAttribute("hidden");
        arcDot.style.display = "";
      } else {
        arcDot.setAttribute("hidden", "");
        arcDot.style.display = "none";
      }
    }
    var modeStudio = sunState.mode === "studio";
    var studioButton = document.getElementById("sun-mode-studio");
    if (studioButton) {
      if (studioButton.classList) studioButton.classList.toggle("active", modeStudio);
      studioButton.setAttribute("aria-pressed", modeStudio ? "true" : "false");
    }
    var sunButton = document.getElementById("sun-mode-sun");
    if (sunButton) {
      if (sunButton.classList) sunButton.classList.toggle("active", !modeStudio);
      sunButton.setAttribute("aria-pressed", modeStudio ? "false" : "true");
    }
    var monthDay = String(sunState.date).slice(5);
    [["spring", "03-20"], ["summer", "06-21"], ["autumn", "09-22"], ["winter", "12-21"]].forEach(function(entry){
      var pill = document.getElementById("sun-season-" + entry[0]);
      if (!pill) return;
      var active = monthDay === entry[1];
      if (pill.classList) pill.classList.toggle("active", active);
      pill.setAttribute("aria-pressed", active ? "true" : "false");
    });
    var roof = document.getElementById("sun-roof-shadow");
    if (roof) {
      roof.checked = !modeStudio && sunState.roofShadow;
      roof.disabled = modeStudio;
      if (roof.parentNode && roof.parentNode.classList) roof.parentNode.classList.toggle("disabled", modeStudio);
    }
  }
  function applySunToRuntime(force){
    var runtime = viewer3dRuntime;
    var api = solarApi();
    if (!runtime || !api) return;
    var site = sunSite();
    var key = site.topAzimuthDeg + "|" + sunState.mode + "|" + sunState.date + "|" + sunState.minutes + "|" + (sunState.roofShadow ? "1" : "0");
    if (!force && key === sunRuntimeKey) return;
    sunRuntimeKey = key;
    if (typeof runtime.setSiteOrientation === "function") runtime.setSiteOrientation(site.topAzimuthDeg);
    if (sunState.mode === "sun") {
      if (!sunState.date || !api.isValidSolarDate(sunState.date)) sunState.date = solarToday();
      var offset = api.resolveTimezoneOffsetMinutes(site.timezone, sunState.date, { lon: site.lon, isDefault: site.isDefault });
      var position = api.computeSolarPosition({ lat: site.lat, lon: site.lon, date: sunState.date, minutesOfDay: sunState.minutes, timezoneOffsetMinutes: offset });
      var vector = api.solarDirectionVector3({ azimuthDeg: position.azimuthDeg, elevationDeg: position.elevationDeg, topAzimuthDeg: site.topAzimuthDeg });
      if (typeof runtime.setLightingMode === "function") runtime.setLightingMode("sun");
      if (typeof runtime.setSolarLighting === "function") runtime.setSolarLighting({ sunDirection: vector, elevationDeg: position.elevationDeg });
      if (typeof runtime.setRoofShadowEnabled === "function") runtime.setRoofShadowEnabled(sunState.roofShadow);
    } else {
      if (typeof runtime.setLightingMode === "function") runtime.setLightingMode("studio");
      if (typeof runtime.setRoofShadowEnabled === "function") runtime.setRoofShadowEnabled(false);
    }
  }
  function sunSyncSite(forceRuntime){
    sunRender();
    applySunToRuntime(forceRuntime === true);
  }
  function sunResetRuntimeKey(){ sunRuntimeKey = ""; }
  function stopSunPlayback(){
    sunState.playing = false;
    if (sunState.timer !== null) {
      if (typeof clearTimeout === "function") clearTimeout(sunState.timer);
      sunState.timer = null;
    }
    var button = document.getElementById("sun-play");
    if (button) {
      button.textContent = "▶";
      button.setAttribute("aria-label", "Play sun animation");
      button.setAttribute("title", "Play");
    }
  }
  function sunPlayTick(){
    if (!sunState.playing) return;
    sunState.minutes = (sunState.minutes + 15) % 1440;
    sunRender();
    applySunToRuntime(false);
    sunState.timer = setTimeout(sunPlayTick, 50);
  }
  function toggleSunPlayback(){
    if (sunState.playing) {
      stopSunPlayback();
      return;
    }
    if (sunState.mode !== "sun") setSunMode("sun");
    sunState.playing = true;
    var button = document.getElementById("sun-play");
    if (button) {
      button.textContent = "⏸";
      button.setAttribute("aria-label", "Pause sun animation");
      button.setAttribute("title", "Pause");
    }
    sunState.timer = setTimeout(sunPlayTick, 50);
  }
  function setSunMode(mode){
    var next = mode === "sun" ? "sun" : "studio";
    sunState.mode = next;
    if (next !== "sun") stopSunPlayback();
    sunRender();
    applySunToRuntime(true);
  }
  function setSunPopoverOpen(open){
    sunState.open = !!open;
    var popoverNode = document.getElementById("sun-popover");
    setNodeHidden(popoverNode, !sunState.open);
    var toggle = document.getElementById("sun-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", sunState.open ? "true" : "false");
      if (toggle.classList) toggle.classList.toggle("active", sunState.open);
    }
    if (!sunState.open) stopSunPlayback();
    if (sunState.open) {
      if (sunPopoverDragController) sunPopoverDragController.restore();
      sunSyncSite(false);
    }
  }
  function applyCompassHeading(angle){
    var needle = document.getElementById("viewer-3d-compass-needle");
    if (!needle) return;
    var value = Math.round(angle * 10) / 10;
    if (needle.style) needle.style["transform"] = "rotate(" + value + "deg)";
    else needle.setAttribute("transform", "rotate(" + value + " 20 20)");
  }
  function wireSunPanel(){
    sunPopoverDragController = setupFloatingPopoverDrag(document.getElementById("sun-popover"), document.getElementById("sun-head"), { width: 316 });
    var toggle = document.getElementById("sun-toggle");
    if (toggle) toggle.addEventListener("click", function(){ setSunPopoverOpen(!sunState.open); });
    var closeButton = document.getElementById("sun-close");
    if (closeButton) closeButton.addEventListener("click", function(){ setSunPopoverOpen(false); });
    var studioButton = document.getElementById("sun-mode-studio");
    if (studioButton) studioButton.addEventListener("click", function(){ setSunMode("studio"); });
    var sunButton = document.getElementById("sun-mode-sun");
    if (sunButton) sunButton.addEventListener("click", function(){ setSunMode("sun"); });
    var dateInput = document.getElementById("sun-date");
    if (dateInput) dateInput.addEventListener("change", function(){
      var value = String(dateInput.value || "");
      var api = solarApi();
      if (api && api.isValidSolarDate(value)) {
        sunState.date = value;
        stopSunPlayback();
        sunRender();
        applySunToRuntime(true);
      }
    });
    [["spring", "03-20"], ["summer", "06-21"], ["autumn", "09-22"], ["winter", "12-21"]].forEach(function(entry){
      var pill = document.getElementById("sun-season-" + entry[0]);
      if (!pill) return;
      pill.addEventListener("click", function(){
        var year = String(sunState.date || solarToday()).slice(0, 4);
        if (!/^[0-9]{4}$/.test(year)) year = String(new Date().getFullYear());
        sunState.date = year + "-" + entry[1];
        stopSunPlayback();
        sunRender();
        applySunToRuntime(true);
      });
    });
    var slider = document.getElementById("sun-time");
    if (slider) {
      var onSlider = function(){
        var value = Number(slider.value);
        if (!isFinite(value)) return;
        sunState.minutes = solarClamp(Math.round(value), 0, 1439);
        sunRender();
        applySunToRuntime(false);
      };
      slider.addEventListener("input", onSlider);
      slider.addEventListener("change", onSlider);
    }
    var playButton = document.getElementById("sun-play");
    if (playButton) playButton.addEventListener("click", toggleSunPlayback);
    var roof = document.getElementById("sun-roof-shadow");
    if (roof) roof.addEventListener("change", function(){
      sunState.roofShadow = roof.checked === true;
      sunRender();
      applySunToRuntime(true);
    });
    document.addEventListener("keydown", function(event){
      if (!sunState.open) return;
      if (event && event.key === "Escape") setSunPopoverOpen(false);
    });
    if (!sunState.date) sunState.date = solarToday();
    sunRender();
  }`;
