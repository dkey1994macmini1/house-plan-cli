import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import * as Either from "effect/Either";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectRegistryDocument } from "../src/modules/projects/domain.js";
import {
  addProjectOnDisk,
  defaultRegistryPath,
  listProjectsView,
  loadRegistry,
  ProjectsError,
  planPathSet,
  projectPathSetFor,
  removeProjectOnDisk,
  resolveProjectPathSetOnDisk,
  setProjectOnDisk,
  showProjectOnDisk,
  useProjectOnDisk,
} from "../src/modules/projects/index.js";

const tempDirectories: string[] = [];

const makeTempDirectory = async (prefix: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  tempDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const expectOk = <T, E extends Readonly<{ message: string }>>(
  result: Either.Either<T, E>,
): T => {
  if (Either.isLeft(result)) throw new Error(result.left.message);
  return result.right;
};

const expectFailure = <
  T,
  E extends Readonly<{ type: string; message: string }>,
>(
  result: Either.Either<T, E>,
  type: string,
): E => {
  expect(Either.isLeft(result)).toBe(true);
  if (Either.isRight(result)) throw new Error("Expected failure");
  expect(result.left.type).toBe(type);
  return result.left;
};

const makePlanFile = async (
  directory: string,
  filename: string,
): Promise<string> => {
  const path = join(directory, filename);
  await writeFile(path, "{}\n", "utf8");
  return path;
};

describe("projects path sets", () => {
  it("derives one resolved project path set from a registry entry and legacy plan paths", async () => {
    const directory = await makeTempDirectory("house-plan-project-paths-");
    const planPath = join(directory, "plan.houseplan.json");
    const added = expectOk(
      ProjectRegistryDocument.empty().addProject({
        slug: "dom",
        name: "Dom",
        planPath,
        agent: { label: "Claude" },
      }),
    );
    const defaults = projectPathSetFor(added.project);
    expect(defaults).toEqual({
      planPath,
      sidecarPath: `${planPath}.comments.json`,
      assetsDir: `${planPath}.comments-assets`,
      versionsDir: `${planPath}.versions`,
    });
    expect(defaults.versionsDir).toBe(`${planPath}.versions`);

    const customComments = join(directory, "custom.comments.json");
    const customVersions = join(directory, "snapshots");
    const custom = expectOk(
      ProjectRegistryDocument.empty().addProject({
        slug: "cabin",
        name: "Cabin",
        planPath,
        commentsPath: customComments,
        versionsDir: customVersions,
        agent: { label: "Codex", instructions: "Keep it simple" },
      }),
    );
    expect(projectPathSetFor(custom.project)).toEqual({
      planPath,
      sidecarPath: customComments,
      assetsDir: join(directory, "custom.comments-assets"),
      versionsDir: customVersions,
    });

    expect(planPathSet(planPath)).toEqual(defaults);
    expect(
      planPathSet(planPath, join(directory, "legacy.comments.json")),
    ).toEqual({
      planPath,
      sidecarPath: join(directory, "legacy.comments.json"),
      assetsDir: join(directory, "legacy.comments-assets"),
      versionsDir: `${planPath}.versions`,
    });
    expect(defaultRegistryPath()).toBe(
      join(homedir(), ".local", "share", "house-plan", "registry.json"),
    );
  });
});

describe("projects registry operations", () => {
  it("adds, lists, shows, sets, activates and removes projects through atomic registry writes", async () => {
    const directory = await makeTempDirectory("house-plan-projects-store-");
    const registryPath = join(directory, "data", "registry.json");
    const domPlan = await makePlanFile(directory, "dom.houseplan.json");
    const cabinPlan = await makePlanFile(directory, "cabin.houseplan.json");
    const cursorPath = join(directory, "agent", "cursor");

    const added = await addProjectOnDisk(registryPath, {
      slug: "dom",
      name: "Dom",
      planPath: domPlan,
      agent: { label: "Claude", instructions: "Widen doors carefully" },
      watcher: {
        registerPort: 7331,
        cursorPath,
        webhook: { url: "http://127.0.0.1:8787/hook", allowRemote: false },
      },
    });
    expect(added.registryPath).toBe(registryPath);
    expect(added.activeProject).toBeNull();
    expect(added.project).toMatchObject({
      slug: "dom",
      name: "Dom",
      planPath: domPlan,
      agent: { label: "Claude", instructions: "Widen doors carefully" },
      watcher: {
        registerPort: 7331,
        cursorPath,
        webhook: {
          url: "http://127.0.0.1:8787/hook",
          allowRemote: false,
        },
      },
      paths: {
        planPath: domPlan,
        sidecarPath: `${domPlan}.comments.json`,
        assetsDir: `${domPlan}.comments-assets`,
        versionsDir: `${domPlan}.versions`,
      },
    });

    const raw = JSON.parse(await readFile(registryPath, "utf8")) as {
      schemaVersion: number;
      activeProject?: string;
      projects: Array<{ slug: string }>;
    };
    expect(raw.schemaVersion).toBe(1);
    expect(raw.activeProject).toBeUndefined();
    expect(raw.projects.map((project) => project.slug)).toEqual(["dom"]);
    expect(
      (await readdir(join(directory, "data"))).filter((name) =>
        name.endsWith(".tmp"),
      ),
    ).toEqual([]);

    await addProjectOnDisk(registryPath, {
      slug: "cabin",
      name: "Cabin",
      planPath: relative(process.cwd(), cabinPlan),
      agent: { label: "Codex" },
    });
    const listed = await listProjectsView(registryPath);
    expect(listed.registryPath).toBe(registryPath);
    expect(listed.activeProject).toBeNull();
    expect(listed.projects).toHaveLength(2);
    expect(listed.projects).toMatchObject([
      { slug: "dom", agent: { label: "Claude" } },
      {
        slug: "cabin",
        planPath: cabinPlan,
        paths: { versionsDir: `${cabinPlan}.versions` },
      },
    ]);

    const used = await useProjectOnDisk(registryPath, "cabin");
    expect(used.activeProject).toBe("cabin");
    expect(used.project.slug).toBe("cabin");
    const shown = await showProjectOnDisk(registryPath, "cabin");
    expect(shown.activeProject).toBe("cabin");
    expect(shown.project.slug).toBe("cabin");

    const newCursor = join(directory, "agent", "cursor-2");
    const updated = await setProjectOnDisk(registryPath, "dom", {
      name: "Dom v2",
      agentLabel: "Codex",
      agentInstructions: "New instructions",
      registerPort: 7332,
      cursorPath: newCursor,
      webhook: { url: "http://localhost:9000/hook", allowRemote: false },
    });
    expect(updated.project).toMatchObject({
      slug: "dom",
      name: "Dom v2",
      agent: { label: "Codex", instructions: "New instructions" },
      watcher: {
        registerPort: 7332,
        cursorPath: newCursor,
        webhook: { url: "http://localhost:9000/hook", allowRemote: false },
      },
    });
    expect(updated.activeProject).toBe("cabin");
    const persisted = await loadRegistry(registryPath);
    const persistedDom = persisted.projects.find(
      (project) => project.slug === "dom",
    );
    expect(persistedDom?.name).toBe("Dom v2");
    expect(persisted.activeProject).toBe("cabin");

    const domSidecar = `${domPlan}.comments.json`;
    const cabinSidecar = `${cabinPlan}.comments.json`;
    const cabinVersion = join(`${cabinPlan}.versions`, "v1", "manifest.json");
    await mkdir(join(`${cabinPlan}.versions`, "v1"), { recursive: true });
    await writeFile(domSidecar, "dom-sidecar\n", "utf8");
    await writeFile(cabinSidecar, "cabin-sidecar\n", "utf8");
    await writeFile(cabinVersion, "manifest\n", "utf8");
    const removed = await removeProjectOnDisk(registryPath, "cabin");
    expect(removed.removed.slug).toBe("cabin");
    expect(removed.activeProject).toBeNull();
    expect(await readFile(cabinPlan, "utf8")).toBe("{}\n");
    expect(await readFile(cabinSidecar, "utf8")).toBe("cabin-sidecar\n");
    expect(await readFile(cabinVersion, "utf8")).toBe("manifest\n");
    expect(await readFile(domSidecar, "utf8")).toBe("dom-sidecar\n");
    const afterRemove = await loadRegistry(registryPath);
    expect(afterRemove.projects.map((project) => project.slug)).toEqual([
      "dom",
    ]);
    expect(afterRemove.activeProject).toBeUndefined();

    const resolved = await resolveProjectPathSetOnDisk(registryPath, "dom");
    expect(resolved.registryPath).toBe(registryPath);
    expect(resolved.project.slug).toBe("dom");
    expect(resolved.paths.planPath).toBe(domPlan);
    expect(resolved.paths.sidecarPath).toBe(domSidecar);

    await expect(showProjectOnDisk(registryPath, "missing")).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "not_found",
    );
    await expect(useProjectOnDisk(registryPath, "missing")).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "not_found",
    );
    await expect(
      removeProjectOnDisk(registryPath, "missing"),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "not_found",
    );
    await expect(
      setProjectOnDisk(registryPath, "missing", { name: "Nope" }),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "not_found",
    );
  });

  it("rejects invalid slugs, names, paths, duplicates, webhooks and malformed registries with structured errors", async () => {
    const directory = await makeTempDirectory("house-plan-projects-invalid-");
    const registryPath = join(directory, "registry.json");
    const planPath = await makePlanFile(directory, "plan.houseplan.json");
    const otherPlan = await makePlanFile(directory, "other.houseplan.json");

    expectFailure(
      ProjectRegistryDocument.empty().addProject({
        slug: "Bad Slug",
        name: "Bad",
        planPath,
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expectFailure(
      ProjectRegistryDocument.empty().addProject({
        slug: "../escape",
        name: "Bad",
        planPath,
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expectFailure(
      ProjectRegistryDocument.empty().addProject({
        slug: "dom",
        name: "   ",
        planPath,
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expectFailure(
      ProjectRegistryDocument.empty().addProject({
        slug: "dom",
        name: "Dom",
        planPath: "relative/plan.json",
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expectFailure(
      ProjectRegistryDocument.empty().addProject({
        slug: "dom",
        name: "Dom",
        planPath,
        agent: { label: "Agent" },
        watcher: {
          webhook: { url: "https://example.com/hook", allowRemote: false },
        },
      }),
      "invalid_input",
    );
    expectFailure(
      ProjectRegistryDocument.empty().addProject({
        slug: "dom",
        name: "Dom",
        planPath,
        agent: { label: "Agent" },
        watcher: { registerPort: 0 },
      }),
      "invalid_input",
    );

    const remoteAllowed = expectOk(
      ProjectRegistryDocument.empty().addProject({
        slug: "remote",
        name: "Remote",
        planPath,
        agent: { label: "Agent" },
        watcher: {
          webhook: { url: "https://example.com/hook", allowRemote: true },
        },
      }),
    );
    expect(remoteAllowed.project.watcher.webhook).toEqual({
      url: "https://example.com/hook",
      allowRemote: true,
    });

    const first = expectOk(
      ProjectRegistryDocument.empty().addProject({
        slug: "dom",
        name: "Dom",
        planPath,
        agent: { label: "Agent" },
      }),
    );
    const duplicateSlug = expectFailure(
      first.registry.addProject({
        slug: "dom",
        name: "Other",
        planPath: otherPlan,
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expect(duplicateSlug.message).toContain("already exists");
    const duplicatePlan = expectFailure(
      first.registry.addProject({
        slug: "other",
        name: "Other",
        planPath,
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expect(duplicatePlan.message).toContain("already registered");
    const duplicateResolved = expectFailure(
      first.registry.addProject({
        slug: "other",
        name: "Other",
        planPath: join(directory, "nested", "..", "plan.houseplan.json"),
        agent: { label: "Agent" },
      }),
      "invalid_input",
    );
    expect(duplicateResolved.type).toBe("invalid_input");

    await expect(
      addProjectOnDisk(registryPath, {
        slug: "dom",
        name: "Dom",
        planPath: join(directory, "missing-plan.json"),
        agent: { label: "Agent" },
      }),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );
    expect(await readdir(directory)).not.toContain("registry.json");

    await expect(
      addProjectOnDisk(registryPath, {
        slug: "dom",
        name: "Dom",
        planPath,
        agent: { label: "Agent" },
      }),
    ).resolves.toMatchObject({ project: { slug: "dom" } });
    const beforeFailedAdd = await readFile(registryPath, "utf8");
    await expect(
      addProjectOnDisk(registryPath, {
        slug: "dom",
        name: "Duplicate",
        planPath: otherPlan,
        agent: { label: "Agent" },
      }),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );
    expect(await readFile(registryPath, "utf8")).toBe(beforeFailedAdd);

    const missingRegistryPath = join(directory, "missing", "registry.json");
    await expect(loadRegistry(missingRegistryPath)).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "not_found",
    );

    const badJson = join(directory, "bad.json");
    await writeFile(badJson, "{ not json", "utf8");
    await expect(loadRegistry(badJson)).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );

    const badSchema = join(directory, "bad-schema.json");
    await writeFile(
      badSchema,
      JSON.stringify({ schemaVersion: 2, projects: [] }),
      "utf8",
    );
    await expect(loadRegistry(badSchema)).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );

    const relativePath = join(directory, "relative.json");
    await writeFile(
      relativePath,
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath: "relative.houseplan.json",
            agent: { label: "Agent" },
            watcher: {},
          },
        ],
      }),
      "utf8",
    );
    await expect(loadRegistry(relativePath)).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );

    const duplicateRegistry = join(directory, "duplicates.json");
    await writeFile(
      duplicateRegistry,
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath,
            agent: { label: "Agent" },
            watcher: {},
          },
          {
            slug: "other",
            name: "Other",
            planPath,
            agent: { label: "Agent" },
            watcher: {},
          },
        ],
      }),
      "utf8",
    );
    await expect(loadRegistry(duplicateRegistry)).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );

    const badActive = join(directory, "bad-active.json");
    await writeFile(
      badActive,
      JSON.stringify({
        schemaVersion: 1,
        activeProject: "ghost",
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath,
            agent: { label: "Agent" },
            watcher: {},
          },
        ],
      }),
      "utf8",
    );
    await expect(loadRegistry(badActive)).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );

    await expect(
      setProjectOnDisk(registryPath, "dom", {
        planPath: join(directory, "missing-plan.json"),
      }),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );
    const afterSetFail = await loadRegistry(registryPath);
    expect(afterSetFail.projects[0]?.planPath).toBe(planPath);

    await expect(
      setProjectOnDisk(registryPath, "dom", {
        webhook: { url: "https://example.com/hook", allowRemote: false },
      }),
    ).rejects.toSatisfy(
      (cause: unknown) =>
        cause instanceof ProjectsError && cause.type === "invalid_input",
    );
  });

  it("keeps the previous registry intact and leaves no temp file when a write fails", async () => {
    const directory = await makeTempDirectory("house-plan-projects-atomic-");
    const registryPath = join(directory, "registry.json");
    const planPath = await makePlanFile(directory, "plan.houseplan.json");
    await addProjectOnDisk(registryPath, {
      slug: "dom",
      name: "Dom",
      planPath,
      agent: { label: "Agent" },
    });
    const original = await readFile(registryPath, "utf8");
    const { chmod } = await import("node:fs/promises");
    await chmod(directory, 0o555);
    let failure: unknown;
    try {
      await setProjectOnDisk(registryPath, "dom", { name: "Changed" });
    } catch (cause) {
      failure = cause;
    } finally {
      await chmod(directory, 0o755);
    }
    expect(failure).toBeInstanceOf(ProjectsError);
    if (failure instanceof ProjectsError) expect(failure.type).toBe("internal");
    expect(await readFile(registryPath, "utf8")).toBe(original);
    expect(
      (await readdir(directory)).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
  });
});
