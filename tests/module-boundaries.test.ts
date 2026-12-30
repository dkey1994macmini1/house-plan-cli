import { readdir, readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const srcRoot = resolve(repoRoot, "src");
const modulesRoot = resolve(srcRoot, "modules");

type ImportReference = Readonly<{
  file: string;
  line: number;
  specifier: string;
}>;

type BoundaryViolation = ImportReference &
  Readonly<{
    reason: string;
  }>;

type ImportScan = Readonly<{
  references: readonly ImportReference[];
  violations: readonly BoundaryViolation[];
}>;

type BoundaryAnalysis = Readonly<{
  violations: readonly BoundaryViolation[];
  cycles: readonly (readonly string[])[];
}>;

const relativeFromRepo = (path: string): string =>
  relative(repoRoot, path).split(sep).join("/");

const collectSourceFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(path)));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(path);
    }
  }
  return files.sort();
};

const lineOf = (sourceFile: ts.SourceFile, node: ts.Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const importReferencesOf = (
  sourceFile: ts.SourceFile,
  file: string,
): ImportScan => {
  const references: ImportReference[] = [];
  const violations: BoundaryViolation[] = [];
  const record = (node: ts.Node | undefined): void => {
    if (node === undefined || !ts.isStringLiteralLike(node)) return;
    references.push({
      file,
      line: lineOf(sourceFile, node),
      specifier: node.text,
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      record(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteralLike(argument)) {
        record(argument);
      } else {
        violations.push({
          file,
          line: lineOf(sourceFile, node),
          specifier: argument?.getText(sourceFile) ?? "(missing argument)",
          reason: "dynamic import must use a string-literal specifier",
        });
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      record(node.argument.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { references, violations };
};

const moduleNameOf = (absolutePath: string): string | undefined => {
  const pathFromModules = relative(modulesRoot, absolutePath);
  if (
    pathFromModules.length === 0 ||
    pathFromModules.startsWith("..") ||
    pathFromModules.includes(`..${sep}`)
  ) {
    return undefined;
  }
  return pathFromModules.split(sep)[0];
};

const isModuleEntryPoint = (absolutePath: string): boolean => {
  const parts = relative(modulesRoot, absolutePath).split(sep);
  return parts.length === 2 && parts[1] === "index.js";
};

const isOutsideModulesAndShared = (absolutePath: string): boolean => {
  const pathFromSrc = relative(srcRoot, absolutePath);
  if (
    pathFromSrc.length === 0 ||
    pathFromSrc.startsWith("..") ||
    pathFromSrc.includes(`..${sep}`)
  ) {
    return false;
  }
  const [topLevel] = pathFromSrc.split(sep);
  return topLevel !== "modules" && topLevel !== "shared";
};

const recordEdges = (
  references: readonly ImportReference[],
  fileModules: ReadonlyMap<string, string>,
  graph: Map<string, Set<string>>,
  violations: BoundaryViolation[],
): void => {
  for (const reference of references) {
    if (!reference.specifier.startsWith(".")) continue;
    const sourcePath = resolve(repoRoot, reference.file);
    const targetPath = resolve(dirname(sourcePath), reference.specifier);
    const sourceModule = fileModules.get(sourcePath);
    const targetModule = moduleNameOf(targetPath);
    if (targetModule === undefined) {
      if (sourceModule !== undefined && isOutsideModulesAndShared(targetPath)) {
        violations.push({
          ...reference,
          reason: "module code may import only src/modules and src/shared",
        });
      }
      continue;
    }
    if (sourceModule === targetModule) continue;
    if (sourceModule !== undefined) {
      const edges = graph.get(sourceModule) ?? new Set<string>();
      edges.add(targetModule);
      graph.set(sourceModule, edges);
    }
    if (!isModuleEntryPoint(targetPath)) {
      violations.push({
        ...reference,
        reason: `cross-module import must target "${targetModule}/index.js"`,
      });
    }
  }
};

const findSimpleCycles = (
  graph: ReadonlyMap<string, ReadonlySet<string>>,
): string[][] => {
  const modules = [...graph.keys()].sort();
  const cycles = new Map<string, string[]>();
  const visit = (start: string, current: string, path: string[]): void => {
    for (const next of [...(graph.get(current) ?? [])].sort()) {
      if (next === start) {
        const cycle = [...path, start];
        const canonical = canonicalCycle(cycle);
        cycles.set(canonical.join(" -> "), canonical);
      } else if (!path.includes(next) && next > start) {
        visit(start, next, [...path, next]);
      }
    }
  };
  for (const start of modules) visit(start, start, [start]);
  return [...cycles.values()].sort((left, right) =>
    left.join(" -> ").localeCompare(right.join(" -> ")),
  );
};

const canonicalCycle = (cycle: readonly string[]): string[] => {
  const nodes = cycle.slice(0, -1);
  const rotations = nodes.map((_, index) => [
    ...nodes.slice(index),
    ...nodes.slice(0, index),
  ]);
  const smallest = rotations.reduce((best, candidate) =>
    candidate.join(" -> ") < best.join(" -> ") ? candidate : best,
  );
  return [...smallest, smallest[0] ?? ""];
};

const analyzeBoundaries = async (): Promise<BoundaryAnalysis> => {
  const files = await collectSourceFiles(srcRoot);
  const fileModules = new Map<string, string>();
  for (const file of files) {
    const moduleName = moduleNameOf(file);
    if (moduleName !== undefined) fileModules.set(file, moduleName);
  }
  const graph = new Map<string, Set<string>>();
  const violations: BoundaryViolation[] = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const scan = importReferencesOf(sourceFile, relativeFromRepo(file));
    violations.push(...scan.violations);
    recordEdges(scan.references, fileModules, graph, violations);
  }
  return { violations, cycles: findSimpleCycles(graph) };
};

let analysisPromise: Promise<BoundaryAnalysis> | undefined;
const analysis = (): Promise<BoundaryAnalysis> =>
  (analysisPromise ??= analyzeBoundaries());

describe("module import boundaries", () => {
  it("routes every cross-module import through the target module index.ts", async () => {
    const { violations } = await analysis();
    expect(
      violations.map(
        (violation) =>
          `${violation.file}:${violation.line} imports "${violation.specifier}" — ${violation.reason}`,
      ),
    ).toEqual([]);
  });

  it("keeps the src/modules dependency graph acyclic", async () => {
    const { cycles } = await analysis();
    expect(cycles.map((cycle) => cycle.join(" -> "))).toEqual([]);
  });
});
