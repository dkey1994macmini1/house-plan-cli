import { resolve } from "node:path";
import * as Either from "effect/Either";
import type { WebhookConfig } from "../comments/model.js";
import { commentsPathsFor } from "../comments/store.js";
import { validateWebhookUrl } from "../comments/webhook.js";
import {
  type AddProjectInput,
  type ProjectChanges,
  type ProjectIdentity,
  type ProjectPathSet,
  type ProjectsResult,
  type ProjectView,
  projectsFailure,
  projectsSuccess,
} from "./model.js";
import {
  decodeProjectEntry,
  decodeProjectRegistry,
  type ProjectEntry,
  type ProjectRegistry,
  type ProjectSlug,
} from "./schema.js";

const registrySchemaHint =
  "Fix the registry JSON: schemaVersion 1 with projects[] entries containing a URL-safe slug, non-empty name, absolute planPath, agent.label and watcher settings.";

/** Resolved locations of one project plan, sidecar, assets and version snapshots. */
export class ProjectPaths {
  private constructor(private readonly pathSet: ProjectPathSet) {}

  static fromPlan(planPath: string, commentsPath?: string): ProjectPaths {
    const paths = commentsPathsFor(planPath, commentsPath);
    return new ProjectPaths({
      planPath: paths.planPath,
      sidecarPath: paths.sidecarPath,
      assetsDir: paths.assetsDir,
      versionsDir: `${paths.planPath}.versions`,
    });
  }

  static forEntry(entry: ProjectEntry): ProjectPaths {
    const base = ProjectPaths.fromPlan(entry.planPath, entry.commentsPath);
    if (entry.versionsDir === undefined) return base;
    return new ProjectPaths({
      ...base.pathSet,
      versionsDir: resolve(entry.versionsDir),
    });
  }

  toPathSet(): ProjectPathSet {
    return this.pathSet;
  }
}

export const planPathSet = (
  planPath: string,
  commentsPath?: string,
): ProjectPathSet => ProjectPaths.fromPlan(planPath, commentsPath).toPathSet();

export const projectPathSetFor = (entry: ProjectEntry): ProjectPathSet =>
  ProjectPaths.forEntry(entry).toPathSet();

export const projectViewFor = (entry: ProjectEntry): ProjectView => ({
  ...entry,
  paths: projectPathSetFor(entry),
});

export const projectIdentityFor = (entry: ProjectEntry): ProjectIdentity => ({
  slug: entry.slug,
  name: entry.name,
  agentLabel: entry.agent.label,
  ...(entry.agent.instructions !== undefined
    ? { agentInstructions: entry.agent.instructions }
    : {}),
});

/**
 * Validated project registry document owning registry invariants: unique
 * slugs, unique resolved plan paths, active-project membership and path-set
 * derivation for each registered project.
 */
export class ProjectRegistryDocument {
  private constructor(
    private readonly projectEntries: readonly ProjectEntry[],
    readonly activeProject: ProjectSlug | undefined,
  ) {}

  static empty(): ProjectRegistryDocument {
    return new ProjectRegistryDocument([], undefined);
  }

  static decode(input: unknown): ProjectsResult<ProjectRegistryDocument> {
    const decoded = decodeProjectRegistry(input);
    if (Either.isLeft(decoded))
      return projectsFailure(
        "invalid_input",
        `Project registry does not match schemaVersion 1: ${String(decoded.left)}`,
        registrySchemaHint,
        decoded.left,
      );
    return ProjectRegistryDocument.fromRegistry(decoded.right);
  }

  static fromRegistry(
    registry: ProjectRegistry,
  ): ProjectsResult<ProjectRegistryDocument> {
    const slugs = new Set<string>();
    const planOwners = new Map<string, string>();
    const projects: ProjectEntry[] = [];
    for (const entry of registry.projects) {
      const validated = ProjectRegistryDocument.validatedEntry(entry);
      if (Either.isLeft(validated)) return Either.left(validated.left);
      const project = validated.right;
      if (slugs.has(project.slug))
        return ProjectRegistryDocument.duplicateSlugFailure(project.slug);
      slugs.add(project.slug);
      const planKey = resolve(project.planPath);
      const existingSlug = planOwners.get(planKey);
      if (existingSlug !== undefined)
        return ProjectRegistryDocument.duplicatePlanFailure(
          planKey,
          existingSlug,
        );
      planOwners.set(planKey, project.slug);
      projects.push(project);
    }
    if (
      registry.activeProject !== undefined &&
      !slugs.has(registry.activeProject)
    )
      return projectsFailure(
        "invalid_input",
        `activeProject '${registry.activeProject}' is not a registered project`,
        "Run `house-plan projects use --slug SLUG` or fix activeProject in the registry file.",
      );
    return projectsSuccess(
      new ProjectRegistryDocument(projects, registry.activeProject),
    );
  }

  get projects(): readonly ProjectEntry[] {
    return this.projectEntries;
  }

  toRegistry(): ProjectRegistry {
    return {
      schemaVersion: 1,
      ...(this.activeProject !== undefined
        ? { activeProject: this.activeProject }
        : {}),
      projects: [...this.projectEntries],
    };
  }

  projectViews(): readonly ProjectView[] {
    return this.projectEntries.map(projectViewFor);
  }

  findProject(slug: string): ProjectEntry | undefined {
    return this.projectEntries.find((project) => project.slug === slug);
  }

  requireProject(slug: string): ProjectsResult<ProjectEntry> {
    const project = this.findProject(slug);
    if (project === undefined)
      return ProjectRegistryDocument.notFoundFailure(slug);
    return projectsSuccess(project);
  }

  pathSetFor(entry: ProjectEntry): ProjectPathSet {
    return projectPathSetFor(entry);
  }

  resolveProject(
    slug: string,
  ): ProjectsResult<
    Readonly<{ project: ProjectEntry; paths: ProjectPathSet }>
  > {
    const project = this.findProject(slug);
    if (project === undefined)
      return ProjectRegistryDocument.notFoundFailure(slug);
    return projectsSuccess({ project, paths: this.pathSetFor(project) });
  }

  addProject(input: AddProjectInput): ProjectsResult<
    Readonly<{
      registry: ProjectRegistryDocument;
      project: ProjectEntry;
    }>
  > {
    const validated = ProjectRegistryDocument.validatedEntry(
      ProjectRegistryDocument.entryCandidateFromInput(input),
    );
    if (Either.isLeft(validated)) return Either.left(validated.left);
    const project = validated.right;
    if (this.findProject(project.slug) !== undefined)
      return ProjectRegistryDocument.duplicateSlugFailure(project.slug);
    const planKey = resolve(project.planPath);
    const duplicate = this.projectEntries.find(
      (existing) => resolve(existing.planPath) === planKey,
    );
    if (duplicate !== undefined)
      return ProjectRegistryDocument.duplicatePlanFailure(
        planKey,
        duplicate.slug,
      );
    const registry = new ProjectRegistryDocument(
      [...this.projectEntries, project],
      this.activeProject,
    );
    return projectsSuccess({ registry, project });
  }

  updateProject(
    slug: string,
    changes: ProjectChanges,
  ): ProjectsResult<
    Readonly<{
      registry: ProjectRegistryDocument;
      project: ProjectEntry;
    }>
  > {
    const index = this.projectEntries.findIndex(
      (project) => project.slug === slug,
    );
    if (index < 0) return ProjectRegistryDocument.notFoundFailure(slug);
    if (!ProjectRegistryDocument.hasChanges(changes))
      return projectsFailure(
        "invalid_input",
        "No project changes were provided",
        "Pass at least one field to update, such as --name, --plan, --agent-label or --webhook-url.",
      );
    const existing = this.projectEntries[index];
    if (existing === undefined)
      return ProjectRegistryDocument.notFoundFailure(slug);
    const validated = ProjectRegistryDocument.validatedEntry(
      ProjectRegistryDocument.updatedEntryCandidate(existing, changes),
    );
    if (Either.isLeft(validated)) return Either.left(validated.left);
    const project = validated.right;
    const planKey = resolve(project.planPath);
    const duplicate = this.projectEntries.find(
      (candidate, candidateIndex) =>
        candidateIndex !== index && resolve(candidate.planPath) === planKey,
    );
    if (duplicate !== undefined)
      return ProjectRegistryDocument.duplicatePlanFailure(
        planKey,
        duplicate.slug,
      );
    const projects = this.projectEntries.map((candidate, candidateIndex) =>
      candidateIndex === index ? project : candidate,
    );
    const registry = new ProjectRegistryDocument(projects, this.activeProject);
    return projectsSuccess({ registry, project });
  }

  removeProject(slug: string): ProjectsResult<
    Readonly<{
      registry: ProjectRegistryDocument;
      removed: ProjectEntry;
    }>
  > {
    const removed = this.findProject(slug);
    if (removed === undefined)
      return ProjectRegistryDocument.notFoundFailure(slug);
    const projects = this.projectEntries.filter(
      (project) => project.slug !== slug,
    );
    const activeProject =
      this.activeProject === slug ? undefined : this.activeProject;
    return projectsSuccess({
      registry: new ProjectRegistryDocument(projects, activeProject),
      removed,
    });
  }

  activateProject(slug: string): ProjectsResult<
    Readonly<{
      registry: ProjectRegistryDocument;
      project: ProjectEntry;
    }>
  > {
    const validated = this.requireProject(slug);
    if (Either.isLeft(validated)) return Either.left(validated.left);
    const project = validated.right;
    return projectsSuccess({
      registry: new ProjectRegistryDocument(this.projectEntries, project.slug),
      project,
    });
  }

  private static validatedEntry(
    candidate: unknown,
  ): ProjectsResult<ProjectEntry> {
    const decoded = decodeProjectEntry(candidate);
    if (Either.isLeft(decoded))
      return projectsFailure(
        "invalid_input",
        `Project entry does not match the registry schema: ${String(decoded.left)}`,
        registrySchemaHint,
        decoded.left,
      );
    const entry = decoded.right;
    return ProjectRegistryDocument.withValidatedWebhook(entry);
  }

  private static withValidatedWebhook(
    entry: ProjectEntry,
  ): ProjectsResult<ProjectEntry> {
    const webhook = entry.watcher.webhook;
    if (webhook === undefined) return projectsSuccess(entry);
    const validated: ProjectsResult<WebhookConfig> =
      ProjectRegistryDocument.validatedWebhook(webhook);
    if (Either.isLeft(validated)) return Either.left(validated.left);
    return projectsSuccess({
      ...entry,
      watcher: {
        ...entry.watcher,
        webhook: validated.right,
      },
    });
  }

  private static validatedWebhook(raw: {
    readonly url: string;
    readonly allowRemote: boolean;
  }): ProjectsResult<WebhookConfig> {
    const validated = validateWebhookUrl(raw.url, raw.allowRemote);
    if (Either.isLeft(validated))
      return projectsFailure(
        "invalid_input",
        validated.left.message,
        validated.left.hint,
        validated.left,
      );
    return projectsSuccess(validated.right);
  }

  private static entryCandidateFromInput(input: AddProjectInput) {
    return {
      slug: input.slug,
      name: input.name,
      planPath: input.planPath,
      ...(input.commentsPath !== undefined
        ? { commentsPath: input.commentsPath }
        : {}),
      ...(input.versionsDir !== undefined
        ? { versionsDir: input.versionsDir }
        : {}),
      agent: {
        label: input.agent.label,
        ...(input.agent.instructions !== undefined
          ? { instructions: input.agent.instructions }
          : {}),
      },
      watcher: {
        ...(input.watcher?.registerPort !== undefined
          ? { registerPort: input.watcher.registerPort }
          : {}),
        ...(input.watcher?.cursorPath !== undefined
          ? { cursorPath: input.watcher.cursorPath }
          : {}),
        ...(input.watcher?.webhook !== undefined
          ? { webhook: input.watcher.webhook }
          : {}),
      },
    };
  }

  private static updatedEntryCandidate(
    existing: ProjectEntry,
    changes: ProjectChanges,
  ) {
    const commentsPath = changes.commentsPath ?? existing.commentsPath;
    const versionsDir = changes.versionsDir ?? existing.versionsDir;
    const instructions =
      changes.agentInstructions ?? existing.agent.instructions;
    const registerPort = changes.registerPort ?? existing.watcher.registerPort;
    const cursorPath = changes.cursorPath ?? existing.watcher.cursorPath;
    const webhook = changes.webhook ?? existing.watcher.webhook;
    return {
      slug: existing.slug,
      name: changes.name ?? existing.name,
      planPath: changes.planPath ?? existing.planPath,
      ...(commentsPath !== undefined ? { commentsPath } : {}),
      ...(versionsDir !== undefined ? { versionsDir } : {}),
      agent: {
        label: changes.agentLabel ?? existing.agent.label,
        ...(instructions !== undefined ? { instructions } : {}),
      },
      watcher: {
        ...(registerPort !== undefined ? { registerPort } : {}),
        ...(cursorPath !== undefined ? { cursorPath } : {}),
        ...(webhook !== undefined ? { webhook } : {}),
      },
    };
  }

  private static hasChanges(changes: ProjectChanges): boolean {
    return Object.values(changes).some((value) => value !== undefined);
  }

  private static duplicatePlanFailure(
    planPath: string,
    slug: string,
  ): ProjectsResult<never> {
    return projectsFailure(
      "invalid_input",
      `Plan path '${resolve(planPath)}' is already registered by project '${slug}'`,
      "Register each plan file once; edit or remove the existing project instead.",
    );
  }

  private static duplicateSlugFailure(slug: string): ProjectsResult<never> {
    return projectsFailure(
      "invalid_input",
      `Project slug '${slug}' already exists`,
      "Choose a unique URL-safe slug or edit the existing project with `house-plan projects set`.",
    );
  }

  private static notFoundFailure(slug: string): ProjectsResult<never> {
    return projectsFailure(
      "not_found",
      `Unknown project '${slug}'`,
      "Run `house-plan projects list` to inspect registered project slugs.",
    );
  }
}
