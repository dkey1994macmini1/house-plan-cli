import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Path of the locally bundled browser 3D runtime, relative to the package root. */
const viewer3dBundleRelativePath = "assets/viewer-3d.bundle.js";

/** This module always lives three directories below the package root (src or dist). */
export const viewer3dBundleSource = (): string => {
  const packageRoot = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
  );
  const bundlePath = join(packageRoot, viewer3dBundleRelativePath);
  if (existsSync(bundlePath)) return readFileSync(bundlePath, "utf8");
  throw new Error(
    `The local 3D viewer bundle is missing (${viewer3dBundleRelativePath}); run pnpm build to generate it.`,
  );
};
