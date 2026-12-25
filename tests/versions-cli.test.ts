import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import * as Either from "effect/Either";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createThread,
  decideProposal,
  emptySidecar,
  proposeChanges,
} from "../src/modules/comments/index.js";
import {
  apply,
  type HousePlan,
  type Operation,
} from "../src/modules/plan/index.js";
import { fixedClock, groundPlan } from "./comments-fixture.js";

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

const writePlanFile = async (
  directory: string,
  filename = "plan.houseplan.json",
): Promise<string> => {
  const planPath = join(directory, filename);
  await writeFile(
    planPath,
    `${JSON.stringify(groundPlan(), null, 2)}\n`,
    "utf8",
  );
  return planPath;
};

const sofaRelabelOperations = (label: string): Operation[] => [
  {
    kind: "object.upsert",
    level: "ground",
    entity: {
      name: "sofa",
      label,
      center: { x: 300, y: 180 },
      width: 220,
      depth: 90,
      rotation: 0,
    },
  },
];

const relabelPlan = async (
  planPath: string,
  label: string,
): Promise<HousePlan> => {
  const plan = JSON.parse(await readFile(planPath, "utf8")) as HousePlan;
  const applied = apply(plan, plan.revision, sofaRelabelOperations(label));
  if ("ok" in applied) throw new Error(applied.error.message);
  await writeFile(planPath, `${JSON.stringify(applied, null, 2)}\n`, "utf8");
  return applied;
};

const unwrapEither = <T>(result: Either.Either<T, { message: string }>): T => {
  if (Either.isLeft(result)) throw new Error(result.left.message);
  return result.right;
};

const writeSidecar = async (
  sidecarPath: string,
  sidecar: object,
): Promise<void> => {
  await writeFile(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
};

const threadSidecarFor = (plan: HousePlan) => {
  const context = fixedClock();
  const created = unwrapEither(
    createThread(
      plan,
      emptySidecar(plan.revision),
      { target: { kind: "plan" }, text: "CLI review thread" },
      context,
    ),
  );
  return { sidecar: created.sidecar, threadId: created.thread.id, context };
};

const proposalSidecarFor = (
  plan: HousePlan,
  decision?: "approve" | "reject",
) => {
  const { sidecar, threadId, context } = threadSidecarFor(plan);
  const proposed = unwrapEither(
    proposeChanges(
      plan,
      sidecar,
      {
        threadId,
        rawOperations: sofaRelabelOperations("Proposed sofa"),
        expectedRevision: plan.revision,
        message: "Change the sofa",
      },
      context,
    ),
  );
  if (decision === undefined) return { sidecar: proposed.sidecar, threadId };
  const decided = unwrapEither(
    decideProposal(
      plan,
      proposed.sidecar,
      { threadId, decision, actor: "owner" },
      context,
    ),
  );
  return { sidecar: decided.sidecar, threadId };
};

beforeAll(async () => {
  await execFileAsync("pnpm", ["build"], { cwd: root });
});

describe("versions CLI", () => {
  it("saves, lists and shows versions with --plan and leaves live plan bytes unchanged", async () => {
    const directory = await makeTempDirectory("house-plan-versions-cli-save-");
    const planPath = await writePlanFile(directory);
    const planBefore = await readFile(planPath);

    const saved = parseOk<{
      id: string;
      versionsDir: string;
      versionDir: string;
      manifestPath: string;
      manifest: {
        schemaVersion: number;
        id: string;
        label?: string;
        createdAt: string;
        planRevision: number;
        planFile: string;
        commentsFile: string;
        checksums: { plan: string; comments: string };
      };
    }>(
      await runCli(
        "versions",
        "save",
        "--plan",
        planPath,
        "--label",
        "Before kitchen",
      ),
      "versions save --plan",
    );
    expect(saved.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
    expect(saved.versionsDir).toBe(`${planPath}.versions`);
    expect(saved.versionDir).toBe(join(`${planPath}.versions`, saved.id));
    expect(saved.manifest).toMatchObject({
      schemaVersion: 1,
      id: saved.id,
      label: "Before kitchen",
      planRevision: 1,
      planFile: "plan.houseplan.json",
      commentsFile: "comments.json",
    });
    expect(
      (await readFile(join(saved.versionDir, "plan.houseplan.json"))).equals(
        planBefore,
      ),
    ).toBe(true);
    expect((await readFile(planPath)).equals(planBefore)).toBe(true);
    await expect(
      readFile(`${planPath}.comments.json`, "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      JSON.parse(
        await readFile(join(saved.versionDir, "comments.json"), "utf8"),
      ),
    ).toEqual({
      schemaVersion: 1,
      planRevision: 1,
      eventSeq: 0,
      threads: [],
      events: [],
    });

    const second = parseOk<{ id: string }>(
      await runCli("versions", "save", "--plan", planPath, "--label", "Second"),
      "versions save second",
    );
    const listed = parseOk<{
      versionsDir: string;
      versions: Array<{
        id: string;
        label?: string;
        createdAt: string;
        planRevision: number;
      }>;
    }>(await runCli("versions", "list", "--plan", planPath), "versions list");
    expect(listed.versionsDir).toBe(`${planPath}.versions`);
    expect(listed.versions.map((version) => version.id)).toEqual([
      second.id,
      saved.id,
    ]);
    expect(listed.versions[0]).toMatchObject({
      id: second.id,
      label: "Second",
      planRevision: 1,
    });

    const bounded = parseOk<{
      versionsDir: string;
      versions: Array<Record<string, unknown>>;
    }>(
      await runCli(
        "versions",
        "list",
        "--plan",
        planPath,
        "--limit",
        "1",
        "--fields",
        "id,label",
      ),
      "versions list bounded",
    );
    expect(bounded.versionsDir).toBe(`${planPath}.versions`);
    expect(bounded.versions).toEqual([{ id: second.id, label: "Second" }]);
    const invalidField = parseError(
      await runCli(
        "versions",
        "list",
        "--plan",
        planPath,
        "--fields",
        "id,bogus",
      ),
      "versions list invalid field",
    );
    expect(invalidField.status).toBe(2);
    expect(invalidField.error.type).toBe("invalid_input");
    const invalidLimit = parseError(
      await runCli("versions", "list", "--plan", planPath, "--limit", "-2"),
      "versions list invalid limit",
    );
    expect(invalidLimit.status).toBe(2);
    expect(invalidLimit.error.type).toBe("invalid_input");

    const shown = parseOk<{
      id: string;
      versionDir: string;
      manifestPath: string;
      manifest: { id: string };
    }>(
      await runCli(
        "versions",
        "show",
        "--plan",
        planPath,
        "--version",
        saved.id,
      ),
      "versions show",
    );
    expect(shown.id).toBe(saved.id);
    expect(shown.versionDir).toBe(saved.versionDir);
    expect(shown.manifestPath).toBe(saved.manifestPath);
    expect(shown.manifest.id).toBe(saved.id);

    const missingVersion = parseError(
      await runCli(
        "versions",
        "show",
        "--plan",
        planPath,
        "--version",
        "missing-version",
      ),
      "versions show missing",
    );
    expect(missingVersion.status).toBe(5);
    expect(missingVersion.error.type).toBe("not_found");
  }, 30000);

  it("resolves --project through the shared project resolver, honours versionsDir and creates no files on resolution failure", async () => {
    const directory = await makeTempDirectory(
      "house-plan-versions-cli-project-",
    );
    const planPath = await writePlanFile(directory);
    const registryPath = join(directory, "registry.json");
    const versionsDir = join(directory, "custom-versions");

    expect(
      (
        await runCli(
          "projects",
          "add",
          "--slug",
          "dom",
          "--name",
          "Dom",
          "--plan",
          planPath,
          "--versions-dir",
          versionsDir,
          "--registry",
          registryPath,
        )
      ).status,
    ).toBe(0);

    const saved = parseOk<{ id: string; versionDir: string }>(
      await runCli(
        "versions",
        "save",
        "--project",
        "dom",
        "--registry",
        registryPath,
        "--label",
        "Project snapshot",
      ),
      "versions save --project",
    );
    expect(saved.versionDir).toBe(join(versionsDir, saved.id));
    const listed = parseOk<{ versions: Array<{ id: string }> }>(
      await runCli(
        "versions",
        "list",
        "--project",
        "dom",
        "--registry",
        registryPath,
      ),
      "versions list --project",
    );
    expect(listed.versions.map((version) => version.id)).toEqual([saved.id]);
    await expect(
      readFile(`${planPath}.versions`, "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });

    const unknownProject = parseError(
      await runCli(
        "versions",
        "save",
        "--project",
        "ghost",
        "--registry",
        registryPath,
      ),
      "unknown project",
    );
    expect(unknownProject.status).toBe(5);
    expect(unknownProject.error.type).toBe("not_found");
    const missingRegistry = parseError(
      await runCli(
        "versions",
        "list",
        "--project",
        "dom",
        "--registry",
        join(directory, "missing-registry.json"),
      ),
      "missing registry",
    );
    expect(missingRegistry.status).toBe(5);
    expect(missingRegistry.error.type).toBe("not_found");

    const bothSources = parseError(
      await runCli(
        "versions",
        "list",
        "--project",
        "dom",
        "--plan",
        planPath,
        "--registry",
        registryPath,
      ),
      "both sources",
    );
    expect(bothSources.status).toBe(2);
    expect(bothSources.error.type).toBe("invalid_input");
    const neitherSource = parseError(
      await runCli("versions", "list"),
      "neither source",
    );
    expect(neitherSource.status).toBe(2);
    expect(neitherSource.error.type).toBe("invalid_input");
    const projectWithComments = parseError(
      await runCli(
        "versions",
        "save",
        "--project",
        "dom",
        "--comments",
        join(directory, "comments.json"),
        "--registry",
        registryPath,
      ),
      "project with comments",
    );
    expect(projectWithComments.status).toBe(2);
    expect(projectWithComments.error.type).toBe("invalid_input");

    const failedSave = parseError(
      await runCli(
        "versions",
        "save",
        "--plan",
        join(directory, "missing-plan.json"),
      ),
      "invalid plan save",
    );
    expect(failedSave.status).toBe(2);
    expect(failedSave.error.type).toBe("invalid_input");
    await expect(
      readFile(join(directory, "missing-plan.json.versions"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }, 30000);

  it("reverts through the CLI with forward revision, preserved sidecar bytes, audit note and structured refusal exit codes", async () => {
    const directory = await makeTempDirectory(
      "house-plan-versions-cli-revert-",
    );
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const saved = parseOk<{ id: string; versionDir: string }>(
      await runCli(
        "versions",
        "save",
        "--plan",
        planPath,
        "--label",
        "Baseline",
      ),
      "save baseline",
    );
    const changedPlan = await relabelPlan(planPath, "Sectional sofa");
    const { sidecar } = threadSidecarFor(changedPlan);
    await writeSidecar(sidecarPath, sidecar);
    const sidecarBefore = await readFile(sidecarPath);

    const reverted = parseOk<{
      versionId: string;
      fromRevision: number;
      toRevision: number;
      planRevision: number;
      planPath: string;
      auditNote: {
        schemaVersion: number;
        id: string;
        type: string;
        versionId: string;
        fromRevision: number;
        toRevision: number;
        createdAt: string;
        planSha256: string;
      };
      auditNotePath: string;
    }>(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        String(changedPlan.revision),
      ),
      "versions revert",
    );
    expect(reverted).toMatchObject({
      versionId: saved.id,
      fromRevision: changedPlan.revision,
      toRevision: changedPlan.revision + 1,
      planRevision: changedPlan.revision + 1,
      planPath,
    });
    expect(reverted.auditNote).toMatchObject({
      schemaVersion: 1,
      type: "version.reverted",
      versionId: saved.id,
      fromRevision: changedPlan.revision,
      toRevision: changedPlan.revision + 1,
    });
    expect(reverted.auditNotePath).toContain(
      join(`${planPath}.versions`, "reverts"),
    );
    expect(JSON.parse(await readFile(reverted.auditNotePath, "utf8"))).toEqual(
      reverted.auditNote,
    );
    const restored = JSON.parse(await readFile(planPath, "utf8")) as HousePlan;
    expect(restored.revision).toBe(changedPlan.revision + 1);
    expect(restored.storeys[0]?.objects[0]?.label).toBe("Sofa");
    expect((await readFile(sidecarPath)).equals(sidecarBefore)).toBe(true);

    const planBytesAfter = await readFile(planPath);
    const stale = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        String(changedPlan.revision),
      ),
      "stale revert",
    );
    expect(stale.status).toBe(5);
    expect(stale.error.type).toBe("revision_conflict");
    expect((await readFile(planPath)).equals(planBytesAfter)).toBe(true);
    expect((await readFile(sidecarPath)).equals(sidecarBefore)).toBe(true);

    const missingVersion = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        "missing-version",
        "--expected-revision",
        String(restored.revision),
      ),
      "unknown version revert",
    );
    expect(missingVersion.status).toBe(5);
    expect(missingVersion.error.type).toBe("not_found");

    const tamperedPath = join(saved.versionDir, "plan.houseplan.json");
    const originalSnapshot = await readFile(tamperedPath, "utf8");
    await writeFile(tamperedPath, `${originalSnapshot} `, "utf8");
    const tampered = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        String(restored.revision),
      ),
      "tampered revert",
    );
    expect(tampered.status).toBe(2);
    expect(tampered.error.type).toBe("invalid_input");
    expect((await readFile(planPath)).equals(planBytesAfter)).toBe(true);
    expect((await readFile(sidecarPath)).equals(sidecarBefore)).toBe(true);
    await writeFile(tamperedPath, originalSnapshot, "utf8");

    const missingExpected = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
      ),
      "missing expected revision",
    );
    expect(missingExpected.status).toBe(2);
    expect(missingExpected.error.type).toBe("invalid_input");
  }, 30000);

  it("refuses revert while a pending or approved proposal exists and reports recovery when the audit note fails", async () => {
    const directory = await makeTempDirectory(
      "house-plan-versions-cli-guards-",
    );
    const planPath = await writePlanFile(directory);
    const sidecarPath = `${planPath}.comments.json`;
    const saved = parseOk<{ id: string }>(
      await runCli("versions", "save", "--plan", planPath),
      "save version",
    );
    const plan = JSON.parse(await readFile(planPath, "utf8")) as HousePlan;
    const pending = proposalSidecarFor(plan);
    await writeSidecar(sidecarPath, pending.sidecar);
    const sidecarBefore = await readFile(sidecarPath);
    const planBefore = await readFile(planPath);

    const pendingRefusal = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        String(plan.revision),
      ),
      "pending guard",
    );
    expect(pendingRefusal.status).toBe(2);
    expect(pendingRefusal.error.type).toBe("invalid_input");
    expect(pendingRefusal.error.message).toContain("pending");
    expect((await readFile(planPath)).equals(planBefore)).toBe(true);
    expect((await readFile(sidecarPath)).equals(sidecarBefore)).toBe(true);

    const approved = proposalSidecarFor(plan, "approve");
    await writeSidecar(sidecarPath, approved.sidecar);
    const approvedBefore = await readFile(sidecarPath);
    const approvedRefusal = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        String(plan.revision),
      ),
      "approved guard",
    );
    expect(approvedRefusal.status).toBe(2);
    expect(approvedRefusal.error.type).toBe("invalid_input");
    expect(approvedRefusal.error.message).toContain("approved");
    expect((await readFile(sidecarPath)).equals(approvedBefore)).toBe(true);

    const rejected = proposalSidecarFor(plan, "reject");
    await writeSidecar(sidecarPath, rejected.sidecar);
    const rejectedBefore = await readFile(sidecarPath);
    const allowed = parseOk<{ toRevision: number }>(
      await runCli(
        "versions",
        "revert",
        "--plan",
        planPath,
        "--version",
        saved.id,
        "--expected-revision",
        String(plan.revision),
      ),
      "revert after reject",
    );
    expect(allowed.toRevision).toBe(plan.revision + 1);
    expect((await readFile(sidecarPath)).equals(rejectedBefore)).toBe(true);

    const freshDirectory = await makeTempDirectory(
      "house-plan-versions-cli-audit-fail-",
    );
    const freshPlanPath = await writePlanFile(freshDirectory);
    const freshSaved = parseOk<{ id: string }>(
      await runCli("versions", "save", "--plan", freshPlanPath),
      "save fresh version",
    );
    const changedPlan = await relabelPlan(freshPlanPath, "Moved sofa");
    const freshSidecarPath = `${freshPlanPath}.comments.json`;
    const freshSidecar = threadSidecarFor(changedPlan).sidecar;
    await writeSidecar(freshSidecarPath, freshSidecar);
    const freshSidecarBefore = await readFile(freshSidecarPath);
    await writeFile(
      join(`${freshPlanPath}.versions`, "reverts"),
      "blocking directory creation\n",
      "utf8",
    );

    const auditFailure = parseError(
      await runCli(
        "versions",
        "revert",
        "--plan",
        freshPlanPath,
        "--version",
        freshSaved.id,
        "--expected-revision",
        String(changedPlan.revision),
      ),
      "audit failure",
    );
    expect(auditFailure.status).toBe(1);
    expect(auditFailure.error.type).toBe("internal");
    expect(auditFailure.error.message).toContain("revision 3");
    expect(auditFailure.error.hint).toContain("Recovery");
    expect(auditFailure.error.hint).toContain("revision 3");
    const freshRestored = JSON.parse(
      await readFile(freshPlanPath, "utf8"),
    ) as HousePlan;
    expect(freshRestored.revision).toBe(changedPlan.revision + 1);
    expect(freshRestored.storeys[0]?.objects[0]?.label).toBe("Sofa");
    expect((await readFile(freshSidecarPath)).equals(freshSidecarBefore)).toBe(
      true,
    );
  }, 30000);

  it("lists versions commands in discovery and help", async () => {
    const envelope = JSON.parse((await runCli("commands")).stdout) as {
      data: { commands: string[]; exitCodes: Record<string, string> };
    };
    for (const expected of [
      "versions save --project SLUG [--registry FILE] [--label TEXT]",
      "versions save --plan FILE [--comments FILE] [--label TEXT]",
      "versions list --project SLUG [--registry FILE] [--limit N] [--fields LIST]",
      "versions list --plan FILE [--comments FILE] [--limit N] [--fields LIST]",
      "versions show --project SLUG --version ID [--registry FILE]",
      "versions show --plan FILE --version ID [--comments FILE]",
      "versions revert --project SLUG --version ID --expected-revision N [--registry FILE]",
      "versions revert --plan FILE --version ID --expected-revision N [--comments FILE]",
    ])
      expect(envelope.data.commands).toContain(expected);
    expect(envelope.data.exitCodes["5"]).toContain("version");

    const help = await runCli("versions", "--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("save");
    expect(help.stdout).toContain("revert");
  }, 30000);
});
