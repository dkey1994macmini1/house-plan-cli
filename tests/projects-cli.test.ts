import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { groundOperations } from "./comments-fixture.js";

const execFileAsync = promisify(execFile);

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

const root = resolve(import.meta.dirname, "..");
const bin = resolve(root, "dist/bin.js");

const runCli = async (...args: string[]) => {
  try {
    const result = await execFileAsync(process.execPath, [bin, ...args], {
      cwd: root,
    });
    return { status: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (cause) {
    const error = cause as { code?: number; stdout?: string; stderr?: string };
    return {
      status: error.code ?? 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
};

const parseOk = <T>(
  result: { status: number; stdout: string; stderr: string },
  label: string,
): T => {
  expect(result.status, `${label}: ${result.stderr}`).toBe(0);
  expect(result.stderr, label).toBe("");
  const envelope = JSON.parse(result.stdout) as { ok: boolean; data: T };
  expect(envelope.ok, label).toBe(true);
  return envelope.data;
};

const parseError = (
  result: { status: number; stdout: string; stderr: string },
  label: string,
): {
  status: number;
  error: { type: string; message: string; hint: string };
} => {
  expect(result.stdout, `${label} stdout`).toBe("");
  expect(result.status, label).toBeGreaterThan(0);
  const envelope = JSON.parse(result.stderr) as {
    ok: boolean;
    error: { type: string; message: string; hint: string };
  };
  expect(envelope.ok).toBe(false);
  return { status: result.status, error: envelope.error };
};

const waitForCondition = async (
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  throw new Error("Timed out waiting for test condition");
};

const makePlan = async (
  directory: string,
  filename = "plan.houseplan.json",
): Promise<{ planPath: string; levelId: string; roomId: string }> => {
  const planPath = join(directory, filename);
  const opsPath = join(directory, `ops-${filename}.json`);
  await writeFile(opsPath, JSON.stringify(groundOperations()), "utf8");
  expect((await runCli("init", "--out", planPath)).status).toBe(0);
  const applied = await runCli(
    "apply",
    "--plan",
    planPath,
    "--input",
    opsPath,
    "--expected-revision",
    "0",
  );
  expect(applied.status, applied.stderr).toBe(0);
  const plan = JSON.parse(await readFile(planPath, "utf8")) as {
    revision: number;
    levels: Array<{ id: string }>;
    storeys: Array<{ levelId: string; rooms: Array<{ id: string }> }>;
  };
  const levelId = plan.levels[0]?.id ?? "";
  const roomId =
    plan.storeys.find((storey) => storey.levelId === levelId)?.rooms[0]?.id ??
    "";
  return { planPath, levelId, roomId };
};

beforeAll(async () => {
  await execFileAsync("pnpm", ["build"], { cwd: root });
});

describe("projects CLI", () => {
  it("adds, lists, shows, sets, activates and removes projects with standard envelopes and exit codes", async () => {
    const directory = await makeTempDirectory("house-plan-projects-cli-");
    const registryPath = join(directory, "data", "registry.json");
    const { planPath: domPlan } = await makePlan(
      directory,
      "dom.houseplan.json",
    );
    const { planPath: cabinPlan } = await makePlan(
      directory,
      "cabin.houseplan.json",
    );
    const cursorPath = join(directory, "agent", "cursor");

    const added = parseOk<{
      registryPath: string;
      activeProject: string | null;
      project: {
        slug: string;
        name: string;
        planPath: string;
        agent: { label: string; instructions?: string };
        watcher: {
          registerPort?: number;
          cursorPath?: string;
          webhook?: { url: string; allowRemote: boolean };
        };
        paths: {
          planPath: string;
          sidecarPath: string;
          assetsDir: string;
          versionsDir: string;
        };
      };
    }>(
      await runCli(
        "projects",
        "add",
        "--slug",
        "dom",
        "--name",
        "Dom",
        "--plan",
        domPlan,
        "--agent-label",
        "Claude",
        "--agent-instructions",
        "Widen doors carefully",
        "--register-port",
        "7331",
        "--cursor-path",
        cursorPath,
        "--webhook-url",
        "http://127.0.0.1:8787/hook",
        "--registry",
        registryPath,
      ),
      "projects add dom",
    );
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
        webhook: { url: "http://127.0.0.1:8787/hook", allowRemote: false },
      },
      paths: {
        planPath: domPlan,
        sidecarPath: `${domPlan}.comments.json`,
        assetsDir: `${domPlan}.comments-assets`,
        versionsDir: `${domPlan}.versions`,
      },
    });
    const stored = JSON.parse(await readFile(registryPath, "utf8")) as {
      schemaVersion: number;
      projects: Array<{ slug: string; planPath: string }>;
    };
    expect(stored.schemaVersion).toBe(1);
    expect(stored.projects[0]?.slug).toBe("dom");
    expect(stored.projects[0]?.planPath).toBe(domPlan);

    const addedCabin = parseOk<{
      project: { slug: string; agent: { label: string } };
    }>(
      await runCli(
        "projects",
        "add",
        "--slug",
        "cabin",
        "--name",
        "Cabin",
        "--plan",
        cabinPlan,
        "--agent-label",
        "Codex",
        "--registry",
        registryPath,
      ),
      "projects add cabin",
    );
    expect(addedCabin.project.agent.label).toBe("Codex");

    const listed = parseOk<{
      registryPath: string;
      activeProject: string | null;
      projects: Array<{
        slug: string;
        agent: { label: string };
        watcher: { registerPort?: number };
      }>;
    }>(
      await runCli("projects", "list", "--registry", registryPath),
      "projects list",
    );
    expect(listed.registryPath).toBe(registryPath);
    expect(listed.activeProject).toBeNull();
    expect(listed.projects.map((project) => project.slug)).toEqual([
      "dom",
      "cabin",
    ]);
    expect(listed.projects[0]?.agent.label).toBe("Claude");
    expect(listed.projects[0]?.watcher.registerPort).toBe(7331);

    const shown = parseOk<{
      registryPath: string;
      activeProject: string | null;
      project: { slug: string; paths: { sidecarPath: string } };
    }>(
      await runCli(
        "projects",
        "show",
        "--slug",
        "dom",
        "--registry",
        registryPath,
      ),
      "projects show",
    );
    expect(shown.project.paths.sidecarPath).toBe(`${domPlan}.comments.json`);

    const used = parseOk<{
      activeProject: string | null;
      project: { slug: string };
    }>(
      await runCli(
        "projects",
        "use",
        "--slug",
        "cabin",
        "--registry",
        registryPath,
      ),
      "projects use",
    );
    expect(used.activeProject).toBe("cabin");
    expect(used.project.slug).toBe("cabin");

    const updated = parseOk<{
      activeProject: string | null;
      project: {
        name: string;
        agent: { label: string; instructions?: string };
        watcher: {
          registerPort?: number;
          webhook?: { url: string; allowRemote: boolean };
        };
      };
    }>(
      await runCli(
        "projects",
        "set",
        "--slug",
        "dom",
        "--name",
        "Dom v2",
        "--agent-label",
        "Codex",
        "--agent-instructions",
        "New instructions",
        "--register-port",
        "7332",
        "--webhook-url",
        "http://localhost:9000/hook",
        "--registry",
        registryPath,
      ),
      "projects set",
    );
    expect(updated.activeProject).toBe("cabin");
    expect(updated.project).toMatchObject({
      name: "Dom v2",
      agent: { label: "Codex", instructions: "New instructions" },
      watcher: {
        registerPort: 7332,
        webhook: { url: "http://localhost:9000/hook", allowRemote: false },
      },
    });

    const cabinSidecar = `${cabinPlan}.comments.json`;
    const cabinVersion = join(`${cabinPlan}.versions`, "v1", "manifest.json");
    await mkdir(join(`${cabinPlan}.versions`, "v1"), { recursive: true });
    await writeFile(cabinSidecar, "cabin-sidecar\n", "utf8");
    await writeFile(cabinVersion, "manifest\n", "utf8");
    const removed = parseOk<{
      activeProject: string | null;
      removed: { slug: string };
    }>(
      await runCli(
        "projects",
        "remove",
        "--slug",
        "cabin",
        "--registry",
        registryPath,
      ),
      "projects remove",
    );
    expect(removed.removed.slug).toBe("cabin");
    expect(removed.activeProject).toBeNull();
    expect(await readFile(cabinPlan, "utf8")).toContain("revision");
    expect(await readFile(cabinSidecar, "utf8")).toBe("cabin-sidecar\n");
    expect(await readFile(cabinVersion, "utf8")).toBe("manifest\n");
    const afterRemove = parseOk<{ projects: Array<{ slug: string }> }>(
      await runCli("projects", "list", "--registry", registryPath),
      "projects list after remove",
    );
    expect(afterRemove.projects.map((project) => project.slug)).toEqual([
      "dom",
    ]);

    const duplicateSlug = parseError(
      await runCli(
        "projects",
        "add",
        "--slug",
        "dom",
        "--name",
        "Duplicate",
        "--plan",
        cabinPlan,
        "--registry",
        registryPath,
      ),
      "duplicate slug",
    );
    expect(duplicateSlug).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const duplicatePlan = parseError(
      await runCli(
        "projects",
        "add",
        "--slug",
        "other",
        "--name",
        "Other",
        "--plan",
        domPlan,
        "--registry",
        registryPath,
      ),
      "duplicate plan",
    );
    expect(duplicatePlan).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const badSlug = parseError(
      await runCli(
        "projects",
        "add",
        "--slug",
        "Bad Slug",
        "--name",
        "Bad",
        "--plan",
        cabinPlan,
        "--registry",
        registryPath,
      ),
      "bad slug",
    );
    expect(badSlug).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const badPlan = parseError(
      await runCli(
        "projects",
        "add",
        "--slug",
        "missing-plan",
        "--name",
        "Missing",
        "--plan",
        join(directory, "missing.houseplan.json"),
        "--registry",
        registryPath,
      ),
      "bad plan",
    );
    expect(badPlan).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const remoteWebhook = parseError(
      await runCli(
        "projects",
        "add",
        "--slug",
        "remote",
        "--name",
        "Remote",
        "--plan",
        cabinPlan,
        "--webhook-url",
        "https://example.com/hook",
        "--registry",
        registryPath,
      ),
      "remote webhook",
    );
    expect(remoteWebhook).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    for (const command of ["show", "remove", "use"] as const) {
      const missing = parseError(
        await runCli(
          "projects",
          command,
          "--slug",
          "ghost",
          "--registry",
          registryPath,
        ),
        `unknown ${command}`,
      );
      expect(missing).toMatchObject({
        status: 5,
        error: { type: "not_found" },
      });
    }
    const unknownSet = parseError(
      await runCli(
        "projects",
        "set",
        "--slug",
        "ghost",
        "--name",
        "Ghost",
        "--registry",
        registryPath,
      ),
      "unknown set",
    );
    expect(unknownSet).toMatchObject({
      status: 5,
      error: { type: "not_found" },
    });
    const emptySet = parseError(
      await runCli(
        "projects",
        "set",
        "--slug",
        "dom",
        "--registry",
        registryPath,
      ),
      "empty set",
    );
    expect(emptySet).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });

    const missingRegistry = join(directory, "missing", "registry.json");
    const missingList = parseError(
      await runCli("projects", "list", "--registry", missingRegistry),
      "missing registry",
    );
    expect(missingList).toMatchObject({
      status: 5,
      error: { type: "not_found" },
    });
    expect(existsSync(missingRegistry)).toBe(false);
    expect(existsSync(join(directory, "missing"))).toBe(false);

    const badRegistry = join(directory, "bad-registry.json");
    await writeFile(badRegistry, "{ not json", "utf8");
    const badList = parseError(
      await runCli("projects", "list", "--registry", badRegistry),
      "bad registry",
    );
    expect(badList).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });

    const wrongSchema = join(directory, "wrong-schema.json");
    await writeFile(
      wrongSchema,
      JSON.stringify({ schemaVersion: 2, projects: [] }),
      "utf8",
    );
    const wrongSchemaError = parseError(
      await runCli("projects", "list", "--registry", wrongSchema),
      "wrong schema",
    );
    expect(wrongSchemaError).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
  }, 40000);

  it("maps registry write failures to the documented internal exit code", async () => {
    const directory = await makeTempDirectory(
      "house-plan-projects-cli-eacces-",
    );
    const registryPath = join(directory, "registry.json");
    const { planPath } = await makePlan(directory);
    parseOk(
      await runCli(
        "projects",
        "add",
        "--slug",
        "dom",
        "--name",
        "Dom",
        "--plan",
        planPath,
        "--registry",
        registryPath,
      ),
      "add before write failure",
    );
    const before = await readFile(registryPath, "utf8");
    const { chmod } = await import("node:fs/promises");
    await chmod(directory, 0o555);
    try {
      const failed = parseError(
        await runCli(
          "projects",
          "use",
          "--slug",
          "dom",
          "--registry",
          registryPath,
        ),
        "use write failure",
      );
      expect(failed).toMatchObject({
        status: 1,
        error: { type: "internal" },
      });
    } finally {
      await chmod(directory, 0o755);
    }
    expect(await readFile(registryPath, "utf8")).toBe(before);
  }, 15000);

  it("bounds projects list with --limit and --fields", async () => {
    const directory = await makeTempDirectory("house-plan-projects-cli-list-");
    const registryPath = join(directory, "registry.json");
    const { planPath: domPlan } = await makePlan(
      directory,
      "dom.houseplan.json",
    );
    const { planPath: cabinPlan } = await makePlan(
      directory,
      "cabin.houseplan.json",
    );
    for (const [slug, name, plan] of [
      ["dom", "Dom", domPlan],
      ["cabin", "Cabin", cabinPlan],
    ] as const) {
      parseOk(
        await runCli(
          "projects",
          "add",
          "--slug",
          slug,
          "--name",
          name,
          "--plan",
          plan,
          "--registry",
          registryPath,
        ),
        `projects add ${slug}`,
      );
    }
    const bounded = parseOk<{
      registryPath: string;
      activeProject: string | null;
      projects: Array<Record<string, unknown>>;
    }>(
      await runCli(
        "projects",
        "list",
        "--registry",
        registryPath,
        "--limit",
        "1",
        "--fields",
        "slug,paths",
      ),
      "projects list bounded",
    );
    expect(bounded.projects).toHaveLength(1);
    expect(Object.keys(bounded.projects[0] ?? {})).toEqual(["slug", "paths"]);
    expect(bounded.projects[0]).toMatchObject({
      slug: "dom",
      paths: {
        planPath: domPlan,
        sidecarPath: `${domPlan}.comments.json`,
      },
    });
    expect(bounded.projects[0]?.name).toBeUndefined();
    const invalidField = parseError(
      await runCli(
        "projects",
        "list",
        "--registry",
        registryPath,
        "--fields",
        "slug,bogus",
      ),
      "projects list invalid field",
    );
    expect(invalidField.status).toBe(2);
    expect(invalidField.error.type).toBe("invalid_input");
    const invalidLimit = parseError(
      await runCli(
        "projects",
        "list",
        "--registry",
        registryPath,
        "--limit",
        "-1",
      ),
      "projects list invalid limit",
    );
    expect(invalidLimit.status).toBe(2);
    expect(invalidLimit.error.type).toBe("invalid_input");
  });

  it("lists projects commands and project-aware comments resolution in discovery and help", async () => {
    const discovery = parseOk<{
      commands: string[];
      exitCodes: Record<string, string>;
    }>(await runCli("commands"), "commands discovery");
    for (const expected of [
      "projects add --slug SLUG --name NAME --plan FILE [--comments FILE] [--versions-dir DIR] [--agent-label LABEL] [--agent-instructions TEXT] [--register-port PORT] [--cursor-path FILE] [--webhook-url URL] [--allow-remote] [--registry FILE]",
      "projects list [--registry FILE] [--limit N] [--fields LIST]",
      "projects show --slug SLUG [--registry FILE]",
      "projects set --slug SLUG [--name NAME] [--plan FILE] [--comments FILE] [--versions-dir DIR] [--agent-label LABEL] [--agent-instructions TEXT] [--register-port PORT] [--cursor-path FILE] [--webhook-url URL] [--allow-remote] [--registry FILE]",
      "projects remove --slug SLUG [--registry FILE]",
      "projects use --slug SLUG [--registry FILE]",
      "comments list --project SLUG [--registry FILE] [--status open|waiting_approval|resolved] [--limit N] [--fields LIST] [--include-strokes]",
      "comments watch --project SLUG --since N --register-port PORT [--types LIST] [--registry FILE]",
      "comments serve --project SLUG [--port N] [--registry FILE]",
      "comments webhook set --project SLUG --url URL [--allow-remote] [--registry FILE]",
    ])
      expect(discovery.commands).toContain(expected);
    expect(discovery.exitCodes["5"]).toContain("project");

    const help = await runCli("--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("projects");
    const projectsHelp = await runCli("projects", "--help");
    expect(projectsHelp.status).toBe(0);
    for (const subcommand of ["add", "list", "show", "set", "remove", "use"])
      expect(projectsHelp.stdout).toContain(subcommand);
  });

  it("resolves comments commands through --project and rejects invalid sources without creating files", async () => {
    const directory = await makeTempDirectory("house-plan-projects-resolve-");
    const registryPath = join(directory, "registry.json");
    const { planPath: domPlan } = await makePlan(
      directory,
      "dom.houseplan.json",
    );
    const { planPath: cabinPlan } = await makePlan(
      directory,
      "cabin.houseplan.json",
    );
    const domComments = join(directory, "dom.custom.comments.json");
    const domVersions = join(directory, "dom-versions");
    const writeSidecar = async (sidecarPath: string) =>
      writeFile(
        sidecarPath,
        JSON.stringify({
          schemaVersion: 1,
          planRevision: 1,
          eventSeq: 0,
          threads: [],
          events: [],
        }),
        "utf8",
      );
    await writeSidecar(domComments);
    await writeSidecar(`${cabinPlan}.comments.json`);
    await writeFile(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        activeProject: "dom",
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath: domPlan,
            commentsPath: domComments,
            versionsDir: domVersions,
            agent: { label: "Claude" },
            watcher: {},
          },
          {
            slug: "cabin",
            name: "Cabin",
            planPath: cabinPlan,
            agent: { label: "Codex" },
            watcher: { registerPort: 7331 },
          },
        ],
      }),
      "utf8",
    );

    const domListed = parseOk<{ sidecar: string; planRevision: number }>(
      await runCli(
        "comments",
        "list",
        "--project",
        "dom",
        "--registry",
        registryPath,
      ),
      "list dom project",
    );
    expect(domListed.sidecar).toBe(domComments);
    expect(domListed.planRevision).toBe(1);
    const cabinListed = parseOk<{ sidecar: string }>(
      await runCli(
        "comments",
        "list",
        "--project",
        "cabin",
        "--registry",
        registryPath,
      ),
      "list cabin project",
    );
    expect(cabinListed.sidecar).toBe(`${cabinPlan}.comments.json`);
    const legacyListed = parseOk<{ sidecar: string }>(
      await runCli(
        "comments",
        "list",
        "--plan",
        domPlan,
        "--comments",
        domComments,
      ),
      "legacy plan list",
    );
    expect(legacyListed.sidecar).toBe(domComments);

    const registryBefore = await readFile(registryPath, "utf8");
    const unknown = parseError(
      await runCli(
        "comments",
        "list",
        "--project",
        "ghost",
        "--registry",
        registryPath,
      ),
      "unknown project",
    );
    expect(unknown).toMatchObject({
      status: 5,
      error: { type: "not_found" },
    });
    expect(await readFile(registryPath, "utf8")).toBe(registryBefore);

    const missingRegistry = join(directory, "missing", "registry.json");
    const missing = parseError(
      await runCli(
        "comments",
        "list",
        "--project",
        "dom",
        "--registry",
        missingRegistry,
      ),
      "missing registry",
    );
    expect(missing).toMatchObject({
      status: 5,
      error: { type: "not_found" },
    });
    expect(existsSync(missingRegistry)).toBe(false);
    expect(existsSync(join(directory, "missing"))).toBe(false);

    const invalidRegistry = join(directory, "invalid-registry.json");
    await writeFile(invalidRegistry, "{ not json", "utf8");
    const invalid = parseError(
      await runCli(
        "comments",
        "list",
        "--project",
        "dom",
        "--registry",
        invalidRegistry,
      ),
      "invalid registry",
    );
    expect(invalid).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });

    const badWebhookRegistry = join(directory, "bad-webhook.json");
    await writeFile(
      badWebhookRegistry,
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath: domPlan,
            agent: { label: "Claude" },
            watcher: {
              webhook: {
                url: "https://example.com/hook",
                allowRemote: false,
              },
            },
          },
        ],
      }),
      "utf8",
    );
    const badWebhook = parseError(
      await runCli(
        "comments",
        "list",
        "--project",
        "dom",
        "--registry",
        badWebhookRegistry,
      ),
      "invalid registry webhook",
    );
    expect(badWebhook).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });

    const bothSources = parseError(
      await runCli(
        "comments",
        "list",
        "--project",
        "dom",
        "--plan",
        domPlan,
        "--registry",
        registryPath,
      ),
      "both sources",
    );
    expect(bothSources).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const noSource = parseError(await runCli("comments", "list"), "no source");
    expect(noSource).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const projectWithComments = parseError(
      await runCli(
        "comments",
        "list",
        "--project",
        "dom",
        "--comments",
        domComments,
        "--registry",
        registryPath,
      ),
      "project with comments",
    );
    expect(projectWithComments).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const planWithRegistry = parseError(
      await runCli(
        "comments",
        "list",
        "--plan",
        domPlan,
        "--registry",
        registryPath,
      ),
      "plan with registry",
    );
    expect(planWithRegistry).toMatchObject({
      status: 2,
      error: { type: "invalid_input" },
    });
    const unknownWatch = parseError(
      await runCli(
        "comments",
        "watch",
        "--project",
        "ghost",
        "--registry",
        registryPath,
        "--since",
        "0",
        "--once",
      ),
      "watch unknown project",
    );
    expect(unknownWatch).toMatchObject({
      status: 5,
      error: { type: "not_found" },
    });
  }, 20000);

  it("falls back to the registry watcher webhook while sidecar webhook registration takes precedence", async () => {
    const directory = await makeTempDirectory("house-plan-projects-webhook-");
    const registryPath = join(directory, "registry.json");
    const { planPath } = await makePlan(directory);
    const sidecarPath = `${planPath}.comments.json`;
    await writeFile(
      sidecarPath,
      JSON.stringify({
        schemaVersion: 1,
        planRevision: 1,
        eventSeq: 0,
        threads: [
          {
            id: "thread-1",
            status: "open",
            target: { kind: "plan" },
            messages: [],
            proposals: [],
            planRevision: 1,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        events: [],
      }),
      "utf8",
    );
    const received: Array<{ path: string; body: unknown }> = [];
    const receiver = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        received.push({
          path: req.url ?? "/",
          body: body.length > 0 ? JSON.parse(body) : null,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      receiver.once("error", rejectListen);
      receiver.listen(0, "127.0.0.1", () => resolveListen());
    });
    const receiverPort = (receiver.address() as AddressInfo).port;
    const registryWebhookUrl = `http://127.0.0.1:${receiverPort}/registry`;
    const sidecarWebhookUrl = `http://127.0.0.1:${receiverPort}/sidecar`;
    try {
      await writeFile(
        registryPath,
        JSON.stringify({
          schemaVersion: 1,
          projects: [
            {
              slug: "dom",
              name: "Dom",
              planPath,
              agent: { label: "Claude" },
              watcher: {
                webhook: { url: registryWebhookUrl, allowRemote: false },
              },
            },
          ],
        }),
        "utf8",
      );
      const first = parseOk<{
        webhookDelivery: { attempted: boolean; ok: boolean };
      }>(
        await runCli(
          "comments",
          "reply",
          "--project",
          "dom",
          "--registry",
          registryPath,
          "--thread",
          "thread-1",
          "--message",
          "first reply",
        ),
        "reply with registry fallback",
      );
      expect(first.webhookDelivery).toMatchObject({
        attempted: true,
        ok: true,
      });
      expect(received.map((request) => request.path)).toEqual(["/registry"]);
      expect(received[0]?.body).toMatchObject({
        type: "comment.event",
        event: { type: "thread.replied" },
      });

      parseOk<{ webhook: { url: string } }>(
        await runCli(
          "comments",
          "webhook",
          "set",
          "--project",
          "dom",
          "--registry",
          registryPath,
          "--url",
          sidecarWebhookUrl,
        ),
        "set sidecar webhook through project",
      );
      const second = parseOk<{
        webhookDelivery: { attempted: boolean; ok: boolean };
      }>(
        await runCli(
          "comments",
          "reply",
          "--project",
          "dom",
          "--registry",
          registryPath,
          "--thread",
          "thread-1",
          "--message",
          "second reply",
        ),
        "reply with sidecar webhook",
      );
      expect(second.webhookDelivery).toMatchObject({
        attempted: true,
        ok: true,
      });
      expect(received.map((request) => request.path)).toEqual([
        "/registry",
        "/sidecar",
      ]);

      parseOk<{ webhook: null }>(
        await runCli(
          "comments",
          "webhook",
          "clear",
          "--project",
          "dom",
          "--registry",
          registryPath,
        ),
        "clear sidecar webhook through project",
      );
      const third = parseOk<{
        webhookDelivery: { attempted: boolean; ok: boolean };
      }>(
        await runCli(
          "comments",
          "reply",
          "--project",
          "dom",
          "--registry",
          registryPath,
          "--thread",
          "thread-1",
          "--message",
          "third reply",
        ),
        "reply after clearing sidecar webhook",
      );
      expect(third.webhookDelivery).toMatchObject({
        attempted: true,
        ok: true,
      });
      expect(received.map((request) => request.path)).toEqual([
        "/registry",
        "/sidecar",
        "/registry",
      ]);
    } finally {
      await new Promise<void>((resolveClose, rejectClose) => {
        receiver.close((error) =>
          error ? rejectClose(error) : resolveClose(),
        );
      });
    }
  }, 30000);

  it("runs comments serve and registered watch through project resolution", async () => {
    const directory = await makeTempDirectory("house-plan-projects-watch-");
    const registryPath = join(directory, "registry.json");
    const { planPath } = await makePlan(directory);
    await writeFile(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            slug: "dom",
            name: "Dom",
            planPath,
            agent: { label: "Claude" },
            watcher: { registerPort: 7331 },
          },
        ],
      }),
      "utf8",
    );
    const serving = spawn(
      process.execPath,
      [
        bin,
        "comments",
        "serve",
        "--project",
        "dom",
        "--registry",
        registryPath,
        "--port",
        "0",
      ],
      { cwd: root },
    );
    let watching: ReturnType<typeof spawn> | undefined;
    try {
      let serverOutput = "";
      serving.stdout.on("data", (chunk) => {
        serverOutput += String(chunk);
      });
      await waitForCondition(() => serverOutput.includes("\n"));
      const ready = JSON.parse(serverOutput.trim()).data as {
        url: string;
        port: number;
        plan: string;
        sidecar: string;
        assetsDir: string;
      };
      expect(ready.plan).toBe(planPath);
      expect(ready.sidecar).toBe(`${planPath}.comments.json`);
      expect(ready.assetsDir).toBe(`${planPath}.comments-assets`);
      const endpoint = new URL("/api/comments", ready.url);
      const state = async () =>
        (await (await fetch(endpoint)).json()).data as {
          watcherConnected: boolean;
          watcherDeliveredSeq: number | null;
          eventSeq: number;
        };
      expect((await state()).watcherConnected).toBe(false);

      watching = spawn(
        process.execPath,
        [
          bin,
          "comments",
          "watch",
          "--project",
          "dom",
          "--registry",
          registryPath,
          "--since",
          "0",
          "--register-port",
          String(ready.port),
        ],
        { cwd: root },
      );
      let watchOutput = "";
      watching.stdout?.on("data", (chunk) => {
        watchOutput += String(chunk);
      });
      await waitForCondition(
        async () => (await state()).watcherConnected === true,
      );
      const created = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "create",
          target: { kind: "plan" },
          text: "Project watcher event",
        }),
      });
      expect(created.status).toBe(201);
      await waitForCondition(() => watchOutput.includes("thread.created"));
      await waitForCondition(
        async () => (await state()).watcherDeliveredSeq === 1,
      );
      expect(await state()).toMatchObject({
        watcherConnected: true,
        watcherDeliveredSeq: 1,
        eventSeq: 1,
      });
    } finally {
      watching?.kill();
      serving.kill();
    }
  }, 20000);
});
