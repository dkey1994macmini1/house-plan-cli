import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "src/modules/viewer3d/browser-controller.ts");
const outfile = resolve(root, "assets/viewer-3d.bundle.js");
const forbiddenTokens = ["https://", "innerHTML", "</script>"];

const result = await build({
  absWorkingDir: root,
  entryPoints: [entry],
  bundle: true,
  format: "iife",
  globalName: "HousePlanViewer3d",
  platform: "browser",
  target: ["es2020"],
  minify: true,
  legalComments: "none",
  sourcemap: false,
  charset: "utf8",
  write: false,
  logLevel: "warning",
  banner: {
    js: "/*! house-plan 3D viewer bundle; includes three.js (MIT License, Copyright 2010-2025 three.js authors). */",
  },
});

const output = result.outputFiles?.[0];
if (!output)
  throw new Error("esbuild produced no output for the 3D viewer bundle.");
// Effect's internal Hash debug message embeds an issue-tracker URL; rewrite it
// locally so the offline bundle keeps zero external URLs while our own code
// remains subject to the forbidden-token check.
const source = output.text.replaceAll(
  "https://github.com/Effect-TS/effect/issues",
  "the Effect issue tracker",
);
const violations = forbiddenTokens.filter((token) => source.includes(token));
if (violations.length > 0) {
  throw new Error(
    `viewer-3d bundle hygiene failed: found forbidden tokens: ${violations.join(", ")}`,
  );
}
mkdirSync(dirname(outfile), { recursive: true });
writeFileSync(outfile, source, "utf8");
