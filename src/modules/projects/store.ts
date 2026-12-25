import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as Either from "effect/Either";
import { ProjectRegistryDocument } from "./domain.js";
import { ProjectsError } from "./model.js";
import type { ProjectRegistry } from "./schema.js";

export const defaultRegistryPath = (): string =>
  join(homedir(), ".local", "share", "house-plan", "registry.json");

export const resolveRegistryPath = (registryPath?: string): string =>
  resolve(registryPath ?? defaultRegistryPath());

const isMissingFile = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  (cause as { code?: string }).code === "ENOENT";

export const loadRegistry = async (
  registryPath: string,
): Promise<ProjectRegistry> => {
  const target = resolveRegistryPath(registryPath);
  let text: string;
  try {
    text = await readFile(target, "utf8");
  } catch (cause) {
    if (isMissingFile(cause))
      throw new ProjectsError(
        "not_found",
        `Project registry '${target}' does not exist`,
        "Add a project with `house-plan projects add --registry FILE --slug SLUG --name NAME --plan FILE`, or pass an existing --registry path.",
        cause,
      );
    throw new ProjectsError(
      "invalid_input",
      `Cannot read project registry '${target}': ${String(cause)}`,
      "Check the registry path and filesystem permissions.",
      cause,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new ProjectsError(
      "invalid_input",
      `Project registry '${target}' is not valid JSON`,
      "Fix the registry JSON syntax or recreate the registry with `house-plan projects add`.",
      cause,
    );
  }
  const decoded = ProjectRegistryDocument.decode(parsed);
  if (Either.isLeft(decoded)) throw decoded.left;
  return decoded.right.toRegistry();
};

export const saveRegistry = async (
  registryPath: string,
  registry: ProjectRegistry,
): Promise<void> => {
  const target = resolveRegistryPath(registryPath);
  try {
    await mkdir(dirname(target), { recursive: true });
    const temporarySibling = `${target}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(
      temporarySibling,
      `${JSON.stringify(registry, null, 2)}\n`,
      "utf8",
    );
    try {
      await rename(temporarySibling, target);
    } catch (cause) {
      await unlink(temporarySibling).catch(() => undefined);
      throw cause;
    }
  } catch (cause) {
    throw new ProjectsError(
      "internal",
      `Cannot write project registry '${target}': ${String(cause)}`,
      "Check filesystem permissions and free space, then retry.",
      cause,
    );
  }
};
