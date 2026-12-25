import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import * as Either from "effect/Either";
import { ProjectRegistryDocument, projectViewFor } from "./domain.js";
import {
  type AddProjectInput,
  type ProjectChanges,
  type ProjectSlug,
  ProjectsError,
  type ProjectsResult,
  type ProjectView,
  type ProjectWatcherDraft,
  type RegistryListing,
  type RegistryProjectResult,
  type RegistryRemovalResult,
  type ResolvedProjectSource,
  unwrapProjects,
} from "./model.js";
import { loadRegistry, resolveRegistryPath, saveRegistry } from "./store.js";

export const loadRegistryOrEmpty = async (
  registryPath: string,
): Promise<ProjectRegistryDocument> => {
  try {
    const registry = await loadRegistry(registryPath);
    return unwrapProjects(ProjectRegistryDocument.fromRegistry(registry));
  } catch (cause) {
    if (cause instanceof ProjectsError && cause.type === "not_found")
      return ProjectRegistryDocument.empty();
    throw cause;
  }
};

const loadRegistryDocument = async (
  registryPath: string,
): Promise<ProjectRegistryDocument> => {
  const registry = await loadRegistry(registryPath);
  return unwrapProjects(ProjectRegistryDocument.fromRegistry(registry));
};

const assertPlanFile = async (planPath: string): Promise<void> => {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(planPath);
  } catch (cause) {
    const missing =
      typeof cause === "object" &&
      cause !== null &&
      (cause as { code?: string }).code === "ENOENT";
    throw new ProjectsError(
      "invalid_input",
      missing
        ? `Plan path '${planPath}' does not exist`
        : `Cannot access plan path '${planPath}': ${String(cause)}`,
      "Pass the path to an existing HousePlan JSON file.",
      cause,
    );
  }
  if (!info.isFile())
    throw new ProjectsError(
      "invalid_input",
      `Plan path '${planPath}' is not a file`,
      "Pass the path to an existing HousePlan JSON file.",
    );
};

const normalizeWatcherDraft = (
  watcher: ProjectWatcherDraft | undefined,
): ProjectWatcherDraft => ({
  ...(watcher?.registerPort !== undefined
    ? { registerPort: watcher.registerPort }
    : {}),
  ...(watcher?.cursorPath !== undefined
    ? { cursorPath: resolve(watcher.cursorPath) }
    : {}),
  ...(watcher?.webhook !== undefined ? { webhook: watcher.webhook } : {}),
});

const activeProjectOf = (
  registry: ProjectRegistryDocument,
): ProjectSlug | null => registry.activeProject ?? null;

export const addProjectOnDisk = async (
  registryPathInput: string | undefined,
  input: AddProjectInput,
): Promise<RegistryProjectResult> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryOrEmpty(registryPath);
  const draft: AddProjectInput = {
    slug: input.slug,
    name: input.name,
    planPath: resolve(input.planPath),
    ...(input.commentsPath !== undefined
      ? { commentsPath: resolve(input.commentsPath) }
      : {}),
    ...(input.versionsDir !== undefined
      ? { versionsDir: resolve(input.versionsDir) }
      : {}),
    agent: {
      label: input.agent.label,
      ...(input.agent.instructions !== undefined
        ? { instructions: input.agent.instructions }
        : {}),
    },
    watcher: normalizeWatcherDraft(input.watcher),
  };
  const added = unwrapProjects(registry.addProject(draft));
  await assertPlanFile(added.project.planPath);
  await saveRegistry(registryPath, added.registry.toRegistry());
  return {
    registryPath,
    activeProject: activeProjectOf(added.registry),
    project: projectViewFor(added.project),
  };
};

const listProjectsOnDisk = async (
  registryPathInput?: string,
): Promise<RegistryListing> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryDocument(registryPath);
  return {
    registryPath,
    activeProject: activeProjectOf(registry),
    projects: registry.projectViews(),
  };
};

export const projectListFieldNames = [
  "slug",
  "name",
  "planPath",
  "commentsPath",
  "versionsDir",
  "agent",
  "watcher",
  "paths",
] as const;

export type ProjectListField = (typeof projectListFieldNames)[number];

const isProjectListField = (value: string): value is ProjectListField =>
  (projectListFieldNames as readonly string[]).includes(value);

export const parseProjectListFields = (
  raw: string,
): ProjectsResult<readonly ProjectListField[]> => {
  const requested = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const unknown = requested.filter((value) => !isProjectListField(value));
  if (unknown.length > 0)
    return Either.left(
      new ProjectsError(
        "invalid_input",
        `Unknown project field '${unknown.join(", ")}'`,
        `Pass --fields with a comma-separated subset of: ${projectListFieldNames.join(", ")}.`,
      ),
    );
  return Either.right(requested.filter(isProjectListField));
};

export type ListProjectsOptions = Readonly<{
  limit?: number;
  fields?: readonly ProjectListField[];
}>;

export type ListedProjectView = ProjectView | Readonly<Record<string, unknown>>;

export type ProjectsListView = Readonly<{
  registryPath: string;
  activeProject: ProjectSlug | null;
  projects: readonly ListedProjectView[];
}>;

const assertValidProjectLimit = (limit: number | undefined): void => {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
    throw new ProjectsError(
      "invalid_input",
      "--limit must be a non-negative integer",
      "Pass --limit N where N is zero or greater.",
    );
};

const projectViewProjection = (
  view: ProjectView,
  fields: readonly ProjectListField[] | undefined,
): ListedProjectView => {
  if (fields === undefined) return view;
  const projected: Record<string, unknown> = {};
  for (const field of fields) projected[field] = view[field];
  return projected;
};

export const listProjectsView = async (
  registryPathInput: string | undefined,
  options: ListProjectsOptions = {},
): Promise<ProjectsListView> => {
  assertValidProjectLimit(options.limit);
  const listing = await listProjectsOnDisk(registryPathInput);
  const selected =
    options.limit === undefined
      ? listing.projects
      : listing.projects.slice(0, options.limit);
  return {
    registryPath: listing.registryPath,
    activeProject: listing.activeProject,
    projects: selected.map((view) =>
      projectViewProjection(view, options.fields),
    ),
  };
};

const registryProjectResult = (
  registryPath: string,
  registry: ProjectRegistryDocument,
  project: Parameters<typeof projectViewFor>[0],
): RegistryProjectResult => ({
  registryPath,
  activeProject: activeProjectOf(registry),
  project: projectViewFor(project),
});

export const showProjectOnDisk = async (
  registryPathInput: string | undefined,
  slug: string,
): Promise<RegistryProjectResult> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryDocument(registryPath);
  const project = unwrapProjects(registry.requireProject(slug));
  return registryProjectResult(registryPath, registry, project);
};

const normalizeChanges = (changes: ProjectChanges): ProjectChanges => ({
  ...(changes.name !== undefined ? { name: changes.name } : {}),
  ...(changes.planPath !== undefined
    ? { planPath: resolve(changes.planPath) }
    : {}),
  ...(changes.commentsPath !== undefined
    ? { commentsPath: resolve(changes.commentsPath) }
    : {}),
  ...(changes.versionsDir !== undefined
    ? { versionsDir: resolve(changes.versionsDir) }
    : {}),
  ...(changes.agentLabel !== undefined
    ? { agentLabel: changes.agentLabel }
    : {}),
  ...(changes.agentInstructions !== undefined
    ? { agentInstructions: changes.agentInstructions }
    : {}),
  ...(changes.registerPort !== undefined
    ? { registerPort: changes.registerPort }
    : {}),
  ...(changes.cursorPath !== undefined
    ? { cursorPath: resolve(changes.cursorPath) }
    : {}),
  ...(changes.webhook !== undefined ? { webhook: changes.webhook } : {}),
});

export const setProjectOnDisk = async (
  registryPathInput: string | undefined,
  slug: string,
  changes: ProjectChanges,
): Promise<RegistryProjectResult> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryDocument(registryPath);
  const normalized = normalizeChanges(changes);
  const updated = unwrapProjects(registry.updateProject(slug, normalized));
  if (normalized.planPath !== undefined)
    await assertPlanFile(updated.project.planPath);
  await saveRegistry(registryPath, updated.registry.toRegistry());
  return registryProjectResult(registryPath, updated.registry, updated.project);
};

export const useProjectOnDisk = async (
  registryPathInput: string | undefined,
  slug: string,
): Promise<RegistryProjectResult> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryDocument(registryPath);
  const used = unwrapProjects(registry.activateProject(slug));
  await saveRegistry(registryPath, used.registry.toRegistry());
  return registryProjectResult(registryPath, used.registry, used.project);
};

export const removeProjectOnDisk = async (
  registryPathInput: string | undefined,
  slug: string,
): Promise<RegistryRemovalResult> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryDocument(registryPath);
  const removed = unwrapProjects(registry.removeProject(slug));
  await saveRegistry(registryPath, removed.registry.toRegistry());
  return {
    registryPath,
    activeProject: activeProjectOf(removed.registry),
    removed: projectViewFor(removed.removed),
  };
};

export const resolveProjectPathSetOnDisk = async (
  registryPathInput: string | undefined,
  slug: string,
): Promise<ResolvedProjectSource> => {
  const registryPath = resolveRegistryPath(registryPathInput);
  const registry = await loadRegistryDocument(registryPath);
  const resolved = unwrapProjects(registry.resolveProject(slug));
  return {
    registryPath,
    project: resolved.project,
    paths: resolved.paths,
  };
};
