export const viewerVersionsScript = `  var versionsApi = state.versionsApi || "/api/versions";
  var versions = Array.isArray(state.versions) ? state.versions.slice() : [];
  var versionsLoaded = false;
  var versionSaving = false;
  var versionReverting = false;
  var pendingRevertVersion = null;

  function formatVersionLabel(version){
    return version && version.label ? String(version.label) : "Untitled version";
  }
  async function versionsRequest(payload){
    var init = payload === undefined ? undefined : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    };
    var response = await fetch(versionsApi, init);
    var body = null;
    try { body = await response.json(); } catch (error) { warnIgnored("versions response JSON", error); }
    if (!response.ok || !body || body.ok !== true) {
      var message = body && body.error ? body.error.message : ("Request failed (" + response.status + ")");
      throw new Error(message);
    }
    clearErrorBanner();
    return body.data || {};
  }
  async function loadVersions(){
    try {
      var data = await versionsRequest();
      versions = Array.isArray(data.versions) ? data.versions : [];
    } catch (error) {
      reportRequestFailure(error);
    } finally {
      versionsLoaded = true;
      renderVersionList();
    }
  }
  function openRevertDialog(version){
    if (!version) return;
    pendingRevertVersion = version;
    var dialog = document.getElementById("revert-dialog");
    var title = document.getElementById("revert-dialog-title");
    var message = document.getElementById("revert-dialog-message");
    var label = formatVersionLabel(version);
    if (title) title.textContent = "Revert to " + label;
    if (message) message.textContent = "Revert to \\"" + label + "\\" (revision " + version.planRevision + ")? This restores the saved plan as a new forward revision (" + app.planRevision + " → " + (app.planRevision + 1) + "). Revert is refused while pending or approved proposals exist; comments threads stay unchanged.";
    if (dialog) { dialog.hidden = false; dialog.removeAttribute("hidden"); }
  }
  function closeRevertDialog(){
    pendingRevertVersion = null;
    var dialog = document.getElementById("revert-dialog");
    if (dialog) { dialog.hidden = true; dialog.setAttribute("hidden", ""); }
  }
  function isVersionsPopoverOpen(){
    var toggle = document.getElementById("versions-toggle");
    return !!toggle && toggle.getAttribute("aria-expanded") === "true";
  }
  function renderVersionList(){
    var list = document.getElementById("version-list");
    if (!list) return;
    list.textContent = "";
    if (versions.length === 0) {
      list.appendChild(make("div", "empty", versionsLoaded ? "No saved versions yet." : "Loading versions…"));
      return;
    }
    versions.forEach(function(version){
      var item = button("", function(){ setVersionsPopoverOpen(false); openRevertDialog(version); }, "version-item");
      item.setAttribute("data-version-id", version.id);
      item.setAttribute("title", "Revert to " + formatVersionLabel(version));
      var head = make("div", "version-head");
      head.appendChild(make("span", "version-label", formatVersionLabel(version)));
      var when = relativeTime(version.createdAt);
      var meta = "rev " + version.planRevision + (when ? " · " + when : "");
      var metaNode = make("span", "version-meta", meta);
      metaNode.setAttribute("title", String(version.createdAt || ""));
      head.appendChild(metaNode);
      item.appendChild(head);
      item.appendChild(make("span", "version-revert-hint", "Revert"));
      list.appendChild(item);
    });
  }
  function setVersionsPopoverOpen(open){
    var toggle = document.getElementById("versions-toggle");
    var popover = document.getElementById("versions-popover");
    if (!toggle || !popover) return;
    if (open) {
      popover.hidden = false;
      popover.removeAttribute("hidden");
      toggle.setAttribute("aria-expanded", "true");
      var switcher = document.getElementById("project-switcher");
      if (switcher) { switcher.open = false; switcher.removeAttribute("open"); }
      if (!versionsLoaded) loadVersions();
      renderVersionList();
    } else {
      popover.hidden = true;
      popover.setAttribute("hidden", "");
      toggle.setAttribute("aria-expanded", "false");
    }
  }
  function toggleVersionsPopover(){
    setVersionsPopoverOpen(!isVersionsPopoverOpen());
  }
  async function saveVersion(){
    if (versionSaving) return;
    var input = document.getElementById("version-label-input");
    var raw = input && input.value ? input.value.trim() : "";
    var payload = { action: "save" };
    if (raw.length > 0) payload.label = raw;
    versionSaving = true;
    var saveButton = document.getElementById("save-version");
    if (saveButton) saveButton.disabled = true;
    try {
      await versionsRequest(payload);
      if (input) input.value = "";
      await loadVersions();
    } catch (error) {
      reportRequestFailure(error);
    } finally {
      versionSaving = false;
      if (saveButton) saveButton.disabled = false;
      renderVersionList();
    }
  }
  async function confirmRevert(){
    if (versionReverting || !pendingRevertVersion) return;
    var target = pendingRevertVersion;
    versionReverting = true;
    var confirmButton = document.getElementById("revert-confirm");
    if (confirmButton) confirmButton.disabled = true;
    try {
      await versionsRequest({ action: "revert", versionId: target.id, expectedRevision: app.planRevision });
      versionReverting = false;
      if (confirmButton) confirmButton.disabled = false;
      closeRevertDialog();
      if (window.location && typeof window.location.reload === "function") window.location.reload();
      return;
    } catch (error) {
      reportRequestFailure(error);
    } finally {
      versionReverting = false;
      if (confirmButton) confirmButton.disabled = false;
    }
    closeRevertDialog();
  }
`;
