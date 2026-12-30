export const viewerLegendScript = `  var legendOpen = false;
  var legendHighlightedNodes = [];

  function normalizeLegendData(raw){
    var source = raw && typeof raw === "object" ? raw : {};
    var objects = [];
    if (Array.isArray(source.objects)) {
      source.objects.forEach(function(item){
        if (!item || typeof item !== "object") return;
        objects.push({
          key: String(item.key !== undefined && item.key !== null ? item.key : ""),
          objectId: String(item.objectId !== undefined && item.objectId !== null ? item.objectId : ""),
          name: String(item.name !== undefined && item.name !== null ? item.name : ""),
          label: String(item.label !== undefined && item.label !== null ? item.label : "")
        });
      });
    }
    var annotations = Array.isArray(source.annotations) ? source.annotations.map(function(text){
      return String(text !== undefined && text !== null ? text : "");
    }) : [];
    var deferredDimensions = Array.isArray(source.deferredDimensions) ? source.deferredDimensions.map(function(text){
      return String(text !== undefined && text !== null ? text : "");
    }) : [];
    return { objects: objects, annotations: annotations, deferredDimensions: deferredDimensions };
  }
  function legendItemCount(legend){
    return legend.objects.length + legend.annotations.length + legend.deferredDimensions.length;
  }
  function levelById(levelId){
    var levels = Array.isArray(state.levels) ? state.levels : [];
    for (var i = 0; i < levels.length; i++) {
      if (levels[i] && levels[i].id === levelId) return levels[i];
    }
    return null;
  }
  function activeLegendData(){
    var level = levelById(app.activeLevelId);
    return normalizeLegendData(level && level.legend);
  }
  function updateLevelLegends(levels){
    if (!Array.isArray(levels)) return;
    var nextById = {};
    levels.forEach(function(level){ if (level && level.id) nextById[level.id] = level; });
    var current = Array.isArray(state.levels) ? state.levels : [];
    state.levels = current.map(function(level){
      var next = level && nextById[level.id];
      if (!level || !next || next.legend === undefined) return level;
      return {
        id: level.id,
        name: level.name,
        order: level.order,
        legend: normalizeLegendData(next.legend)
      };
    });
  }
  function clearLegendHighlight(){
    legendHighlightedNodes.forEach(function(node){
      if (node && node.classList) node.classList.remove("legend-highlight");
    });
    legendHighlightedNodes = [];
  }
  function svgObjectNodes(levelId, objectId){
    var svg = planSvgForLevel(levelId);
    if (!svg || typeof svg.querySelectorAll !== "function") return [];
    var nodes = svg.querySelectorAll("[data-kind]");
    var matched = [];
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!node || typeof node.getAttribute !== "function") continue;
      if (node.getAttribute("data-kind") === "object" && node.getAttribute("data-id") === objectId) matched.push(node);
    }
    return matched;
  }
  function highlightLegendObject(objectId){
    clearLegendHighlight();
    if (!objectId || !app.activeLevelId) return;
    var nodes = svgObjectNodes(app.activeLevelId, objectId);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.classList) node.classList.add("legend-highlight");
      legendHighlightedNodes.push(node);
    }
  }
  function legendSection(title, className){
    var section = make("div", "legend-section " + className);
    section.appendChild(make("div", "legend-section-title", title));
    return section;
  }
  function legendObjectRow(item){
    var title = item.label || item.name || item.key;
    var row = button("", function(){ highlightLegendObject(item.objectId); }, "legend-row");
    row.setAttribute("data-object-id", item.objectId);
    row.setAttribute("data-object-key", item.key);
    row.setAttribute("aria-label", "Highlight " + item.key + " " + title);
    row.setAttribute("title", item.name && item.name !== item.label ? item.name : title);
    row.appendChild(make("span", "legend-key", item.key));
    row.appendChild(make("span", "legend-label", title));
    row.addEventListener("mouseenter", function(){ highlightLegendObject(item.objectId); });
    row.addEventListener("mouseleave", function(){ clearLegendHighlight(); });
    row.addEventListener("focus", function(){ highlightLegendObject(item.objectId); });
    row.addEventListener("blur", function(){ clearLegendHighlight(); });
    return row;
  }
  function renderLegendBody(legend){
    var body = document.getElementById("legend-body");
    if (!body) return;
    body.textContent = "";
    if (legend.objects.length > 0) {
      var objectsSection = legendSection("Objects", "legend-objects");
      legend.objects.forEach(function(item){ objectsSection.appendChild(legendObjectRow(item)); });
      body.appendChild(objectsSection);
    }
    if (legend.annotations.length > 0) {
      var notesSection = legendSection("Notes", "legend-notes");
      legend.annotations.forEach(function(text){ notesSection.appendChild(make("div", "legend-note", text)); });
      body.appendChild(notesSection);
    }
    if (legend.deferredDimensions.length > 0) {
      var dimensionsSection = legendSection("Dimensions", "legend-dimensions");
      legend.deferredDimensions.forEach(function(text){ dimensionsSection.appendChild(make("div", "legend-dimension", text)); });
      body.appendChild(dimensionsSection);
    }
  }
  function updateLegend(){
    clearLegendHighlight();
    var legend = activeLegendData();
    var total = legendItemCount(legend);
    var available = app.viewMode !== "3d" && total > 0;
    var toggle = document.getElementById("legend-toggle");
    if (toggle) {
      setNodeHidden(toggle, !available);
      var expanded = available && legendOpen;
      toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
      if (toggle.classList) toggle.classList.toggle("active", expanded);
    }
    var countNode = document.getElementById("legend-count");
    if (countNode) countNode.textContent = String(total);
    var panelCount = document.getElementById("legend-panel-count");
    if (panelCount) panelCount.textContent = String(total);
    var panel = document.getElementById("legend-panel");
    setNodeHidden(panel, !(available && legendOpen));
    if (available) renderLegendBody(legend);
    else {
      var body = document.getElementById("legend-body");
      if (body) body.textContent = "";
    }
  }
  function setLegendOpen(open){
    legendOpen = !!open;
    updateLegend();
  }
  function wireLegend(){
    var toggle = document.getElementById("legend-toggle");
    if (toggle) toggle.addEventListener("click", function(){ setLegendOpen(!legendOpen); });
    var closeButton = document.getElementById("legend-close");
    if (closeButton) closeButton.addEventListener("click", function(){ setLegendOpen(false); });
    document.addEventListener("keydown", function(event){
      if (!legendOpen) return;
      if (!event || event.key !== "Escape") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      setLegendOpen(false);
      var reopen = document.getElementById("legend-toggle");
      if (reopen && typeof reopen.focus === "function") reopen.focus();
    });
  }
`;
