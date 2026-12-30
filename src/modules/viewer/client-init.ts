export const viewerInitScript = `  function updateLevelSummary(){
    var summary = document.getElementById("level-summary");
    if (!summary) return;
    var active = null;
    (state.levels || []).forEach(function(level){ if (level.id === app.activeLevelId) active = level; });
    summary.textContent = (active ? active.name : "") + " · rev " + app.renderedPlanRevision;
  }
  function wireLevels(){
    updateLevelSummary();
    var pill = document.getElementById("level-pill");
    if (!pill) return;
    pill.textContent = "";
    (state.levels || []).forEach(function(level){
      var node = button(level.name, function(){
        app.activeLevelId = level.id;
        Array.prototype.forEach.call(pill.children, function(child){ child.classList.toggle("active", child.getAttribute("data-level-id") === level.id); });
        updateLevelSummary();
        updateLegend();
        if (app.viewMode === "3d") {
          applyViewer3dStorey();
          return;
        }
        showActiveLevelViews();
        updateZoomReadout();
      }, "pill");
      node.setAttribute("data-level-id", level.id);
      if (level.id === app.activeLevelId) node.classList.add("active");
      pill.appendChild(node);
    });
    if ((state.levels || []).length <= 1 && pill.parentNode) pill.parentNode.removeChild(pill);
  }
  function isVersionsControlTarget(target){
    if (!target) return false;
    var toggle = document.getElementById("versions-toggle");
    if (toggle && toggle.contains && toggle.contains(target)) return true;
    var popover = document.getElementById("versions-popover");
    return !!(popover && popover.contains && popover.contains(target));
  }
  function wireImageLightbox(){
    var dialog = document.getElementById("image-lightbox");
    var close = document.getElementById("image-lightbox-close");
    var image = document.getElementById("image-lightbox-content");
    close.addEventListener("click", function(){ dialog.close(); });
    dialog.addEventListener("click", function(event){
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", function(){
      if (!dialog.open) image.removeAttribute("src");
    });
  }
  function wireControls(){
    wireImageLightbox();
    var newNote = document.getElementById("new-note");
    if (newNote) newNote.addEventListener("click", function(){ openPlanPopover(newNote); });
    popover.addEventListener("beforetoggle", function(event){
      if (event.newState === "closed") {
        noteOpen = false;
        pendingTarget = null;
        resetAreaComposer();
      }
    });
    var zoomIn = document.getElementById("zoom-in");
    var zoomOut = document.getElementById("zoom-out");
    var zoomReset = document.getElementById("zoom-reset");
    var view2d = document.getElementById("view-2d");
    var view3d = document.getElementById("view-3d");
    if (view2d) view2d.addEventListener("click", function(){ setViewMode("2d"); });
    if (view3d) view3d.addEventListener("click", function(){ setViewMode("3d"); });
    ["cutaway", "section", "full"].forEach(function(mode){
      var button = document.getElementById("walls-" + mode);
      if (button) button.addEventListener("click", function(){ setWallMode(mode); });
    });
    var orbitQuarter = document.getElementById("orbit-quarter");
    if (orbitQuarter) orbitQuarter.addEventListener("click", function(){
      if (viewer3dRuntime) viewer3dRuntime.rotateQuarterTurn();
    });
    var openingsToggle = document.getElementById("toggle-openings");
    if (openingsToggle) openingsToggle.addEventListener("click", toggleOpenings);
    wireWalkPersonControl();
    wireSunPanel();
    wireOpeningStylePanel();
    if (zoomIn) zoomIn.addEventListener("click", function(){
      if (app.viewMode === "3d") { zoomViewer3dBy(0.85); return; }
      zoomBy(0.85);
    });
    if (zoomOut) zoomOut.addEventListener("click", function(){
      if (app.viewMode === "3d") { zoomViewer3dBy(1 / 0.85); return; }
      zoomBy(1 / 0.85);
    });
    if (zoomReset) zoomReset.addEventListener("click", function(){
      if (app.viewMode === "3d") { resetViewer3d(); return; }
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
    if (notesToggle && drawer) notesToggle.addEventListener("click", function(){
      var next = !isSheetOpen();
      setSheetOpen(next);
      if (next) setSheetDetent(sheetDetent || "half");
    });
    var themeToggle = document.getElementById("theme-toggle");
    if (themeToggle) themeToggle.addEventListener("click", toggleTheme);
    var widthToggle = document.getElementById("notes-width-toggle");
    if (widthToggle) widthToggle.addEventListener("click", toggleInspectorWidth);
    var resizeHandle = document.getElementById("notes-resize-handle");
    if (resizeHandle) setupInspectorResize(resizeHandle);
    var notesClose = document.getElementById("notes-close");
    if (notesClose) notesClose.addEventListener("click", function(){ setSheetOpen(false); });
    var sheetHandle = document.getElementById("notes-handle");
    if (sheetHandle) setupSheetHandle(sheetHandle);
    var hintDismiss = document.getElementById("gesture-hint-dismiss");
    if (hintDismiss) hintDismiss.addEventListener("click", function(){ hintDismissed = true; updateGestureHint(); });
    var filters = document.getElementById("drawer-filters");
    if (filters) {
      filters.textContent = "";
      [["active", "Active"], ["history", "History"]].forEach(function(entry){
        var filter = entry[0];
        var node = button(entry[1], function(){
          app.filter = filter;
          renderDrawer();
        }, "tab");
        node.setAttribute("data-filter", filter);
        node.setAttribute("role", "tab");
        filters.appendChild(node);
      });
    }
    var versionsToggle = document.getElementById("versions-toggle");
    if (versionsToggle) versionsToggle.addEventListener("click", toggleVersionsPopover);
    var saveVersionButton = document.getElementById("save-version");
    if (saveVersionButton) saveVersionButton.addEventListener("click", saveVersion);
    var revertConfirm = document.getElementById("revert-confirm");
    var revertCancel = document.getElementById("revert-cancel");
    if (revertConfirm) revertConfirm.addEventListener("click", confirmRevert);
    if (revertCancel) revertCancel.addEventListener("click", closeRevertDialog);
    var projectSwitcher = document.getElementById("project-switcher");
    if (projectSwitcher) projectSwitcher.addEventListener("toggle", function(){
      if (projectSwitcher.open) setVersionsPopoverOpen(false);
    });
    document.addEventListener("click", function(event){
      if (!isVersionsPopoverOpen()) return;
      var target = event && event.target;
      if (isVersionsControlTarget(target)) return;
      setVersionsPopoverOpen(false);
    });
    document.addEventListener("keydown", function(event){
      if (!event || event.key !== "Escape") return;
      if (!isVersionsPopoverOpen()) return;
      setVersionsPopoverOpen(false);
      var toggle = document.getElementById("versions-toggle");
      if (toggle && toggle.focus) toggle.focus();
    });
    var replyInput = document.getElementById("reply-input");
    var replySend = document.getElementById("reply-send");
    if (replySend) replySend.addEventListener("click", sendReply);
    if (replyInput) replyInput.addEventListener("input", function(){ updateComposer(); });
    ["note", "reply"].forEach(function(composer){
      var connect = document.getElementById(composer + "-connect-watcher");
      if (connect) connect.addEventListener("click", function(){ openWatcherConnectDialog(connect); });
    });
    var watcherDialog = document.getElementById("watcher-connect-dialog");
    var watcherClose = document.getElementById("watcher-connect-close");
    if (watcherClose) watcherClose.addEventListener("click", closeWatcherConnectDialog);
    if (watcherDialog) {
      watcherDialog.addEventListener("click", function(event){
        if (event && event.target === watcherDialog) closeWatcherConnectDialog();
      });
      watcherDialog.addEventListener("keydown", handleWatcherDialogKeydown);
      watcherDialog.addEventListener("cancel", function(event){
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        closeWatcherConnectDialog();
      });
      watcherDialog.addEventListener("close", handleWatcherDialogClosed);
    }
    var watcherCopy = document.getElementById("watcher-copy-prompt");
    if (watcherCopy) watcherCopy.addEventListener("click", copyWatcherPrompt);
    var watcherBack = document.getElementById("watcher-back");
    if (watcherBack) watcherBack.addEventListener("click", previousWatcherDialogStep);
    var watcherNext = document.getElementById("watcher-next");
    if (watcherNext) watcherNext.addEventListener("click", nextWatcherDialogStep);
    document.addEventListener("keydown", function(event){
      if (!event || event.key !== "Escape" || !watcherDialogOpen) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      closeWatcherConnectDialog();
    });
    if (replyInput) replyInput.addEventListener("keydown", function(event){
      if (event && event.key === "Enter") { if (event.preventDefault) event.preventDefault(); sendReply(); }
    });
    var closeBtn = document.getElementById("popover-close");
    var cancelBtn = document.getElementById("popover-cancel");
    if (closeBtn) closeBtn.addEventListener("click", closePopover);
    if (cancelBtn) cancelBtn.addEventListener("click", closePopover);
    var errorDismiss = document.getElementById("error-dismiss");
    if (errorDismiss) errorDismiss.addEventListener("click", clearErrorBanner);
    if (popoverSubmit) popoverSubmit.addEventListener("click", submitNewThread);
    setupPopoverDrag();
    setupAreaDrawing();
  }

  function init(){
    wireLevels();
    wireControls();
    wireLegend();
    updateViewModeControls();
    initTheme();
    initInspectorWidth();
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
    wireResponsive();
    updateLegend();
    renderDrawer();
    updateZoomReadout();
    applyVisualViewport();
    setNodeHidden(document.getElementById("offline-notice"), !!state.served);
    var watcherPreview = document.getElementById("watcher-prompt-preview");
    if (watcherPreview) watcherPreview.textContent = watcherPromptText();
    if (!state.served) showWatcherPresence(false);
    if (state.served) {
      if (document.getElementById("versions-toggle")) setVersionsPopoverOpen(false);
      pollWatcher();
      loadVersions();
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();`;
