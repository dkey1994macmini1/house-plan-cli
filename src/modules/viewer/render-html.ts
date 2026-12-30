import { guardedWriteFile } from "../filesystem/index.js";
import { type HousePlan, resolvePlan } from "../plan/index.js";
import {
  type AreaMode,
  darkPlanThemeCss,
  escapeXml,
  extractLevelLegend,
  type LevelLegendData,
  type RenderStyle,
  renderSvg,
  UnknownLevelError,
} from "../render/index.js";
import {
  buildPlan3dScene,
  type Plan3dScene,
  viewer3dBundleSource,
} from "../viewer3d/index.js";
import { viewerScriptFor } from "./client-script.js";
import { buildEntityIndex } from "./entity-index.js";
import { escapeJsonForScript } from "./escape.js";
import {
  offlineNoticeMarkup,
  openingStylePopoverMarkup,
  sunPopoverMarkup,
  watcherConnectDialogMarkup,
  watcherGate,
  watcherPromptFor,
} from "./markup.js";
import { darkChromeCss, viewerCss } from "./styles.js";
import type {
  ProjectIdentity,
  ProjectSwitcherEntry,
  RenderHtmlFileInput,
  RenderHtmlInput,
  RenderHtmlResult,
} from "./types.js";

const scopeSvgIds = (svg: string, prefix: string): string =>
  svg
    .replaceAll('id="void-hatch"', `id="${prefix}-void-hatch"`)
    .replaceAll("url(#void-hatch)", `url(#${prefix}-void-hatch)`)
    .replaceAll('id="terrace-grid"', `id="${prefix}-terrace-grid"`)
    .replaceAll("url(#terrace-grid)", `url(#${prefix}-terrace-grid)`);

const renderLevelView = (
  level: { id: string; name: string },
  svg: string,
  active: boolean,
): string =>
  `<div class="level-view" data-level-id="${escapeXml(level.id)}"${active ? "" : " hidden"}>${svg}</div>`;

const derivedVersionsApi = (input: RenderHtmlInput): string | null => {
  if (input.versionsApi !== undefined) return input.versionsApi;
  if (!input.served) return null;
  const apiBase = input.apiBase ?? "/api/comments";
  return apiBase.endsWith("/comments")
    ? `${apiBase.slice(0, -"/comments".length)}/versions`
    : "/api/versions";
};

const derivedPlanApi = (input: RenderHtmlInput): string => {
  if (input.planApi !== undefined) return input.planApi;
  const apiBase = input.apiBase ?? "/api/comments";
  return apiBase.endsWith("/comments")
    ? `${apiBase.slice(0, -"/comments".length)}/plan`
    : "/api/plan";
};

const orderedPlanLevels = (plan: HousePlan) =>
  plan.levels.toSorted(
    (left, right) =>
      left.order - right.order ||
      left.id.localeCompare(right.id) ||
      left.name.localeCompare(right.name),
  );

const renderPlanLevelSvg = (
  plan: HousePlan,
  level: { id: string; name: string },
  index: number,
  style: RenderStyle,
  areaMode: AreaMode | undefined,
): string => {
  const storey = plan.storeys.find(
    (candidate) => candidate.levelId === level.id,
  );
  if (!storey) throw new UnknownLevelError(level.name);
  return scopeSvgIds(
    renderSvg(plan, storey, style, areaMode ?? "axis", { interactive: true }),
    `lv${index}`,
  ).replace(/^<svg\s/, '<svg class="plan-svg" ');
};

const legendForLevel = (
  plan: HousePlan,
  level: { id: string; name: string },
): LevelLegendData => {
  const storey = plan.storeys.find(
    (candidate) => candidate.levelId === level.id,
  );
  if (!storey) throw new UnknownLevelError(level.name);
  return extractLevelLegend(plan, storey);
};

const legendItemCount = (legend: LevelLegendData): number =>
  legend.objects.length +
  legend.annotations.length +
  legend.deferredDimensions.length;

const scene3dForLevels = (
  plan: HousePlan,
  levels: readonly { id: string }[],
): Plan3dScene => {
  const wholeScene3d = buildPlan3dScene(resolvePlan(plan));
  return {
    units: wholeScene3d.units,
    siteOrientation: wholeScene3d.siteOrientation,
    siteLocation: wholeScene3d.siteLocation,
    storeys: levels.flatMap((level) => {
      const storeyScene = wholeScene3d.storeys.find(
        (candidate) => candidate.levelId === level.id,
      );
      return storeyScene === undefined ? [] : [storeyScene];
    }),
  };
};

export type PlanLevelViewUpdate = Readonly<{
  id: string;
  name: string;
  order: number;
  svg: string;
  legend: LevelLegendData;
}>;

export type PlanViewUpdate = Readonly<{
  planRevision: number;
  levels: readonly PlanLevelViewUpdate[];
  entities: Readonly<Record<string, unknown>>;
  scene3d: Plan3dScene;
}>;

export const renderPlanViewUpdate = (plan: HousePlan): PlanViewUpdate => {
  const includedLevels = orderedPlanLevels(plan);
  const entityIndex = buildEntityIndex(plan);
  const entities: Record<string, unknown> = {};
  const levels = includedLevels.map((level, index) => {
    const svg = renderPlanLevelSvg(
      plan,
      level,
      index,
      "presentation",
      undefined,
    );
    entities[level.id] = entityIndex[level.id] ?? [];
    return {
      id: level.id,
      name: level.name,
      order: level.order,
      svg,
      legend: legendForLevel(plan, level),
    };
  });
  return {
    planRevision: plan.revision,
    levels,
    entities,
    scene3d: scene3dForLevels(plan, includedLevels),
  };
};

const projectTitleMarkup = (input: RenderHtmlInput): string => {
  const project = input.project;
  if (project === undefined) return "<strong>House plan</strong>";
  const agentTitle =
    project.agentInstructions === undefined
      ? ""
      : ` title="${escapeXml(project.agentInstructions)}"`;
  const agent = `<span class="project-agent"${agentTitle}>${escapeXml(project.agentLabel)}</span>`;
  if (input.projects === undefined || input.projects.length === 0)
    return `<strong>${escapeXml(project.name)}</strong>${agent}`;
  const options = input.projects
    .map((candidate) => {
      const active = candidate.slug === project.slug;
      return `<a class="project-option${active ? " active" : ""}" href="/p/${escapeXml(encodeURIComponent(candidate.slug))}/"${active ? ' aria-current="page"' : ""}><span class="project-name">${escapeXml(candidate.name)}</span><span class="project-agent">${escapeXml(candidate.agentLabel)}</span></a>`;
    })
    .join("");
  return `<details id="project-switcher" class="project-switcher"><summary><strong>${escapeXml(project.name)}</strong>${agent}</summary><nav class="project-menu" aria-label="Switch project">${options}</nav></details>`;
};

const projectStateFor = (project: ProjectIdentity): ProjectIdentity => ({
  slug: project.slug,
  name: project.name,
  agentLabel: project.agentLabel,
  ...(project.agentInstructions !== undefined
    ? { agentInstructions: project.agentInstructions }
    : {}),
});

const switcherEntryFor = (
  project: ProjectSwitcherEntry,
): ProjectSwitcherEntry => ({
  slug: project.slug,
  name: project.name,
  agentLabel: project.agentLabel,
});

export const renderHtmlDocument = (input: RenderHtmlInput): string => {
  const orderedLevels = orderedPlanLevels(input.plan);
  const includedLevels =
    input.levelName !== undefined
      ? orderedLevels.filter((level) => level.name === input.levelName)
      : orderedLevels;
  if (includedLevels.length === 0)
    throw new UnknownLevelError(input.levelName ?? "(none)");
  const entityIndex = buildEntityIndex(input.plan);
  const filteredEntityIndex: Record<string, unknown> = {};
  const views: string[] = [];
  const levelState: {
    id: string;
    name: string;
    order: number;
    legend: LevelLegendData;
  }[] = [];
  includedLevels.forEach((level, index) => {
    const svg = renderPlanLevelSvg(
      input.plan,
      level,
      index,
      input.style,
      input.areaMode,
    );
    views.push(renderLevelView(level, svg, index === 0));
    levelState.push({
      id: level.id,
      name: level.name,
      order: level.order,
      legend: legendForLevel(input.plan, level),
    });
    filteredEntityIndex[level.id] = entityIndex[level.id] ?? [];
  });
  const scene3d: Plan3dScene = scene3dForLevels(input.plan, includedLevels);
  const state = {
    planRevision: input.plan.revision,
    served: input.served,
    assetsBase: input.assetsBase,
    apiBase: input.apiBase ?? "/api/comments",
    versionsApi: derivedVersionsApi(input),
    planApi: derivedPlanApi(input),
    project:
      input.project === undefined ? null : projectStateFor(input.project),
    projects: (input.projects ?? []).map(switcherEntryFor),
    watcherPrompt: watcherPromptFor(input.project),
    levels: levelState,
    scene3d,
    entities: filteredEntityIndex,
    threads: input.sidecar.threads,
    eventSeq: input.sidecar.eventSeq,
  };
  const levelButtons = levelState
    .map(
      (level) =>
        `<button type="button" class="pill${level.id === levelState[0]?.id ? " active" : ""}" data-level-id="${escapeXml(level.id)}">${escapeXml(level.name)}</button>`,
    )
    .join("");
  const singleLevel = input.levelName !== undefined || levelState.length <= 1;
  const activeLevelName = levelState[0]?.name ?? "";
  const initialLegend =
    levelState[0]?.legend ??
    ({ objects: [], annotations: [], deferredDimensions: [] } as const);
  const initialLegendCount = legendItemCount(initialLegend);
  const projectTitle = projectTitleMarkup(input);
  const levelSummary = `${escapeXml(activeLevelName)} · rev ${input.plan.revision}`;
  const versionsToggleMarkup = input.served
    ? `<button id="versions-toggle" type="button" class="versions-toggle" aria-haspopup="dialog" aria-expanded="false" aria-controls="versions-popover"><span id="level-summary">${levelSummary}</span></button>`
    : `<span id="level-summary">${levelSummary}</span>`;
  const versionsPopoverMarkup = input.served
    ? `<div id="versions-popover" class="versions-popover" role="dialog" aria-label="Plan versions" hidden><div class="versions-head"><strong>Plan versions</strong></div><div class="history-section"><div class="history-title">Save version</div><div class="history-save"><input id="version-label-input" type="text" placeholder="Version label (optional)" aria-label="Version label"><button id="save-version" type="button" class="btn primary">Save version</button></div></div><div class="history-section"><div class="history-title">Versions</div><div id="version-list" class="version-list"></div></div></div>`
    : "";
  return `<!doctype html>
<html lang="en" data-house-plan-viewer="1">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>House plan</title>
<style>${viewerCss}${darkChromeCss}${darkPlanThemeCss}</style>
</head>
<body data-house-plan-viewer="1">
<section id="canvas" class="stage" aria-label="Plan canvas">
${views.join("")}
<div id="viewer-3d" class="viewer-3d" aria-label="3D view" hidden><div id="viewer-3d-compass" class="viewer-3d-compass" aria-hidden="true"><div id="viewer-3d-compass-needle" class="viewer-3d-compass-needle"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 21V4"/><path d="m6.5 9.5 5.5-5.5 5.5 5.5"/></svg><span class="viewer-3d-compass-n">N</span></div></div><div id="viewer-3d-notice" class="viewer-3d-notice" role="status" aria-live="polite" hidden></div></div>
</section>
<div id="walk-drag-ghost" class="walk-drag-ghost" aria-hidden="true" hidden><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="4.6" r="2.1"/><path d="M12 8.2v5.2"/><path d="M12 13.4 8.8 19.8"/><path d="M12 13.4 15.2 19.8"/><path d="M8.4 10.2 12 9l3.6 1.2"/></svg></div>
<div class="float-title-anchor">
<div class="float-title">${projectTitle}${versionsToggleMarkup}${singleLevel ? "" : `<div id="level-pill" class="level-pills" role="tablist" aria-label="Levels">${levelButtons}</div>`}</div>
${versionsPopoverMarkup}
</div>
<div class="dock" role="toolbar" aria-label="Canvas controls">
<div id="view-mode" class="mode-group" role="group" aria-label="View mode">
<button id="view-2d" type="button" class="dock-btn mode-btn active" aria-pressed="true">2D</button>
<button id="view-3d" type="button" class="dock-btn mode-btn" aria-pressed="false">3D</button>
</div>
<div class="div"></div>
<div id="zoom-pill" class="zoom-group" role="group" aria-label="Zoom">
<button id="zoom-out" type="button" class="dock-btn" aria-label="Zoom out">−</button>
<span id="zoom-readout" class="zoom-val">100%</span>
<button id="zoom-in" type="button" class="dock-btn" aria-label="Zoom in">+</button>
<button id="zoom-reset" type="button" class="dock-btn">Reset</button>
<button id="orbit-quarter" type="button" class="dock-btn" aria-label="Rotate 90 degrees clockwise" title="Rotate 90 degrees clockwise" hidden>↻</button>
</div>
<div id="wall-modes" class="mode-group wall-modes" role="group" aria-label="Wall visibility" hidden>
<button id="walls-cutaway" type="button" class="dock-btn mode-btn active" aria-pressed="true">Cutaway</button>
<button id="walls-section" type="button" class="dock-btn mode-btn" aria-pressed="false">Section 120cm</button>
<button id="walls-full" type="button" class="dock-btn mode-btn" aria-pressed="false">Full</button>
</div>
<button id="walk-person" type="button" class="dock-btn walk-btn" aria-label="Walk through in first person" title="Drag onto the 3D floor to place, or click to walk" aria-pressed="false" hidden><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="4.6" r="2.1"/><path d="M12 8.2v5.2"/><path d="M12 13.4 8.8 19.8"/><path d="M12 13.4 15.2 19.8"/><path d="M8.4 10.2 12 9l3.6 1.2"/></svg></button>
<button id="toggle-openings" type="button" class="dock-btn openings-btn" aria-label="Close all doors and windows" title="Close all doors and windows" aria-pressed="false" hidden><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 21h18"/><path d="M5 21V4h7v17"/><path d="M9.6 12.4v1.2"/><rect x="15" y="6.5" width="5" height="8" rx="0.6"/><path d="M17.5 6.5v8"/></svg></button><button id="sun-toggle" type="button" class="dock-btn sun-btn" aria-label="Sun lighting" title="Sun lighting" aria-haspopup="dialog" aria-expanded="false" aria-controls="sun-popover" hidden><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg><span>Sun</span></button><button id="opening-style-toggle" type="button" class="dock-btn style-btn" aria-label="3D opening style" title="3D opening style" aria-haspopup="dialog" aria-expanded="false" aria-controls="opening-style-popover" hidden><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="4" width="17" height="16" rx="1.5"/><path d="M12 4v16"/><path d="M3.5 10h17"/></svg><span>Style</span></button>
<button id="legend-toggle" type="button" class="dock-btn legend-toggle" aria-haspopup="dialog" aria-expanded="false" aria-controls="legend-panel"${initialLegendCount > 0 ? "" : " hidden"}>Legend <span id="legend-count" class="count">${initialLegendCount}</span></button>
<div class="div"></div>
<button id="notes-toggle" type="button" class="dock-btn">Comments <span id="notes-count" class="count">0</span></button>
<div class="div"></div>
<button id="theme-toggle" type="button" class="dock-btn theme-toggle" aria-pressed="false" aria-label="Switch to dark theme" title="Switch to dark theme"><svg id="theme-icon-moon" class="theme-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg><svg id="theme-icon-sun" class="theme-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" hidden><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg></button>
</div>
<div id="gesture-hint" class="gesture-hint" role="note" hidden><span>Tap: item note · Drag: area note · Two fingers: pan &amp; zoom</span><button id="gesture-hint-dismiss" type="button" class="btn">Got it</button></div>
${sunPopoverMarkup}
${openingStylePopoverMarkup}
<div id="legend-panel" class="legend-panel" role="dialog" aria-labelledby="legend-title" hidden><div id="legend-head" class="legend-head"><strong id="legend-title">Legend</strong><span id="legend-panel-count" class="count legend-panel-count">${initialLegendCount}</span><button id="legend-close" type="button" class="legend-close" aria-label="Close legend">×</button></div><div id="legend-body" class="legend-body"></div></div>
<aside id="notes-drawer" class="inspector" aria-label="Comments">
<div id="notes-resize-handle" class="inspector-resize-handle" role="separator" aria-orientation="vertical" aria-label="Resize comments panel" aria-valuemin="280" aria-valuemax="760" aria-valuenow="348" tabindex="0" title="Drag to resize comments panel (double-click to reset)"></div>
<div id="notes-handle" class="sheet-handle" role="separator" aria-label="Drag comments sheet"><span></span></div>
<div class="ins-head"><h2>Comments</h2><button id="notes-width-toggle" type="button" class="btn-s ghost icon-btn inspector-width-toggle" aria-pressed="false" aria-label="Widen comments panel" title="Widen comments panel"><svg id="notes-width-icon-expand" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M11 17l-5-5 5-5"/><path d="M18 17l-5-5 5-5"/></svg><svg id="notes-width-icon-collapse" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" hidden><path d="M6 17l5-5-5-5"/><path d="M13 17l5-5-5-5"/></svg></button><button id="new-note" type="button" class="btn-s ghost icon-btn" aria-label="New comment" title="New comment"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 5v14"/><path d="M5 12h14"/></svg></button><span id="webhook-status" class="badge" role="status" aria-live="polite"></span><button id="notes-close" type="button" class="sheet-close" aria-label="Close comments">×</button></div>
<div id="error-banner" class="error-banner" role="alert" hidden><span id="error-message"></span><button id="error-dismiss" type="button" class="btn-s ghost" aria-label="Dismiss error">Dismiss</button></div>
<div id="delivery-status" class="delivery-status" role="status" aria-live="polite" hidden></div>
<div id="comment-area" class="comment-area">
<div id="comment-session" class="comment-session">
<div id="drawer-filters" class="tabs" role="tablist" aria-label="Filter notes"><button type="button" class="tab active" data-filter="active" role="tab" aria-selected="true">Active</button><button type="button" class="tab" data-filter="history" role="tab" aria-selected="false">History</button></div>
<div id="drawer-body" class="stream"></div>
</div>
<div id="watcher-status" class="badge" role="status">${input.served ? "Checking watcher…" : "Offline export"}</div>
${input.served ? watcherGate("reply") : offlineNoticeMarkup}
<div id="reply-composer" class="composer"><input id="reply-input" type="text" placeholder="Select a thread to reply…" aria-label="Reply" enterkeyhint="send" disabled><button id="reply-send" type="button" class="send" aria-label="Send reply" title="Send reply" disabled><svg class="send-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21.5 2.5 2.5 10l8 3 3 8 8-18.5Z"/><path d="m10.5 13 11-10.5"/></svg></button></div>
</div>
</aside>
<dialog id="image-lightbox" class="image-lightbox" aria-label="Image preview">
<button id="image-lightbox-close" class="image-lightbox-close" type="button" aria-label="Close image preview" autofocus>×</button>
<img id="image-lightbox-content" alt="">
</dialog>
${input.served ? '<div id="revert-dialog" class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="revert-dialog-title" hidden><div class="confirm-card"><strong id="revert-dialog-title">Revert version</strong><p id="revert-dialog-message"></p><div class="confirm-actions"><button id="revert-confirm" type="button" class="btn primary">Revert plan</button><button id="revert-cancel" type="button" class="btn">Cancel</button></div></div></div>' : ""}
<div id="note-popover" popover="manual" class="popover" aria-label="New note">
<div class="popover-body">
<div id="popover-head" class="popover-head"><strong id="popover-title"></strong><button id="popover-close" type="button" class="btn" aria-label="Close">x</button></div>
<div id="popover-composer" class="popover-composer">
<div id="area-composer" class="area-composer" hidden>
<div id="area-preview" class="area-preview">
<div id="area-preview-crop" class="area-preview-crop"></div>
<svg id="area-draw" class="area-draw" aria-label="Draw on area preview"></svg>
<span id="area-badge" class="area-badge"></span>
<button id="area-undo" type="button" class="area-undo" aria-label="Undo last stroke" disabled>Undo</button>
<div id="area-hint" class="area-hint">Draw on the preview to mark changes</div>
</div>
</div>
<div id="popover-chips" class="chips"></div>
<textarea id="popover-text" rows="3" aria-label="Note text"></textarea>
${input.served ? watcherGate("note") : ""}
<div id="popover-actions" class="row"><button id="popover-submit" type="button" class="btn primary">Add</button><button id="popover-cancel" type="button" class="btn">Cancel</button></div>
</div>
</div>
</div>
<script type="application/json" id="house-plan-state">${escapeJsonForScript(state)}</script>
${input.served ? watcherConnectDialogMarkup : ""}
<script>${viewerScriptFor(viewer3dBundleSource())}</script>
</body>
</html>
`;
};

export const renderHtmlToFile = async (
  input: RenderHtmlFileInput,
): Promise<RenderHtmlResult> => {
  const html = renderHtmlDocument(input);
  await guardedWriteFile(input.outPath, html, {
    protect: input.protectedInputs,
    overwrite: input.overwrite,
  });
  const includedLevels =
    input.levelName !== undefined
      ? [input.levelName]
      : input.plan.levels
          .toSorted(
            (left, right) =>
              left.order - right.order || left.id.localeCompare(right.id),
          )
          .map((level) => level.name);
  return {
    path: input.outPath,
    format: "html",
    levels: includedLevels,
    ...(input.levelName !== undefined ? { level: input.levelName } : {}),
    sidecar: input.sidecarPath,
    threads: input.sidecar.threads.length,
  };
};
