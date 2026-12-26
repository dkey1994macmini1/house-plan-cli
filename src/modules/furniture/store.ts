import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as Either from "effect/Either";
import { FurnitureCatalog, FurnitureError } from "./domain.js";

const defaultCatalogPath = () =>
  join(homedir(), ".local", "share", "house-plan", "furniture.json");

const hasCode = (cause: unknown, code: string): boolean =>
  cause instanceof Error && "code" in cause && cause.code === code;

const unwrap = <A>(result: Either.Either<A, FurnitureError>): A => {
  if (Either.isLeft(result)) throw result.left;
  return result.right;
};

export const loadFurnitureCatalog = async (
  path = defaultCatalogPath(),
): Promise<FurnitureCatalog> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (cause) {
    if (hasCode(cause, "ENOENT"))
      return unwrap(FurnitureCatalog.decode({ schemaVersion: 1, presets: [] }));
    throw new FurnitureError({
      type: "invalid_input",
      message: `Cannot read furniture catalog '${path}'`,
      hint: "Check the catalog path and filesystem permissions.",
      cause,
    });
  }

  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (cause) {
    throw new FurnitureError({
      type: "invalid_input",
      message: `Furniture catalog '${path}' is not valid JSON`,
      hint: "Correct the catalog JSON and retry.",
      cause,
    });
  }
  return unwrap(FurnitureCatalog.decode(input));
};

const writeCatalog = async (
  target: string,
  catalog: FurnitureCatalog,
): Promise<void> => {
  const temporaryDirectory = await mkdtemp(
    join(dirname(target), ".furniture-"),
  );
  try {
    const temporaryFile = join(temporaryDirectory, "catalog.json");
    await writeFile(
      temporaryFile,
      `${JSON.stringify(catalog.toDocument(), null, 2)}\n`,
    );
    await rename(temporaryFile, target);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
};

const canonicalTarget = async (target: string): Promise<string> => {
  try {
    return await realpath(target);
  } catch (cause) {
    if (!hasCode(cause, "ENOENT")) throw cause;
    return join(await realpath(dirname(target)), basename(target));
  }
};

const acquireCatalogLock = async (lock: string) => {
  try {
    await mkdir(lock);
  } catch (cause) {
    if (!hasCode(cause, "EEXIST")) throw cause;
    throw new FurnitureError({
      type: "revision_conflict",
      message: `Furniture catalog is locked at '${lock}'`,
      hint: "Retry after the other catalog writer finishes. If it was interrupted, remove its leftover lock directory after confirming no writer is active.",
      cause,
    });
  }
};

export const updateFurnitureCatalog = async (
  path: string | undefined,
  update: (
    catalog: FurnitureCatalog,
  ) => Either.Either<FurnitureCatalog, FurnitureError>,
): Promise<FurnitureCatalog> => {
  const requested = resolve(path ?? defaultCatalogPath());
  try {
    await mkdir(dirname(requested), { recursive: true });
    const target = await canonicalTarget(requested);
    const lock = `${target}.lock`;
    await acquireCatalogLock(lock);
    try {
      const current = await loadFurnitureCatalog(target);
      const updated = unwrap(update(current));
      await writeCatalog(target, updated);
      return updated;
    } finally {
      await rmdir(lock);
    }
  } catch (cause) {
    if (cause instanceof FurnitureError) throw cause;
    throw new FurnitureError({
      type: "internal",
      message: `Cannot update furniture catalog '${requested}': ${String(cause)}`,
      hint: "Check filesystem permissions and free space, then inspect the catalog before retrying.",
      cause,
    });
  }
};
