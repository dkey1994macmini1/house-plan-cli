export const viewerDrawerScript = `  function showCreatedThread(threadId){
    if (app.filter !== "active") app.filter = "active";
    app.activeThreadId = threadId;
    setSheetOpen(true);
    renderDrawer();
    var card = document.querySelector('[data-thread-id="' + cssEscape(threadId) + '"]');
    if (card) card.scrollIntoView({ block: "nearest" });
  }
  function filteredThreads(){
    if (app.filter === "history") return app.threads.filter(function(thread){ return thread.status === "resolved"; });
    return app.threads.filter(function(thread){ return thread.status === "open" || thread.status === "waiting_approval"; });
  }
  function ensureActiveThreadIsVisible(threads){
    var activeVisible = false;
    threads.forEach(function(thread){ if (thread.id === app.activeThreadId) activeVisible = true; });
    if (!activeVisible) app.activeThreadId = threads.length > 0 ? threads[0].id : null;
  }
  function renderDrawer(){
    var body = document.getElementById("drawer-body");
    var count = document.getElementById("notes-count");
    if (count) count.textContent = String(app.threads.length);
    var filters = document.getElementById("drawer-filters");
    if (filters) Array.prototype.forEach.call(filters.children, function(child){
      var selected = child.getAttribute("data-filter") === app.filter;
      child.classList.toggle("active", selected);
      child.setAttribute("aria-selected", selected ? "true" : "false");
    });
    var threads = filteredThreads();
    ensureActiveThreadIsVisible(threads);
    if (body) {
      body.textContent = "";
      if (threads.length === 0) {
        body.appendChild(make("div", "empty", "No notes in this view."));
      } else {
        threads.forEach(function(thread){ body.appendChild(renderThreadCard(thread)); });
      }
    }
    updateComposer();
    updateThreadRoomHighlight();
  }

`;
