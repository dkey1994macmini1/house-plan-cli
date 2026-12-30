export const viewerPlanInteractionScript = `  function setupSvg(svg, levelId){
    var initial = parseViewBox(svg.getAttribute("viewBox"));
    var initialBox = { x: initial.x, y: initial.y, width: initial.width, height: initial.height };
    var st = { baseWidth: initial.width, initial: initialBox, box: { x: initial.x, y: initial.y, width: initial.width, height: initial.height }, overlay: null, highlight: null };
    svgStates[levelId] = st;
    var overlay = document.createElementNS("http://www.w3.org/2000/svg", "g");
    overlay.setAttribute("class", "selection-overlay");
    svg.appendChild(overlay);
    st.overlay = overlay;
    var drag = null;
    var suppressClick = false;
    var touchTracker = createPointerTracker();
    var touchMode = "idle";
    var touchArea = null;
    var touchTapTarget = null;
    var touchMulti = null;

    function removeRect(holder){
      if (!holder || !holder.rect) return;
      try { overlay.removeChild(holder.rect); } catch (error) { warnIgnored("rect remove", error); }
      holder.rect = null;
    }
    function updateAreaRect(holder, start, end){
      if (!holder.rect) {
        holder.rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        holder.rect.setAttribute("class", "area-selection");
        holder.rect.setAttribute("stroke-width", String(currentStrokeWidth(levelId)));
        overlay.appendChild(holder.rect);
      }
      var bounds = rectangleBetween(start, end);
      Object.keys(bounds).forEach(function(key){ holder.rect.setAttribute(key, String(bounds[key])); });
      var cornerRadius = Math.min(14, bounds.width * 0.25, bounds.height * 0.25);
      holder.rect.setAttribute("rx", String(cornerRadius));
      holder.rect.setAttribute("ry", String(cornerRadius));
    }
    function clearDrag(){
      var finished = drag;
      drag = null;
      if (finished && finished.rect) {
        try { overlay.removeChild(finished.rect); } catch (error) { warnIgnored("rect remove", error); }
      }
      if (finished && finished.captured) releasePointer(svg, finished.pointerId);
    }
    function cancelDrag(){
      if (!drag) return;
      suppressClick = true;
      clearDrag();
    }
    function matchesDrag(event){
      return drag && drag.pointerId === event.pointerId;
    }
    function isDragging(event){
      var dx = event.clientX - drag.startClientX;
      var dy = event.clientY - drag.startClientY;
      return drag.moved || Math.abs(dx) + Math.abs(dy) > 4;
    }
    function panTo(event){
      var previous = svgPoint(svg, drag.previous);
      var current = svgPoint(svg, event);
      st.box.x += previous.x - current.x;
      st.box.y += previous.y - current.y;
      drag.previous = { clientX: event.clientX, clientY: event.clientY };
      applyViewBox(svg, st);
    }
    function previewArea(event){
      updateAreaRect(drag, drag.start, svgPoint(svg, event));
    }

    function touchPointers(){
      var list = [];
      touchTracker.each(function(info){ list.push(info); });
      return list;
    }
    function beginMultiTouch(){
      var list = touchPointers();
      if (list.length < 2) { touchMulti = null; return; }
      var first = list[0], second = list[1];
      var b = st.box;
      var p1 = svgPoint(svg, first);
      var p2 = svgPoint(svg, second);
      touchMulti = {
        id1: first.pointerId,
        id2: second.pointerId,
        start1: p1,
        start2: p2,
        box: { x: b.x, y: b.y, width: b.width, height: b.height }
      };
    }
    function pointDistance(first, second){
      var dx = second.x - first.x;
      var dy = second.y - first.y;
      return Math.sqrt(dx * dx + dy * dy);
    }
    function gesturePointInStartBox(point, gesture, currentBox){
      return {
        x: gesture.box.x + (point.x - currentBox.x) * (gesture.box.width / currentBox.width),
        y: gesture.box.y + (point.y - currentBox.y) * (gesture.box.height / currentBox.height)
      };
    }
    function nextPinchBox(gesture, currentBox, firstPoint, secondPoint, baseWidth){
      var g1 = gesturePointInStartBox(firstPoint, gesture, currentBox);
      var g2 = gesturePointInStartBox(secondPoint, gesture, currentBox);
      var startDist = pointDistance(gesture.start1, gesture.start2);
      var currDist = pointDistance(g1, g2);
      if (!(startDist > 0) || !(currDist > 0)) return null;
      var scale = startDist / currDist;
      var maxWidth = baseWidth * 40;
      if (gesture.box.width * scale < 1) scale = 1 / gesture.box.width;
      if (gesture.box.width * scale > maxWidth) scale = maxWidth / gesture.box.width;
      var startMidX = (gesture.start1.x + gesture.start2.x) / 2;
      var startMidY = (gesture.start1.y + gesture.start2.y) / 2;
      var currMidX = (g1.x + g2.x) / 2;
      var currMidY = (g1.y + g2.y) / 2;
      return {
        x: startMidX - (currMidX - gesture.box.x) * scale,
        y: startMidY - (currMidY - gesture.box.y) * scale,
        width: gesture.box.width * scale,
        height: gesture.box.height * scale
      };
    }
    function applyMultiTouch(){
      var list = touchPointers();
      if (list.length < 2) return;
      var first = list[0], second = list[1];
      if (!touchMulti || touchMulti.id1 !== first.pointerId || touchMulti.id2 !== second.pointerId) { beginMultiTouch(); return; }
      var next = nextPinchBox(touchMulti, st.box, svgPoint(svg, first), svgPoint(svg, second), st.baseWidth);
      if (!next) return;
      st.box.x = next.x;
      st.box.y = next.y;
      st.box.width = next.width;
      st.box.height = next.height;
      applyViewBox(svg, st);
    }
    function cancelTouchGesture(){
      touchTracker.each(function(info){
        if (info.captured) releasePointer(svg, info.pointerId);
        info.captured = false;
      });
      touchTracker.clear();
      if (touchArea) removeRect(touchArea);
      touchArea = null;
      touchMulti = null;
      touchTapTarget = null;
      touchMode = "idle";
    }
    responsiveCancelers.push(cancelTouchGesture);
    function completeTouchTap(info, event){
      var target = info.startTarget || touchTapTarget;
      if ((!target || !target.closest) && typeof document.elementFromPoint === "function") target = document.elementFromPoint(event.clientX, event.clientY);
      var node = target && target.closest ? target.closest("[data-kind]") : null;
      touchTapTarget = null;
      if (node && svg.contains(node)) openElementPopover(event.clientX, event.clientY, node, levelId);
    }
    function completeTouchArea(area, event){
      var bounds = areaBoundsCm(rectangleBetween(area.start, svgPoint(svg, event)));
      removeRect(area);
      touchArea = null;
      touchMode = "idle";
      if (bounds.width > 0 && bounds.height > 0) openAreaPopover(event.clientX, event.clientY, levelId, bounds);
    }

    function beginTouchGesture(event){
      cancelEvent(event);
      suppressClickUntil = Date.now() + 900;
      var info = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        startClientX: event.clientX,
        startClientY: event.clientY,
        start: svgPoint(svg, event),
        startTarget: event.target || null,
        captured: false
      };
      touchTracker.add(event.pointerId, info);
      if (touchTracker.count() === 1) {
        touchMode = "candidate";
        touchArea = null;
        touchMulti = null;
        touchTapTarget = event.target || null;
        return;
      }
      if (touchArea) removeRect(touchArea);
      touchArea = null;
      touchTapTarget = null;
      touchMode = "multi";
      touchPointers().forEach(function(pointer){
        if (!pointer.captured) pointer.captured = capturePointer(svg, pointer.pointerId);
      });
      beginMultiTouch();
    }
    function advanceTouchGesture(event){
      var info = touchTracker.get(event.pointerId);
      if (!info) return;
      cancelEvent(event);
      info.clientX = event.clientX;
      info.clientY = event.clientY;
      if (touchTracker.count() >= 2) {
        if (touchArea) removeRect(touchArea);
        touchArea = null;
        touchMode = "multi";
        applyMultiTouch();
        return;
      }
      if (touchMode === "candidate") {
        var dx = event.clientX - info.startClientX;
        var dy = event.clientY - info.startClientY;
        if (dx * dx + dy * dy <= TOUCH_SLOP * TOUCH_SLOP) return;
        touchMode = "area";
        touchArea = { pointerId: info.pointerId, start: info.start, rect: null };
        info.captured = capturePointer(svg, info.pointerId);
        updateAreaRect(touchArea, touchArea.start, svgPoint(svg, event));
        return;
      }
      if (touchMode === "area" && touchArea && touchArea.pointerId === info.pointerId) {
        updateAreaRect(touchArea, touchArea.start, svgPoint(svg, event));
      }
    }
    function finishTouchGesture(event){
      var info = touchTracker.remove(event.pointerId);
      if (!info) return;
      if (info.captured) releasePointer(svg, event.pointerId);
      info.captured = false;
      var remaining = touchTracker.count();
      if (touchMode === "multi") {
        if (remaining === 0) { touchMode = "idle"; touchMulti = null; }
        else if (remaining >= 2) { beginMultiTouch(); }
        else { touchMode = "ignore"; touchMulti = null; }
        return;
      }
      if (touchMode === "ignore") {
        if (remaining === 0) touchMode = "idle";
        return;
      }
      if (touchMode === "candidate") {
        touchMode = "idle";
        completeTouchTap(info, event);
        return;
      }
      if (touchMode === "area" && touchArea && touchArea.pointerId === info.pointerId) {
        completeTouchArea(touchArea, event);
        return;
      }
      touchMode = "idle";
    }
    function abandonTouchGesture(event){
      var info = touchTracker.get(event.pointerId);
      if (!info) return;
      touchTracker.remove(event.pointerId);
      if (info.captured) releasePointer(svg, event.pointerId);
      if (touchArea && touchArea.pointerId === event.pointerId) { removeRect(touchArea); touchArea = null; }
      if (touchMode === "area" || touchMode === "candidate") touchMode = "idle";
      if (touchMode === "multi") touchMode = touchTracker.count() > 0 ? "ignore" : "idle";
      if (touchTracker.count() === 0) { touchMode = "idle"; touchMulti = null; touchTapTarget = null; }
    }

    svg.addEventListener("wheel", function(event){
      if (app.viewMode === "3d") return;
      event.preventDefault();
      var factor = event.deltaY > 0 ? 1.12 : 0.89;
      zoomBy(factor, svgPoint(svg, event));
    }, { passive: false });
    svg.addEventListener("contextmenu", function(event){ event.preventDefault(); });

    svg.addEventListener("pointerdown", function(event){
      if (app.viewMode === "3d") return;
      if (isTouchPointer(event)) { beginTouchGesture(event); return; }
      if (drag || (event.button !== 0 && event.button !== 2)) return;
      suppressClick = event.button === 2;
      drag = {
        type: event.button === 2 ? "pan" : "area",
        pointerId: event.pointerId,
        start: svgPoint(svg, event),
        startClientX: event.clientX,
        startClientY: event.clientY,
        previous: { clientX: event.clientX, clientY: event.clientY },
        moved: false,
        captured: false,
        rect: null
      };
    });
    svg.addEventListener("pointermove", function(event){
      if (isTouchPointer(event) || touchTracker.get(event.pointerId)) { advanceTouchGesture(event); return; }
      if (!matchesDrag(event) || !isDragging(event)) return;
      if (!drag.moved) {
        drag.moved = true;
        try {
          svg.setPointerCapture(drag.pointerId);
          drag.captured = true;
        } catch (error) { warnIgnored("pointer capture", error); }
      }
      if (drag.type === "pan") panTo(event);
      else previewArea(event);
    });
    svg.addEventListener("pointerup", function(event){
      if (isTouchPointer(event) || touchTracker.get(event.pointerId)) { finishTouchGesture(event); return; }
      if (!matchesDrag(event)) return;
      if (!isDragging(event)) { clearDrag(); return; }
      suppressClick = true;
      if (drag.type === "pan") {
        panTo(event);
        clearDrag();
        return;
      }
      var bounds = areaBoundsCm(rectangleBetween(drag.start, svgPoint(svg, event)));
      clearDrag();
      if (bounds.width > 0 && bounds.height > 0) openAreaPopover(event.clientX, event.clientY, levelId, bounds);
    });
    svg.addEventListener("pointerleave", function(event){
      if (isTouchPointer(event) || touchTracker.get(event.pointerId)) {
        var touchInfo = touchTracker.get(event.pointerId);
        if (touchInfo && !touchInfo.captured) abandonTouchGesture(event);
        return;
      }
      if (matchesDrag(event) && !drag.captured) cancelDrag();
    });
    function cancelMatchingDrag(event){
      if (isTouchPointer(event) || touchTracker.get(event.pointerId)) { abandonTouchGesture(event); return; }
      if (matchesDrag(event)) cancelDrag();
    }
    svg.addEventListener("pointercancel", cancelMatchingDrag);
    svg.addEventListener("lostpointercapture", function(event){
      if (isTouchPointer(event) || touchTracker.get(event.pointerId)) return;
      cancelMatchingDrag(event);
    });
    function handleKeydown(event){
      if (event.key === "Escape") {
        cancelDrag();
        if (touchMode !== "idle" || touchTracker.count() > 0) cancelTouchGesture();
      }
    }
    document.addEventListener("keydown", handleKeydown);
    st.cleanup = function(){
      if (st.cleaned) return;
      st.cleaned = true;
      if (typeof document.removeEventListener === "function") document.removeEventListener("keydown", handleKeydown);
      var index = responsiveCancelers.indexOf(cancelTouchGesture);
      if (index >= 0) responsiveCancelers.splice(index, 1);
      cancelTouchGesture();
    };

    svg.addEventListener("click", function(event){
      if (app.viewMode === "3d") return;
      if (isTouchPointer(event) || Date.now() < suppressClickUntil) return;
      if (suppressClick || (event.button !== undefined && event.button !== 0)) return;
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
