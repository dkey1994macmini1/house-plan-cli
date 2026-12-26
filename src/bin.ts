#!/usr/bin/env node
/**
 * Thin process entry point: enable Node's on-disk V8 compile cache before
 * loading the Effect CLI module graph, then delegate to the CLI program.
 */
import { enableCompileCache } from "node:module";

try {
  enableCompileCache();
} catch {
  // Cache is an optional startup optimization; run without it on failure.
}

await import("./cli.js");
