import { viewerShellScript } from "./client-2d-shell.js";
import { viewer3dScript } from "./client-3d.js";
import { viewerDrawerScript } from "./client-drawer.js";
import { viewerInitScript } from "./client-init.js";
import { viewerLegendScript } from "./client-legend.js";
import { viewerPlanInteractionScript } from "./client-plan-interaction.js";
import { viewerPopoverScript } from "./client-popover.js";
import { viewerPlanRefreshScript } from "./client-refresh.js";
import { viewerThreadScript } from "./client-thread.js";
import { viewerVersionsScript } from "./client-versions.js";
import { viewerWatcherScript } from "./client-watcher.js";
import { perfectFreehandBrowserSource } from "./perfect-freehand.js";

export const viewerScriptFor = (bundleSource: string): string =>
  [
    perfectFreehandBrowserSource(),
    viewerShellScript,
    viewerPlanInteractionScript,
    viewerWatcherScript,
    viewerPopoverScript,
    viewerThreadScript,
    viewerVersionsScript,
    viewerDrawerScript,
    viewer3dScript(bundleSource),
    viewerLegendScript,
    viewerPlanRefreshScript,
    viewerInitScript,
  ].join("\n");
