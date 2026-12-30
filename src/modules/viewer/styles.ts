import { darkThemeForcedScope, darkThemeOsScope } from "../render/index.js";
import { openingStyleSwatches, openingStyles } from "../viewer3d/index.js";

const openingStyleSwatchVariables = (theme: "light" | "dark"): string =>
  `:root{${openingStyles
    .map(
      (style) =>
        `--opening-swatch-${style}:${openingStyleSwatches[style][theme]}`,
    )
    .join(";")}}`;

const openingStyleSwatchRules = openingStyles
  .map(
    (style) =>
      `.opening-style-swatch[data-style="${style}"]{background:var(--opening-swatch-${style})}`,
  )
  .join("");

export const viewerCss = `
:root{--bg:#F5F3EF;--ink:#2f3c40;--body:#465659;--muted:#6d7a7d;--subtle:#94a0a2;--line:rgba(110,116,112,0.16);--line-soft:rgba(110,116,112,0.10);--line-strong:rgba(110,116,112,0.28);--accent:#4c7480;--accent-hover:#3f626d;--active-ink:#2d4d56;--active-tint:#e7f0f2;--active-soft:#e7f0f2;--active-line:rgba(76,116,128,0.28);--hover-tint:rgba(76,116,128,0.06);--track:rgba(110,116,112,0.08);--scrollbar:rgba(110,116,112,0.24);--on-accent:#fbfdfd;--glass:#fbfaf6;--surface:#fbfaf6;--surface-2:#fcfbf8;--card:#fcfbf8;--field:#f1f0ea;--selection-fill:rgba(76,116,128,0.15);--selected:#426873;--text-selection:rgba(76,116,128,0.24);--focus-ring:rgba(76,116,128,0.18);--shadow:rgba(70,80,82,0.07);--shadow-lg:rgba(70,80,82,0.13);--scrim:rgba(36,44,46,0.24);--wait:#c08d5e;--open:#4c7480;--done:#7f968e;--agent-line:rgba(76,116,128,0.38);--error-bg:#f6eae6;--error-ink:#8c4a38;--error-line:rgba(150,74,54,0.22)}
:root{--walk-drop-accent:#b77355;--walk-drop-tint:rgba(183,115,85,0.20);--walk-drop-line:rgba(183,115,85,0.46)}
:root{${openingStyleSwatchVariables("light")}}
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif;-webkit-font-smoothing:antialiased;font-size:13px}
.stage{position:relative;width:100%;height:100%;background-color:#F7F5F2;background-image:radial-gradient(circle,rgba(29,29,31,0.08) 0.9px,transparent 1px);background-size:22px 22px}
.level-view{position:absolute;inset:0;padding:24px calc(var(--inspector-width, 348px) + 42px) 72px 32px;display:flex;align-items:center;justify-content:center}
.level-view[hidden]{display:none}
.stage.inspector-closed .level-view{padding-right:32px}
.viewer-3d{position:absolute;inset:0;padding:24px calc(var(--inspector-width, 348px) + 42px) 72px 32px}
.viewer-3d{background:#f4efe4}
.viewer-3d[hidden]{display:none}
.stage.inspector-closed .viewer-3d{padding-right:32px}
.viewer-3d-canvas{display:block;width:100%;height:100%;touch-action:none;user-select:none;cursor:grab}
.viewer-3d-canvas:active{cursor:grabbing}
.viewer-3d-notice{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:min(360px,calc(100% - 32px));margin:0;padding:10px 14px;border-radius:14px;border:1px solid var(--line);background:var(--glass);color:var(--ink);font-size:12.5px;text-align:center;pointer-events:none}
.viewer-3d-notice[hidden]{display:none}
.viewer-3d-minimap{position:absolute;left:32px;bottom:84px;z-index:6;width:236px;padding:10px;border-radius:16px;border:1px solid var(--line);background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 10px 30px var(--shadow);color:var(--ink);user-select:none}
.viewer-3d-minimap[hidden]{display:none}
.minimap-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.minimap-title{font-size:11.5px;font-weight:600;letter-spacing:0.01em;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.minimap-exit{border:1px solid var(--line);border-radius:999px;background:var(--field);color:var(--ink);font:inherit;font-size:11px;font-weight:500;padding:4px 10px;cursor:pointer;white-space:nowrap}
.minimap-exit:hover{background:var(--hover-tint)}
.minimap-svg{display:block;width:100%;height:auto;border-radius:10px;background:var(--field);border:1px solid var(--line);touch-action:none;cursor:crosshair}
.viewer-3d-minimap .minimap-svg *{vector-effect:non-scaling-stroke}
.viewer-3d-compass{position:absolute;top:24px;right:calc(var(--inspector-width, 348px) + 34px);z-index:7;width:44px;height:44px;border-radius:999px;border:1px solid var(--line);background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 8px 22px var(--shadow);display:flex;align-items:center;justify-content:center;pointer-events:none;color:var(--accent)}
.stage.inspector-closed .viewer-3d-compass{right:24px}
.viewer-3d-compass[hidden]{display:none}
.viewer-3d-compass-needle{position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;transform-origin:50% 50%}
.viewer-3d-compass-needle svg{width:20px;height:20px;display:block}
.viewer-3d-compass-n{position:absolute;top:-4px;left:50%;transform:translateX(-50%);font-size:8px;font-weight:700;line-height:1;color:var(--ink)}
.sun-btn{display:inline-flex;align-items:center;gap:5px}
.sun-btn svg{width:16px;height:16px;display:block}
.sun-btn.active,.sun-btn[aria-pressed="true"],.sun-btn[aria-expanded="true"]{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow)}
.sun-popover{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:25;width:min(316px,calc(100vw - 24px));max-width:calc(100vw - 16px);padding:12px;border-radius:16px;border:1px solid var(--line);background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 14px 34px var(--shadow-lg);color:var(--ink);display:flex;flex-direction:column;gap:9px}
.sun-popover[hidden]{display:none}
.sun-head{display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none}
.sun-head.dragging{cursor:grabbing}
.sun-head strong{font-size:13px;color:var(--ink);margin-right:auto}
.sun-head .btn{padding:2px 8px;border-radius:8px;font-size:12px;cursor:pointer}
.sun-modes{display:flex;gap:2px;background:var(--track);border-radius:12px;padding:2px}
.sun-seg{flex:1;border:0;background:transparent;color:var(--muted);font:inherit;font-size:12px;font-weight:500;padding:5px 10px;border-radius:10px;cursor:pointer}
.sun-seg.active{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow);font-weight:600}
.sun-location{font-size:11.5px;color:var(--muted);line-height:1.3;overflow-wrap:anywhere}
.sun-date-row{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--muted)}
.sun-date-row input{flex:1;min-width:0;border:1px solid var(--line-soft);background:var(--field);border-radius:9px;padding:5px 8px;font:inherit;font-size:12px;color:var(--ink)}
.sun-seasons{display:flex;gap:4px}
.sun-pill{flex:1;border:1px solid var(--line-soft);background:var(--surface);color:var(--muted);border-radius:999px;padding:4px 6px;font:inherit;font-size:11px;cursor:pointer}
.sun-pill.active{background:var(--active-tint);border-color:var(--active-line);color:var(--active-ink);font-weight:600}
.sun-times{display:flex;justify-content:space-between;gap:6px;font-size:11px;color:var(--muted)}
.sun-times b{display:block;color:var(--ink);font-variant-numeric:tabular-nums;font-size:11.5px;font-weight:600}
.sun-time-row{display:flex;align-items:center;gap:8px}
.sun-time-row input[type="range"]{flex:1;min-width:0;accent-color:var(--accent)}
.sun-play{width:30px;height:30px;flex:none;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--accent);font:inherit;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.sun-time-label{display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);font-variant-numeric:tabular-nums}
.sun-arc{width:100%;height:56px;color:var(--accent);overflow:visible}
.sun-arc circle[hidden]{display:none}
.sun-footer{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--muted);flex-wrap:wrap}
.sun-roof-toggle{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--muted);cursor:pointer}
.sun-roof-toggle input{accent-color:var(--accent)}
.style-btn{display:inline-flex;align-items:center;gap:5px}
.style-btn svg{width:16px;height:16px;display:block}
.style-btn.active,.style-btn[aria-pressed="true"],.style-btn[aria-expanded="true"]{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow)}
.opening-style-popover{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:25;width:min(304px,calc(100vw - 24px));max-width:calc(100vw - 16px);padding:12px;border-radius:16px;border:1px solid var(--line);background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 14px 34px var(--shadow-lg);color:var(--ink);display:flex;flex-direction:column;gap:8px}
.opening-style-popover[hidden]{display:none}
.opening-style-head{display:flex;align-items:center;gap:8px;cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none}
.opening-style-head.dragging{cursor:grabbing}
.opening-style-head strong{font-size:13px;color:var(--ink);margin-right:auto}
.opening-style-head .btn{padding:2px 8px;border-radius:8px;font-size:12px;cursor:pointer}
.opening-style-list{display:flex;flex-direction:column;gap:2px}
.opening-style-option{display:flex;align-items:center;gap:9px;width:100%;border:0;background:transparent;color:var(--ink);font:inherit;font-size:12.5px;text-align:left;padding:8px 9px;border-radius:10px;cursor:pointer}
.opening-style-option:hover{background:var(--hover-tint)}
.opening-style-option.active,.opening-style-option[aria-pressed="true"]{background:var(--active-tint);color:var(--active-ink);font-weight:600}
.opening-style-swatch{width:16px;height:16px;border-radius:5px;border:1px solid var(--line-soft);flex:none}
${openingStyleSwatchRules}
.opening-style-name{display:flex;flex-direction:column;gap:1px;min-width:0}
.opening-style-name small{font-size:10.5px;font-weight:500;color:var(--muted)}
.opening-style-note{font-size:11px;color:var(--muted)}
.minimap-room{stroke:none}.minimap-room{stroke:none}
.minimap-floor-oak{fill:#ead3af}
.minimap-floor-stone{fill:#dfe2d8}
.minimap-floor-terracotta{fill:#e6c7b4}
.minimap-wall{fill:#5b4c3f;opacity:.86}
.minimap-wall-interior{fill:#8a7765;opacity:.7}
.minimap-door{fill:#b77355;opacity:.9}
.minimap-fov{fill:rgba(183,115,85,0.24);stroke:#b77355;stroke-width:1.5}
.minimap-person-pin{fill:#b77355;stroke:#fff7ea;stroke-width:2}
.minimap-person-core{fill:#fff7ea}
.plan-svg{width:100%;height:100%;max-width:100%;max-height:100%;user-select:none;touch-action:none;cursor:default}
.plan-svg [data-kind]{cursor:pointer}
.plan-svg [data-kind="room"]:hover{stroke:var(--selected);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke;shape-rendering:geometricPrecision}
.plan-svg .opening:hover *{filter:brightness(0.9)}
.plan-svg .hit-stroke{pointer-events:stroke}
.plan-svg .area-selection{fill:var(--selection-fill);stroke:var(--selected);stroke-width:2;stroke-dasharray:8 5;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke;pointer-events:none}
.plan-svg .area-selection.thread-room-selection{stroke-dasharray:none;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke;shape-rendering:geometricPrecision}
.plan-svg .selection-overlay{pointer-events:none}
.plan-svg [data-kind="object"].legend-highlight{filter:drop-shadow(0 0 4px var(--selected))}
.plan-svg [data-kind="object"].legend-highlight text{fill:var(--selected)}
::selection{background:var(--text-selection);color:var(--ink)}
.plan-svg #room-labels,.plan-svg #dimensions,.plan-svg #annotations,.plan-svg #header,.plan-svg #notes{pointer-events:none}
.float-title-anchor{position:fixed;top:18px;left:20px;z-index:20}
.float-title{position:relative;z-index:20;display:flex;align-items:center;gap:8px;padding:8px 14px;border-radius:14px;background:var(--glass);backdrop-filter:none;-webkit-backdrop-filter:none;border:1px solid var(--line);box-shadow:0 2px 10px var(--shadow);color:var(--ink)}
.float-title strong{font-weight:600;letter-spacing:-0.01em;font-size:13.5px;color:var(--ink)}
#level-summary{color:var(--muted);font-size:12px}
.versions-toggle{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;color:inherit;font:inherit;padding:2px 6px;margin:-2px -6px;cursor:pointer;border-radius:10px;transition:background-color .16s ease,color .16s ease}
.versions-toggle:hover{background:var(--hover-tint)}
.versions-toggle:hover #level-summary,.versions-toggle[aria-expanded="true"] #level-summary{color:var(--ink)}
.versions-popover{position:absolute;top:calc(100% + 8px);left:0;z-index:30;width:320px;max-width:calc(100vw - 24px);max-height:min(70vh, 480px);overflow-y:auto;padding:12px;border-radius:14px;border:1px solid var(--line);background:var(--surface);box-shadow:0 8px 24px var(--shadow-lg);color:var(--ink);display:flex;flex-direction:column;gap:12px;scrollbar-width:thin;scrollbar-color:var(--scrollbar) transparent}
.versions-popover[hidden]{display:none}
.versions-head strong{font-size:13px;font-weight:600;color:var(--ink)}
.project-switcher{position:relative}
.project-switcher summary{display:flex;align-items:center;gap:8px;list-style:none;cursor:pointer}
.project-switcher summary::-webkit-details-marker{display:none}
.project-agent{color:var(--subtle);font-size:11.5px;font-weight:500}
.project-menu{position:absolute;top:34px;left:0;z-index:20;min-width:210px;padding:4px;border-radius:12px;border:1px solid var(--line);background:var(--surface);box-shadow:0 8px 24px var(--shadow-lg);display:flex;flex-direction:column;gap:2px}
.project-option{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:8px;color:var(--ink);text-decoration:none;font-size:12.5px;white-space:nowrap}
.project-option:hover{background:var(--hover-tint)}
.project-option.active{background:var(--active-tint);color:var(--active-ink);font-weight:600}
.level-pills{display:flex;gap:2px;background:var(--track);border-radius:999px;padding:2px}
.level-pills .pill{border:0;background:transparent;color:var(--muted);font:inherit;font-size:11.5px;font-weight:500;padding:4px 10px;border-radius:999px;cursor:pointer}
.level-pills .pill.active{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow)}
.dock{position:fixed;bottom:20px;left:calc(50% - (var(--inspector-width, 348px) / 2));transform:translateX(-50%);z-index:10;display:flex;align-items:center;gap:4px;padding:6px;border-radius:14px;background:var(--glass);backdrop-filter:none;-webkit-backdrop-filter:none;border:1px solid var(--line);box-shadow:0 4px 16px var(--shadow)}
.stage.inspector-closed ~ .dock{left:50%}
.dock-btn{border:0;background:transparent;color:var(--muted);font:inherit;font-size:12.5px;font-weight:500;padding:7px 12px;border-radius:10px;cursor:pointer;transition:background-color .16s ease,color .16s ease,box-shadow .16s ease}
.dock-btn:hover{color:var(--ink);background:var(--hover-tint)}
.dock-btn:active{background:var(--active-tint);color:var(--active-ink)}
.dock-btn:disabled,.mode-btn.locked{opacity:.55;cursor:default}
.dock-btn:disabled:hover,.mode-btn.locked:hover{color:var(--muted)}
.mode-group{display:flex;gap:2px;background:var(--track);border-radius:12px;padding:2px}
.mode-btn{padding:5px 11px;font-size:11.5px;border-radius:10px}
.mode-btn.active{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow);font-weight:600}
.dock-btn:hover.mode-btn.active{background:var(--active-tint);color:var(--active-ink)}
.dock-btn[hidden],.mode-group[hidden]{display:none}
.wall-modes{white-space:nowrap}
.walk-btn{display:inline-flex;align-items:center;justify-content:center;padding:6px 9px;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.walk-btn{cursor:grab}
.walk-btn.active,.walk-btn[aria-pressed="true"]{cursor:pointer}
.walk-btn svg{width:17px;height:17px;display:block}
.walk-btn.active,.walk-btn[aria-pressed="true"]{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow)}
.walk-btn.dragging{cursor:grabbing;opacity:.75}
.walk-drag-ghost{position:fixed;left:0;top:0;z-index:60;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:999px;border:1.5px solid var(--walk-drop-line);background:var(--surface);color:var(--walk-drop-accent);box-shadow:0 14px 26px var(--shadow-lg),0 2px 6px var(--shadow);pointer-events:none;user-select:none;-webkit-user-select:none;transform:translate(-50%,-118%);transition:box-shadow .12s ease,border-color .12s ease,color .12s ease,background-color .12s ease,opacity .12s ease}
.walk-drag-ghost[hidden]{display:none}
.walk-drag-ghost svg{width:21px;height:21px;display:block}
.walk-drag-ghost.valid{box-shadow:0 14px 26px var(--shadow-lg),0 0 0 5px var(--walk-drop-tint);border-color:var(--walk-drop-accent);background:var(--surface)}
.walk-drag-ghost.invalid{opacity:.58;color:var(--muted);border-color:var(--line);box-shadow:0 6px 14px var(--shadow)}
.openings-btn{display:inline-flex;align-items:center;justify-content:center;padding:6px 9px}
.openings-btn svg{width:17px;height:17px;display:block}
.openings-btn.active,.openings-btn[aria-pressed="true"]{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow)}
#orbit-quarter{font-size:17px;line-height:1;padding-inline:8px}
.theme-toggle{display:inline-flex;align-items:center;justify-content:center;padding:7px;border-radius:10px}
.theme-toggle:hover{background:var(--hover-tint)}
.theme-toggle svg{width:16px;height:16px;display:block}
.theme-toggle svg[hidden]{display:none}
.div{width:1px;height:16px;background:var(--line-soft);margin:0 4px}
.zoom-group{display:flex;align-items:center;gap:2px}
.zoom-val{font-size:12px;color:var(--ink);font-variant-numeric:tabular-nums;font-weight:500;padding:0 4px}
.count{display:inline-block;min-width:18px;text-align:center;background:var(--track);color:var(--muted);font-weight:600;font-size:10.5px;line-height:1;padding:3px 7px;border-radius:999px;margin-left:5px;font-variant-numeric:tabular-nums}
.legend-toggle{display:inline-flex;align-items:center;gap:5px}
.legend-toggle[hidden]{display:none}
.legend-toggle.active,.legend-toggle[aria-expanded="true"]{background:var(--active-tint);color:var(--active-ink);box-shadow:0 1px 2px var(--shadow)}
.legend-panel{position:fixed;left:20px;top:calc(72px + env(safe-area-inset-top,0px));z-index:15;width:296px;max-width:calc(100vw - 24px);max-height:min(62vh, calc(100vh - 190px));display:flex;flex-direction:column;border:1px solid var(--line);border-radius:16px;background:var(--glass);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 14px 34px var(--shadow-lg);color:var(--ink);overflow:hidden}
.legend-panel[hidden]{display:none}
.legend-head{display:flex;align-items:center;gap:8px;padding:11px 12px 9px 14px;border-bottom:1px solid var(--line-soft);flex:none}
.legend-head strong{font-size:13px;font-weight:600;color:var(--ink);margin-right:auto}
.legend-panel-count{margin-left:0}
.legend-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:9px;background:transparent;color:var(--muted);font:inherit;font-size:17px;line-height:1;cursor:pointer;flex:none}
.legend-close:hover{background:var(--hover-tint);color:var(--ink)}
.legend-body{overflow-y:auto;padding:8px 10px 12px;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin;scrollbar-color:var(--scrollbar) transparent}
.legend-section{display:flex;flex-direction:column;gap:3px}
.legend-section-title{font-size:10.5px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:var(--subtle);padding:2px 4px}
.legend-row{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:var(--ink);font:inherit;font-size:12px;text-align:left;padding:6px 7px;border-radius:9px;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.legend-row:hover,.legend-row:focus-visible{background:var(--hover-tint)}
.legend-key{display:inline-flex;align-items:center;justify-content:center;min-width:28px;padding:2px 6px;border-radius:6px;background:var(--track);color:var(--active-ink);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;font-weight:600;flex:none}
.legend-label{min-width:0;overflow-wrap:anywhere;line-height:1.35}
.legend-note,.legend-dimension{font-size:11.5px;line-height:1.4;color:var(--body);padding:4px 7px;border-radius:8px;background:var(--surface-2);overflow-wrap:anywhere}
.inspector{position:fixed;top:18px;right:18px;bottom:18px;z-index:10;width:var(--inspector-width, 348px);max-width:calc(100vw - 36px);border-radius:18px;background:var(--glass);backdrop-filter:none;-webkit-backdrop-filter:none;border:1px solid var(--line);box-shadow:0 8px 28px var(--shadow);display:flex;flex-direction:column;overflow:hidden;color:var(--ink)}
.inspector.collapsed{display:none}
.inspector-resize-handle{position:absolute;top:0;left:0;bottom:0;width:10px;cursor:ew-resize;touch-action:none;z-index:2;outline:none}
.inspector-resize-handle::after{content:"";position:absolute;top:50%;left:3px;width:3px;height:36px;transform:translateY(-50%);border-radius:999px;background:var(--line-strong);opacity:0;transition:opacity 120ms ease,background-color 120ms ease}
.inspector-resize-handle:hover::after,.inspector-resize-handle:focus-visible::after,.inspector-resize-handle.dragging::after{opacity:1}
.inspector-resize-handle:focus-visible::after,.inspector-resize-handle.dragging::after{background:var(--accent)}
.inspector-width-toggle svg[hidden]{display:none}
body.inspector-resizing,body.inspector-resizing *{cursor:ew-resize !important;user-select:none !important}
.ins-head{padding:18px 20px 12px;display:flex;align-items:center;gap:8px}
.ins-head h2{margin:0;font-size:15px;font-weight:600;letter-spacing:-0.01em;color:var(--ink);margin-right:auto}
.ins-head .icon-btn{width:32px;height:32px;padding:0;flex:none;background:transparent;color:var(--muted);border:0;box-shadow:none;border-radius:10px;transition:background-color .15s ease,color .15s ease}
.ins-head .icon-btn:hover,.ins-head .btn-s.ghost:hover{background:var(--hover-tint);color:var(--ink)}
.tabs{display:flex;gap:18px;align-items:center;padding:0 20px 10px;border-bottom:1px solid var(--line);font-size:12.5px}
.tabs button{border:0;background:transparent;color:var(--subtle);font:inherit;font-weight:500;font-size:12.5px;padding:4px 0 6px;position:relative;cursor:pointer;transition:color .15s ease}
.tabs button:hover{color:var(--muted)}
.tabs button.active{color:var(--ink);font-weight:600}
.tabs button.active::after{content:"";position:absolute;left:0;right:0;bottom:-11px;height:2px;background:var(--accent);border-radius:2px}
.stream{flex:1;overflow-y:auto;padding:12px 12px 16px;display:flex;flex-direction:column;gap:10px;scrollbar-width:thin;scrollbar-color:var(--scrollbar) transparent}
.stream::-webkit-scrollbar,.versions-popover::-webkit-scrollbar,.popover::-webkit-scrollbar{width:9px}
.stream::-webkit-scrollbar-track,.versions-popover::-webkit-scrollbar-track,.popover::-webkit-scrollbar-track{background:transparent}
.stream::-webkit-scrollbar-thumb,.versions-popover::-webkit-scrollbar-thumb,.popover::-webkit-scrollbar-thumb{background:var(--scrollbar);border-radius:999px;border:2px solid var(--glass)}
.stream::-webkit-scrollbar-thumb:hover,.versions-popover::-webkit-scrollbar-thumb:hover,.popover::-webkit-scrollbar-thumb:hover{background:var(--line-strong)}
.thread{display:flex;flex-direction:column;gap:8px;cursor:pointer;border-radius:14px;padding:13px 13px 12px;border:1px solid transparent;background:transparent;transition:background-color .16s ease,border-color .16s ease,box-shadow .16s ease}
.thread:hover{background:var(--hover-tint);border-color:var(--line-soft)}
.thread.active{background:var(--active-soft);border-color:var(--active-line);box-shadow:0 1px 2px var(--shadow)}
.thread.active:hover{background:var(--active-soft);border-color:var(--active-line)}
.t-head{display:flex;align-items:baseline;gap:8px;min-width:0}
.dot{width:7px;height:7px;border-radius:999px;background:var(--wait);flex:none}
.dot.open{background:var(--open)}
.dot.done{background:var(--done)}
.t-title{flex:1;min-width:0;font-weight:600;font-size:13px;letter-spacing:-0.005em;color:var(--ink);overflow-wrap:anywhere}
.t-meta{margin-left:auto;flex:none;font-size:11.5px;color:var(--subtle);white-space:nowrap}
.msg{display:flex;flex-direction:column;gap:3px;padding:0}
.msg p{margin:0;font-size:12.5px;line-height:1.5;color:var(--body);white-space:pre-wrap;overflow-wrap:anywhere}
.msg.agent{border-left:2px solid var(--agent-line);padding-left:10px}
.msg.agent p{color:var(--muted)}
.thinking-indicator{display:inline-flex;align-items:center;gap:7px;padding:2px 0 2px 10px;font-size:11.5px;color:var(--muted)}
.thinking-dots{display:inline-flex;align-items:center;gap:3px}
.thinking-dots span{width:4px;height:4px;border-radius:999px;background:currentColor;opacity:.35;animation:thinking-pulse 1.2s ease-in-out infinite}
.thinking-dots span:nth-child(2){animation-delay:.18s}
.thinking-dots span:nth-child(3){animation-delay:.36s}
@keyframes thinking-pulse{0%,100%{opacity:.25;transform:scale(.85)}50%{opacity:.9;transform:scale(1)}}
.preview-box{margin-left:0;border-radius:12px;overflow:hidden;border:1px solid var(--line);background:var(--card)}
.preview-box img{width:100%;height:auto;max-height:360px;object-fit:contain;display:block}
.preview-box .image-thumbnail + .image-thumbnail{border-top:1px solid var(--line)}
.preview-caption{padding:8px 10px 0;font-size:12px;color:var(--muted)}
.preview-bar{padding:8px 10px;display:flex;align-items:center;gap:8px}
.preview-bar span{font-size:12px;color:var(--muted);margin-right:auto}
.btn-s{border:0;border-radius:10px;padding:5px 12px;font:inherit;font-size:12px;font-weight:500;cursor:pointer;transition:background-color .15s ease,border-color .15s ease,color .15s ease}
.btn-s.primary{background:var(--accent);color:var(--on-accent)}
.btn-s.ghost{background:transparent;color:var(--muted)}
.btn-s.ghost:hover{background:var(--hover-tint);color:var(--ink)}
.icon-btn{width:30px;height:30px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:10px;flex:none}
.icon-btn svg{width:16px;height:16px;display:block}
.btn-s.secondary{background:transparent;border:1px solid var(--line);color:var(--accent);font-weight:500;font-size:12px;padding:6px 10px;box-shadow:none}
.btn-s.secondary:hover{border-color:var(--line-strong);background:var(--hover-tint)}
.btn-s:disabled{opacity:.55;cursor:default}
.t-actions{display:flex;align-items:center;gap:8px}
.t-actions .btn-s{margin-left:auto}
.status-chip{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:500;color:var(--muted);white-space:nowrap}
.status-chip.done{color:var(--done)}
.status-chip svg{width:13px;height:13px;display:block;flex:none}
.sep{height:1px;background:var(--line-soft)}
.empty{color:var(--muted);font-size:12.5px;padding:8px 2px}
.badge{font-size:11px;color:var(--subtle);white-space:nowrap}
.badge:empty{display:none}
.badge.error{color:var(--error-ink)}
.error-banner{margin:0 14px 8px;padding:8px 10px;border:1px solid var(--error-line);border-radius:10px;background:var(--error-bg);color:var(--error-ink);font-size:12px;display:flex;align-items:center;gap:8px}
.error-banner[hidden]{display:none}
.error-banner span{flex:1;min-width:0;overflow-wrap:anywhere}
.delivery-status{margin:0 14px 6px;padding:6px 10px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2);color:var(--muted);font-size:12px}
.delivery-status[hidden]{display:none}
.preview-delivery{padding:0 10px 8px;font-size:11.5px;color:var(--muted)}
.history-section{display:flex;flex-direction:column;gap:8px}
.history-title{font-size:11.5px;font-weight:600;color:var(--subtle);text-transform:uppercase;letter-spacing:0.04em}
.history-save{display:flex;gap:8px;align-items:center}
.versions-popover input{flex:1;min-width:0;border:1px solid var(--line-soft);background:var(--field);border-radius:10px;padding:8px 14px;font:inherit;font-size:13px;color:var(--ink);outline:none;transition:border-color .15s ease,box-shadow .15s ease}
.versions-popover input:focus-visible{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--focus-ring)}
.version-list{display:flex;flex-direction:column;gap:8px}
.version-item{display:flex;flex-direction:column;gap:6px;width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2);color:var(--ink);font:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease,background-color .15s ease}
.version-item:hover{border-color:var(--line-strong);background:var(--surface)}
.version-head{display:flex;align-items:baseline;gap:8px;min-width:0}
.version-label{flex:1;min-width:0;font-weight:600;font-size:13px;overflow-wrap:anywhere}
.version-meta{font-size:11.5px;color:var(--subtle);white-space:nowrap}
.version-revert-hint{align-self:flex-start;font-size:11.5px;font-weight:500;color:var(--accent)}
.confirm-dialog{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:calc(18px + env(safe-area-inset-top,0px)) calc(18px + env(safe-area-inset-right,0px)) calc(18px + env(safe-area-inset-bottom,0px)) calc(18px + env(safe-area-inset-left,0px));background:var(--scrim)}
.confirm-dialog[hidden]{display:none}
.confirm-card{width:min(420px,100%);max-height:100%;overflow-y:auto;padding:18px;border-radius:18px;border:1px solid var(--line);background:var(--glass);box-shadow:0 18px 48px var(--shadow-lg);display:flex;flex-direction:column;gap:10px}
.confirm-card strong{font-size:14px;color:var(--ink)}
.confirm-card p{margin:0;font-size:13px;line-height:1.45;color:var(--muted);overflow-wrap:anywhere}
.confirm-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.composer{padding:13px 16px 15px;border-top:1px solid var(--line);display:flex;align-items:center;gap:8px;background:transparent}
.composer input{flex:1;min-width:0;border:1px solid var(--line-soft);background:var(--field);border-radius:14px;padding:10px 13px;font:inherit;font-size:12.5px;color:var(--ink);outline:none;transition:border-color .15s ease,box-shadow .15s ease,background-color .15s ease}
.composer input::placeholder{color:var(--subtle)}
.composer input:hover:not(:disabled){border-color:var(--line)}
.composer input:focus-visible{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--focus-ring)}
.comment-area{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.comment-session{flex:1;min-height:0;display:flex;flex-direction:column}
.watcher-overlay{position:absolute;inset:0;z-index:6;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--scrim)}
.watcher-overlay[hidden]{display:none}
.watcher-obscured{filter:blur(7px) grayscale(1);opacity:.45;pointer-events:none;user-select:none}
.offline-notice{margin:0 12px 10px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--surface-2);font-size:12px}
.offline-notice strong{display:block;margin-bottom:4px}
.offline-notice p{margin:0;color:var(--muted);line-height:1.4}
.composer.watcher-locked{background:var(--surface-2)}
.composer.watcher-locked input{opacity:.55}
.popover-composer{position:relative;display:flex;flex-direction:column;gap:8px;flex:1 1 auto;min-height:0}
.popover.watcher-locked .popover-composer > *:not(.watcher-overlay){filter:blur(6px) grayscale(1);opacity:.45;pointer-events:none;user-select:none}
.popover.watcher-locked .area-draw{pointer-events:none}
.watcher-dialog{position:fixed;inset:0;margin:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:calc(18px + env(safe-area-inset-top,0px)) calc(18px + env(safe-area-inset-right,0px)) calc(18px + env(safe-area-inset-bottom,0px)) calc(18px + env(safe-area-inset-left,0px));background:transparent;color:var(--ink);overflow:hidden}
.watcher-dialog[open]{display:flex;align-items:center;justify-content:center}
.watcher-dialog::backdrop{background:var(--scrim)}
.watcher-card{width:min(440px,100%);max-height:100%;overflow-y:auto;padding:24px;border-radius:22px;border:1px solid var(--line);background:var(--glass);box-shadow:0 24px 70px var(--shadow-lg);display:flex;flex-direction:column;gap:20px}
.watcher-head{display:flex;align-items:flex-start;gap:12px}
.watcher-head-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.watcher-step-progress{font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:var(--subtle)}
.watcher-head h2{margin:0;font-size:19px;font-weight:600;letter-spacing:-0.02em;line-height:1.2}
.watcher-head h2:focus{outline:none}
.watcher-step{display:flex;flex-direction:column;gap:12px}
.watcher-step[hidden]{display:none}
.watcher-step h3{margin:0;font-size:16px;font-weight:600;letter-spacing:-0.01em}
.watcher-step p{margin:0;font-size:13px;line-height:1.4;color:var(--muted)}
.watcher-prompt{margin:0;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:var(--field);color:var(--ink);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow-y:auto}
.watcher-copy-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.watcher-copy-row .btn{min-height:44px;padding:8px 18px;font-weight:600}
.watcher-wait{display:flex;align-items:center;gap:10px;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:var(--surface-2);font-size:13px;color:var(--ink)}
.watcher-wait-dot{width:8px;height:8px;border-radius:999px;background:var(--accent);flex:none;animation:watcher-wait-pulse 1.2s ease-in-out infinite}
@keyframes watcher-wait-pulse{0%,100%{opacity:.25}50%{opacity:1}}
.watcher-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.watcher-actions .btn{min-height:44px;padding:8px 18px;font-weight:500}
.watcher-actions .btn.primary{font-weight:600}
#watcher-status{margin:0 20px 8px;color:var(--subtle);font-size:11.5px}
.composer input:disabled{opacity:.65}
.send{width:32px;height:32px;border-radius:999px;border:0;background:var(--accent);color:var(--on-accent);padding:0;display:inline-flex;align-items:center;justify-content:center;box-shadow:0 1px 2px var(--shadow);cursor:pointer;transition:background-color .15s ease,transform .12s ease,box-shadow .15s ease}
.send svg{width:15px;height:15px;display:block}
.send:hover:not(:disabled){background:var(--accent-hover)}
.send:active:not(:disabled){transform:scale(.96)}
.send:disabled{background:var(--field);color:var(--subtle);opacity:1;box-shadow:none;cursor:default}
.popover{position:fixed;inset:auto;margin:0;border:1px solid var(--line);border-radius:18px;background:var(--surface);color:var(--ink);box-shadow:0 12px 32px var(--shadow-lg);width:310px;min-width:280px;min-height:180px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);overflow:auto;resize:both;padding:12px;font-family:inherit;backdrop-filter:none;-webkit-backdrop-filter:none;scrollbar-width:thin;scrollbar-color:var(--scrollbar) transparent}
.popover::backdrop{background:transparent}
.popover-body{display:flex;flex-direction:column;gap:8px;min-height:100%}
.popover-head{display:flex;align-items:center;gap:8px;min-height:24px;cursor:grab;user-select:none;touch-action:none}
.popover-head.dragging{cursor:grabbing}
.popover-head strong{font-size:13px;margin-right:auto;word-break:break-word;color:var(--ink)}
.popover-head strong:empty{display:none}
.popover-head #popover-close{margin-left:auto}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;transition:background-color .15s ease,border-color .15s ease,color .15s ease}
.chip:hover{background:var(--hover-tint);color:var(--ink)}
.chip.active{background:var(--active-tint);border-color:var(--active-line);color:var(--active-ink)}
.popover textarea{width:100%;font:inherit;font-size:13px;padding:8px;border:1px solid var(--line-soft);border-radius:10px;resize:vertical;background:var(--field);color:var(--ink);transition:border-color .15s ease,box-shadow .15s ease}
.popover textarea:focus-visible{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--focus-ring)}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.btn{border:1px solid var(--line);background:var(--surface);color:var(--ink);font:inherit;font-size:12px;padding:6px 10px;border-radius:10px;cursor:pointer;transition:background-color .15s ease,border-color .15s ease}
.btn:hover{border-color:var(--line-strong);background:var(--hover-tint)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.btn.primary:hover{background:var(--accent-hover);border-color:var(--accent-hover)}
.btn:disabled{opacity:.55;cursor:default}
.area-composer{display:flex;flex-direction:column;gap:6px}
.area-composer[hidden]{display:none}
.area-preview{position:relative;width:100%;max-height:60vh;aspect-ratio:1 / 1;border-radius:12px;overflow:hidden;border:1px solid var(--line);background:var(--glass);touch-action:none}
@media (min-width: 768px) and (min-height: 501px){
.popover.area-mode .popover-body{height:100%}
.popover.area-mode .area-composer{flex:1 1 auto;min-height:0}
.popover.area-mode .area-preview{flex:1 1 auto;min-height:160px;max-height:none;height:100%;aspect-ratio:auto !important}
}
.area-preview-crop{position:absolute;inset:0}
.area-preview-crop svg{width:100%;height:100%;display:block;pointer-events:none}
.area-preview-placeholder{position:absolute;inset:0;margin:0;display:flex;align-items:center;justify-content:center;padding:12px;text-align:center;font-size:11.5px;color:var(--muted)}
.area-draw{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:crosshair;user-select:none}
.area-draw-readonly{pointer-events:none}
.area-badge{position:absolute;left:8px;top:8px;font-size:11px;line-height:1;padding:5px 9px;border-radius:999px;background:var(--surface);border:1px solid var(--line);color:var(--muted);pointer-events:none}
.area-undo{position:absolute;right:8px;top:8px;min-height:44px;min-width:44px;height:44px;padding:0 12px;border-radius:10px;background:var(--surface);border:1px solid var(--line);color:var(--ink);font:inherit;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.area-undo:hover:not(:disabled){background:var(--hover-tint)}
.area-undo:disabled{opacity:.55;cursor:default}
.area-hint{position:absolute;left:50%;bottom:10px;transform:translateX(-50%);font-size:11.5px;padding:5px 10px;border-radius:999px;background:var(--surface);border:1px solid var(--line);color:var(--muted);white-space:nowrap;pointer-events:none;max-width:calc(100% - 20px);overflow:hidden;text-overflow:ellipsis}
.area-hint[hidden]{display:none}
.note-attachment{margin:0;border-radius:10px;overflow:hidden;border:1px solid var(--line);background:var(--surface-2)}
.note-attachment img{width:100%;height:auto;max-height:180px;object-fit:contain;display:block}
.image-thumbnail{position:relative;display:block;width:100%;padding:0;border:0;background:transparent;color:inherit;cursor:zoom-in}
.image-thumbnail:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
.image-thumbnail span{position:absolute;right:6px;bottom:6px;display:grid;place-items:center;width:26px;height:26px;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--ink);font-size:17px}
.image-lightbox{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));border:0;background:transparent;overflow:hidden}
.image-lightbox[open]{display:grid;grid-template-rows:auto minmax(0,1fr);gap:8px}
.image-lightbox::backdrop{background:rgba(22,22,24,.85)}
.image-lightbox img{place-self:center;max-width:100%;max-height:100%;object-fit:contain}
.image-lightbox-close{justify-self:end;width:44px;height:44px;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--ink);font:inherit;font-size:24px;cursor:pointer}
.note-attachment .area-preview{max-height:180px}
.note-attachment-caption{padding:6px 10px;font-size:11.5px;color:var(--muted);overflow-wrap:anywhere}
.sheet-handle{display:none}
.sheet-close{display:none}
.gesture-hint{display:none}
.dock-btn:focus-visible,.pill:focus-visible,.tabs button:focus-visible,.chip:focus-visible,.btn:focus-visible,.btn-s:focus-visible,.version-item:focus-visible,.versions-toggle:focus-visible,.project-switcher summary:focus-visible,.project-option:focus-visible,.area-undo:focus-visible,.image-lightbox-close:focus-visible,.sheet-close:focus-visible,#theme-toggle:focus-visible,.send:focus-visible,.legend-row:focus-visible,.legend-close:focus-visible{outline:2px solid var(--selected);outline-offset:2px}
.dock-btn:active,.pill:active,.tabs button:active,.chip:active,.btn:active,.btn-s:active,.version-item:active,.send:active{background:var(--active-tint)}
.btn.primary:active,.btn-s.primary:active,.send:active:not(:disabled){background:var(--accent-hover);color:var(--on-accent)}
@media (max-width: 767px), (max-height: 500px){
.float-title-anchor{top:calc(10px + env(safe-area-inset-top,0px));left:calc(10px + env(safe-area-inset-left,0px));max-width:calc(100vw - 20px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px))}
.level-view{padding:calc(62px + env(safe-area-inset-top,0px)) calc(12px + env(safe-area-inset-right,0px)) calc(122px + env(safe-area-inset-bottom,0px)) calc(12px + env(safe-area-inset-left,0px))}
.stage.inspector-closed .level-view{padding-right:calc(12px + env(safe-area-inset-right,0px))}
.viewer-3d{padding:calc(62px + env(safe-area-inset-top,0px)) calc(12px + env(safe-area-inset-right,0px)) calc(122px + env(safe-area-inset-bottom,0px)) calc(12px + env(safe-area-inset-left,0px))}
.stage.inspector-closed .viewer-3d{padding-right:calc(12px + env(safe-area-inset-right,0px))}
.viewer-3d-minimap{left:calc(12px + env(safe-area-inset-left,0px));bottom:calc(128px + env(safe-area-inset-bottom,0px));width:min(214px,calc(100vw - 24px))}
.viewer-3d-compass{top:calc(70px + env(safe-area-inset-top,0px));right:calc(12px + env(safe-area-inset-right,0px))}
.sun-popover{left:calc(8px + env(safe-area-inset-left,0px));right:calc(8px + env(safe-area-inset-right,0px));bottom:calc(122px + env(safe-area-inset-bottom,0px));transform:none;width:auto;max-height:60vh;overflow-y:auto}
.opening-style-popover{left:calc(8px + env(safe-area-inset-left,0px));right:calc(8px + env(safe-area-inset-right,0px));bottom:calc(122px + env(safe-area-inset-bottom,0px));transform:none;width:auto;max-height:60vh;overflow-y:auto}
.legend-panel{left:calc(8px + env(safe-area-inset-left,0px));right:calc(8px + env(safe-area-inset-right,0px));top:auto;bottom:calc(122px + env(safe-area-inset-bottom,0px) + var(--keyboard-offset,0px));width:auto;max-width:none;max-height:55vh}
.legend-row,.legend-close{min-height:44px}
.legend-close{width:44px;height:44px}
.dock{bottom:calc(12px + env(safe-area-inset-bottom,0px));left:50%;width:max-content;max-width:calc(100vw - 20px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px));flex-wrap:wrap;justify-content:center;row-gap:4px;border-radius:22px;z-index:14}
.inspector,.popover{background:var(--glass);backdrop-filter:none;-webkit-backdrop-filter:none;border:1px solid var(--line);box-shadow:0 18px 48px var(--shadow-lg);overscroll-behavior:contain}
.project-menu{position:fixed;top:calc(64px + env(safe-area-inset-top,0px));left:calc(10px + env(safe-area-inset-left,0px));right:calc(10px + env(safe-area-inset-right,0px));max-height:60vh;overflow-y:auto}
.versions-popover{position:fixed;top:calc(78px + env(safe-area-inset-top,0px));left:calc(10px + env(safe-area-inset-left,0px));right:calc(10px + env(safe-area-inset-right,0px));width:auto;max-width:none;max-height:60vh;overflow-y:auto}
.inspector{top:auto;left:0;right:0;bottom:calc(122px + env(safe-area-inset-bottom,0px) + var(--keyboard-offset,0px));width:auto;max-width:none;height:55vh;max-height:calc(100vh - 140px - var(--keyboard-offset,0px));border-radius:22px 22px 0 0;border-bottom:0;padding-bottom:calc(10px + env(safe-area-inset-bottom,0px))}
.inspector[data-detent="half"]{height:55vh}
.inspector[data-detent="full"]{height:90vh}
.confirm-card{width:100%;padding:16px calc(16px + env(safe-area-inset-left,0px)) calc(16px + env(safe-area-inset-bottom,0px)) calc(16px + env(safe-area-inset-right,0px))}
.watcher-card{width:100%;padding:18px}
.history-save{flex-wrap:wrap}
.sheet-handle{display:flex;align-items:center;justify-content:center;height:24px;padding-top:8px;flex:none;touch-action:none;cursor:grab}
.sheet-handle span{width:38px;height:4px;border-radius:999px;background:var(--line-strong)}
.inspector-resize-handle,.inspector-width-toggle{display:none}
.sheet-close{display:inline-flex;width:44px;height:44px;align-items:center;justify-content:center;border:0;background:transparent;color:var(--muted);font-size:18px;border-radius:999px;cursor:pointer}
.gesture-hint{display:flex;position:fixed;top:calc(80px + env(safe-area-inset-top,0px));left:calc(10px + env(safe-area-inset-left,0px));right:calc(10px + env(safe-area-inset-right,0px));z-index:9;align-items:center;gap:8px;padding:8px 12px;border-radius:14px;background:var(--surface);backdrop-filter:none;-webkit-backdrop-filter:none;border:1px solid var(--line);box-shadow:0 6px 20px var(--shadow);font-size:12px;color:var(--muted)}
.gesture-hint span{flex:1;min-width:0}
.gesture-hint[hidden]{display:none}
.popover{left:calc(8px + env(safe-area-inset-left,0px)) !important;right:calc(8px + env(safe-area-inset-right,0px)) !important;top:auto !important;bottom:calc(8px + env(safe-area-inset-bottom,0px) + var(--keyboard-offset,0px)) !important;width:auto !important;height:auto !important;min-width:0;min-height:0;max-width:none;max-height:calc(70vh - var(--keyboard-offset,0px));overflow-y:auto;resize:none;margin:0;border-radius:22px;padding:14px calc(14px + env(safe-area-inset-left,0px)) calc(14px + env(safe-area-inset-bottom,0px)) calc(14px + env(safe-area-inset-right,0px))}
.popover-head{cursor:default}
.area-preview{max-height:clamp(110px,32vh,280px)}
}
@media (max-height: 500px) and (orientation: landscape){
.inspector,.inspector[data-detent="half"],.inspector[data-detent="full"]{top:0;right:0;bottom:var(--keyboard-offset,0px);left:auto;width:min(360px, 55vw);max-width:none;height:auto;max-height:none;border-radius:18px 0 0 18px;padding-bottom:env(safe-area-inset-bottom,0px);padding-right:calc(10px + env(safe-area-inset-right,0px))}
.sheet-handle{display:none}
.level-view{padding-right:calc(min(360px, 55vw) + 20px + env(safe-area-inset-right,0px))}
.stage.inspector-closed .level-view{padding-right:calc(12px + env(safe-area-inset-right,0px))}
.viewer-3d{padding-right:calc(min(360px, 55vw) + 20px + env(safe-area-inset-right,0px))}
.stage.inspector-closed .viewer-3d{padding-right:calc(12px + env(safe-area-inset-right,0px))}
#canvas:not(.inspector-closed) ~ .dock{left:calc((100vw - min(360px, 55vw)) / 2);max-width:calc(100vw - min(360px, 55vw) - 20px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px))}
#canvas:not(.inspector-closed) ~ .float-title-anchor{max-width:calc(100vw - min(360px, 55vw) - 20px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px))}
.gesture-hint{right:calc(min(360px, 55vw) + 20px + env(safe-area-inset-right,0px))}
.area-preview{max-height:28vh}
.legend-panel{left:calc(8px + env(safe-area-inset-left,0px));right:auto;top:calc(76px + env(safe-area-inset-top,0px));bottom:auto;width:min(292px,calc(100vw - min(360px,55vw) - 28px));max-height:calc(100vh - 150px)}
}
@media (pointer: coarse), (max-width: 767px), (max-height: 500px){
.dock-btn,.pill,.tabs button,.chip,.btn,.btn-s,.version-item,.send{min-height:44px;min-width:44px}
.project-switcher summary,.project-option,.versions-toggle{min-height:44px;min-width:44px}
.composer input,.popover textarea{font-size:16px}
.composer input{min-height:44px}
.versions-popover input{min-height:44px;font-size:16px;min-width:0}
}
`;

const darkChromeRules: readonly string[] = [
  ":root{--bg:#212327;--ink:#e9eeee;--body:#b9c4c5;--muted:#a8b1b2;--subtle:#899496;--line:rgba(200,220,222,.10);--line-soft:rgba(200,220,222,.06);--line-strong:rgba(200,220,222,.26);--accent:#7ea9b5;--accent-hover:#92bcc8;--active-ink:#d7e7eb;--active-tint:rgba(126,169,181,.18);--active-soft:rgba(126,169,181,.12);--active-line:rgba(126,169,181,.34);--hover-tint:rgba(140,190,202,.08);--track:rgba(200,220,222,.07);--scrollbar:rgba(200,220,222,.24);--on-accent:#122024;--glass:rgba(35,42,44,.92);--surface:#222a2c;--surface-2:#263033;--card:#222a2c;--field:#1f2628;--field-bg:#1f2628;--line-2:rgba(200,220,222,.06);--selection-fill:rgba(126,169,181,.16);--selected:#8fb8c3;--text-selection:rgba(126,169,181,.30);--focus-ring:rgba(126,169,181,.24);--shadow:rgba(8,12,13,.5);--shadow-lg:rgba(8,12,13,.62);--scrim:rgba(10,13,14,.62);--wait:#d6a06b;--open:#7ea9b5;--done:#8fa8a0;--agent-line:rgba(126,169,181,.42);--error-bg:#3a2425;--error-ink:#f2b8ac;--error-line:rgba(224,138,120,.38);--dot-grid:rgba(250,250,250,.055);color-scheme:dark}",
  ".stage{background-color:var(--bg);background-image:radial-gradient(circle,var(--dot-grid) 0.9px,transparent 1px),radial-gradient(60% 42% at 50% 0%,rgba(250,250,250,.075),transparent 70%);background-size:22px 22px,100% 100%}",
  ".viewer-3d{background:#1d222b}",
  ".image-lightbox::backdrop{background:rgba(12,13,15,.9)}",
  ".status-chip.done svg{color:var(--done)}",
  ".area-preview{background:var(--surface-2)}",
  ".area-badge,.area-hint{color:var(--ink)}",
  ".minimap-floor-oak{fill:#7d6449}",
  ".minimap-floor-stone{fill:#6c7a75}",
  ".minimap-floor-terracotta{fill:#845f55}",
  ".minimap-wall{fill:#d9cdbd}",
  ".minimap-wall-interior{fill:#a99c8f}",
  ".minimap-door{fill:#c98a6b}",
  ".minimap-fov{fill:rgba(224,160,120,0.26);stroke:#d99570}",
  ".minimap-person-pin{fill:#d99570;stroke:#241f1a}",
  ".minimap-person-core{fill:#241f1a}",
  ":root{--walk-drop-accent:#d99570;--walk-drop-tint:rgba(217,149,112,0.24);--walk-drop-line:rgba(217,149,112,0.55)}",
  openingStyleSwatchVariables("dark"),
];

const scopedDarkChromeRule = (rule: string, scope: string): string => {
  const open = rule.indexOf("{");
  const selectors = rule.slice(0, open);
  const body = rule.slice(open);
  const scopedSelectors = selectors
    .split(",")
    .map((selector) => {
      const trimmed = selector.trim();
      return trimmed === ":root" ? scope : `${scope} ${trimmed}`;
    })
    .join(",");
  return `${scopedSelectors}${body}`;
};

const scopedDarkChromeRules = (scope: string): string =>
  darkChromeRules.map((rule) => scopedDarkChromeRule(rule, scope)).join("");

export const darkChromeCss = `@media (prefers-color-scheme: dark){${scopedDarkChromeRules(darkThemeOsScope)}}${scopedDarkChromeRules(darkThemeForcedScope)}`;
