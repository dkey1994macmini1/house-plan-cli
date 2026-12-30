import { browserTransitionScript } from "./transitions.js";

export const viewerThreadScript = `  var decisionInFlight = false;
  var lastDecision = null;
  function setStatus(message, isError){
    var badge = document.getElementById("webhook-status");
    if (!badge) return;
    badge.textContent = message;
    badge.className = isError ? "badge error" : "badge";
  }
  function showDelivery(delivery){
    if (!delivery || !delivery.attempted) { setStatus("", false); return; }
    setStatus(delivery.ok ? "Webhook delivered" : "Webhook failed", !delivery.ok);
  }
  function showErrorBanner(message){
    var text = message || "Request failed";
    var banner = document.getElementById("error-banner");
    var label = document.getElementById("error-message");
    if (label) label.textContent = text;
    if (banner) { banner.hidden = false; banner.removeAttribute("hidden"); }
    setStatus(text, true);
  }
  function clearErrorBanner(){
    var banner = document.getElementById("error-banner");
    var label = document.getElementById("error-message");
    if (label) label.textContent = "";
    if (banner) { banner.hidden = true; banner.setAttribute("hidden", ""); }
  }
  function deliveryText(){
    if (!lastDecision) return "";
    if (lastDecision.idempotent) return "Proposal already " + lastDecision.status + " — no new event";
    if (typeof watcherDeliveredSeq === "number" && watcherDeliveredSeq >= lastDecision.eventSeq)
      return "agent watcher received event #" + lastDecision.eventSeq;
    return "saved — waiting for agent watcher";
  }
  function updateDeliveryStatus(){
    var node = document.getElementById("delivery-status");
    if (!node) return;
    var text = deliveryText();
    node.textContent = text;
    if (text) { node.hidden = false; node.removeAttribute("hidden"); }
    else { node.hidden = true; node.setAttribute("hidden", ""); }
  }
  async function apiPost(payload){
    var response = await fetch(apiBase, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    var body = null;
    try { body = await response.json(); } catch (error) { warnIgnored("response JSON", error); }
    if (!response.ok || !body || body.ok !== true) {
      var message = body && body.error ? body.error.message : ("Request failed (" + response.status + ")");
      if (body && body.code === "watcher_unavailable") showWatcherPresence(false);
      throw new Error(message);
    }
    var data = body.data || {};
    applyThreadState(data, true);
    if (data.webhookDelivery) showDelivery(data.webhookDelivery);
    clearErrorBanner();
    return data;
  }
  function applyThreadState(data, force){
    if (!data) return;
    if (typeof data.planRevision === "number") {
      app.planRevision = Math.max(app.planRevision || 0, data.planRevision);
      state.planRevision = Math.max(state.planRevision || 0, data.planRevision);
      if (data.planRevision > app.renderedPlanRevision) requestPlanRefresh();
    }
    if (typeof data.watcherConnected === "boolean") showWatcherPresence(data.watcherConnected);
    var deliveryBefore = deliveryText();
    if (typeof data.watcherDeliveredSeq === "number" || data.watcherDeliveredSeq === null) watcherDeliveredSeq = data.watcherDeliveredSeq;
    var nextThreads = null;
    if (Array.isArray(data.threads)) nextThreads = data.threads;
    else if (data.thread && data.thread.id) nextThreads = app.threads.map(function(thread){ return thread.id === data.thread.id ? data.thread : thread; });
    var seq = typeof data.eventSeq === "number" ? data.eventSeq : app.eventSeq;
    var advanced = seq > app.eventSeq;
    if (seq > app.eventSeq) app.eventSeq = seq;
    var deliveryChanged = deliveryText() !== deliveryBefore;
    if (nextThreads && (force || advanced)) {
      app.threads = nextThreads;
      renderDrawer();
    } else if (deliveryChanged && lastDecision) {
      renderDrawer();
    }
    updateDeliveryStatus();
  }

  function reportRequestFailure(error){
    warnIgnored("comments request", error);
    showErrorBanner(error && error.message ? error.message : "Request failed");
  }
  function markDirty(){
    app.dirty = true;
    renderDrawer();
  }
  function findThread(threadId){
    for (var i = 0; i < app.threads.length; i++) if (app.threads[i].id === threadId) return app.threads[i];
    return null;
  }
  function areaDrawingSnapshot(){
    if (!areaDraft) return { strokes: [] };
    return {
      strokes: areaDraft.strokes.map(function(stroke){
        return { points: stroke.points.map(function(point){ return { x: point.x, y: point.y }; }) };
      })
    };
  }
  async function submitNewThread(){
    if (!pendingTarget || noteInFlight) return;
    var text = popoverText.value;
    if (!text || !text.trim()) { popoverText.focus(); return; }
    var target = pendingTarget;
    var drawing = target.kind === "area" ? areaDrawingSnapshot() : null;
    if (!allowSubmission()) return;
    if (state.served) {
      noteInFlight = true;
      syncPopoverSubmitEnabled();
      try {
        var payload = { action: "create", target: target, text: text, author: "owner" };
        if (drawing) payload.drawing = drawing;
        var data = await apiPost(payload);
        if (data) {
          if (pendingTarget === target && popoverText.value === text) closePopover();
          showCreatedThread(data.thread.id);
        }
      } catch (error) {
        reportRequestFailure(error);
      } finally {
        noteInFlight = false;
        syncPopoverSubmitEnabled();
      }
      return;
    }
    closePopover();
    var now = new Date().toISOString();
    var message = { id: uuid(), author: "owner", createdAt: now, text: text };
    if (drawing) message.drawing = drawing;
    var storedTarget = target;
    if (target.kind === "area") {
      storedTarget = { kind: "area", levelId: target.levelId, boundsCm: target.boundsCm, elements: intersectEntities(target.levelId, target.boundsCm).map(function(entity){ return { kind: entity.kind, id: entity.id, lastSeenName: entity.name }; }) };
    } else if (target.kind === "element") {
      storedTarget = { kind: "element", levelId: target.levelId, element: elementTarget(target.levelId, target.elementKind, target.elementId) };
    }
    var thread = { id: uuid(), status: "open", target: storedTarget, messages: [message], proposals: [], planRevision: state.planRevision, createdAt: now, updatedAt: now };
    app.threads.push(thread);
    app.dirty = true;
    showCreatedThread(thread.id);
  }

  function uuid(){
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return "t-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  async function replyToThread(threadId, text){
    if (state.served) {
      try {
        return !!(await apiPost({ action: "reply", threadId: threadId, text: text, author: "owner" }));
      } catch (error) {
        reportRequestFailure(error);
        return false;
      }
    }
    var thread = findThread(threadId);
    if (!thread) return false;
    var now = new Date().toISOString();
    var message = { id: uuid(), author: "owner", createdAt: now, text: text };
    thread.messages = thread.messages.concat([message]);
    thread.updatedAt = now;
    markDirty();
    return true;
  }
  function replaceThread(threadId, nextThread){
    app.threads = app.threads.map(function(thread){ return thread.id === threadId ? nextThread : thread; });
  }
  ${browserTransitionScript()}
  async function decide(threadId, proposalId, decision){
    if (decisionInFlight) return;
    if (state.served) {
      decisionInFlight = true;
      renderDrawer();
      try {
        var payload = { action: decision, threadId: threadId, proposalId: proposalId, baseRevision: app.planRevision };
        var data = await apiPost(payload);
        if (data) {
          lastDecision = {
            threadId: threadId,
            proposalId: proposalId,
            eventSeq: typeof data.eventSeq === "number" ? data.eventSeq : app.eventSeq,
            idempotent: data.idempotent === true,
            status: data.proposal && data.proposal.status ? data.proposal.status : (decision === "approve" ? "approved" : "rejected")
          };
          updateDeliveryStatus();
        }
      } catch (error) { reportRequestFailure(error); }
      finally {
        decisionInFlight = false;
        renderDrawer();
      }
      return;
    }
    var thread = findThread(threadId);
    if (!thread) return;
    var updated = transitionProposalOffline(thread, proposalId, decision, new Date().toISOString());
    if (!updated) return;
    replaceThread(threadId, updated);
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
    markDirty();
  }

  function resolvedTargetLabel(thread){
    var target = thread.target;
    if (target.kind === "plan") return "Plan-wide";
    if (target.kind === "area") {
      var count = Array.isArray(target.currentElements) ? target.currentElements.length : target.elements.length;
      return "Area " + Math.round(target.boundsCm.width) + "x" + Math.round(target.boundsCm.height) + " cm · " + count + " entities";
    }
    var element = target.element;
    var live = currentName(target.levelId, element.kind, element.id);
    return live !== null ? live : (element.lastSeenName + " (orphaned)");
  }
  function previewSrc(filename){
    if (!/^[A-Za-z0-9._-]+.png$/.test(String(filename || ""))) return "";
    if (state.served) return String(state.assetsBase || "/api/assets/") + encodeURIComponent(filename);
    return String(state.assetsBase || "") + filename;
  }
  function lastMessageTime(thread){
    var messages = thread.messages || [];
    var last = messages.length > 0 ? messages[messages.length - 1] : null;
    return (last && last.createdAt) || thread.updatedAt || thread.createdAt || "";
  }
  function threadMetaText(thread){
    var label = statusLabel(thread.status);
    var when = relativeTime(thread.updatedAt || lastMessageTime(thread));
    return when ? label + " · " + when : label;
  }
  function openImageLightbox(src, alt, trigger){
    var dialog = document.getElementById("image-lightbox");
    var image = document.getElementById("image-lightbox-content");
    image.alt = alt;
    image.src = src;
    trigger.focus({ preventScroll: true });
    dialog.showModal();
  }
  function renderImageThumbnail(src, alt){
    var label = "Enlarge " + alt.toLowerCase();
    var thumbnail = button("", function(event){
      event.stopPropagation();
      openImageLightbox(src, alt, thumbnail);
    }, "image-thumbnail");
    thumbnail.setAttribute("aria-label", label);
    thumbnail.setAttribute("title", label);
    thumbnail.setAttribute("aria-haspopup", "dialog");
    var image = make("img");
    image.alt = alt;
    image.src = src;
    thumbnail.appendChild(image);
    var icon = make("span", "", "⤢");
    icon.setAttribute("aria-hidden", "true");
    thumbnail.appendChild(icon);
    return thumbnail;
  }
  function renderAttachmentImage(message){
    var src = previewSrc(message.attachment);
    if (!src) return null;
    var figure = make("figure", "note-attachment");
    figure.appendChild(renderImageThumbnail(src, "Annotated area note"));
    return figure;
  }
  function renderAreaThreadPlaceholder(thread){
    var bounds = thread.target.boundsCm;
    var figure = make("figure", "note-attachment area-attachment");
    var preview = make("div", "area-preview");
    if (bounds && bounds.width > 0 && bounds.height > 0)
      preview.style.aspectRatio = String(bounds.width) + " / " + String(bounds.height);
    preview.appendChild(make("p", "area-preview-placeholder", "Level not shown in this offline export"));
    preview.appendChild(make("span", "area-badge", areaBadgeText(bounds)));
    figure.appendChild(preview);
    return figure;
  }
  function renderAreaThreadFallbackPreview(thread, message){
    if (message.attachment) {
      var attachmentFigure = renderAttachmentImage(message);
      if (attachmentFigure) return attachmentFigure;
    }
    return renderAreaThreadPlaceholder(thread);
  }
  function renderAreaThreadPreview(thread, message){
    var target = thread.target;
    var bounds = target.boundsCm;
    var strokes = message && message.drawing && Array.isArray(message.drawing.strokes) ? message.drawing.strokes : [];
    var clone = areaPreviewSvg(target.levelId, bounds);
    if (!clone) return renderAreaThreadFallbackPreview(thread, message);
    var figure = make("figure", "note-attachment area-attachment");
    var preview = make("div", "area-preview");
    if (bounds && bounds.width > 0 && bounds.height > 0)
      preview.style.aspectRatio = String(bounds.width) + " / " + String(bounds.height);
    var crop = make("div", "area-preview-crop");
    crop.appendChild(clone);
    preview.appendChild(crop);
    var overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    overlay.setAttribute("class", "area-draw area-draw-readonly");
    overlay.setAttribute("viewBox", areaViewBoxFor(bounds));
    overlay.setAttribute("preserveAspectRatio", "xMidYMid meet");
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.pointerEvents = "none";
    renderAreaStrokes(overlay, strokes, bounds);
    preview.appendChild(overlay);
    preview.appendChild(make("span", "area-badge", areaBadgeText(bounds)));
    figure.appendChild(preview);
    return figure;
  }
  function renderMessage(message, thread){
    var row = make("div", message.author === "agent" ? "msg agent" : "msg owner");
    var who = message.author === "agent" ? "Agent" : "You";
    var when = relativeTime(message.createdAt);
    row.setAttribute("title", when ? who + " · " + when : who);
    row.appendChild(make("p", "", message.text));
    var hasAreaPreview = !!(message.drawing || message.attachment);
    var attachmentNode = state.served && message.attachment ? renderAttachmentImage(message) : null;
    if (attachmentNode) row.appendChild(attachmentNode);
    else if (hasAreaPreview && thread && thread.target && thread.target.kind === "area") {
      row.appendChild(renderAreaThreadPreview(thread, message));
    }
    return row;
  }
  function statusCheckIcon(){
    var icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2.4");
    icon.setAttribute("stroke-linecap", "round");
    icon.setAttribute("stroke-linejoin", "round");
    icon.setAttribute("aria-hidden", "true");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M20 6 9 17l-5-5");
    icon.appendChild(path);
    return icon;
  }
  function renderStatusChip(thread){
    var presentation = statusPresentation(thread.status);
    var chip = make("span", "status-chip " + presentation.tone);
    chip.setAttribute("title", threadMetaText(thread));
    if (presentation.done) chip.appendChild(statusCheckIcon());
    else chip.appendChild(make("span", presentation.dot));
    chip.appendChild(make("span", "", presentation.label));
    return chip;
  }
  function proposalCaption(proposal){
    var nextRevision = proposal.status === "applied" && proposal.appliedRevision !== undefined ? proposal.appliedRevision : proposal.baseRevision + 1;
    var label = "Preview · rev " + proposal.baseRevision + "→" + nextRevision;
    if (proposal.status !== "pending") label += " · " + proposal.status;
    return label;
  }
  function proposalPreviewPaths(proposal){
    var paths = proposal && Array.isArray(proposal.previewPaths) ? proposal.previewPaths : [];
    var areaPaths = paths.filter(function(filename){ return /^proposal-area-/.test(String(filename)); });
    return areaPaths.length > 0 ? areaPaths : paths;
  }
  function renderProposal(thread, proposal){
    var box = make("div", "preview-box");
    proposalPreviewPaths(proposal).forEach(function(filename){
      var src = previewSrc(filename);
      if (!src) return;
      box.appendChild(renderImageThumbnail(src, "After-change preview"));
    });
    var bar = make("div", "preview-bar");
    bar.appendChild(make("span", "", proposalCaption(proposal)));
    if (proposal.status === "pending") {
      var reject = button("Reject", function(){ decide(thread.id, proposal.id, "reject"); }, "btn-s ghost");
      var approve = button("Approve", function(){ decide(thread.id, proposal.id, "approve"); }, "btn-s primary");
      reject.disabled = decisionInFlight;
      approve.disabled = decisionInFlight;
      bar.appendChild(reject);
      bar.appendChild(approve);
    }
    box.appendChild(bar);
    if (lastDecision && lastDecision.threadId === thread.id && lastDecision.proposalId === proposal.id) {
      box.appendChild(make("div", "preview-delivery", deliveryText()));
    }
    return box;
  }
  function renderThreadHead(thread){
    var head = make("div", "t-head");
    head.setAttribute("title", threadMetaText(thread));
    head.appendChild(make("span", "t-title", resolvedTargetLabel(thread)));
    var when = relativeTime(thread.updatedAt || lastMessageTime(thread));
    if (when) head.appendChild(make("span", "t-meta", when));
    return head;
  }
  function renderThreadMessages(thread){
    return (thread.messages || []).map(function(message){ return renderMessage(message, thread); });
  }
  function threadAwaitsAgentReply(thread){
    if (!thread || thread.status !== "open") return false;
    var messages = thread.messages || [];
    var last = messages.length > 0 ? messages[messages.length - 1] : null;
    return !!last && last.author === "owner";
  }
  function renderThinkingIndicator(thread){
    if (!threadAwaitsAgentReply(thread)) return null;
    var row = make("div", "thinking-indicator");
    row.setAttribute("role", "status");
    var dots = make("span", "thinking-dots");
    dots.setAttribute("aria-hidden", "true");
    for (var index = 0; index < 3; index++) dots.appendChild(make("span"));
    row.appendChild(dots);
    row.appendChild(make("span", "thinking-text", "Agent is thinking…"));
    return row;
  }
  function renderThreadProposals(thread){
    return (thread.proposals || []).map(function(proposal){ return renderProposal(thread, proposal); });
  }
  function renderThreadActions(thread){
    var actions = make("div", "t-actions");
    actions.appendChild(renderStatusChip(thread));
    var resolved = thread.status === "resolved";
    actions.appendChild(button(resolved ? "Reopen" : "Resolve", function(){
      changeStatus(thread.id, resolved ? "reopen" : "resolve");
    }, "btn-s secondary"));
    return actions;
  }
  function renderThreadCard(thread){
    var active = thread.id === app.activeThreadId;
    var card = make("article", active ? "thread active" : "thread");
    card.setAttribute("data-thread-id", thread.id);
    card.setAttribute("aria-current", active ? "true" : "false");
    card.addEventListener("click", function(){ selectThread(thread.id); });
    card.appendChild(renderThreadHead(thread));
    renderThreadMessages(thread).forEach(function(node){ card.appendChild(node); });
    var thinking = renderThinkingIndicator(thread);
    if (thinking) card.appendChild(thinking);
    renderThreadProposals(thread).forEach(function(node){ card.appendChild(node); });
    card.appendChild(renderThreadActions(thread));
    return card;
  }
  function selectThread(threadId){
    app.activeThreadId = threadId;
    renderDrawer();
  }
  function activeThread(){
    if (!app.activeThreadId) return null;
    return findThread(app.activeThreadId);
  }
  function updateComposer(){
    var input = document.getElementById("reply-input");
    var send = document.getElementById("reply-send");
    var thread = activeThread();
    var locked = commentsLocked();
    if (input) {
      if (locked) input.placeholder = "Connect a watcher to comment…";
      else input.placeholder = thread ? "Reply to " + resolvedTargetLabel(thread) + "…" : "Select a thread to reply…";
      input.disabled = !thread || locked;
    }
    var hasSendableText = !!input && !!input.value && input.value.trim().length > 0;
    if (send) send.disabled = !thread || replyInFlight || !hasSendableText || locked;
  }
  async function sendReply(){
    var input = document.getElementById("reply-input");
    var thread = activeThread();
    if (!input || !thread || replyInFlight) return;
    var text = input.value;
    if (!text || !text.trim()) { input.focus(); return; }
    if (!allowSubmission()) return;
    replyInFlight = true;
    updateComposer();
    try {
      if (await replyToThread(thread.id, text) && input.value === text) input.value = "";
    } finally {
      replyInFlight = false;
      updateComposer();
    }
  }

`;
