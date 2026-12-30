export const viewerPopoverScript = `  var popover = document.getElementById("note-popover");
  var popoverTitle = document.getElementById("popover-title");
  var popoverChips = document.getElementById("popover-chips");
  var popoverText = document.getElementById("popover-text");
  var popoverSubmit = document.getElementById("popover-submit");
  var noteOpen = false;
  var areaComposer = document.getElementById("area-composer");
  var areaPreview = document.getElementById("area-preview");
  var areaPreviewCrop = document.getElementById("area-preview-crop");
  var areaDrawSvg = document.getElementById("area-draw");
  var areaBadge = document.getElementById("area-badge");
  var areaUndo = document.getElementById("area-undo");
  var areaHint = document.getElementById("area-hint");
  var areaDraft = null;
  var areaActiveStroke = null;

  function syncPopoverSubmitEnabled(){
    if (!popoverSubmit) return;
    popoverSubmit.disabled = commentsLocked() || !pendingTarget || noteInFlight;
  }
  function updatePopoverComposer(){
    var locked = commentsLocked();
    if (popover && popover.classList) popover.classList.toggle("watcher-locked", locked);
    if (popoverText) popoverText.disabled = locked;
    if (areaUndo) areaUndo.disabled = locked || areaStrokes().length === 0;
    ["area-composer", "popover-chips", "popover-text", "popover-actions"].forEach(function(id){
      var node = document.getElementById(id);
      if (!node) return;
      if (locked) {
        node.setAttribute("aria-hidden", "true");
        node.setAttribute("inert", "");
      } else {
        node.removeAttribute("aria-hidden");
        node.removeAttribute("inert");
      }
    });
    syncPopoverSubmitEnabled();
  }
  function resetAreaComposer(){
    areaDraft = null;
    areaActiveStroke = null;
    if (popover && popover.classList) popover.classList.remove("area-mode");
    if (areaComposer) setNodeHidden(areaComposer, true);
    if (areaPreviewCrop) areaPreviewCrop.textContent = "";
    if (areaDrawSvg) areaDrawSvg.textContent = "";
    if (areaUndo) areaUndo.disabled = true;
    if (areaHint) setNodeHidden(areaHint, false);
  }
  function openAreaComposer(levelId, boundsCm){
    resetAreaComposer();
    if (popover && popover.classList) popover.classList.add("area-mode");
    areaDraft = { levelId: levelId, boundsCm: boundsCm, strokes: [] };
    if (areaPreview) areaPreview.style.aspectRatio = String(boundsCm.width) + " / " + String(boundsCm.height);
    if (areaPreviewCrop) {
      areaPreviewCrop.textContent = "";
      var clone = areaPreviewSvg(levelId, boundsCm);
      if (clone) areaPreviewCrop.appendChild(clone);
    }
    if (areaDrawSvg) {
      areaDrawSvg.setAttribute("viewBox", areaViewBoxFor(boundsCm));
      areaDrawSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      areaDrawSvg.textContent = "";
    }
    if (areaBadge) areaBadge.textContent = areaBadgeText(boundsCm);
    if (areaComposer) setNodeHidden(areaComposer, false);
    updateAreaControls();
  }
  function areaStrokes(){
    return areaDraft ? areaDraft.strokes : [];
  }
  function areaPointCount(strokes){
    var total = 0;
    for (var i = 0; i < strokes.length; i++) total += (strokes[i].points || []).length;
    return total;
  }
  function updateAreaControls(){
    var count = areaStrokes().length;
    if (areaUndo) areaUndo.disabled = commentsLocked() || count === 0;
    if (areaHint) setNodeHidden(areaHint, count > 0);
  }
  function redrawAreaPreview(){
    if (!areaDrawSvg || !areaDraft) return;
    var strokes = areaStrokes().slice();
    if (areaActiveStroke && areaActiveStroke.points.length > 0) strokes.push({ points: areaActiveStroke.points });
    renderAreaStrokes(areaDrawSvg, strokes, areaDraft.boundsCm);
  }
  function appendAreaStrokePoint(event){
    if (!areaActiveStroke || !areaDraft) return;
    if (areaPointCount(areaStrokes()) + areaActiveStroke.points.length >= AREA_MAX_POINTS) return;
    var point = areaPointFromEvent(areaDrawSvg, event, areaDraft.boundsCm);
    var last = areaActiveStroke.points.length > 0 ? areaActiveStroke.points[areaActiveStroke.points.length - 1] : null;
    if (last && last.x === point.x && last.y === point.y) return;
    areaActiveStroke.points.push(point);
    redrawAreaPreview();
  }
  function beginAreaStroke(event){
    if (commentsLocked() || !areaDraft || !areaDrawSvg || areaActiveStroke) return;
    if (event.pointerType !== "touch" && event.button !== undefined && event.button !== 0) return;
    if (areaStrokes().length >= AREA_MAX_STROKES) return;
    cancelEvent(event);
    areaActiveStroke = { pointerId: event.pointerId, points: [], captured: false };
    areaActiveStroke.captured = capturePointer(areaDrawSvg, event.pointerId);
    appendAreaStrokePoint(event);
  }
  function continueAreaStroke(event){
    if (!areaActiveStroke || areaActiveStroke.pointerId !== event.pointerId) return;
    cancelEvent(event);
    appendAreaStrokePoint(event);
  }
  function finishAreaStroke(event, cancelled){
    if (!areaActiveStroke || areaActiveStroke.pointerId !== event.pointerId) return;
    var finished = areaActiveStroke;
    areaActiveStroke = null;
    if (finished.captured) releasePointer(areaDrawSvg, finished.pointerId);
    if (!cancelled && finished.points.length > 0 && areaDraft && areaDraft.strokes.length < AREA_MAX_STROKES)
      areaDraft.strokes.push({ points: finished.points.slice() });
    redrawAreaPreview();
    updateAreaControls();
  }
  function undoAreaStroke(){
    if (!areaDraft || areaDraft.strokes.length === 0) return;
    areaDraft.strokes.pop();
    redrawAreaPreview();
    updateAreaControls();
  }
  function setupPopoverDrag(){
    var head = document.getElementById("popover-head");
    var closeBtn = document.getElementById("popover-close");
    if (!head || !popover) return;
    var dragState = null;
    function finishDrag(event){
      if (!dragState || (event && event.pointerId !== undefined && event.pointerId !== dragState.pointerId)) return;
      if (dragState.captured) releasePointer(head, dragState.pointerId);
      dragState = null;
      if (head.classList) head.classList.remove("dragging");
    }
    head.addEventListener("pointerdown", function(event){
      if (isMobile || !noteOpen) return;
      if (event && event.button !== undefined && event.button !== 0) return;
      var target = event && event.target;
      if (closeBtn && (target === closeBtn || (closeBtn.contains && closeBtn.contains(target)))) return;
      cancelEvent(event);
      var rect = typeof popover.getBoundingClientRect === "function"
        ? popover.getBoundingClientRect()
        : { left: parseFloat(popover.style.left) || 12, top: parseFloat(popover.style.top) || 12, width: 310, height: 300 };
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: rect.left,
        startTop: rect.top,
        width: rect.width || 310,
        height: rect.height || 300,
        captured: capturePointer(head, event.pointerId)
      };
      if (head.classList) head.classList.add("dragging");
    });
    head.addEventListener("pointermove", function(event){
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      cancelEvent(event);
      var maxLeft = Math.max(8, (window.innerWidth || 1280) - dragState.width - 8);
      var maxTop = Math.max(8, (window.innerHeight || 800) - dragState.height - 8);
      var left = Math.min(Math.max(8, Math.round(dragState.startLeft + (event.clientX - dragState.startX))), maxLeft);
      var top = Math.min(Math.max(8, Math.round(dragState.startTop + (event.clientY - dragState.startY))), maxTop);
      popover.style.left = left + "px";
      popover.style.top = top + "px";
      popoverCustomPosition = true;
      popoverAnchor = { x: left - 10, y: top - 10 };
    });
    head.addEventListener("pointerup", finishDrag);
    head.addEventListener("pointercancel", finishDrag);
    head.addEventListener("lostpointercapture", finishDrag);
  }
  function setupAreaDrawing(){
    if (areaUndo) areaUndo.addEventListener("click", undoAreaStroke);
    if (!areaDrawSvg) return;
    areaDrawSvg.addEventListener("pointerdown", beginAreaStroke);
    areaDrawSvg.addEventListener("pointermove", continueAreaStroke);
    areaDrawSvg.addEventListener("pointerup", function(event){ finishAreaStroke(event, false); });
    areaDrawSvg.addEventListener("pointercancel", function(event){ finishAreaStroke(event, true); });
    areaDrawSvg.addEventListener("lostpointercapture", function(event){ finishAreaStroke(event, true); });
  }

  function openPopoverAt(x, y){
    popoverCustomPosition = false;
    popoverAnchor = { x: x, y: y };
    placePopover();
    popoverText.value = "";
    noteOpen = true;
    updatePopoverComposer();
    if (typeof popover.showPopover === "function") {
      try { popover.showPopover(); } catch (error) { warnIgnored("popover show", error); popover.setAttribute("open", ""); }
    } else {
      popover.setAttribute("open", "");
    }
    if (!popoverText.disabled) popoverText.focus();
  }
  function closePopover(){
    noteOpen = false;
    pendingTarget = null;
    resetAreaComposer();
    if (typeof popover.hidePopover === "function") {
      try { popover.hidePopover(); } catch (error) { warnIgnored("popover hide", error); popover.removeAttribute("open"); }
    } else {
      popover.removeAttribute("open");
    }
  }
  function openElementPopover(x, y, node, levelId){
    if (app.viewMode === "3d") return;
    resetAreaComposer();
    popoverChips.textContent = "";
    var kind = node.getAttribute("data-kind");
    var id = node.getAttribute("data-id");
    var rawRoomIds = node.getAttribute("data-room-ids");
    var levelIdAttr = node.getAttribute("data-level-id") || levelId;
    popoverTitle.textContent = "";
    popoverText.placeholder = "Write a note about this item…";
    if (kind === "room" && rawRoomIds && rawRoomIds.split(",").length > 1) {
      var roomIds = rawRoomIds.split(",").filter(Boolean);
      pendingTarget = null;
      roomIds.forEach(function(roomId){
        var name = currentName(levelIdAttr, "room", roomId) || roomId;
        var chip = button(name, function(){
          if (commentsLocked()) return;
          Array.prototype.forEach.call(popoverChips.children, function(child){ child.classList.remove("active"); });
          chip.classList.add("active");
          pendingTarget = { kind: "element", levelId: levelIdAttr, elementKind: "room", elementId: roomId };
          syncPopoverSubmitEnabled();
        }, "chip");
        popoverChips.appendChild(chip);
      });
      popoverSubmit.disabled = true;
    } else {
      pendingTarget = { kind: "element", levelId: levelIdAttr, elementKind: kind, elementId: id };
      syncPopoverSubmitEnabled();
    }
    openPopoverAt(x, y);
  }
  function openAreaPopover(x, y, levelId, boundsCm){
    if (app.viewMode === "3d") return;
    resetAreaComposer();
    popoverChips.textContent = "";
    pendingTarget = { kind: "area", levelId: levelId, boundsCm: boundsCm };
    popoverText.placeholder = "Write a note about this area…";
    popoverTitle.textContent = "";
    openAreaComposer(levelId, boundsCm);
    syncPopoverSubmitEnabled();
    openPopoverAt(x, y);
  }
  function openPlanPopover(trigger){
    resetAreaComposer();
    popoverChips.textContent = "";
    pendingTarget = { kind: "plan" };
    popoverTitle.textContent = "";
    popoverText.placeholder = "Write a note about the plan…";
    syncPopoverSubmitEnabled();
    var box = trigger.getBoundingClientRect();
    openPopoverAt(box.left, box.bottom);
  }

`;
