import { escapeJsonForScript } from "./escape.js";
import { watcherPrompt } from "./markup.js";

export const viewerWatcherScript = `  var apiBase = state.apiBase || "/api/comments";
  var watcherConnected = false;
  var watcherPresenceKnown = !state.served;
  var watcherDeliveredSeq = null;
  var noteInFlight = false;
  var replyInFlight = false;
  var watcherDialogOpen = false;
  var watcherDialogStep = 1;
  var watcherDialogTrigger = null;
  var WATCHER_DIALOG_TOTAL_STEPS = 3;
  var WATCHER_DIALOG_FOCUSABLE_IDS = ["watcher-connect-close", "watcher-copy-prompt", "watcher-back", "watcher-next"];

  function commentsLocked(){
    return !!state.served && watcherPresenceKnown && !watcherConnected;
  }
  function watcherPromptText(){
    return state.watcherPrompt || ${escapeJsonForScript(watcherPrompt)};
  }
  function setObscuredNode(node, obscured){
    if (!node) return;
    if (node.classList) node.classList.toggle("watcher-obscured", obscured);
    if (obscured) {
      node.setAttribute("aria-hidden", "true");
      node.setAttribute("inert", "");
    } else {
      node.removeAttribute("aria-hidden");
      node.removeAttribute("inert");
    }
  }
  function syncCommentSessionState(){
    var locked = commentsLocked();
    ["drawer-filters", "drawer-body", "watcher-status", "reply-composer"].forEach(function(id){
      setObscuredNode(document.getElementById(id), locked);
    });
    ["reply", "note"].forEach(function(composer){
      setNodeHidden(document.getElementById(composer + "-watcher-gate"), !locked);
    });
    var replyComposer = document.getElementById("reply-composer");
    if (replyComposer && replyComposer.classList) replyComposer.classList.toggle("watcher-locked", locked);
    if (typeof updateComposer === "function") updateComposer();
    if (typeof updatePopoverComposer === "function") updatePopoverComposer();
  }
  function renderWatcherDialogStep(){
    var step = watcherDialogStep;
    for (var index = 1; index <= WATCHER_DIALOG_TOTAL_STEPS; index++) {
      setNodeHidden(document.getElementById("watcher-step-" + index), index !== step);
    }
    var progress = document.getElementById("watcher-step-progress");
    if (progress) progress.textContent = step + " of " + WATCHER_DIALOG_TOTAL_STEPS;
    var back = document.getElementById("watcher-back");
    if (back) back.disabled = step <= 1;
    setNodeHidden(document.getElementById("watcher-next"), step >= WATCHER_DIALOG_TOTAL_STEPS);
    var copyStatus = document.getElementById("watcher-prompt-status");
    if (copyStatus) copyStatus.textContent = "";
  }
  function watcherDialogControlVisible(id, node){
    if (!node) return false;
    if (node.disabled === true) return false;
    if (node.getAttribute && node.getAttribute("disabled") !== null) return false;
    if (id === "watcher-connect-close") return true;
    if (id === "watcher-copy-prompt") return watcherDialogStep === 2;
    if (id === "watcher-back") return watcherDialogStep > 1;
    if (id === "watcher-next") return watcherDialogStep < WATCHER_DIALOG_TOTAL_STEPS && node.hidden !== true;
    return node.hidden !== true;
  }
  function watcherDialogFocusableElements(){
    var focusable = [];
    WATCHER_DIALOG_FOCUSABLE_IDS.forEach(function(id){
      var node = document.getElementById(id);
      if (watcherDialogControlVisible(id, node)) focusable.push(node);
    });
    return focusable;
  }
  function handleWatcherDialogKeydown(event){
    if (!event || event.key !== "Tab" || !watcherDialogOpen) return;
    var focusable = watcherDialogFocusableElements();
    if (focusable.length === 0) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    var active = document.activeElement;
    var index = focusable.indexOf(active);
    var targetIndex;
    if (index === -1) targetIndex = event.shiftKey ? focusable.length - 1 : 0;
    else if (event.shiftKey) targetIndex = index === 0 ? focusable.length - 1 : index - 1;
    else targetIndex = index === focusable.length - 1 ? 0 : index + 1;
    var target = focusable[targetIndex];
    if (target && typeof target.focus === "function") target.focus();
  }
  function focusWatcherStepControl(step){
    var target = step === 2 ? document.getElementById("watcher-copy-prompt")
      : step === 3 ? document.getElementById("watcher-back")
      : document.getElementById("watcher-next");
    if (!target) target = document.getElementById("watcher-connect-title");
    if (target && typeof target.focus === "function") target.focus();
  }
  function watcherDialogRestoreTarget(trigger){
    if (trigger) {
      var triggerId = trigger.id || "";
      if (triggerId === "reply-connect-watcher") {
        var replyGate = document.getElementById("reply-watcher-gate");
        if (!replyGate || replyGate.hidden !== true) return trigger;
      } else if (trigger.getAttribute && trigger.getAttribute("hidden") === null) {
        return trigger;
      }
    }
    var replyInput = document.getElementById("reply-input");
    if (replyInput && replyInput.disabled !== true) return replyInput;
    var newNote = document.getElementById("new-note");
    if (newNote) return newNote;
    return trigger || document.getElementById("notes-toggle");
  }
  function restoreWatcherDialogFocus(trigger){
    var target = watcherDialogRestoreTarget(trigger);
    if (target && typeof target.focus === "function") target.focus();
  }
  function openWatcherConnectDialog(trigger){
    if (!state.served) return;
    var dialog = document.getElementById("watcher-connect-dialog");
    if (!dialog) return;
    var triggerId = trigger && trigger.id ? trigger.id : "";
    if (noteOpen) closePopover();
    watcherDialogTrigger = triggerId === "note-connect-watcher" ? null : (trigger || null);
    watcherDialogOpen = true;
    watcherDialogStep = 1;
    var preview = document.getElementById("watcher-prompt-preview");
    if (preview) preview.textContent = watcherPromptText();
    var connection = document.getElementById("watcher-connection-status");
    if (connection) connection.textContent = "Waiting for watcher…";
    if (typeof dialog.showModal === "function") {
      try { dialog.showModal(); } catch (error) { warnIgnored("watcher dialog show", error); dialog.setAttribute("open", ""); }
    } else {
      dialog.setAttribute("open", "");
    }
    renderWatcherDialogStep();
    var title = document.getElementById("watcher-connect-title");
    if (title && typeof title.focus === "function") title.focus();
  }
  function closeWatcherConnectDialog(){
    if (!watcherDialogOpen) return;
    watcherDialogOpen = false;
    var dialog = document.getElementById("watcher-connect-dialog");
    if (dialog) {
      if (typeof dialog.close === "function" && dialog.open !== false) dialog.close();
      else { dialog.open = false; dialog.removeAttribute("open"); }
    }
    var trigger = watcherDialogTrigger;
    watcherDialogTrigger = null;
    restoreWatcherDialogFocus(trigger);
  }
  function handleWatcherDialogClosed(){
    if (!watcherDialogOpen) return;
    watcherDialogOpen = false;
    var trigger = watcherDialogTrigger;
    watcherDialogTrigger = null;
    restoreWatcherDialogFocus(trigger);
  }
  function nextWatcherDialogStep(){
    if (watcherDialogStep >= WATCHER_DIALOG_TOTAL_STEPS) return;
    watcherDialogStep += 1;
    renderWatcherDialogStep();
    focusWatcherStepControl(watcherDialogStep);
  }
  function previousWatcherDialogStep(){
    if (watcherDialogStep <= 1) return;
    watcherDialogStep -= 1;
    renderWatcherDialogStep();
    focusWatcherStepControl(watcherDialogStep);
  }
  function updateWatcherDialogConnection(){
    if (!watcherDialogOpen) return;
    var status = document.getElementById("watcher-connection-status");
    if (watcherConnected) {
      if (status) status.textContent = "Connected";
      closeWatcherConnectDialog();
      return;
    }
    if (status) status.textContent = "Waiting for watcher…";
  }
  function showWatcherPresence(connected){
    watcherPresenceKnown = true;
    watcherConnected = connected === true;
    var status = document.getElementById("watcher-status");
    if (status) {
      if (!state.served) status.textContent = "Offline export";
      else status.textContent = watcherConnected ? "Watcher connected" : "No watcher connected";
    }
    syncCommentSessionState();
    updateWatcherDialogConnection();
  }
  async function pollWatcher(){
    try {
      var response = await fetch(apiBase, { signal: AbortSignal.timeout(2500) });
      var body = await response.json();
      if (!response.ok || !body.ok) throw new Error("Cannot read viewer state");
      showWatcherPresence(body.data.watcherConnected === true);
      applyThreadState(body.data);
    } catch (error) {
      showWatcherPresence(false);
    } finally {
      setTimeout(pollWatcher, 1000);
    }
  }
  function allowSubmission(){
    if (!commentsLocked()) return true;
    syncCommentSessionState();
    return false;
  }
  function copyWatcherPrompt(){
    var status = document.getElementById("watcher-prompt-status");
    var prompt = watcherPromptText();
    function copyWithSelection(){
      var field = document.createElement("textarea");
      field.value = prompt;
      field.setAttribute("aria-hidden", "true");
      field.style.cssText = "position:fixed;left:-10000px;top:0;opacity:0";
      var container = document.getElementById("watcher-connect-card") || document.body;
      container.appendChild(field);
      field.select();
      try {
        if (status) status.textContent = document.execCommand("copy") ? "Copied" : "Clipboard unavailable";
      } catch (error) {
        if (status) status.textContent = "Clipboard unavailable";
      } finally {
        container.removeChild(field);
        var copy = document.getElementById("watcher-copy-prompt");
        if (copy && typeof copy.focus === "function") copy.focus();
      }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(prompt).then(function(){ if (status) status.textContent = "Copied"; }, copyWithSelection);
    } else copyWithSelection();
  }

`;
